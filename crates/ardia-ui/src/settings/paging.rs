use gpui::{Bounds, Keystroke, Pixels, Window};

use crate::scale::px;

pub const CONTENT_CONTEXT: &str = "SettingsContent";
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

pub fn focus_in_text_field(window: &Window) -> bool {
    in_context(window, crate::primitives::text_input::CONTEXT)
}

pub fn focus_in_content(window: &Window) -> bool {
    in_context(window, CONTENT_CONTEXT)
}

fn in_context(window: &Window, name: &str) -> bool {
    window
        .context_stack()
        .iter()
        .any(|context| context.contains(name))
}
