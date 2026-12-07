use gpui::{AnyElement, Hsla, IntoElement, ParentElement, Styled, div, hsla, prelude::*};

use crate::look::Palette;
use crate::scale::px;
use crate::settings::mini_window::Look;

const TAB_HEIGHT: f32 = 14.0;
const TAB_WIDTH: f32 = 34.0;
const LINE: f32 = 2.0;
const TINT_ALPHA: f32 = 0.35;
const SHINE_ALPHA: f32 = 0.45;
const CONTAINER_HUE: f32 = 0.08;

fn tab(base: Hsla, mode: &str) -> AnyElement {
    let colour = hsla(CONTAINER_HUE, 0.85, 0.55, 1.0);
    let body = div()
        .relative()
        .w(px(TAB_WIDTH))
        .h(px(TAB_HEIGHT))
        .rounded(px(4.))
        .overflow_hidden()
        .bg(base);
    match mode {
        "plain" => body.into_any_element(),
        "lines" => body
            .child(
                div()
                    .absolute()
                    .left_0()
                    .right_0()
                    .bottom_0()
                    .h(px(LINE))
                    .bg(colour),
            )
            .into_any_element(),
        "glossy" => body
            .bg(colour.opacity(0.8))
            .child(
                div()
                    .absolute()
                    .left_0()
                    .right_0()
                    .top_0()
                    .h(px(TAB_HEIGHT / 2.))
                    .bg(hsla(0., 0., 1., SHINE_ALPHA)),
            )
            .into_any_element(),
        _ => body.bg(colour.opacity(TINT_ALPHA)).into_any_element(),
    }
}

pub fn preview(p: &Palette, mode: &str) -> AnyElement {
    let look = Look::settings(p);
    let plain = look.bar;
    div()
        .size_full()
        .flex()
        .items_center()
        .justify_center()
        .gap(px(4.))
        .child(tab(plain, "plain"))
        .child(tab(plain, mode))
        .child(tab(plain, "plain"))
        .into_any_element()
}
