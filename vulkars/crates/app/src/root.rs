use gpui::{
    App, Bounds, ClickEvent, Context, Entity, Render, TitlebarOptions, Window, WindowBounds,
    WindowOptions, div, point, prelude::*, px, size,
};

use crate::session::answer;
use crate::shell::menu_bar::MenuBar;
use crate::shell::{side_panel, sidebar, titlebar};
use crate::stream::{self, Stream};
use ui::theme::Theme;

pub struct VulkarsApp {
    menu_bar: Entity<MenuBar>,
    stream: Stream,
}

impl VulkarsApp {
    pub fn new(cx: &mut Context<Self>) -> Self {
        let mut app = Self {
            menu_bar: cx.new(|_| MenuBar::new()),
            stream: Stream::new(),
        };
        app.start_stream(cx);
        app
    }

    fn start_stream(&mut self, cx: &mut Context<Self>) {
        if self.stream.is_active() {
            return;
        }

        self.stream.start();
        cx.notify();

        cx.spawn(async move |this, cx| {
            for ch in stream::INTRO_TEXT.chars() {
                cx.background_executor()
                    .timer(stream::pause_after(ch))
                    .await;

                let alive = this.update(cx, |app, cx| {
                    app.stream.push(ch);
                    app.stream.scroll_to_bottom();
                    cx.notify();
                });
                if alive.is_err() {
                    return;
                }
            }

            let _ = this.update(cx, |app, cx| {
                app.stream.finish();
                cx.notify();
            });
        })
        .detach();
    }
}

impl Render for VulkarsApp {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let streaming = self.stream.is_active();
        let on_restart = cx.listener(|app, _: &ClickEvent, _, cx| app.start_stream(cx));

        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(titlebar::render(
                &theme,
                streaming,
                self.menu_bar.clone(),
                on_restart,
            ))
            .child(
                div()
                    .flex_1()
                    .min_h(px(0.))
                    .flex()
                    .flex_row()
                    .child(sidebar::render(&theme))
                    .child(answer::render(&theme, &self.stream))
                    .child(side_panel::render(&theme)),
            )
    }
}

/// 打开一个应用窗口；启动流程与菜单里的“新建窗口”共用。
pub fn open_window(cx: &mut App) {
    let bounds = Bounds::centered(None, size(px(1280.), px(800.)), cx);
    cx.open_window(
        WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            window_min_size: Some(size(px(960.), px(600.))),
            titlebar: Some(TitlebarOptions {
                title: Some("vulkars".into()),
                appears_transparent: true,
                traffic_light_position: Some(point(px(14.), px(15.))),
            }),
            app_owns_titlebar_drag: true,
            ..Default::default()
        },
        |window, cx| {
            let app = cx.new(VulkarsApp::new);
            let weak = app.downgrade();
            window
                .observe_window_appearance(move |_, cx| {
                    let _ = weak.update(cx, |_, cx| cx.notify());
                })
                .detach();
            app
        },
    )
    .detach_and_log_err(cx);
}
