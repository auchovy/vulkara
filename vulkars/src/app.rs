use gpui::{ClickEvent, Context, Render, Window, div, prelude::*, px};

use crate::components::{answer, side_panel, sidebar, titlebar};
use crate::stream::{self, Stream};
use crate::theme::Theme;

pub struct VulkarsApp {
    theme: Theme,
    stream: Stream,
}

impl VulkarsApp {
    pub fn new(cx: &mut Context<Self>) -> Self {
        let mut app = Self {
            theme: Theme::dark(),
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
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = self.theme;
        let streaming = self.stream.is_active();
        let on_restart = cx.listener(|app, _: &ClickEvent, _, cx| app.start_stream(cx));

        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(titlebar::render(&theme, streaming, on_restart))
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
