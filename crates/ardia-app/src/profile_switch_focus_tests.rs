use std::sync::Arc;
use std::time::Duration;

use ardia_engine::mock::MockCall;
use ardia_engine::{EngineBackend, MockBrowserEngine, TabCommand};
use ardia_state::downloads::{Download, DownloadState};
use ardia_state::{Action, DownloadId, NewTab, ProfileId, TabId, WindowId};
use ardia_ui::{BrowserWindowView, OpenWindowTarget, UiHost};
use gpui::{AppContext as _, TestAppContext, WindowHandle};

use crate::AppCoordinator;

const FRAME: Duration = Duration::from_micros(16_667);

struct Opened {
    app: Arc<AppCoordinator>,
    engine: Arc<MockBrowserEngine>,
    window: WindowId,
    handle: WindowHandle<BrowserWindowView>,
}

fn open(cx: &mut TestAppContext) -> Opened {
    cx.update(ardia_ui::bind_global_keybindings);
    let store = Arc::new(ardia_state::BrowserStore::in_memory(
        ardia_state::BrowserState::from_session(
            ardia_state::persistence::session::SessionData::fresh(Default::default()),
            1_795_000_000_000,
        ),
        ardia_state::ids::IdGen::with_launch("profile-switch-focus"),
    ));
    let engine = Arc::new(MockBrowserEngine::started().reporting(EngineBackend::Mac));
    let shared: Arc<dyn ardia_engine::BrowserEngine> = engine.clone();
    let app = AppCoordinator::new(
        store,
        shared,
        crate::CoordinatorConfig {
            background: true,
            scratch: true,
            ..crate::CoordinatorConfig::default()
        },
    );
    app.start();
    app.pump();
    let window = app.focused_window().expect("a window");
    let host: Arc<dyn UiHost> = app.clone();
    let handle = cx
        .update(|cx| {
            ardia_ui::open_browser_window(
                host,
                OpenWindowTarget {
                    window_id: window.clone(),
                    ..OpenWindowTarget::default()
                },
                cx,
            )
        })
        .expect("the window opens")
        .downcast::<BrowserWindowView>()
        .expect("a browser window");
    let opened = Opened {
        app,
        engine,
        window,
        handle,
    };
    opened.settle(cx);
    opened
}

impl Opened {
    fn settle(&self, cx: &mut TestAppContext) {
        for _ in 0..3 {
            self.app.pump();
            cx.run_until_parked();
        }
        for _ in 0..12 {
            cx.executor().advance_clock(FRAME);
            cx.update_window(self.handle.into(), |_, window, cx| {
                window.simulate_next_frame(cx);
            })
            .expect("the window is open");
            self.app.pump();
            cx.run_until_parked();
        }
    }

    fn act(&self, cx: &mut TestAppContext, action: Action) {
        self.app
            .dispatch_action(action)
            .expect("the action applies");
        self.settle(cx);
    }

    fn switch_to(&self, cx: &mut TestAppContext, profile: &ProfileId) {
        self.act(
            cx,
            Action::SwitchProfile {
                window: self.window.clone(),
                profile: profile.clone(),
            },
        );
    }

    fn new_tab(&self, cx: &mut TestAppContext, url: &str) -> TabId {
        let tab = self
            .app
            .dispatch_action(Action::NewTab {
                window: self.window.clone(),
                tab: NewTab {
                    url: Some(url.to_owned()),
                    ..NewTab::default()
                },
            })
            .expect("a tab opens")
            .tab
            .expect("a tab");
        self.settle(cx);
        tab
    }

    fn press_close_button(&self, cx: &mut TestAppContext) {
        gpui::VisualTestContext::from_window(self.handle.into(), cx).simulate_close();
        self.settle(cx);
    }

    fn engine_focuses(&self, tab: &TabId) -> usize {
        let Some(engine_tab) = self.app.engine_tab(tab) else {
            return 0;
        };
        self.engine
            .calls()
            .into_iter()
            .filter(
                |call| matches!(call, MockCall::Tab(id, TabCommand::Focus) if *id == engine_tab),
            )
            .count()
    }

    fn switch_refocus_pending(&self) -> bool {
        self.app
            .bridge
            .lock()
            .profile_switch_refocus
            .contains_key(&self.window)
    }

    fn asks_before_closing(&self, cx: &mut TestAppContext) -> bool {
        self.handle
            .read_with(cx, |view, _| view.asks_before_closing())
            .expect("the window is open")
    }

    fn window_listed(&self) -> bool {
        self.app
            .store()
            .snapshot()
            .window(self.window.as_str())
            .is_some()
    }
}

fn active_download() -> Action {
    Action::UpsertDownload {
        download: Box::new(Download {
            id: DownloadId::new("profile-switch-download"),
            url: "https://files.example/big.zip".into(),
            filename: "big.zip".into(),
            path: "/tmp/big.zip".into(),
            state: DownloadState::Downloading,
            paused: false,
            dangerous: None,
            received: 10.0,
            total: 100.0,
            speed: 1.0,
            mime_type: "application/zip".into(),
            profile: None,
            off_the_record: None,
            staging: None,
            start_time: None,
            file: None,
            extra: Default::default(),
        }),
    }
}

#[gpui::test]
fn reconciles_switch_refocus_leaves_the_keys_with_an_open_close_prompt(cx: &mut TestAppContext) {
    let _counting = crate::telemetry::test_client::start_isolated(true);
    let opened = open(cx);
    let home = opened
        .app
        .store()
        .snapshot()
        .window(opened.window.as_str())
        .expect("window")
        .profile_id
        .clone();
    opened.new_tab(cx, "https://home.example/");
    let work = opened
        .app
        .dispatch_action(Action::CreateProfile {
            name: "Work".into(),
            color: None,
            icon: None,
        })
        .expect("a profile")
        .profile
        .expect("the new profile");
    opened.settle(cx);
    opened.switch_to(cx, &work);
    let work_tab = opened.new_tab(cx, "https://work.example/");
    opened.switch_to(cx, &home);

    let before = opened.engine_focuses(&work_tab);
    opened.switch_to(cx, &work);
    assert!(
        !opened.switch_refocus_pending(),
        "reconcile spends the switch's refocus once the page shows"
    );
    assert!(
        opened.engine_focuses(&work_tab) > before,
        "with nothing open over the page, a profile switch gives the engine page the keys"
    );
    opened.switch_to(cx, &home);

    opened.act(cx, active_download());
    opened.act(
        cx,
        Action::SetPopover {
            window: opened.window.clone(),
            popover: None,
        },
    );
    opened.press_close_button(cx);
    assert!(
        opened.asks_before_closing(cx),
        "closing during a download opens the close prompt"
    );
    assert!(
        opened.window_listed(),
        "closing during a download asks first instead of closing"
    );

    let before = opened.engine_focuses(&work_tab);
    let _ = ardia_telemetry::counts::take(ardia_telemetry::consent_now().as_ref());
    opened.switch_to(cx, &work);
    let counted = ardia_telemetry::counts::take(ardia_telemetry::consent_now().as_ref());
    assert_eq!(
        opened
            .app
            .store()
            .snapshot()
            .window(opened.window.as_str())
            .and_then(|window| window.active_tab().cloned()),
        Some(work_tab.clone())
    );
    assert!(
        !opened.switch_refocus_pending(),
        "reconcile still asks to refocus the switched profile's page"
    );
    assert!(
        UiHost::take_pages_to_refocus(opened.app.as_ref(), &opened.window).is_empty(),
        "the window took reconcile's refocus request"
    );
    assert_eq!(
        opened.engine_focuses(&work_tab),
        before,
        "reconcile's refocus never takes the keys from an open close prompt: {counted:?}"
    );
    assert!(
        opened.asks_before_closing(cx),
        "the close prompt is still waiting"
    );
    assert!(opened.window_listed());
}
