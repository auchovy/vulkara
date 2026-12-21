//! 会话命令列表与可用性（对应 `packages/app/src/session/commands/use-session-commands.tsx`）。
//!
//! 这里只做纯逻辑：根据 [`CommandContext`] 计算每条命令是否可选，并给出
//! 与 TS 一致的命令 ID、斜杠别名与快捷键；实际执行由 [`Screen`](crate::session::Screen)
//! 交给 runtime 或切到对应路由。

use protocol::id::SessionId;

/// 命令所属的作用域，用于菜单分组与筛选。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandScope {
    Session,
    Project,
    View,
    Message,
}

/// 会话命令标识；顺序与菜单展示顺序一致。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CommandId {
    New,
    Clear,
    Undo,
    Resend,
    Redo,
    Compact,
    Background,
    Fork,
    Export,
    CopySessionId,
    CopyProjectId,
    Pin,
    FocusInput,
    PreviousMessage,
    NextMessage,
    ToggleAutoApprove,
}

impl CommandId {
    /// 全部命令，顺序即菜单顺序。
    pub const ALL: [CommandId; 16] = [
        CommandId::New,
        CommandId::Clear,
        CommandId::Undo,
        CommandId::Resend,
        CommandId::Redo,
        CommandId::Compact,
        CommandId::Background,
        CommandId::Fork,
        CommandId::Export,
        CommandId::CopySessionId,
        CommandId::CopyProjectId,
        CommandId::Pin,
        CommandId::FocusInput,
        CommandId::PreviousMessage,
        CommandId::NextMessage,
        CommandId::ToggleAutoApprove,
    ];

    /// 与 TS 命令表一致的 ID 字符串。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::New => "session.new",
            Self::Clear => "session.clear",
            Self::Undo => "session.undo",
            Self::Resend => "session.resend",
            Self::Redo => "session.redo",
            Self::Compact => "session.compact",
            Self::Background => "session.background",
            Self::Fork => "session.fork",
            Self::Export => "session.export",
            Self::CopySessionId => "session.copyID",
            Self::CopyProjectId => "project.copyID",
            Self::Pin => "session.pin",
            Self::FocusInput => "input.focus",
            Self::PreviousMessage => "message.previous",
            Self::NextMessage => "message.next",
            Self::ToggleAutoApprove => "permissions.autoaccept",
        }
    }

    /// 斜杠触发词；无斜杠别名的命令返回 `None`。
    pub fn slash(self) -> Option<&'static str> {
        match self {
            Self::New => Some("new"),
            Self::Clear => Some("clear"),
            Self::Undo => Some("undo"),
            Self::Resend => Some("resend"),
            Self::Redo => Some("redo"),
            Self::Compact => Some("compact"),
            Self::Fork => Some("fork"),
            Self::Export => Some("export"),
            _ => None,
        }
    }

    /// 快捷键，格式与 TS 命令表一致。
    pub fn keybind(self) -> Option<&'static str> {
        match self {
            Self::Background => Some("ctrl+b"),
            Self::FocusInput => Some("ctrl+l"),
            Self::PreviousMessage => Some("mod+alt+["),
            Self::NextMessage => Some("mod+alt+]"),
            _ => None,
        }
    }

    pub fn scope(self) -> CommandScope {
        match self {
            Self::CopyProjectId => CommandScope::Project,
            Self::FocusInput => CommandScope::View,
            Self::PreviousMessage | Self::NextMessage | Self::ToggleAutoApprove => {
                CommandScope::Message
            }
            _ => CommandScope::Session,
        }
    }
}

/// 菜单与命令面板展示的静态描述。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommandSpec {
    pub id: CommandId,
    pub title: &'static str,
    pub description: &'static str,
}

impl CommandSpec {
    pub fn for_id(id: CommandId) -> Self {
        let (title, description) = match id {
            CommandId::New => ("新建会话", "打开一个新的空白会话"),
            CommandId::Clear => ("清空屏幕", "清除当前会话在当前视图中的消息"),
            CommandId::Undo => ("回退", "回退到最后一条用户消息之前"),
            CommandId::Resend => ("重新发送", "从最后一条用户消息重新生成回答"),
            CommandId::Redo => ("恢复", "撤销上一次回退"),
            CommandId::Compact => ("压缩上下文", "把较早的对话压缩成摘要"),
            CommandId::Background => ("转入后台", "把正在运行的会话移到后台继续"),
            CommandId::Fork => ("分叉会话", "从当前会话创建一个新的副本"),
            CommandId::Export => ("导出会话", "把会话导出为文件"),
            CommandId::CopySessionId => ("复制会话 ID", "复制当前会话的标识"),
            CommandId::CopyProjectId => ("复制项目 ID", "复制当前项目目录的标识"),
            CommandId::Pin => ("置顶会话", "切换当前会话的置顶状态"),
            CommandId::FocusInput => ("聚焦输入框", "把焦点移回消息输入框"),
            CommandId::PreviousMessage => ("上一条消息", "跳到上一条用户消息"),
            CommandId::NextMessage => ("下一条消息", "跳到下一条用户消息"),
            CommandId::ToggleAutoApprove => ("自动批准权限", "切换权限请求的自动批准"),
        };
        Self {
            id,
            title,
            description,
        }
    }
}

/// 计算命令可用性所需的只读状态。
#[derive(Clone, Debug, Default)]
pub struct CommandContext {
    pub session_id: Option<SessionId>,
    pub project_id: Option<String>,
    pub visible_user_messages: usize,
    pub revert_message_id: Option<String>,
    pub blocking_background: bool,
    pub auto_approve: bool,
    pub pinned: bool,
}

impl CommandContext {
    pub fn has_session(&self) -> bool {
        self.session_id.is_some()
    }
}

/// 一条命令在给定上下文下的可执行状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommandEntry {
    pub spec: CommandSpec,
    pub enabled: bool,
}

/// 命令对应的执行意图；[`Screen`](crate::session::Screen) 根据它派发行为。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandAction {
    NewSession,
    ClearScreen,
    Undo,
    Resend,
    Redo,
    Compact,
    MoveBackground,
    OpenFork,
    Export,
    CopySessionId,
    CopyProjectId,
    TogglePin,
    FocusInput,
    PreviousMessage,
    NextMessage,
    ToggleAutoApprove,
}

impl CommandId {
    pub fn action(self) -> CommandAction {
        match self {
            Self::New => CommandAction::NewSession,
            Self::Clear => CommandAction::ClearScreen,
            Self::Undo => CommandAction::Undo,
            Self::Resend => CommandAction::Resend,
            Self::Redo => CommandAction::Redo,
            Self::Compact => CommandAction::Compact,
            Self::Background => CommandAction::MoveBackground,
            Self::Fork => CommandAction::OpenFork,
            Self::Export => CommandAction::Export,
            Self::CopySessionId => CommandAction::CopySessionId,
            Self::CopyProjectId => CommandAction::CopyProjectId,
            Self::Pin => CommandAction::TogglePin,
            Self::FocusInput => CommandAction::FocusInput,
            Self::PreviousMessage => CommandAction::PreviousMessage,
            Self::NextMessage => CommandAction::NextMessage,
            Self::ToggleAutoApprove => CommandAction::ToggleAutoApprove,
        }
    }
}

/// 可用性规则，逐条对应 TS 的 `disabled` 条件。
pub fn is_enabled(id: CommandId, context: &CommandContext) -> bool {
    match id {
        CommandId::New | CommandId::FocusInput => true,
        CommandId::Clear
        | CommandId::Export
        | CommandId::CopySessionId
        | CommandId::Pin
        | CommandId::PreviousMessage
        | CommandId::NextMessage
        | CommandId::ToggleAutoApprove => context.has_session(),
        CommandId::Undo | CommandId::Resend | CommandId::Compact | CommandId::Fork => {
            context.has_session() && context.visible_user_messages > 0
        }
        CommandId::Redo => context.has_session() && context.revert_message_id.is_some(),
        CommandId::Background => context.blocking_background,
        CommandId::CopyProjectId => context.project_id.is_some(),
    }
}

/// 生成完整命令列表。
pub fn list(context: &CommandContext) -> Vec<CommandEntry> {
    CommandId::ALL
        .into_iter()
        .map(|id| CommandEntry {
            spec: CommandSpec::for_id(id),
            enabled: is_enabled(id, context),
        })
        .collect()
}

/// 列表中的命令被选中时，返回其执行意图；禁用或未知时返回 `None`。
pub fn select(id: CommandId, context: &CommandContext) -> Option<CommandAction> {
    is_enabled(id, context).then(|| id.action())
}

/// 解析输入框里的斜杠命令；仅接受带 `/` 前缀且当前可用的命令。
pub fn parse_slash(input: &str, context: &CommandContext) -> Option<CommandId> {
    let name = input.trim().strip_prefix('/')?;
    let name = name.split_whitespace().next()?;
    CommandId::ALL
        .into_iter()
        .find(|id| id.slash() == Some(name) && is_enabled(*id, context))
}

/// 按 TS 命令 ID 查找命令。
pub fn by_id(id: &str) -> Option<CommandId> {
    CommandId::ALL.into_iter().find(|item| item.as_str() == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session_context() -> CommandContext {
        CommandContext {
            session_id: Some(SessionId::new("s1")),
            project_id: Some("p1".to_owned()),
            visible_user_messages: 3,
            revert_message_id: None,
            blocking_background: false,
            auto_approve: false,
            pinned: false,
        }
    }

    #[test]
    fn commands_without_session_only_allow_global_actions() {
        let context = CommandContext::default();
        let enabled: Vec<_> = list(&context)
            .into_iter()
            .filter(|entry| entry.enabled)
            .map(|entry| entry.spec.id)
            .collect();
        assert_eq!(enabled, vec![CommandId::New, CommandId::FocusInput]);
        assert_eq!(select(CommandId::Clear, &context), None);
        assert_eq!(parse_slash("/clear", &context), None);
        assert_eq!(parse_slash("/new", &context), Some(CommandId::New));
    }

    #[test]
    fn message_dependent_commands_require_visible_user_messages() {
        let mut context = session_context();
        assert!(is_enabled(CommandId::Undo, &context));
        assert!(is_enabled(CommandId::Resend, &context));
        assert!(is_enabled(CommandId::Compact, &context));
        assert!(is_enabled(CommandId::Fork, &context));
        assert!(!is_enabled(CommandId::Redo, &context));

        context.visible_user_messages = 0;
        assert!(!is_enabled(CommandId::Undo, &context));
        assert!(!is_enabled(CommandId::Resend, &context));
        assert!(!is_enabled(CommandId::Compact, &context));
        assert!(!is_enabled(CommandId::Fork, &context));
        assert!(is_enabled(CommandId::Clear, &context));
        assert!(is_enabled(CommandId::Export, &context));

        context.revert_message_id = Some("m1".to_owned());
        assert!(is_enabled(CommandId::Redo, &context));
        assert_eq!(
            select(CommandId::Redo, &context),
            Some(CommandAction::Redo)
        );
    }

    #[test]
    fn background_requires_blocking_turn_and_project_copy_requires_project() {
        let mut context = session_context();
        assert!(!is_enabled(CommandId::Background, &context));
        assert!(is_enabled(CommandId::CopyProjectId, &context));

        context.blocking_background = true;
        assert_eq!(
            select(CommandId::Background, &context),
            Some(CommandAction::MoveBackground)
        );

        context.project_id = None;
        assert!(!is_enabled(CommandId::CopyProjectId, &context));
    }

    #[test]
    fn slash_commands_match_exact_names_and_respect_availability() {
        let context = session_context();
        assert_eq!(parse_slash("/undo", &context), Some(CommandId::Undo));
        assert_eq!(parse_slash("  /fork  ", &context), Some(CommandId::Fork));
        assert_eq!(parse_slash("/export now", &context), Some(CommandId::Export));
        assert_eq!(parse_slash("/new", &context), Some(CommandId::New));
        assert_eq!(parse_slash("/redo", &context), None);
        assert_eq!(parse_slash("/unknown", &context), None);
        assert_eq!(parse_slash("/", &context), None);
        assert_eq!(parse_slash("undo", &context), None);
        assert_eq!(by_id("session.copyID"), Some(CommandId::CopySessionId));
        assert_eq!(by_id("session.pin"), Some(CommandId::Pin));
        assert_eq!(by_id("session.missing"), None);
    }

    #[test]
    fn list_order_and_metadata_stay_aligned_with_ts() {
        let context = session_context();
        let entries = list(&context);
        let ids: Vec<_> = entries.iter().map(|entry| entry.spec.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "session.new",
                "session.clear",
                "session.undo",
                "session.resend",
                "session.redo",
                "session.compact",
                "session.background",
                "session.fork",
                "session.export",
                "session.copyID",
                "project.copyID",
                "session.pin",
                "input.focus",
                "message.previous",
                "message.next",
                "permissions.autoaccept",
            ]
        );
        let previous = entries
            .iter()
            .find(|entry| entry.spec.id == CommandId::PreviousMessage)
            .unwrap();
        assert!(previous.enabled);
        assert_eq!(previous.spec.title, "上一条消息");
        assert_eq!(CommandId::PreviousMessage.keybind(), Some("mod+alt+["));
        assert_eq!(CommandId::ToggleAutoApprove.scope(), CommandScope::Message);
    }
}
