//! 多行输入编辑器：受控视觉区域与按键到草稿模型的动作映射。
//!
//! 对应 Electron 侧 `packages/app/src/composer/editor/editor.tsx` 与
//! `editor/interaction.ts` 里的输入部分；宿主管住焦点、鼠标与键盘事件。

use gpui::{Div, KeyDownEvent, Stateful, div, prelude::*, px};

use ui::theme::Theme;

use super::model::Draft;

/// 编辑器按键处理后交给宿主的动作。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EditorAction {
    /// 草稿已被修改。
    Edited,
    /// 提交当前草稿。
    Submit,
    /// 上翻草稿历史。
    HistoryPrevious,
    /// 下翻草稿历史。
    HistoryNext,
    /// 接受建议补全。
    AcceptSuggestion,
    /// 关闭建议补全。
    Dismiss,
    /// 与编辑器无关的按键。
    Unhandled,
}

/// 把 GPUI 按键映射为草稿编辑或宿主动作。
pub fn handle_key(draft: &mut Draft, event: &KeyDownEvent) -> EditorAction {
    let modifiers = event.keystroke.modifiers;
    let key = event.keystroke.key.as_str();
    let command = modifiers.control || modifiers.platform;

    if command {
        if key == "a" {
            draft.select_all();
            return EditorAction::Edited;
        }
        return EditorAction::Unhandled;
    }

    match key {
        "enter" | "return" if modifiers.shift => {
            draft.insert("\n");
            return EditorAction::Edited;
        }
        "enter" | "return" => return EditorAction::Submit,
        "backspace" => {
            return if draft.backspace() {
                EditorAction::Edited
            } else {
                EditorAction::Unhandled
            };
        }
        "delete" => {
            return if draft.delete() {
                EditorAction::Edited
            } else {
                EditorAction::Unhandled
            };
        }
        "left" => draft.move_left(modifiers.shift),
        "right" => draft.move_right(modifiers.shift),
        "home" => draft.move_home(modifiers.shift),
        "end" => draft.move_end(modifiers.shift),
        "up" => return EditorAction::HistoryPrevious,
        "down" => return EditorAction::HistoryNext,
        "tab" => return EditorAction::AcceptSuggestion,
        "escape" => return EditorAction::Dismiss,
        "space" => draft.insert(" "),
        _ => {
            if let Some(text) = typed_text(event) {
                draft.insert(&text);
            } else {
                return EditorAction::Unhandled;
            }
        }
    }
    EditorAction::Edited
}

fn typed_text(event: &KeyDownEvent) -> Option<String> {
    if let Some(key_char) = &event.keystroke.key_char {
        let normalized = key_char.replace("\r\n", "\n").replace('\r', "\n");
        return normalized
            .chars()
            .any(|ch| !ch.is_control() || ch == '\n')
            .then_some(normalized);
    }
    let key = event.keystroke.key.as_str();
    let mut chars = key.chars();
    match (chars.next(), chars.next()) {
        (Some(ch), None) if !ch.is_control() => Some(ch.to_string()),
        _ => None,
    }
}

/// 渲染受控编辑器；焦点、鼠标与键盘事件由宿主挂到返回元素上。
pub fn render(
    theme: &Theme,
    draft: &Draft,
    placeholder: &str,
    focused: bool,
) -> Stateful<Div> {
    let body = if draft.is_empty() {
        placeholder_row(theme, placeholder, focused)
    } else {
        div()
            .flex()
            .flex_col()
            .children(
                display_lines(draft, focused).into_iter().map(|line| {
                    div().h(px(22.)).flex().items_center().child(line)
                }),
            )
    };

    let counts = format!(
        "{} 字符 · {} 行",
        draft.char_count(),
        draft.line_count()
    );

    div()
        .id("composer-editor")
        .w_full()
        .flex()
        .flex_col()
        .gap_1()
        .p_3()
        .bg(if focused {
            theme.colors.active_bg
        } else {
            theme.colors.raised_bg
        })
        .when(!focused, |el| {
            el.hover(|style| style.bg(theme.colors.hover_bg))
        })
        .text_size(px(14.))
        .line_height(px(22.))
        .text_color(theme.colors.text_base)
        .cursor_text()
        .child(body)
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(16.))
                        .text_color(theme.colors.text_muted)
                        .child("Enter 发送 · Shift+Enter 换行 · ↑↓ 历史"),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(16.))
                        .text_color(theme.colors.text_muted)
                        .child(counts),
                ),
        )
}

fn placeholder_row(theme: &Theme, placeholder: &str, focused: bool) -> Div {
    div()
        .h(px(22.))
        .flex()
        .items_center()
        .gap_1()
        .when(focused, |el| {
            el.child(div().text_color(theme.colors.accent).child("▏"))
        })
        .child(
            div()
                .text_color(theme.colors.text_muted)
                .child(placeholder.to_string()),
        )
}

/// 在光标处插入光标字符，保证选区与换行时的光标位置可见。
fn display_lines(draft: &Draft, focused: bool) -> Vec<String> {
    let cursor = draft.cursor();
    let mut text = String::new();
    for (index, ch) in draft.text().chars().enumerate() {
        if focused && index == cursor {
            text.push('▏');
        }
        text.push(ch);
    }
    if focused && cursor >= draft.char_count() {
        text.push('▏');
    }
    text.split('\n').map(str::to_owned).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{KeyDownEvent, Keystroke, Modifiers};

    fn key_event(
        key: &str,
        key_char: Option<&str>,
        modifiers: Modifiers,
    ) -> KeyDownEvent {
        KeyDownEvent {
            keystroke: Keystroke {
                modifiers,
                key: key.to_string(),
                key_char: key_char.map(str::to_string),
            },
            is_held: false,
            prefer_character_input: false,
        }
    }

    #[test]
    fn enter_submits_and_shift_enter_breaks_line() {
        let mut draft = Draft::default();
        draft.set_text("你好");
        let shift = Modifiers {
            shift: true,
            ..Default::default()
        };
        assert_eq!(
            handle_key(&mut draft, &key_event("enter", Some("\n"), shift)),
            EditorAction::Edited
        );
        assert_eq!(draft.text(), "你好\n");
        assert_eq!(
            handle_key(
                &mut draft,
                &key_event("enter", Some("\r"), Modifiers::default())
            ),
            EditorAction::Submit
        );
    }

    #[test]
    fn typing_navigation_and_shortcuts_edit_draft() {
        let mut draft = Draft::default();
        assert_eq!(
            handle_key(
                &mut draft,
                &key_event("space", None, Modifiers::default())
            ),
            EditorAction::Edited
        );
        assert_eq!(
            handle_key(
                &mut draft,
                &key_event("a", Some("a"), Modifiers::default())
            ),
            EditorAction::Edited
        );
        assert_eq!(draft.text(), " a");
        assert_eq!(
            handle_key(
                &mut draft,
                &key_event("backspace", None, Modifiers::default())
            ),
            EditorAction::Edited
        );
        assert_eq!(draft.text(), " ");
        let control = Modifiers {
            control: true,
            ..Default::default()
        };
        assert_eq!(
            handle_key(&mut draft, &key_event("a", None, control)),
            EditorAction::Edited
        );
        assert_eq!(draft.selection_range(), Some(0..1));
        assert_eq!(
            handle_key(
                &mut draft,
                &key_event("b", Some("b"), Modifiers::default())
            ),
            EditorAction::Edited
        );
        assert_eq!(draft.text(), "b");
    }

    #[test]
    fn navigation_keys_report_history_and_suggestions() {
        let mut draft = Draft::default();
        assert_eq!(
            handle_key(
                &mut draft,
                &key_event("up", None, Modifiers::default())
            ),
            EditorAction::HistoryPrevious
        );
        assert_eq!(
            handle_key(
                &mut draft,
                &key_event("down", None, Modifiers::default())
            ),
            EditorAction::HistoryNext
        );
        assert_eq!(
            handle_key(
                &mut draft,
                &key_event("tab", None, Modifiers::default())
            ),
            EditorAction::AcceptSuggestion
        );
        assert_eq!(
            handle_key(
                &mut draft,
                &key_event("escape", None, Modifiers::default())
            ),
            EditorAction::Dismiss
        );
    }
}
