use std::sync::Arc;

use ardia_shell::{HostModule, Signature};
use serde_json::{Value, json};

use super::{PluginCtx, STOPPED, options_arg, text_arg};

pub const MODULE: &str = "ardia/engine";

fn valid_service(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

pub fn module(ctx: &Arc<PluginCtx>) -> HostModule {
    let call_ctx = Arc::clone(ctx);
    let profiles_ctx = Arc::clone(ctx);
    HostModule::new(MODULE)
        .doc("Calls Ardia's Chromium and WebKit engine services directly.")
        .async_fn(
            "call",
            Signature::new()
                .param("service", "string")
                .opt_param("args", "Record<string, unknown>")
                .opt_param("options", "{ profile?: string }")
                .returns("unknown"),
            move |args, responder| {
                if !call_ctx.alive() {
                    return responder.reject(STOPPED);
                }
                if !call_ctx.effective.engine {
                    return responder.reject(
                        "engine services are turned off for this plugin in Settings › Plugins",
                    );
                }
                let service = match text_arg(&args, 0, "service") {
                    Ok(service) if valid_service(&service) => service,
                    Ok(_) => return responder.reject("service must be an engine service name"),
                    Err(problem) => return responder.reject(problem),
                };
                let payload = match args.get(1) {
                    Some(Value::Null) | None => json!({}),
                    Some(value) => value.clone(),
                };
                let options = options_arg(&args, 2);
                let profile = match options.get("profile").and_then(Value::as_str) {
                    Some(profile) if !profile.is_empty() => profile.to_owned(),
                    _ => match call_ctx.env.extension_profiles().into_iter().next() {
                        Some(profile) => profile,
                        None => return responder.reject("no engine profile is loaded"),
                    },
                };
                call_ctx
                    .audit
                    .record("engine", &format!("{service} ({profile})"));
                call_ctx.env.engine_call(
                    &profile,
                    &service,
                    payload,
                    Box::new(move |outcome| match outcome {
                        Ok(value) => responder.resolve(value),
                        Err(problem) => responder.reject(problem),
                    }),
                );
            },
        )
        .sync_fn(
            "profiles",
            Signature::new().returns("string[]"),
            move |_| {
                if !profiles_ctx.effective.engine {
                    return Err(
                        "engine services are turned off for this plugin in Settings › Plugins"
                            .into(),
                    );
                }
                profiles_ctx.audit.record("engine", "profiles");
                Ok(Value::Array(
                    profiles_ctx
                        .env
                        .extension_profiles()
                        .into_iter()
                        .map(Value::String)
                        .collect(),
                ))
            },
        )
}
