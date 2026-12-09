use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use ardia_state::{Action, ProfileId, TabId, Topics};
use gpui::{
    AppContext as _, Focusable as _, Modifiers, MouseButton, TestAppContext, VisualTestContext,
    point, px,
};

use super::support::{Browser, CLICK_REACH};
use crate::host::UiHost as _;
use crate::msg::{Msg, RenameTarget};
use crate::window::browser_window::{PAGE_FOCUS_RESTORE_WINDOW, PAGE_FOCUS_RETRY};

const FRAME: Duration = Duration::from_micros(16_667);
static NEXT_PAGE_VIEW: AtomicUsize = AtomicUsize::new(0x2000);

fn attach_page(browser: &Browser, cx: &mut TestAppContext, tab: &TabId) {
    let raw = NEXT_PAGE_VIEW.fetch_add(0x10, Ordering::Relaxed);
    browser.host.set_native_views(
        tab.clone(),
        Some(ardia_engine::NativeViewHandle(raw as *mut std::ffi::c_void)),
        None,
    );
    browser.redraw(cx);
    browser.settle_rows(cx);
}

fn dot_selector(profile: &ProfileId) -> &'static str {
    Box::leak(format!("profile-dot:{}", profile.as_str()).into_boxed_str())
}

fn frames(browser: &Browser, cx: &mut TestAppContext, count: usize) {
    for _ in 0..count {
        std::thread::sleep(FRAME);
        cx.executor().advance_clock(FRAME);
        cx.update_window(browser.handle.into(), |_, window, cx| {
            window.simulate_next_frame(cx);
        })
        .expect("the window is open");
        cx.run_until_parked();
    }
}

fn page_holds_focus(browser: &Browser, cx: &mut TestAppContext, tab: &TabId) -> bool {
    browser
        .handle
        .update(cx, |view, window, cx| {
            view.natives
                .focus_handle(tab, cx)
                .is_some_and(|handle| handle.is_focused(window))
        })
        .expect("the window is open")
}

fn focused_page(cx: &mut TestAppContext) -> (Browser, TabId) {
    let browser = Browser::open(cx);
    let tab = browser.new_tab(cx, "https://focus.test/page");
    browser.host.set_native_views(
        tab.clone(),
        Some(ardia_engine::NativeViewHandle(
            std::ptr::NonNull::<u8>::dangling().as_ptr().cast(),
        )),
        None,
    );
    browser.redraw(cx);
    browser.settle_rows(cx);
    std::thread::sleep(PAGE_FOCUS_RESTORE_WINDOW + Duration::from_millis(50));
    let retry = (PAGE_FOCUS_RETRY.as_micros() / FRAME.as_micros()) as usize + 3;
    frames(&browser, cx, retry);
    assert!(
        page_holds_focus(&browser, cx, &tab),
        "the active page has keyboard focus before the sidebar is touched"
    );
    (browser, tab)
}

fn press(
    browser: &Browser,
    cx: &mut TestAppContext,
    selector: &'static str,
    below: f32,
    button: MouseButton,
) {
    cx.executor().advance_clock(CLICK_REACH);
    browser.redraw(cx);
    let bounds = browser
        .bounds(cx, selector)
        .unwrap_or_else(|| panic!("{selector} is on screen"));
    let at = point(bounds.center().x, bounds.origin.y + px(below));
    let mut visual = VisualTestContext::from_window(browser.handle.into(), cx);
    visual.simulate_mouse_down(at, button, Modifiers::none());
    visual.simulate_mouse_up(at, button, Modifiers::none());
    visual.run_until_parked();
}

fn row_selector(tab: &TabId) -> &'static str {
    Box::leak(format!("tab-row:{}", tab.as_str()).into_boxed_str())
}

#[gpui::test]
fn a_press_on_empty_sidebar_space_leaves_keyboard_focus_on_the_page(cx: &mut TestAppContext) {
    let (browser, tab) = focused_page(cx);
    press(&browser, cx, "sidebar-empty", 12.0, MouseButton::Middle);
    frames(&browser, cx, 4);
    assert!(
        page_holds_focus(&browser, cx, &tab),
        "a press on empty sidebar space keeps page keys and full screen requests working"
    );
    press(&browser, cx, "sidebar-empty", 12.0, MouseButton::Right);
    browser.keys(cx, "escape");
    frames(&browser, cx, 4);
    assert!(
        page_holds_focus(&browser, cx, &tab),
        "a right press there leaves it on the page too"
    );
}

#[gpui::test]
fn a_press_on_the_selected_row_leaves_keyboard_focus_on_the_page(cx: &mut TestAppContext) {
    let (browser, tab) = focused_page(cx);
    press(&browser, cx, row_selector(&tab), 10.0, MouseButton::Left);
    frames(&browser, cx, 4);
    assert!(page_holds_focus(&browser, cx, &tab));
}

#[gpui::test]
fn the_selected_row_or_escape_gives_focus_back_to_the_page(cx: &mut TestAppContext) {
    let (browser, tab) = focused_page(cx);
    browser
        .handle
        .update(cx, |view, window, cx| window.focus(&view.focus, cx))
        .expect("the window is open");
    press(&browser, cx, row_selector(&tab), 10.0, MouseButton::Left);
    frames(&browser, cx, 4);
    assert!(
        page_holds_focus(&browser, cx, &tab),
        "picking the tab that is already selected gives its page the keys again"
    );
    browser
        .handle
        .update(cx, |view, window, cx| window.focus(&view.focus, cx))
        .expect("the window is open");
    browser.keys(cx, "escape");
    frames(&browser, cx, 4);
    assert!(
        page_holds_focus(&browser, cx, &tab),
        "escape with nothing to dismiss gives the page the keys again"
    );
}

#[gpui::test]
fn a_double_click_rename_takes_the_typing(cx: &mut TestAppContext) {
    let browser = Browser::open(cx);
    let tab = browser.new_tab(cx, "https://rename.test/page");
    browser.redraw(cx);
    browser.settle_rows(cx);
    cx.executor().advance_clock(CLICK_REACH);
    let row = browser
        .bounds(cx, row_selector(&tab))
        .expect("the row is on screen");
    let mut visual = VisualTestContext::from_window(browser.handle.into(), cx);
    for click_count in 1..=2 {
        visual.simulate_event(gpui::MouseDownEvent {
            button: MouseButton::Left,
            position: row.center(),
            modifiers: Modifiers::none(),
            click_count,
            first_mouse: false,
        });
        visual.simulate_event(gpui::MouseUpEvent {
            button: MouseButton::Left,
            position: row.center(),
            modifiers: Modifiers::none(),
            click_count,
        });
        visual.run_until_parked();
    }
    browser.typed(cx, "Reading");
    browser.keys(cx, "enter");
    let title = browser
        .state()
        .tab(tab.as_str())
        .and_then(|t| t.custom_title.clone());
    assert_eq!(
        title.as_deref(),
        Some("Reading"),
        "the rename field keeps the keys after the press that opened it"
    );
}

#[gpui::test]
fn a_press_away_from_a_rename_commits_it(cx: &mut TestAppContext) {
    let browser = Browser::open(cx);
    let tab = browser.new_tab(cx, "https://rename.test/away");
    browser.redraw(cx);
    browser.settle_rows(cx);
    cx.executor().advance_clock(CLICK_REACH);
    let row = browser
        .bounds(cx, row_selector(&tab))
        .expect("the row is on screen");
    let mut visual = VisualTestContext::from_window(browser.handle.into(), cx);
    for click_count in 1..=2 {
        visual.simulate_event(gpui::MouseDownEvent {
            button: MouseButton::Left,
            position: row.center(),
            modifiers: Modifiers::none(),
            click_count,
            first_mouse: false,
        });
        visual.simulate_event(gpui::MouseUpEvent {
            button: MouseButton::Left,
            position: row.center(),
            modifiers: Modifiers::none(),
            click_count,
        });
        visual.run_until_parked();
    }
    browser.typed(cx, "Away");
    frames(&browser, cx, 2);
    press(&browser, cx, "sidebar-empty", 12.0, MouseButton::Middle);
    frames(&browser, cx, 2);
    let title = browser
        .state()
        .tab(tab.as_str())
        .and_then(|t| t.custom_title.clone());
    assert_eq!(
        title.as_deref(),
        Some("Away"),
        "a press outside the rename field commits it, as the old OutsidePressArea did"
    );
    assert!(browser.bounds(cx, "rename-input").is_none());
}

#[gpui::test]
fn clicking_a_profile_dot_keeps_keyboard_focus_on_the_shown_page(cx: &mut TestAppContext) {
    let browser = Browser::open(cx);
    let home = browser
        .state()
        .window(browser.window.as_str())
        .expect("window")
        .profile_id
        .clone();
    let home_tab = browser.new_tab(cx, "https://home.example/");
    attach_page(&browser, cx, &home_tab);
    browser.act(
        cx,
        Action::CreateProfile {
            name: "Work".into(),
            color: Some(ardia_theme::ProfileColor::Green),
            icon: None,
        },
    );
    let work = browser
        .state()
        .profile_order
        .iter()
        .find(|p| **p != home)
        .cloned()
        .expect("work profile");
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: work.clone(),
        },
    );
    let work_tab = browser.new_tab(cx, "https://work.example/");
    attach_page(&browser, cx, &work_tab);
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: home.clone(),
        },
    );
    browser.redraw(cx);
    browser.settle_rows(cx);
    let retry = (PAGE_FOCUS_RETRY.as_micros() / FRAME.as_micros()) as usize + 4;
    frames(&browser, cx, retry);
    assert!(
        page_holds_focus(&browser, cx, &home_tab),
        "the first profile's page has keyboard focus before switching"
    );

    let asks_before = browser.host.page_focus_asks().len();
    press(&browser, cx, dot_selector(&work), 6.0, MouseButton::Left);
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), work_tab);
    assert!(
        page_holds_focus(&browser, cx, &work_tab),
        "switching profiles via the sidebar footer leaves keyboard focus on the new profile's page"
    );
    let asks = browser.host.page_focus_asks().split_off(asks_before);
    assert!(
        asks.contains(&work_tab),
        "switching profiles asks the engine to focus the new profile's page: {asks:?}"
    );

    drop_keys(&browser, cx);
    assert!(!page_holds_focus(&browser, cx, &work_tab));
    let asks_before_same = browser.host.page_focus_asks().len();
    press(&browser, cx, dot_selector(&work), 6.0, MouseButton::Left);
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), work_tab);
    assert!(
        page_holds_focus(&browser, cx, &work_tab),
        "clicking the already-active profile dot returns keyboard focus to its page"
    );
    let asks = browser.host.page_focus_asks().split_off(asks_before_same);
    assert!(
        asks.contains(&work_tab),
        "clicking the already-active profile dot asks the engine to focus its page: {asks:?}"
    );

    drop_keys(&browser, cx);
    press(&browser, cx, dot_selector(&home), 6.0, MouseButton::Left);
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), home_tab);
    assert!(
        page_holds_focus(&browser, cx, &home_tab),
        "switching profiles via the footer moves keyboard focus to the new page when nothing holds it"
    );

    open_tab_rename(&browser, cx, &home_tab);
    browser.typed(cx, "Home Renamed");
    frames(&browser, cx, 2);
    let asks_before_rename_switch = browser.host.page_focus_asks().len();
    press(&browser, cx, dot_selector(&work), 6.0, MouseButton::Left);
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), work_tab);
    assert_eq!(
        browser
            .state()
            .tab(home_tab.as_str())
            .and_then(|t| t.custom_title.as_deref()),
        Some("Home Renamed"),
        "switching profiles commits an in-progress tab rename"
    );
    assert!(
        page_holds_focus(&browser, cx, &work_tab),
        "switching profiles from an open tab rename hands keyboard focus to the new profile's page"
    );
    let asks = browser
        .host
        .page_focus_asks()
        .split_off(asks_before_rename_switch);
    assert!(
        asks.contains(&work_tab),
        "switching profiles from an open rename asks the engine to focus the new profile's page: {asks:?}"
    );
}

fn open_tab_rename(browser: &Browser, cx: &mut TestAppContext, tab: &TabId) {
    browser.redraw(cx);
    browser.settle_rows(cx);
    cx.executor().advance_clock(CLICK_REACH);
    let row = browser
        .bounds(cx, row_selector(tab))
        .expect("the tab's row is on screen");
    let mut visual = VisualTestContext::from_window(browser.handle.into(), cx);
    for click_count in 1..=2 {
        visual.simulate_event(gpui::MouseDownEvent {
            button: MouseButton::Left,
            position: row.center(),
            modifiers: Modifiers::none(),
            click_count,
            first_mouse: false,
        });
        visual.simulate_event(gpui::MouseUpEvent {
            button: MouseButton::Left,
            position: row.center(),
            modifiers: Modifiers::none(),
            click_count,
        });
        visual.run_until_parked();
    }
    assert!(
        browser.bounds(cx, "rename-input").is_some(),
        "double-clicking a tab row opens its rename field"
    );
}

fn run_command(browser: &Browser, cx: &mut TestAppContext, command: String) {
    browser
        .handle
        .update(cx, |view, window, cx| {
            view.handle(
                crate::msg::Msg::Command(gpui::SharedString::from(command)),
                window,
                cx,
            )
        })
        .expect("the window is open");
    cx.run_until_parked();
}

fn drop_keys(browser: &Browser, cx: &mut TestAppContext) {
    browser
        .handle
        .update(cx, |_, window, cx| window.blur(cx))
        .expect("the window is open");
    cx.run_until_parked();
}

#[gpui::test]
fn every_profile_switch_path_gives_keys_to_the_shown_profiles_page(cx: &mut TestAppContext) {
    let browser = Browser::open(cx);
    let home = browser
        .state()
        .window(browser.window.as_str())
        .expect("window")
        .profile_id
        .clone();
    let home_tab = browser.new_tab(cx, "https://home.example/");
    attach_page(&browser, cx, &home_tab);
    let create = |browser: &Browser, cx: &mut TestAppContext, name: &str| {
        let known = browser.state().profile_order.clone();
        browser.act(
            cx,
            Action::CreateProfile {
                name: name.into(),
                color: None,
                icon: None,
            },
        );
        browser
            .state()
            .profile_order
            .iter()
            .find(|p| !known.contains(p))
            .cloned()
            .expect("a new profile")
    };
    let work = create(&browser, cx, "Work");
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: work.clone(),
        },
    );
    let work_tab = browser.new_tab(cx, "https://work.example/");
    attach_page(&browser, cx, &work_tab);
    let empty = create(&browser, cx, "Empty");
    let retry = (PAGE_FOCUS_RETRY.as_micros() / FRAME.as_micros()) as usize + 4;

    drop_keys(&browser, cx);
    run_command(&browser, cx, format!("switchProfile:{}", home.as_str()));
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), home_tab);
    assert!(
        page_holds_focus(&browser, cx, &home_tab),
        "a profile shortcut or command hands keyboard focus to the new profile's page"
    );

    drop_keys(&browser, cx);
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: work.clone(),
        },
    );
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), work_tab);
    assert!(
        page_holds_focus(&browser, cx, &work_tab),
        "a profile switch from the app menu or a script hands keyboard focus to the new profile's page"
    );

    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: empty,
        },
    );
    frames(&browser, cx, retry);
    assert!(
        !page_holds_focus(&browser, cx, &work_tab) && !page_holds_focus(&browser, cx, &home_tab),
        "switching to a profile without pages takes keys away from the hidden profile's page"
    );
    let new_tab_has_keys = browser
        .handle
        .update(cx, |view, window, cx| {
            view.panel.input.focus_handle(cx).is_focused(window) || view.focus.is_focused(window)
        })
        .expect("the window is open");
    assert!(
        new_tab_has_keys,
        "the new profile's blank tab or its window takes the keys"
    );

    run_command(&browser, cx, format!("switchProfile:{}", work.as_str()));
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), work_tab);
    assert!(
        page_holds_focus(&browser, cx, &work_tab),
        "switching back from a profile without pages hands keyboard focus to the shown page"
    );

    drop_keys(&browser, cx);
    run_command(&browser, cx, format!("switchProfile:{}", work.as_str()));
    frames(&browser, cx, retry);
    assert!(
        page_holds_focus(&browser, cx, &work_tab),
        "the shortcut for the profile already shown returns keyboard focus to its page"
    );

    open_tab_rename(&browser, cx, &work_tab);
    browser.typed(cx, "Work Renamed");
    let renaming = browser
        .handle
        .update(cx, |view, window, cx| {
            view.rename_input.focus_handle(cx).is_focused(window)
        })
        .expect("the window is open");
    assert!(
        renaming,
        "the rename field holds the keys before the shortcut"
    );
    run_command(&browser, cx, format!("switchProfile:{}", home.as_str()));
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), home_tab);
    assert_eq!(
        browser
            .state()
            .tab(work_tab.as_str())
            .and_then(|t| t.custom_title.as_deref()),
        Some("Work Renamed"),
        "a profile shortcut commits the rename it interrupts"
    );
    assert!(
        page_holds_focus(&browser, cx, &home_tab),
        "a profile shortcut from an open rename hands keyboard focus to the new profile's page"
    );
}

#[gpui::test]
fn a_profile_switch_leaves_keys_with_search_tabs_or_a_close_prompt(cx: &mut TestAppContext) {
    let browser = Browser::open(cx);
    let home = browser
        .state()
        .window(browser.window.as_str())
        .expect("window")
        .profile_id
        .clone();
    let home_tab = browser.new_tab(cx, "https://home.example/");
    attach_page(&browser, cx, &home_tab);
    browser.act(
        cx,
        Action::CreateProfile {
            name: "Work".into(),
            color: None,
            icon: None,
        },
    );
    let work = browser
        .state()
        .profile_order
        .iter()
        .find(|p| **p != home)
        .cloned()
        .expect("work profile");
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: work.clone(),
        },
    );
    let work_tab = browser.new_tab(cx, "https://work.example/");
    attach_page(&browser, cx, &work_tab);
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: home.clone(),
        },
    );
    let retry = (PAGE_FOCUS_RETRY.as_micros() / FRAME.as_micros()) as usize + 4;
    frames(&browser, cx, retry);

    run_command(
        &browser,
        cx,
        crate::sidebar::strip_modes::STRIP_LIST_COMMAND.to_owned(),
    );
    browser.redraw(cx);
    assert!(crate::sidebar::search_tabs::is_open(
        browser.window.as_str()
    ));
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: work,
        },
    );
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), work_tab);
    assert!(
        crate::sidebar::search_tabs::is_open(browser.window.as_str()),
        "Search Tabs stays open across a profile switch"
    );
    assert!(
        !page_holds_focus(&browser, cx, &work_tab),
        "a profile switch leaves the keys with an open Search Tabs field"
    );
    let search_has_keys = browser
        .handle
        .update(cx, |_, window, cx| {
            crate::sidebar::search_tabs::input_holds_focus(browser.window.as_str(), window, cx)
        })
        .expect("the window is open");
    assert!(
        search_has_keys,
        "the Search Tabs field still holds the keys after the switch"
    );

    crate::sidebar::search_tabs::close(browser.window.as_str());
    browser
        .handle
        .update(cx, |view, window, cx| view.refocus_page(window, cx))
        .expect("the window is open");
    frames(&browser, cx, retry);
    assert!(page_holds_focus(&browser, cx, &work_tab));
    browser
        .handle
        .update(cx, |view, _, cx| {
            view.confirm_close = true;
            cx.notify();
        })
        .expect("the window is open");
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: home,
        },
    );
    frames(&browser, cx, retry);
    assert_eq!(browser.active(), home_tab);
    assert!(
        !page_holds_focus(&browser, cx, &home_tab),
        "a profile switch under an open close prompt leaves the keys with the prompt"
    );

    browser.click(cx, "close-downloads-cancel");
    frames(&browser, cx, retry);
    assert!(!browser.view(cx, |view| view.confirm_close));
    assert!(
        page_holds_focus(&browser, cx, &home_tab),
        "dismissing the close prompt hands the keys to the page the switch showed"
    );
}

struct TwoProfiles {
    browser: Browser,
    home: ProfileId,
    work: ProfileId,
    home_tab: TabId,
    work_tab: TabId,
}

fn two_profiles_showing_home(cx: &mut TestAppContext) -> TwoProfiles {
    let browser = Browser::open(cx);
    let home = browser
        .state()
        .window(browser.window.as_str())
        .expect("window")
        .profile_id
        .clone();
    let home_tab = browser.new_tab(cx, "https://home.example/");
    attach_page(&browser, cx, &home_tab);
    browser.act(
        cx,
        Action::CreateProfile {
            name: "Work".into(),
            color: None,
            icon: None,
        },
    );
    let work = browser
        .state()
        .profile_order
        .iter()
        .find(|p| **p != home)
        .cloned()
        .expect("work profile");
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: work.clone(),
        },
    );
    let work_tab = browser.new_tab(cx, "https://work.example/");
    attach_page(&browser, cx, &work_tab);
    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: home.clone(),
        },
    );
    frames(&browser, cx, focus_retry_frames());
    assert!(
        page_holds_focus(&browser, cx, &home_tab),
        "the home profile's page has the keys before the scenario starts"
    );
    TwoProfiles {
        browser,
        home,
        work,
        home_tab,
        work_tab,
    }
}

fn focus_retry_frames() -> usize {
    (PAGE_FOCUS_RETRY.as_micros() / FRAME.as_micros()) as usize + 4
}

fn rename_field_has_keys(browser: &Browser, cx: &mut TestAppContext) -> bool {
    browser
        .handle
        .update(cx, |view, window, cx| {
            view.rename_input.focus_handle(cx).is_focused(window)
        })
        .expect("the window is open")
}

fn custom_title(browser: &Browser, tab: &TabId) -> Option<String> {
    browser
        .state()
        .tab(tab.as_str())
        .and_then(|t| t.custom_title.clone())
}

#[gpui::test]
fn a_rename_restarted_mid_switch_keeps_its_field_and_the_keys(cx: &mut TestAppContext) {
    let TwoProfiles {
        browser,
        home,
        work,
        home_tab,
        ..
    } = two_profiles_showing_home(cx);
    open_tab_rename(&browser, cx, &home_tab);
    browser.typed(cx, "Abandoned");
    let asks_before = browser.host.page_focus_asks().len();

    browser
        .handle
        .update(cx, |view, window, cx| {
            for profile in [&work, &home] {
                browser
                    .host
                    .store()
                    .dispatch(Action::SwitchProfile {
                        window: browser.window.clone(),
                        profile: profile.clone(),
                    })
                    .expect("the profile switches");
                view.on_store(Topics::ALL, window, cx);
            }
            view.handle(
                Msg::Rename(Some(RenameTarget::Tab(home_tab.clone()))),
                window,
                cx,
            );
        })
        .expect("the window is open");
    cx.run_until_parked();
    frames(&browser, cx, focus_retry_frames());

    assert_eq!(browser.active(), home_tab);
    assert_eq!(
        browser.view(cx, |view| view.ui().rename.clone()),
        Some(RenameTarget::Tab(home_tab.clone())),
        "the switch's handoff leaves a rename restarted after the switch open"
    );
    assert!(
        rename_field_has_keys(&browser, cx),
        "the restarted rename keeps the keys through the switch's handoff"
    );
    assert!(!page_holds_focus(&browser, cx, &home_tab));
    assert_eq!(
        custom_title(&browser, &home_tab),
        None,
        "the handoff never commits a rename session it didn't interrupt"
    );
    let asks = browser.host.page_focus_asks().split_off(asks_before);
    assert!(
        !asks.contains(&home_tab),
        "the page isn't asked to take the keys from the restarted rename: {asks:?}"
    );

    browser.typed(cx, "Restarted");
    browser.keys(cx, "enter");
    assert_eq!(
        custom_title(&browser, &home_tab).as_deref(),
        Some("Restarted"),
        "the restarted rename still commits what the user typed"
    );
}

#[gpui::test]
fn a_rename_committed_by_a_switch_leaves_the_keys_with_an_open_close_prompt(
    cx: &mut TestAppContext,
) {
    let TwoProfiles {
        browser,
        work,
        home_tab,
        work_tab,
        ..
    } = two_profiles_showing_home(cx);
    open_tab_rename(&browser, cx, &home_tab);
    browser.typed(cx, "Home Draft");
    browser
        .handle
        .update(cx, |view, _, cx| {
            view.confirm_close = true;
            cx.notify();
        })
        .expect("the window is open");
    browser.redraw(cx);
    assert!(rename_field_has_keys(&browser, cx));
    let asks_before = browser.host.page_focus_asks().len();

    browser.act(
        cx,
        Action::SwitchProfile {
            window: browser.window.clone(),
            profile: work,
        },
    );
    frames(&browser, cx, focus_retry_frames());

    assert_eq!(browser.active(), work_tab);
    assert_eq!(
        custom_title(&browser, &home_tab).as_deref(),
        Some("Home Draft"),
        "the switch commits the rename it interrupts"
    );
    assert!(
        browser.view(cx, |view| view.confirm_close),
        "the close prompt stays open across the switch"
    );
    assert!(
        !page_holds_focus(&browser, cx, &work_tab),
        "committing the interrupted rename never hands the keys past the close prompt"
    );
    let asks = browser.host.page_focus_asks().split_off(asks_before);
    assert!(
        !asks.contains(&work_tab),
        "the new profile's page isn't asked to take the keys under the close prompt: {asks:?}"
    );

    browser.click(cx, "close-downloads-cancel");
    frames(&browser, cx, focus_retry_frames());
    assert!(!browser.view(cx, |view| view.confirm_close));
    assert!(
        page_holds_focus(&browser, cx, &work_tab),
        "dismissing the close prompt hands the keys to the page the switch showed"
    );
}
