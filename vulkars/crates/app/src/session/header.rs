//! 会话头（对应 `packages/app/src/session/session-identity-header.tsx`
//! 与 `header/session-header-actions.tsx`）。
//!
//! 展示会话标题、运行状态、token 用量与常用操作按钮；按钮可用性沿用
//! [`commands`](super::commands) 的规则，点击后统一交给 [`Screen`](crate::session::Screen) 派发。

use std::rc::Rc;

use gpui::{AnyElement, App, ClickEvent, Div, FontWeight, Stateful, Window, div, prelude::*, px};
use protocol::session::SessionStatus;
use ui::theme::Theme;
use ui::widgets;

use super::commands::{CommandContext, CommandId, is_enabled};
use super::model::{ExecutionState, SessionModel};

/// 会话头按钮触发的命令回调。
pub struct HeaderHandlers {
    pub command: Rc<dyn Fn(CommandId, &ClickEvent, &mut Window, &mut App)>,
}

impl std::fmt::Debug for HeaderHandlers {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HeaderHandlers").finish_non_exhaustive()
    }
}

/// 顶部操作区的命令按钮顺序。
pub const HEADER_COMMANDS: [CommandId; 5] = [
    CommandId::Fork,
    CommandId::Export,
    CommandId::Pin,
    CommandId::CopySessionId,
    CommandId::ToggleAutoApprove,
];

/// 标题为空时使用的中文占位。
pub fn session_title(model: &SessionModel) -> String {
    model
        .info
        .as_ref()
        .and_then(|info| info.title.as_deref())
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .unwrap_or("新会话")
        .to_owned()
}

/// 状态标签：返回文案与徽章样式。
pub fn status_badge(model: &SessionModel) -> (String, widgets::BadgeVariant) {
    match &model.status {
        SessionStatus::Busy => ("运行中".to_owned(), widgets::BadgeVariant::Accent),
        SessionStatus::Retry { attempt, .. } => (
            format!("重试 {attempt}"),
            widgets::BadgeVariant::Neutral,
        ),
        SessionStatus::Idle => match &model.execution {
            ExecutionState::Failed(_) => ("失败".to_owned(), widgets::BadgeVariant::Neutral),
            ExecutionState::Interrupted(_) => ("已中断".to_owned(), widgets::BadgeVariant::Neutral),
            ExecutionState::Succeeded => ("已完成".to_owned(), widgets::BadgeVariant::Neutral),
            ExecutionState::Running => ("运行中".to_owned(), widgets::BadgeVariant::Accent),
            ExecutionState::Idle => ("空闲".to_owned(), widgets::BadgeVariant::Subtle),
        },
    }
}

/// 渲染会话头；没有会话信息时仍展示“新会话”占位与可用操作。
pub fn render(
    theme: &Theme,
    model: &SessionModel,
    context: &CommandContext,
    handlers: &HeaderHandlers,
) -> AnyElement {
    let title = session_title(model);
    let (status_label, status_variant) = status_badge(model);
    let usage = if model.usage.input_tokens == 0 && model.usage.output_tokens == 0 {
        None
    } else {
        Some(format!(
            "输入 {} · 输出 {}",
            model.usage.input_tokens, model.usage.output_tokens
        ))
    };

    let left = div()
        .flex()
        .items_center()
        .gap(px(8.))
        .min_w(px(0.))
        .child(
            div()
                .text_size(px(15.))
                .line_height(px(22.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_base)
                .child(title),
        )
        .child(widgets::badge(theme, status_label, status_variant))
        .when_some(usage, |el, usage| {
            el.child(widgets::badge(theme, usage, widgets::BadgeVariant::Subtle))
        })
        .when(model.revert_message_id.is_some(), |el| {
            el.child(widgets::badge(theme, "已回退", widgets::BadgeVariant::Neutral))
        });

    let actions = HEADER_COMMANDS
        .into_iter()
        .map(|id| header_button(theme, id, context, handlers))
        .collect::<Vec<_>>();

    div()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(12.))
        .w_full()
        .h(theme.layout.titlebar_height)
        .px(px(24.))
        .bg(theme.colors.main_bg)
        .child(left)
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .flex_shrink_0()
                .children(actions),
        )
        .into_any_element()
}

fn header_button(
    theme: &Theme,
    id: CommandId,
    context: &CommandContext,
    handlers: &HeaderHandlers,
) -> Stateful<Div> {
    let enabled = is_enabled(id, context);
    let (label, variant) = match id {
        CommandId::ToggleAutoApprove => {
            if context.auto_approve {
                ("自动批准：开", widgets::ButtonVariant::Primary)
            } else {
                ("自动批准", widgets::ButtonVariant::Secondary)
            }
        }
        CommandId::Pin => {
            if context.pinned {
                ("取消置顶", widgets::ButtonVariant::Primary)
            } else {
                ("置顶", widgets::ButtonVariant::Secondary)
            }
        }
        _ => (header_label(id), widgets::ButtonVariant::Secondary),
    };
    let handler = handlers.command.clone();
    widgets::button(theme, label, variant, !enabled)
        .id(format!("session-header-{}", id.as_str()))
        .when(enabled, move |el| {
            el.on_click(move |event, window, cx| {
                handler(id, event, window, cx);
            })
        })
}

fn header_label(id: CommandId) -> &'static str {
    match id {
        CommandId::Fork => "分叉",
        CommandId::Export => "导出",
        CommandId::Pin => "置顶",
        CommandId::CopySessionId => "复制 ID",
        CommandId::ToggleAutoApprove => "自动批准",
        _ => "操作",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::session::SessionInfo;
    use protocol::id::SessionId;

    #[test]
    fn title_falls_back_to_placeholder_and_status_follows_model() {
        let mut model = SessionModel::new();
        assert_eq!(session_title(&model), "新会话");

        model.info = Some(SessionInfo {
            id: SessionId::new("s1"),
            title: Some("   ".to_owned()),
            created_at: 0,
            updated_at: 0,
        });
        assert_eq!(session_title(&model), "新会话");
        assert_eq!(status_badge(&model).0, "空闲");

        model.info.as_mut().unwrap().title = Some("修复滚动".to_owned());
        assert_eq!(session_title(&model), "修复滚动");

        model.status = SessionStatus::Busy;
        let (label, _) = status_badge(&model);
        assert_eq!(label, "运行中");

        model.status = SessionStatus::Retry {
            attempt: 2,
            message: "超时".to_owned(),
            next: 0,
            action: None,
        };
        assert_eq!(status_badge(&model).0, "重试 2");

        model.status = SessionStatus::Idle;
        model.execution = ExecutionState::Succeeded;
        assert_eq!(status_badge(&model).0, "已完成");
        model.execution = ExecutionState::Interrupted(
            protocol::event::ExecutionInterruptReason::User,
        );
        assert_eq!(status_badge(&model).0, "已中断");
    }
}
