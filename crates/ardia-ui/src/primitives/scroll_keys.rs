use gpui::{App, Bounds, ElementId, FocusHandle, Keystroke, Pixels, ScrollHandle, Window, point};

use crate::scale::px;

pub const LINE: f32 = 40.0;
pub const PAGE_OVERLAP: f32 = 40.0;
pub const REVEAL_MARGIN: f32 = 24.0;

pub fn paged_offset(
    keystroke: &Keystroke,
    offset: Pixels,
    max: Pixels,
    viewport: Pixels,
) -> Option<Pixels> {
    let held = keystroke.modifiers;
    if held.platform || held.control || held.alt {
        return None;
    }
    let line = px(LINE);
    let page = (viewport - px(PAGE_OVERLAP)).max(line);
    let target = match (keystroke.key.as_str(), held.shift) {
        ("up", false) => offset + line,
        ("down", false) => offset - line,
        ("pageup", false) | ("space", true) => offset + page,
        ("pagedown", false) | ("space", false) => offset - page,
        ("home", false) => Pixels::ZERO,
        ("end", false) => -max,
        _ => return None,
    };
    Some(target.max(-max).min(Pixels::ZERO))
}

pub fn revealed_offset(
    focused: Bounds<Pixels>,
    viewport: Bounds<Pixels>,
    offset: Pixels,
    max: Pixels,
) -> Option<Pixels> {
    let top = viewport.top() + px(REVEAL_MARGIN);
    let bottom = viewport.bottom() - px(REVEAL_MARGIN);
    let shift = if focused.top() < top {
        top - focused.top()
    } else if focused.bottom() > bottom {
        (bottom - focused.bottom()).max(top - focused.top())
    } else {
        return None;
    };
    let target = (offset + shift).max(-max).min(Pixels::ZERO);
    (target != offset).then_some(target)
}

pub fn page(scroll: &ScrollHandle, keystroke: &Keystroke, window: &Window) -> bool {
    if focus_in_text_field(window) {
        return false;
    }
    let offset = scroll.offset();
    let Some(y) = paged_offset(
        keystroke,
        offset.y,
        scroll.max_offset().y,
        scroll.bounds().size.height,
    ) else {
        return false;
    };
    scroll.set_offset(point(offset.x, y));
    true
}

pub fn reveal_focused(scroll: &ScrollHandle, window: &Window) -> bool {
    let Some(focused) = window.focused_bounds() else {
        return false;
    };
    let offset = scroll.offset();
    let Some(y) = revealed_offset(focused, scroll.bounds(), offset.y, scroll.max_offset().y) else {
        return false;
    };
    scroll.set_offset(point(offset.x, y));
    true
}

pub fn follow_focus(
    id: ElementId,
    area: &FocusHandle,
    scroll: &ScrollHandle,
    count: &'static str,
    window: &mut Window,
    cx: &mut App,
) {
    let focused = window.focused(cx);
    let seen = window.use_keyed_state(id, cx, |_, _| None::<FocusHandle>);
    if *seen.read(cx) == focused {
        return;
    }
    seen.update(cx, |seen, _| *seen = focused);
    if !window.last_input_was_keyboard() || !area.contains_focused(window, cx) {
        return;
    }
    let scroll = scroll.clone();
    window.on_next_frame(move |window, cx| {
        window.defer(cx, move |window, _| {
            if reveal_focused(&scroll, window) {
                ardia_telemetry::counts::count(count);
                window.refresh();
            }
        });
    });
}

pub fn focus_in_text_field(window: &Window) -> bool {
    in_context(window, crate::primitives::text_input::CONTEXT)
}

pub fn in_context(window: &Window, name: &str) -> bool {
    window
        .context_stack()
        .iter()
        .any(|context| context.contains(name))
}
