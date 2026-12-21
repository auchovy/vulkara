//! 消息输入区：多行编辑器、附件条、补全下拉与提交工具栏。
//!
//! 对应 Electron `packages/app/src/composer/` 与
//! `packages/app/src/session/composer/`。对外只通过 [`Screen`] 暴露输入区
//! 视图，纯模型与触发解析函数一并重导出，供主 agent 接线和单测使用。

mod attachments;
mod editor;
mod model;
mod suggestions;

pub use model::{
    Attachment, AttachmentKind, Attachments, Controls, Draft, History,
    SubmissionState, UploadState,
};
pub use suggestions::{
    PopoverKind, Suggestion, SuggestionKind, SuggestionList, Trigger,
    default_commands, detect_trigger, history_suggestions,
};

use gpui::{
    ClickEvent, Context, Div, Entity, FocusHandle, IntoElement, KeyDownEvent,
    MouseButton, MouseDownEvent, Render, Stateful, Subscription, Window,
    div, prelude::*, px,
};

use ui::theme::Theme;

use crate::navigation::Navigation;

use self::attachments::ClickHandler;
use self::editor::EditorAction;

/// 输入区屏幕实体。主 agent 在会话路由中创建并渲染它。
pub struct Screen {
    _navigation: Entity<Navigation>,
    _navigation_sub: Subscription,
    focus_handle: FocusHandle,
    pub draft: Draft,
    pub history: History,
    pub attachments: Attachments,
    pub submission: SubmissionState,
    pub controls: Controls,
    pub suggestions: SuggestionList,
    pub commands: Vec<Suggestion>,
    pub context_items: Vec<Suggestion>,
    shell_mode: bool,
}

impl Screen {
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let subscription = cx.observe(&navigation, |_, _, cx| cx.notify());
        Self {
            _navigation: navigation,
            _navigation_sub: subscription,
            focus_handle: cx.focus_handle(),
            draft: Draft::default(),
            history: History::default(),
            attachments: Attachments::default(),
            submission: SubmissionState::Idle,
            controls: Controls::default(),
            suggestions: SuggestionList::default(),
            commands: default_commands(),
            context_items: Vec::new(),
            shell_mode: false,
        }
    }

    /// 替换文件/会话提及候选；补全下拉打开时立即重新过滤。
    pub fn set_context_items(
        &mut self,
        items: Vec<Suggestion>,
        cx: &mut Context<Self>,
    ) {
        self.context_items = items;
        self.refresh_open_mentions();
        cx.notify();
    }

    /// 替换斜杠命令候选；补全下拉打开时立即重新过滤。
    pub fn set_commands(
        &mut self,
        commands: Vec<Suggestion>,
        cx: &mut Context<Self>,
    ) {
        self.commands = commands;
        self.refresh_open_commands();
        cx.notify();
    }

    /// 打开历史搜索补全列表。
    pub fn open_history(&mut self, query: &str, cx: &mut Context<Self>) {
        if self.history.is_empty() {
            return;
        }
        self.suggestions
            .open_history(query, self.history.entries());
        cx.notify();
    }

    /// 服务端接受提交后调用：提交中转入流式输出。
    pub fn accept_submission(&mut self, cx: &mut Context<Self>) {
        self.submission = self.submission.on_accepted();
        cx.notify();
    }

    /// 本轮输出结束后调用：排队的下一条接续提交，否则回到空闲。
    pub fn finish_stream(&mut self, cx: &mut Context<Self>) {
        self.submission = self.submission.on_stream_finished();
        cx.notify();
    }

    /// 中止输出或取消排队。
    pub fn stop(&mut self, cx: &mut Context<Self>) {
        self.submission = self.submission.on_stop();
        cx.notify();
    }

    /// 把焦点移到编辑器。
    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus_handle, cx);
        cx.notify();
    }

    /// 当前是否处于 `!` 进入的 shell 模式。
    pub fn is_shell_mode(&self) -> bool {
        self.shell_mode
    }

    fn placeholder(&self) -> &str {
        if self.shell_mode {
            "输入 shell 命令…"
        } else {
            "给 Vulkara 发送消息…"
        }
    }

    fn submit(&mut self, cx: &mut Context<Self>) {
        if self.submission == SubmissionState::Submitting {
            return;
        }
        let text = self.draft.text().to_string();
        if text.trim().is_empty() && self.attachments.is_empty() {
            return;
        }
        self.history.record(&text);
        self.draft.clear();
        self.attachments.clear();
        self.suggestions.close();
        self.shell_mode = false;
        self.submission = self.submission.on_submit();
        cx.notify();
    }

    fn on_key_down(
        &mut self,
        event: &KeyDownEvent,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let key = event.keystroke.key.as_str();
        let modifiers = event.keystroke.modifiers;
        let popover_visible =
            self.suggestions.is_open() && !self.suggestions.items().is_empty();

        if popover_visible {
            match key {
                "up" => {
                    self.suggestions.move_active(-1);
                    cx.notify();
                    return;
                }
                "down" => {
                    self.suggestions.move_active(1);
                    cx.notify();
                    return;
                }
                "tab" => {
                    self.confirm_suggestion(cx);
                    return;
                }
                "enter" | "return" if !modifiers.shift => {
                    self.confirm_suggestion(cx);
                    return;
                }
                "escape" => {
                    self.suggestions.close();
                    cx.notify();
                    return;
                }
                _ => {}
            }
        }

        if key == "up" && modifiers.shift && !self.suggestions.is_open() {
            self.open_history("", cx);
            return;
        }

        match editor::handle_key(&mut self.draft, event) {
            EditorAction::Edited => {
                self.sync_suggestions();
                cx.notify();
            }
            EditorAction::Submit => self.submit(cx),
            EditorAction::HistoryPrevious => self.history_previous(cx),
            EditorAction::HistoryNext => self.history_next(cx),
            EditorAction::AcceptSuggestion => {
                if popover_visible {
                    self.confirm_suggestion(cx);
                }
            }
            EditorAction::Dismiss => {
                if self.suggestions.is_open() {
                    self.suggestions.close();
                    cx.notify();
                } else if self.shell_mode && self.draft.is_empty() {
                    self.shell_mode = false;
                    cx.notify();
                }
            }
            EditorAction::Unhandled => {}
        }
    }

    fn history_previous(&mut self, cx: &mut Context<Self>) {
        let current = self.draft.text().to_string();
        if let Some(entry) = self.history.previous(&current) {
            self.draft.set_text(entry);
            self.suggestions.close();
            cx.notify();
        }
    }

    fn history_next(&mut self, cx: &mut Context<Self>) {
        if let Some(entry) = self.history.next() {
            self.draft.set_text(entry);
            self.suggestions.close();
            cx.notify();
        }
    }

    fn sync_suggestions(&mut self) {
        if !self.shell_mode && self.draft.text() == "!" {
            self.draft.clear();
            self.shell_mode = true;
            self.suggestions.close();
            return;
        }
        if self.shell_mode {
            self.suggestions.close();
            return;
        }
        let cursor = self.draft.cursor();
        let before: String = self.draft.text().chars().take(cursor).collect();
        let mention_open =
            self.suggestions.kind() == Some(PopoverKind::Mention);
        match detect_trigger(&before, mention_open) {
            Some(Trigger::Command { query }) => {
                if self.suggestions.kind() == Some(PopoverKind::Command) {
                    self.suggestions.set_query(&query);
                    return;
                }
                self.suggestions
                    .open_commands(&query, &self.commands);
            }
            Some(Trigger::Mention { query, .. }) => {
                if self.suggestions.kind() == Some(PopoverKind::Mention) {
                    self.suggestions.set_query(&query);
                    return;
                }
                self.suggestions
                    .open_mentions(&query, &self.context_items);
            }
            None => self.suggestions.close(),
        }
    }

    fn refresh_open_mentions(&mut self) {
        if self.suggestions.kind() != Some(PopoverKind::Mention) {
            return;
        }
        let query = self.suggestions.query().to_string();
        self.suggestions
            .open_mentions(&query, &self.context_items);
    }

    fn refresh_open_commands(&mut self) {
        if self.suggestions.kind() != Some(PopoverKind::Command) {
            return;
        }
        let query = self.suggestions.query().to_string();
        self.suggestions
            .open_commands(&query, &self.commands);
    }

    fn confirm_suggestion(&mut self, cx: &mut Context<Self>) {
        if let Some(item) = self.suggestions.take_active() {
            self.accept_suggestion(&item);
            cx.notify();
        }
    }

    fn pick_suggestion(&mut self, id: &str) {
        let picked = self
            .suggestions
            .items()
            .iter()
            .find(|item| item.id == id)
            .cloned();
        if let Some(item) = picked {
            self.suggestions.close();
            self.accept_suggestion(&item);
        }
    }

    fn accept_suggestion(&mut self, item: &Suggestion) {
        match item.kind {
            SuggestionKind::Command => {
                let text = format!("{} ", item.label);
                self.draft
                    .replace_range(0, self.draft.char_count(), &text);
            }
            SuggestionKind::History => {
                self.draft.set_text(item.label.clone());
            }
            SuggestionKind::File | SuggestionKind::Session => {
                let cursor = self.draft.cursor();
                let before: String =
                    self.draft.text().chars().take(cursor).collect();
                let start = match detect_trigger(&before, true) {
                    Some(Trigger::Mention { start, .. }) => start,
                    _ => cursor,
                };
                let text = format!("@{} ", item.label);
                self.draft.replace_range(start, cursor, &text);
            }
        }
        self.suggestions.close();
    }

    fn render_editor(
        &self,
        theme: &Theme,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let focused = self.focus_handle.is_focused(window);
        editor::render(theme, &self.draft, self.placeholder(), focused)
            .track_focus(&self.focus_handle)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _: &MouseDownEvent, window, cx| {
                    window.focus(&this.focus_handle, cx);
                    cx.notify();
                }),
            )
            .on_key_down(cx.listener(
                |this: &mut Screen, event: &KeyDownEvent, window, cx| {
                    this.on_key_down(event, window, cx);
                },
            ))
    }

    fn render_toolbar(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let on_agent = cx.listener(|this, _: &ClickEvent, _, cx| {
            this.controls.cycle_agent();
            cx.notify();
        });
        let on_model = cx.listener(|this, _: &ClickEvent, _, cx| {
            this.controls.cycle_model();
            cx.notify();
        });
        let on_variant = cx.listener(|this, _: &ClickEvent, _, cx| {
            this.controls.cycle_variant();
            cx.notify();
        });
        let on_attach = cx.listener(|this, _: &ClickEvent, window, cx| {
            window.focus(&this.focus_handle, cx);
        });
        let submit = self.submit_button(theme, cx);

        div()
            .flex()
            .items_center()
            .justify_between()
            .gap_2()
            .child(
                div()
                    .min_w(px(0.))
                    .flex()
                    .items_center()
                    .gap_1()
                    .child(
                        div()
                            .id("composer-attach")
                            .size(px(24.))
                            .flex_shrink_0()
                            .rounded(px(999.))
                            .flex()
                            .items_center()
                            .justify_center()
                            .bg(theme.colors.active_bg)
                            .text_size(px(14.))
                            .line_height(px(16.))
                            .text_color(theme.colors.text_secondary)
                            .cursor_pointer()
                            .hover(|style| style.bg(theme.colors.hover_bg))
                            .on_click(on_attach)
                            .child("＋"),
                    )
                    .child(control_chip(
                        theme,
                        "agent",
                        "智能体",
                        &self.controls.agent,
                        on_agent,
                    ))
                    .child(control_chip(
                        theme,
                        "model",
                        "模型",
                        &self.controls.model,
                        on_model,
                    ))
                    .child(control_chip(
                        theme,
                        "variant",
                        "变体",
                        &self.controls.variant,
                        on_variant,
                    )),
            )
            .child(
                div()
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .gap_2()
                    .when(self.submission != SubmissionState::Idle, |el| {
                        el.child(status_chip(theme, self.submission))
                    })
                    .child(submit),
            )
    }

    fn submit_button(
        &self,
        theme: &Theme,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let stopping = self.submission.can_stop();
        let submitting = self.submission == SubmissionState::Submitting;
        let has_content = !self.draft.text().trim().is_empty()
            || !self.attachments.is_empty();
        let enabled = stopping || (!submitting && has_content);
        let glyph = if stopping {
            "■"
        } else if submitting {
            "…"
        } else {
            "↑"
        };
        let on_click = cx.listener(|this, _: &ClickEvent, _, cx| {
            if this.submission.can_stop() {
                this.stop(cx);
            } else {
                this.submit(cx);
            }
        });

        div()
            .id("composer-submit")
            .size(px(28.))
            .flex_shrink_0()
            .rounded(px(999.))
            .flex()
            .items_center()
            .justify_center()
            .bg(if stopping {
                theme.colors.active_bg
            } else {
                theme.colors.send_bg
            })
            .text_size(px(14.))
            .line_height(px(16.))
            .text_color(if enabled {
                theme.colors.text_base
            } else {
                theme.colors.text_muted
            })
            .when(enabled, |el| {
                el.cursor_pointer()
                    .hover(|style| style.bg(theme.colors.active_bg))
            })
            .when(!enabled, |el| el.opacity(0.5))
            .on_click(on_click)
            .child(glyph)
    }
}

impl Render for Screen {
    fn render(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let popover = {
            let on_pick = |id: &str| -> ClickHandler {
                let id = id.to_string();
                Box::new(cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.pick_suggestion(&id);
                    cx.notify();
                }))
            };
            suggestions::render(&theme, &self.suggestions, on_pick)
        };
        let attachment_strip = if self.attachments.is_empty() {
            None
        } else {
            let on_remove = |id: u64| -> ClickHandler {
                Box::new(cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.attachments.remove(id);
                    cx.notify();
                }))
            };
            Some(attachments::render(
                &theme,
                self.attachments.items(),
                on_remove,
            ))
        };
        let editor = self.render_editor(&theme, window, cx);
        let toolbar = self.render_toolbar(&theme, cx);

        div()
            .flex_shrink_0()
            .flex()
            .justify_center()
            .px_6()
            .pb(px(14.))
            .child(
                div()
                    .w_full()
                    .max_w(theme.layout.conversation_max_width)
                    .flex()
                    .flex_col()
                    .gap_2()
                    .when_some(popover, |el, popover| el.child(popover))
                    .child(
                        div()
                            .min_h(theme.layout.composer_height)
                            .flex()
                            .flex_col()
                            .gap_2()
                            .px_3()
                            .py_3()
                            .rounded(px(12.))
                            .border(px(1.))
                            .border_color(theme.colors.hairline)
                            .bg(theme.colors.raised_bg)
                            .shadow(theme.input_shadow())
                            .when_some(attachment_strip, |el, strip| {
                                el.child(strip)
                            })
                            .child(editor)
                            .child(toolbar),
                    ),
            )
    }
}

fn control_chip(
    theme: &Theme,
    id: &str,
    label: &str,
    value: &str,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> Stateful<Div> {
    div()
        .id(format!("composer-control-{id}"))
        .h(px(26.))
        .px(px(8.))
        .flex()
        .items_center()
        .gap_1()
        .rounded(px(8.))
        .text_size(px(12.))
        .line_height(px(16.))
        .text_color(theme.colors.text_secondary)
        .cursor_pointer()
        .hover(|style| {
            style
                .bg(theme.colors.hover_bg)
                .text_color(theme.colors.text_base)
        })
        .on_click(on_click)
        .child(
            div()
                .text_color(theme.colors.text_muted)
                .child(label.to_string()),
        )
        .child(value.to_string())
}

fn status_chip(theme: &Theme, state: SubmissionState) -> Div {
    let (text, color) = match state {
        SubmissionState::Idle => ("空闲", theme.colors.text_muted),
        SubmissionState::Submitting => ("提交中…", theme.colors.accent),
        SubmissionState::Streaming => ("输出中…", theme.colors.accent),
        SubmissionState::Queued => ("已排队", theme.colors.text_secondary),
    };
    div()
        .flex()
        .items_center()
        .gap(px(4.))
        .text_size(px(11.))
        .line_height(px(16.))
        .text_color(color)
        .child(div().size(px(6.)).rounded(px(999.)).bg(color))
        .child(text)
}
