//! 标题栏视觉组件：左侧导航头、中间会话标题区与右侧面板标签栏。
//!
//! 左侧段与侧栏连成一体、红绿灯浮在其上；非 macOS 平台嵌入自绘菜单栏。
//! 侧栏开关、重新输出等动作通过回调交给调用方接线。

use gpui::{
    AnyElement, App, ClickEvent, Div, FontWeight, MouseButton, Pixels, Stateful, Window, div,
    prelude::*, px,
};

use crate::icons::Icon;
use crate::theme::Theme;
use crate::widgets;

/// 主标题栏视图数据。
pub struct TitlebarView {
    pub sidebar_width: Pixels,
    pub streaming: bool,
}

/// 会话页标题栏视图数据。
pub struct SessionTitlebarView<'a> {
    pub sidebar_width: Pixels,
    pub title: &'a str,
    pub workspace: Option<&'a str>,
    pub branch: Option<&'a str>,
}

/// 渲染主标题栏；`menu` 在非 macOS 平台嵌入左侧段。
pub fn render(
    theme: &Theme,
    view: &TitlebarView,
    menu: Option<AnyElement>,
    on_toggle_sidebar: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    on_restart: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> AnyElement {
    div()
        .flex_shrink_0()
        .h(theme.layout.titlebar_height)
        .flex()
        .flex_row()
        .child(left_segment(theme, menu, view.sidebar_width, on_toggle_sidebar))
        .child(main_segment(theme, view.streaming, on_restart))
        .child(side_segment(theme))
        .into_any_element()
}

/// 左侧段：红绿灯占位与侧栏开关；Windows 上左起依次是侧栏开关与菜单栏。
fn left_segment(
    theme: &Theme,
    menu: Option<AnyElement>,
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
        .when_some(menu, |el, menu| el.child(menu))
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
        .child(
            div()
                .flex()
                .items_center()
                .gap_3()
                .child(status_indicator(theme, streaming))
                .child(restart_button(theme, streaming, on_restart)),
        )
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

/// 会话页标题栏：左侧段高 48px（导航列的头），右侧段高 74px 并向下
/// 溢出 26px 盖住工作区顶部，承载 44px 标题行 + 4px 间隔 + 26px 视图
/// 标签行，底部 0.5px 分隔线。
pub fn render_session(
    theme: &Theme,
    view: &SessionTitlebarView<'_>,
    menu: Option<AnyElement>,
    on_toggle_sidebar: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    on_review: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> AnyElement {
    let macos = cfg!(target_os = "macos");
    div()
        .w_full()
        .h(theme.layout.titlebar_base_height)
        .flex_shrink_0()
        .flex()
        .flex_row()
        .items_start()
        .child(
            div()
                .relative()
                .w(view.sidebar_width)
                .h(theme.layout.titlebar_base_height)
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(8.))
                .pr(px(8.))
                .pb(px(4.))
                .when(macos, |el| el.justify_end().pl(px(88.)))
                .when(!macos, |el| {
                    el.justify_start().pl(px(6.)).when_some(menu, |el, menu| el.child(menu))
                })
                .bg(theme.colors.sidebar_bg)
                .on_mouse_down(MouseButton::Left, |_, window, _| {
                    window.start_window_move()
                })
                .child(
                    widgets::sidebar_toggle(theme)
                        .on_mouse_down(MouseButton::Left, |_, _, cx| {
                            cx.stop_propagation()
                        })
                        .on_click(on_toggle_sidebar),
                )
                .child(
                    div()
                        .absolute()
                        .top(px(0.))
                        .right(px(0.))
                        .w(px(0.5))
                        .h(theme.layout.titlebar_base_height)
                        .bg(theme.colors.hairline),
                ),
        )
        .child(
            div()
                .relative()
                .flex_1()
                .min_w(px(0.))
                .h(theme.layout.titlebar_session_height)
                .flex_shrink_0()
                .flex()
                .flex_col()
                .bg(theme.colors.main_bg)
                .on_mouse_down(MouseButton::Left, |_, window, _| {
                    window.start_window_move()
                })
                .child(
                    div()
                        .h(px(44.))
                        .w_full()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .px(px(20.))
                        .child(
                            div()
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .gap(px(2.))
                                .child(history_button(theme, Icon::NewOutlineArrowLeft))
                                .child(history_button(theme, Icon::NewOutlineArrowRight)),
                        )
                        .child(
                            div()
                                .ml(px(8.))
                                .min_w(px(0.))
                                .flex_1()
                                .flex()
                                .items_center()
                                .gap(px(10.))
                                .child(
                                    div()
                                        .min_w(px(0.))
                                        .overflow_hidden()
                                        .whitespace_nowrap()
                                        .text_ellipsis()
                                        .text_size(px(14.))
                                        .line_height(px(20.))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(theme.colors.text_main)
                                        .child(view.title.to_owned()),
                                )
                                .when_some(view.workspace, |el, workspace| {
                                    el.child(workspace_badge(theme, workspace, view.branch))
                                }),
                        )
                        .child(review_button(theme, on_review)),
                )
                .child(
                    div()
                        .mt(px(4.))
                        .h(theme.layout.titlebar_views_height)
                        .w_full()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .gap(px(20.))
                        .px(px(20.))
                        .child(session_tab(theme, "对话", true))
                        .child(session_tab(theme, "上下文", false)),
                )
                .child(
                    div()
                        .absolute()
                        .bottom(px(0.))
                        .left(px(0.))
                        .right(px(0.))
                        .h(px(0.5))
                        .bg(theme.colors.divider),
                ),
        )
        .into_any_element()
}

fn history_button(theme: &Theme, icon: Icon) -> Div {
    div()
        .size(px(28.))
        .flex_shrink_0()
        .rounded(px(8.))
        .flex()
        .items_center()
        .justify_center()
        .opacity(0.4)
        .child(icon.view(14., theme.colors.icon_secondary))
}

fn review_button(
    theme: &Theme,
    on_review: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    div()
        .id("titlebar-restart")
        .size(px(28.))
        .flex_shrink_0()
        .rounded(px(8.))
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .hover(|style| style.bg(theme.colors.hover_bg))
        // 不让标题栏的拖窗处理吞掉按钮点击。
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_click(on_review)
        .child(Icon::LayoutRight.view(14., theme.colors.icon_secondary))
}

fn workspace_badge(theme: &Theme, workspace: &str, branch: Option<&str>) -> Div {
    div()
        .h(px(22.))
        .max_w(px(360.))
        .flex_shrink_0()
        .px(px(8.))
        .flex()
        .items_center()
        .gap(px(4.))
        .rounded(px(8.))
        .bg(theme.colors.hover_bg)
        .text_size(px(13.))
        .line_height(px(18.))
        .text_color(theme.colors.menu_bar_text)
        .child(Icon::NewMonitor.view(12., theme.colors.menu_bar_text))
        .child(
            div()
                .min_w(px(0.))
                .overflow_hidden()
                .whitespace_nowrap()
                .text_ellipsis()
                .child(workspace.to_owned()),
        )
        .when_some(branch, |el, branch| {
            el.child(div().w(px(1.)).h(px(10.)).bg(theme.colors.divider))
                .child(Icon::Branch.view(12., theme.colors.menu_bar_text))
                .child(
                    div()
                        .min_w(px(0.))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .child(branch.to_owned()),
                )
        })
}

fn session_tab(theme: &Theme, label: &'static str, active: bool) -> Div {
    div()
        .relative()
        .h_full()
        .flex()
        .items_center()
        .text_size(px(13.))
        .line_height(px(20.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(if active {
            theme.colors.text_main
        } else {
            theme.colors.text_tertiary
        })
        .child(label)
        .when(active, |el| {
            el.child(
                div()
                    .absolute()
                    .bottom(px(0.))
                    .left(px(0.))
                    .right(px(0.))
                    .h(px(2.))
                    .bg(theme.colors.text_main),
            )
        })
}
