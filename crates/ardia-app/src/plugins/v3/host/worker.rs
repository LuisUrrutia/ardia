use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use ardia_shell::{
    DirectorySource, EngineLimits, HostEmitter, HostModule, RuntimeConfig, ShellRuntime, Signature,
};
use parking_lot::Mutex;
use serde_json::{Value, json};

use super::{PluginCtx, STOPPED, number_arg, text_arg, worker_modules};
use crate::plugins::v3::manifest::valid_entry;

pub const MODULE: &str = "ardia/worker";
pub const SELF_MODULE: &str = "ardia/worker/self";
pub const MAX_WORKERS: usize = 8;
pub const MAX_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
pub const WORKER_MEMORY_BYTES: usize = 512 * 1024 * 1024;
pub const WORKER_TURN_BUDGET: Duration = Duration::from_secs(10);
pub const LOAD_TIMEOUT: Duration = Duration::from_secs(10);
pub const STOP_TIMEOUT: Duration = Duration::from_secs(2);

struct Worker {
    ctx: Arc<PluginCtx>,
    runtime: ShellRuntime,
    inbox: HostEmitter,
}

impl Worker {
    fn shutdown(self) {
        self.ctx.teardown.close();
        self.ctx.detach();
        self.runtime.shutdown(STOP_TIMEOUT);
    }
}

#[derive(Default)]
struct Book {
    live: HashMap<u64, Worker>,
    starting: usize,
    stopping: usize,
}

struct StoppingGuard<'a>(&'a Mutex<Book>);

impl Drop for StoppingGuard<'_> {
    fn drop(&mut self) {
        let mut book = self.0.lock();
        book.stopping = book.stopping.saturating_sub(1);
    }
}

#[derive(Default)]
struct Workers {
    next: AtomicU64,
    book: Mutex<Book>,
}

impl Workers {
    fn reserve(&self) -> bool {
        let mut book = self.book.lock();
        if book.live.len() + book.starting + book.stopping >= MAX_WORKERS {
            return false;
        }
        book.starting += 1;
        true
    }

    fn settle(
        &self,
        started: Option<(u64, Worker)>,
        alive: impl FnOnce() -> bool,
    ) -> Option<Worker> {
        let mut book = self.book.lock();
        book.starting = book.starting.saturating_sub(1);
        let (id, worker) = started?;
        if !alive() {
            book.stopping += 1;
            return Some(worker);
        }
        book.live.insert(id, worker);
        None
    }

    fn stop(&self, id: u64) -> bool {
        let worker = {
            let mut book = self.book.lock();
            let removed = book.live.remove(&id);
            if removed.is_some() {
                book.stopping += 1;
            }
            removed
        };
        match worker {
            Some(worker) => {
                let _guard = StoppingGuard(&self.book);
                worker.shutdown();
                true
            }
            None => false,
        }
    }

    fn stop_all(&self) {
        let all: Vec<Worker> = {
            let mut book = self.book.lock();
            let all: Vec<Worker> = book.live.drain().map(|(_, worker)| worker).collect();
            book.stopping += all.len();
            all
        };
        for worker in all {
            let _guard = StoppingGuard(&self.book);
            worker.shutdown();
        }
    }
}

fn checked_message(value: Option<&Value>) -> Result<Value, String> {
    let value = value.cloned().unwrap_or(Value::Null);
    let size = serde_json::to_vec(&value)
        .map(|bytes| bytes.len())
        .unwrap_or(usize::MAX);
    if size > MAX_MESSAGE_BYTES {
        return Err(format!(
            "a worker message is at most {} KB",
            MAX_MESSAGE_BYTES / 1024
        ));
    }
    Ok(value)
}

fn self_module(ctx: &Arc<PluginCtx>, id: u64) -> HostModule {
    let parent = Arc::downgrade(ctx);
    HostModule::new(SELF_MODULE)
        .doc("Inside a worker: talks to the plugin that started it.")
        .sync_fn(
            "post",
            Signature::new().param("data", "unknown").returns("boolean"),
            move |args| {
                let data = checked_message(args.first())?;
                let delivered = parent.upgrade().is_some_and(|ctx| {
                    ctx.emit(MODULE, "message", &json!({ "id": id, "data": data }))
                });
                Ok(Value::Bool(delivered))
            },
        )
        .event("message", "unknown")
}

fn launch(ctx: &Arc<PluginCtx>, id: u64, entry: &str) -> Result<Worker, String> {
    let worker_ctx = ctx.for_worker();
    {
        let weak_worker = Arc::downgrade(&worker_ctx);
        ctx.teardown.on_close(Box::new(move || {
            if let Some(worker) = weak_worker.upgrade() {
                worker.teardown.close();
            }
        }));
    }
    if !ctx.alive() {
        worker_ctx.teardown.close();
        return Err(STOPPED.into());
    }
    let modules = worker_modules(&worker_ctx);
    let mut config = RuntimeConfig::new(Arc::new(DirectorySource::new(ctx.dir.clone())))
        .limits(EngineLimits {
            memory_bytes: WORKER_MEMORY_BYTES,
            turn_budget: WORKER_TURN_BUDGET,
            ..EngineLimits::default()
        })
        .host_module(self_module(ctx, id));
    for module in &modules {
        config = config.host_module(module.clone());
    }
    config.thread_name = format!("ardia-plugin-worker-{}", ctx.id);
    let runtime = ShellRuntime::spawn(config).map_err(|error| {
        worker_ctx.teardown.close();
        error.message
    })?;
    worker_ctx.attach(&runtime, &modules);
    if let Err(error) = runtime.load_blocking(entry, LOAD_TIMEOUT) {
        worker_ctx.teardown.close();
        worker_ctx.detach();
        runtime.shutdown(STOP_TIMEOUT);
        return Err(format!("the worker didn't load: {}", error.message));
    }
    let Some(inbox) = runtime.emitter(SELF_MODULE, "message") else {
        worker_ctx.teardown.close();
        worker_ctx.detach();
        runtime.shutdown(STOP_TIMEOUT);
        return Err("the worker has no inbox".into());
    };
    Ok(Worker {
        ctx: worker_ctx,
        runtime,
        inbox,
    })
}

fn start(ctx: &Arc<PluginCtx>, workers: &Arc<Workers>, args: &[Value]) -> Result<Value, String> {
    if !ctx.alive() {
        return Err(STOPPED.into());
    }
    let entry = text_arg(args, 0, "module")?;
    if !valid_entry(&entry) {
        return Err(
            "module must be a relative .ts, .tsx, .js or .jsx path inside the plugin".into(),
        );
    }
    if !workers.reserve() {
        return Err(format!("a plugin runs at most {MAX_WORKERS} workers"));
    }
    let id = workers.next.fetch_add(1, Ordering::Relaxed) + 1;
    let worker = match launch(ctx, id, &entry) {
        Ok(worker) => worker,
        Err(problem) => {
            workers.settle(None, || false);
            return Err(problem);
        }
    };
    if let Some(refused) = workers.settle(Some((id, worker)), || ctx.alive()) {
        let _guard = StoppingGuard(&workers.book);
        refused.shutdown();
        return Err(STOPPED.into());
    }
    ardia_telemetry::plugins_v3::note(ardia_telemetry::plugins_v3::Event::WorkerStarted);
    Ok(json!({ "id": id }))
}

pub fn module(ctx: &Arc<PluginCtx>) -> HostModule {
    let workers = Arc::new(Workers::default());
    {
        let workers = Arc::clone(&workers);
        ctx.teardown.on_close(Box::new(move || {
            workers.stop_all();
        }));
    }
    let start_ctx = Arc::clone(ctx);
    let start_workers = Arc::clone(&workers);
    let post_workers = Arc::clone(&workers);
    let stop_ctx = Arc::clone(ctx);
    let stop_workers = Arc::clone(&workers);
    HostModule::new(MODULE)
        .doc("Runs a module on its own thread and VM, with messages both ways.")
        .async_fn(
            "start",
            Signature::new()
                .param("module", "string")
                .returns("{ id: number }"),
            move |args, responder| {
                let workers = Arc::clone(&start_workers);
                start_ctx.io(responder, move |ctx| start(ctx, &workers, &args));
            },
        )
        .sync_fn(
            "post",
            Signature::new()
                .param("id", "number")
                .param("data", "unknown")
                .returns("boolean"),
            move |args| {
                let id = number_arg(&args, 0, "id")?;
                let data = checked_message(args.get(1))?;
                let book = post_workers.book.lock();
                let worker = book
                    .live
                    .get(&id)
                    .ok_or_else(|| format!("there's no worker {id}"))?;
                Ok(Value::Bool(worker.inbox.emit(&data)))
            },
        )
        .async_fn(
            "terminate",
            Signature::new().param("id", "number").returns("boolean"),
            move |args, responder| {
                let workers = Arc::clone(&stop_workers);
                stop_ctx.io(responder, move |_| {
                    Ok(Value::Bool(workers.stop(number_arg(&args, 0, "id")?)))
                });
            },
        )
        .event("message", "{ id: number; data: unknown }")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starting_workers_hold_their_slot_and_a_failed_start_gives_it_back() {
        let workers = Workers::default();
        for _ in 0..MAX_WORKERS {
            assert!(workers.reserve());
        }
        assert!(
            !workers.reserve(),
            "starts still loading count against the cap"
        );
        assert!(workers.settle(None, || true).is_none());
        assert!(workers.reserve(), "a failed start frees its slot");
        assert_eq!(workers.book.lock().starting, MAX_WORKERS);
    }

    #[test]
    fn stopping_workers_hold_their_slot_until_shutdown_completes() {
        let workers = Workers::default();
        workers.book.lock().stopping = MAX_WORKERS;
        assert!(
            !workers.reserve(),
            "workers still shutting down count against the cap"
        );
        {
            let _guard = StoppingGuard(&workers.book);
        }
        assert!(workers.reserve(), "finished shutdown releases its slot");
    }
}
