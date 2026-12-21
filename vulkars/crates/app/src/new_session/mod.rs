//! 新会话的创建与启动流程（对应 `packages/app/src/new-session`）。
//!
//! - [`machine`]：启动状态机（worktree、MCP、会话创建与回滚）。
//! - [`model`]：位置/项目/工作区与模型、agent 选择，启动校验与纯逻辑。
//! - [`selectors`]：项目、工作区、模型与 agent 选择器组件。
//! - [`screen`]：对外的 [`Screen`] 屏幕实体。

pub mod machine;
pub mod model;
pub mod screen;
pub mod selectors;

pub use machine::{
    McpStates, NewSessionStartEffect, NewSessionStartEvent, NewSessionStartState,
    NewSessionStartTransition, NewSessionStartView, NewSessionWorkspace, RollbackWorktree,
    ToastTitle, create_new_session_start_state, transition_new_session_start,
    view_new_session_start,
};
pub use model::{
    AgentOption, DefaultDestination, ModelOption, NewSessionModel, PickerPane, PromptProject,
    PromptServer, ProjectWorktree, StartRequest, StartValidationError, WorkspaceEntry,
    resolve_new_session_branch, resolve_new_session_git, resolve_new_session_worktree,
    workspace_entries, workspace_selection_directories,
};
pub use screen::Screen;
