use gpui::{
    AnyElement, App, ClickEvent, Div, Entity, FontWeight, MouseButton, Pixels, Stateful, Window,
    div, prelude::*, px,
};

use crate::shell::menu_bar::MenuBar;
use ui::theme::Theme;
use ui::widgets;

pub fn render(
    theme: &Theme,
    streaming: bool,
    menu_bar: Entity<MenuBar>,
    on_restart: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> AnyElement {
    render_with_sidebar(
        theme,
        streaming,
        menu_bar,
        theme.layout.sidebar_width,
        |_, _, _| {},
        on_restart,
    )
}

/// 带侧栏宽度与开合回调的标题栏变体：侧栏拖拽后左段宽度需要同步，
/// 侧栏开关按钮的点击交给壳层切换布局状态。
pub fn render_with_sidebar(
    theme: &Theme,
    streaming: bool,
    menu_bar: Entity<MenuBar>,
    sidebar_width: Pixels,
    on_toggle_sidebar: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    on_restart: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> AnyElement {
    div()
        .flex_shrink_0()
        .h(theme.layout.titlebar_height)
        .flex()
        .flex_row()
        .child(left_segment(
            theme,
            menu_bar,
            sidebar_width,
            on_toggle_sidebar,
        ))
        .child(main_segment(theme, streaming, on_restart))
        .child(side_segment(theme))
        .into_any_element()
}

/// 左侧段与导航栏连成一体，红绿灯浮在其上；Windows 上左起依次是侧栏开关与菜单栏。
fn left_segment(
    theme: &Theme,
    menu_bar: Entity<MenuBar>,
    sidebar_width: Pixels,
    on_toggle_sidebar: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    let macos = cfg!(target_os = "macos");
    div()
        .w(sidebar_width)
        .h_full()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap_2()
        .pr(px(8.))
        .when(macos, |el| el.justify_end().pl(px(88.)))
        .when(!macos, |el| el.justify_start().pl(px(6.)))
        .bg(theme.colors.sidebar_bg)
        .on_mouse_down(MouseButton::Left, |_, window, _| {
            window.start_window_move()
        })
        .child(
            widgets::sidebar_toggle(theme)
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(on_toggle_sidebar),
        )
        .when(!macos, |el| el.child(menu_bar))
}

/// 中间段属于回答页，承载标题、流式状态与重新输出。
fn main_segment(
    theme: &Theme,
    streaming: bool,
    on_restart: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    div()
        .flex_1()
        .min_w(px(0.))
        .h_full()
        .flex()
        .items_center()
        .justify_between()
        .px_5()
        .bg(theme.colors.titlebar_bg)
        .border_b_1()
        .border_color(theme.colors.hairline)
        .on_mouse_down(MouseButton::Left, |_, window, _| {
            window.start_window_move()
        })
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .text_size(px(14.))
                .font_weight(FontWeight::MEDIUM)
                .child("流式输出界面"),
        )
        .child(status_and_restart(theme, streaming, on_restart))
}

fn status_and_restart(
    theme: &Theme,
    streaming: bool,
    on_restart: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    div()
        .flex()
        .items_center()
        .gap_3()
        .child(status_indicator(theme, streaming))
        .child(restart_button(theme, streaming, on_restart))
}

fn status_indicator(theme: &Theme, streaming: bool) -> Div {
    div()
        .flex()
        .items_center()
        .gap_1p5()
        .child(
            div()
                .size(px(6.))
                .rounded_full()
                .bg(if streaming {
                    theme.colors.accent
                } else {
                    theme.colors.success
                }),
        )
        .child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_secondary)
                .child(if streaming { "输出中…" } else { "已完成" }),
        )
}

fn restart_button(
    theme: &Theme,
    streaming: bool,
    on_restart: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    div()
        .id("restart")
        .flex()
        .items_center()
        .h(px(28.))
        .px_3()
        .rounded_md()
        .border_1()
        .border_color(theme.colors.hairline)
        .bg(theme.colors.raised_bg)
        .text_size(px(12.))
        .text_color(theme.colors.text_base)
        // 不让标题栏的拖窗处理吞掉按钮点击。
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .when(!streaming, move |el| {
            el.cursor_pointer()
                .hover(|style| style.bg(theme.colors.active_bg))
                .on_click(on_restart)
        })
        .when(streaming, |el| el.opacity(0.4))
        .child("重新输出")
}

/// 右侧段是侧面板的标签栏。
fn side_segment(theme: &Theme) -> Div {
    div()
        .w(theme.layout.side_panel_width)
        .h_full()
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_between()
        .px_4()
        .bg(theme.colors.main_bg)
        .border_l_1()
        .border_color(theme.colors.hairline)
        .on_mouse_down(MouseButton::Left, |_, window, _| {
            window.start_window_move()
        })
        .child(
            div()
                .flex()
                .items_center()
                .gap_1()
                .child(widgets::tab_chip(theme, "文件", true))
                .child(widgets::tab_chip(theme, "预览", false))
                .child(widgets::tab_chip(theme, "终端", false)),
        )
        .child(
            div()
                .text_size(px(14.))
                .text_color(theme.colors.text_muted)
                .child("✕"),
        )
}
