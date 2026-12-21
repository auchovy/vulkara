//! 新建会话启动状态机（对应 Electron `packages/app/src/new-session/machine.ts`）。
//!
//! 状态机只负责阶段推进与副作用声明：创建 worktree、准备 MCP、创建会话、
//! 提升草稿与失败回滚。所有 I/O 由外部驱动层消费副作用并回填事件。

use std::collections::BTreeMap;

/// MCP 开关状态：键为服务名，值为是否启用。
pub type McpStates = BTreeMap<String, bool>;

/// 启动会话时选择的工作区目标。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NewSessionWorkspace {
    /// 主检出或已存在的工作树。
    Existing { directory: String },
    /// 需要先创建的隔离工作树。
    New {
        project_directory: String,
        branch: Option<String>,
    },
}

/// 回滚时保留给草稿的工作区快照。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RollbackWorktree {
    pub directory: String,
    pub mcp: McpStates,
}

/// 启动阶段。`attempt` 用于拒绝过期结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NewSessionStartState {
    Idle {
        attempt: u64,
    },
    Worktree {
        attempt: u64,
        session_id: String,
        mcp: McpStates,
    },
    Mcp {
        attempt: u64,
        session_id: String,
        directory: String,
        created: bool,
        mcp: McpStates,
    },
    Session {
        attempt: u64,
        session_id: String,
        directory: String,
        created: bool,
        mcp: McpStates,
    },
    Started {
        attempt: u64,
    },
    Disposed,
}

/// 驱动层回填给状态机的事件。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NewSessionStartEvent {
    Start {
        session_id: String,
        workspace: NewSessionWorkspace,
        mcp: McpStates,
        /// 已有目录的 MCP 切换仍在进行，需要等待准备完成。
        toggling: bool,
    },
    WorktreeCreated {
        attempt: u64,
        directory: String,
    },
    WorktreeFailed {
        attempt: u64,
        message: String,
    },
    McpPrepared {
        attempt: u64,
    },
    McpFailed {
        attempt: u64,
    },
    SessionCreated {
        attempt: u64,
    },
    SessionFailed {
        attempt: u64,
        message: String,
    },
    Dispose,
}

/// 失败提示的文案键。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToastTitle {
    WorktreeCreateFailed,
    SessionCreateFailed,
}

impl ToastTitle {
    pub fn key(self) -> &'static str {
        match self {
            ToastTitle::WorktreeCreateFailed => "prompt.toast.worktreeCreateFailed.title",
            ToastTitle::SessionCreateFailed => "prompt.toast.sessionCreateFailed.title",
        }
    }
}

/// 状态机声明的副作用。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NewSessionStartEffect {
    WorktreeCreate {
        attempt: u64,
        project_directory: String,
        branch: Option<String>,
    },
    McpPrepare {
        attempt: u64,
        directory: String,
        mcp: McpStates,
    },
    SessionCreate {
        attempt: u64,
        session_id: String,
        directory: String,
    },
    SessionPromote {
        attempt: u64,
        session_id: String,
        directory: String,
    },
    Toast {
        attempt: u64,
        title: ToastTitle,
        message: String,
    },
    /// 恢复草稿标签页；已创建的工作树成为草稿工作区并保留 MCP 选择。
    TabRollback {
        attempt: u64,
        worktree: Option<RollbackWorktree>,
    },
    AttemptAbort {
        attempt: u64,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewSessionStartTransition {
    pub state: NewSessionStartState,
    pub effects: Vec<NewSessionStartEffect>,
}

pub fn create_new_session_start_state() -> NewSessionStartState {
    NewSessionStartState::Idle { attempt: 0 }
}

pub fn transition_new_session_start(
    state: NewSessionStartState,
    event: NewSessionStartEvent,
) -> NewSessionStartTransition {
    if state == NewSessionStartState::Disposed {
        return unchanged(state);
    }

    if event == NewSessionStartEvent::Dispose {
        let effects = if active(&state) {
            vec![NewSessionStartEffect::AttemptAbort {
                attempt: attempt_of(&state),
            }]
        } else {
            Vec::new()
        };
        return changed(NewSessionStartState::Disposed, effects);
    }

    if let NewSessionStartEvent::Start {
        session_id,
        workspace,
        mcp,
        toggling,
    } = event
    {
        return start(state, session_id, workspace, mcp, toggling);
    }

    let attempt = event_attempt(&event);
    if !active(&state) || attempt != attempt_of(&state) {
        return unchanged(state);
    }

    match (state, event) {
        (
            NewSessionStartState::Worktree {
                attempt,
                session_id,
                mcp,
            },
            NewSessionStartEvent::WorktreeCreated { directory, .. },
        ) => prepare(
            Target {
                attempt,
                session_id,
                directory,
                created: true,
                mcp,
            },
            false,
        ),
        (
            NewSessionStartState::Worktree { attempt, .. },
            NewSessionStartEvent::WorktreeFailed { message, .. },
        ) => rollback(
            ActiveState::Worktree { attempt },
            Some((ToastTitle::WorktreeCreateFailed, message)),
        ),
        (
            NewSessionStartState::Mcp {
                attempt,
                session_id,
                directory,
                created,
                mcp,
            },
            NewSessionStartEvent::McpPrepared { .. },
        ) => create(Target {
            attempt,
            session_id,
            directory,
            created,
            mcp,
        }),
        (
            NewSessionStartState::Mcp {
                attempt,
                directory,
                created,
                mcp,
                ..
            },
            NewSessionStartEvent::McpFailed { .. },
        ) => rollback(
            ActiveState::Ready {
                attempt,
                directory,
                created,
                mcp,
            },
            None,
        ),
        (
            NewSessionStartState::Session {
                attempt,
                session_id,
                directory,
                ..
            },
            NewSessionStartEvent::SessionCreated { .. },
        ) => changed(
            NewSessionStartState::Started { attempt },
            vec![NewSessionStartEffect::SessionPromote {
                attempt,
                session_id,
                directory,
            }],
        ),
        (
            NewSessionStartState::Session {
                attempt,
                directory,
                created,
                mcp,
                ..
            },
            NewSessionStartEvent::SessionFailed { message, .. },
        ) => rollback(
            ActiveState::Ready {
                attempt,
                directory,
                created,
                mcp,
            },
            Some((ToastTitle::SessionCreateFailed, message)),
        ),
        (state, _) => unchanged(state),
    }
}

/// 待创建会话的目标（不含阶段标签前的共同字段）。
struct Target {
    attempt: u64,
    session_id: String,
    directory: String,
    created: bool,
    mcp: McpStates,
}

/// 回滚需要尝试号、目录、是否已创建工作树以及草稿保留的 MCP 选择。
enum ActiveState {
    Worktree {
        attempt: u64,
    },
    Ready {
        attempt: u64,
        directory: String,
        created: bool,
        mcp: McpStates,
    },
}

fn start(
    state: NewSessionStartState,
    session_id: String,
    workspace: NewSessionWorkspace,
    mcp: McpStates,
    toggling: bool,
) -> NewSessionStartTransition {
    let NewSessionStartState::Idle { attempt } = state else {
        return unchanged(state);
    };
    let attempt = attempt + 1;

    match workspace {
        NewSessionWorkspace::New {
            project_directory,
            branch,
        } => changed(
            NewSessionStartState::Worktree {
                attempt,
                session_id,
                mcp,
            },
            vec![NewSessionStartEffect::WorktreeCreate {
                attempt,
                project_directory,
                branch,
            }],
        ),
        NewSessionWorkspace::Existing { directory } => prepare(
            Target {
                attempt,
                session_id,
                directory,
                created: false,
                mcp,
            },
            toggling,
        ),
    }
}

/// 没有需要应用的 MCP 选择且没有进行中的切换时，跳过 MCP 准备。
fn prepare(target: Target, toggling: bool) -> NewSessionStartTransition {
    if !toggling && target.mcp.is_empty() {
        return create(target);
    }

    changed(
        NewSessionStartState::Mcp {
            attempt: target.attempt,
            session_id: target.session_id,
            directory: target.directory.clone(),
            created: target.created,
            mcp: target.mcp.clone(),
        },
        vec![NewSessionStartEffect::McpPrepare {
            attempt: target.attempt,
            directory: target.directory,
            mcp: target.mcp,
        }],
    )
}

fn create(target: Target) -> NewSessionStartTransition {
    let directory = target.directory.clone();
    changed(
        NewSessionStartState::Session {
            attempt: target.attempt,
            session_id: target.session_id.clone(),
            directory: directory.clone(),
            created: target.created,
            mcp: target.mcp,
        },
        vec![NewSessionStartEffect::SessionCreate {
            attempt: target.attempt,
            session_id: target.session_id,
            directory,
        }],
    )
}

fn rollback(
    state: ActiveState,
    toast: Option<(ToastTitle, String)>,
) -> NewSessionStartTransition {
    let attempt = match &state {
        ActiveState::Worktree { attempt } | ActiveState::Ready { attempt, .. } => *attempt,
    };

    let mut effects = Vec::new();
    if let Some((title, message)) = toast {
        effects.push(NewSessionStartEffect::Toast {
            attempt,
            title,
            message,
        });
    }
    // 回滚保留本次已创建的工作树目录与其 MCP 选择。
    let worktree = match state {
        ActiveState::Worktree { .. } => None,
        ActiveState::Ready {
            directory,
            created: true,
            mcp,
            ..
        } => Some(RollbackWorktree { directory, mcp }),
        ActiveState::Ready { .. } => None,
    };
    effects.push(NewSessionStartEffect::TabRollback { attempt, worktree });

    changed(NewSessionStartState::Idle { attempt }, effects)
}

fn active(state: &NewSessionStartState) -> bool {
    matches!(
        state,
        NewSessionStartState::Worktree { .. }
            | NewSessionStartState::Mcp { .. }
            | NewSessionStartState::Session { .. }
    )
}

fn attempt_of(state: &NewSessionStartState) -> u64 {
    match state {
        NewSessionStartState::Idle { attempt }
        | NewSessionStartState::Worktree { attempt, .. }
        | NewSessionStartState::Mcp { attempt, .. }
        | NewSessionStartState::Session { attempt, .. }
        | NewSessionStartState::Started { attempt } => *attempt,
        NewSessionStartState::Disposed => 0,
    }
}

fn event_attempt(event: &NewSessionStartEvent) -> u64 {
    match event {
        NewSessionStartEvent::WorktreeCreated { attempt, .. }
        | NewSessionStartEvent::WorktreeFailed { attempt, .. }
        | NewSessionStartEvent::McpPrepared { attempt }
        | NewSessionStartEvent::McpFailed { attempt }
        | NewSessionStartEvent::SessionCreated { attempt }
        | NewSessionStartEvent::SessionFailed { attempt, .. } => *attempt,
        NewSessionStartEvent::Start { .. } | NewSessionStartEvent::Dispose => 0,
    }
}

fn changed(
    state: NewSessionStartState,
    effects: Vec<NewSessionStartEffect>,
) -> NewSessionStartTransition {
    NewSessionStartTransition { state, effects }
}

fn unchanged(state: NewSessionStartState) -> NewSessionStartTransition {
    NewSessionStartTransition {
        state,
        effects: Vec::new(),
    }
}

/// 待创建会话标签的状态行。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewSessionStartView {
    pub status: &'static str,
    pub preparing_mcp: bool,
}

pub fn view_new_session_start(state: &NewSessionStartState) -> NewSessionStartView {
    NewSessionStartView {
        status: match state {
            NewSessionStartState::Worktree { .. } => "session.new.worktree.creating",
            _ => "session.new.starting",
        },
        preparing_mcp: matches!(state, NewSessionStartState::Mcp { .. }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session_id() -> String {
        "ses_0123456789abcdefghijklmnop".to_string()
    }

    fn main_workspace() -> NewSessionWorkspace {
        NewSessionWorkspace::Existing {
            directory: "/repo".to_string(),
        }
    }

    fn fresh_workspace() -> NewSessionWorkspace {
        NewSessionWorkspace::New {
            project_directory: "/repo".to_string(),
            branch: Some("dev".to_string()),
        }
    }

    fn mcp(entries: &[(&str, bool)]) -> McpStates {
        entries
            .iter()
            .map(|(key, value)| (key.to_string(), *value))
            .collect()
    }

    fn start(workspace: NewSessionWorkspace, states: &[(&str, bool)], toggling: bool) -> NewSessionStartEvent {
        NewSessionStartEvent::Start {
            session_id: session_id(),
            workspace,
            mcp: mcp(states),
            toggling,
        }
    }

    struct Replay {
        state: NewSessionStartState,
        steps: Vec<(&'static str, Vec<&'static str>)>,
        effects: Vec<NewSessionStartEffect>,
    }

    fn state_type(state: &NewSessionStartState) -> &'static str {
        match state {
            NewSessionStartState::Idle { .. } => "idle",
            NewSessionStartState::Worktree { .. } => "worktree",
            NewSessionStartState::Mcp { .. } => "mcp",
            NewSessionStartState::Session { .. } => "session",
            NewSessionStartState::Started { .. } => "started",
            NewSessionStartState::Disposed => "disposed",
        }
    }

    fn effect_type(effect: &NewSessionStartEffect) -> &'static str {
        match effect {
            NewSessionStartEffect::WorktreeCreate { .. } => "worktree.create",
            NewSessionStartEffect::McpPrepare { .. } => "mcp.prepare",
            NewSessionStartEffect::SessionCreate { .. } => "session.create",
            NewSessionStartEffect::SessionPromote { .. } => "session.promote",
            NewSessionStartEffect::Toast { .. } => "toast",
            NewSessionStartEffect::TabRollback { .. } => "tab.rollback",
            NewSessionStartEffect::AttemptAbort { .. } => "attempt.abort",
        }
    }

    fn replay_from(events: Vec<NewSessionStartEvent>, from: NewSessionStartState) -> Replay {
        let mut state = from;
        let mut steps = Vec::new();
        let mut effects = Vec::new();
        for event in events {
            let result = transition_new_session_start(state, event);
            state = result.state;
            steps.push((
                state_type(&state),
                result.effects.iter().map(effect_type).collect(),
            ));
            effects.extend(result.effects);
        }
        Replay {
            state,
            steps,
            effects,
        }
    }

    fn replay(events: Vec<NewSessionStartEvent>) -> Replay {
        replay_from(events, create_new_session_start_state())
    }

    #[test]
    fn failed_session_create_rolls_back_to_draft_instead_of_promoting() {
        let result = replay(vec![
            start(main_workspace(), &[], false),
            NewSessionStartEvent::SessionFailed {
                attempt: 1,
                message: "Session creation failed".to_string(),
            },
        ]);

        assert_eq!(
            result.steps,
            vec![
                ("session", vec!["session.create"]),
                ("idle", vec!["toast", "tab.rollback"]),
            ]
        );
        assert_eq!(
            result.effects[1],
            NewSessionStartEffect::Toast {
                attempt: 1,
                title: ToastTitle::SessionCreateFailed,
                message: "Session creation failed".to_string(),
            }
        );
        assert_eq!(
            result.effects[2],
            NewSessionStartEffect::TabRollback {
                attempt: 1,
                worktree: None,
            }
        );

        // 重试是新的 attempt，只有已创建的会话才会被提升。
        let retry = replay_from(
            vec![
                start(main_workspace(), &[], false),
                NewSessionStartEvent::SessionCreated { attempt: 2 },
            ],
            result.state,
        );
        assert_eq!(
            retry.steps,
            vec![
                ("session", vec!["session.create"]),
                ("started", vec!["session.promote"]),
            ]
        );
    }

    #[test]
    fn starts_session_in_each_workspace_and_mcp_configuration() {
        let cases: Vec<(Vec<NewSessionStartEvent>, Vec<(&'static str, Vec<&'static str>)>)> = vec![
            (
                vec![
                    start(main_workspace(), &[], false),
                    NewSessionStartEvent::SessionCreated { attempt: 1 },
                ],
                vec![
                    ("session", vec!["session.create"]),
                    ("started", vec!["session.promote"]),
                ],
            ),
            (
                vec![
                    start(main_workspace(), &[("figma", true)], false),
                    NewSessionStartEvent::McpPrepared { attempt: 1 },
                    NewSessionStartEvent::SessionCreated { attempt: 1 },
                ],
                vec![
                    ("mcp", vec!["mcp.prepare"]),
                    ("session", vec!["session.create"]),
                    ("started", vec!["session.promote"]),
                ],
            ),
            (
                vec![
                    start(main_workspace(), &[], true),
                    NewSessionStartEvent::McpPrepared { attempt: 1 },
                    NewSessionStartEvent::SessionCreated { attempt: 1 },
                ],
                vec![
                    ("mcp", vec!["mcp.prepare"]),
                    ("session", vec!["session.create"]),
                    ("started", vec!["session.promote"]),
                ],
            ),
            (
                vec![
                    start(fresh_workspace(), &[], false),
                    NewSessionStartEvent::WorktreeCreated {
                        attempt: 1,
                        directory: "/wt".to_string(),
                    },
                    NewSessionStartEvent::SessionCreated { attempt: 1 },
                ],
                vec![
                    ("worktree", vec!["worktree.create"]),
                    ("session", vec!["session.create"]),
                    ("started", vec!["session.promote"]),
                ],
            ),
            (
                vec![
                    start(fresh_workspace(), &[("figma", true)], false),
                    NewSessionStartEvent::WorktreeCreated {
                        attempt: 1,
                        directory: "/wt".to_string(),
                    },
                    NewSessionStartEvent::McpPrepared { attempt: 1 },
                    NewSessionStartEvent::SessionCreated { attempt: 1 },
                ],
                vec![
                    ("worktree", vec!["worktree.create"]),
                    ("mcp", vec!["mcp.prepare"]),
                    ("session", vec!["session.create"]),
                    ("started", vec!["session.promote"]),
                ],
            ),
        ];

        for (events, expected) in cases {
            assert_eq!(replay(events).steps, expected);
        }
    }

    #[test]
    fn new_worktree_creates_session_in_created_directory() {
        let result = replay(vec![
            start(fresh_workspace(), &[], false),
            NewSessionStartEvent::WorktreeCreated {
                attempt: 1,
                directory: "/wt".to_string(),
            },
        ]);

        assert_eq!(
            result.effects,
            vec![
                NewSessionStartEffect::WorktreeCreate {
                    attempt: 1,
                    project_directory: "/repo".to_string(),
                    branch: Some("dev".to_string()),
                },
                NewSessionStartEffect::SessionCreate {
                    attempt: 1,
                    session_id: session_id(),
                    directory: "/wt".to_string(),
                },
            ]
        );
    }

    #[test]
    fn failures_roll_back_and_keep_created_worktree_for_draft() {
        // worktree 创建失败。
        let result = replay(vec![
            start(fresh_workspace(), &[("figma", true)], false),
            NewSessionStartEvent::WorktreeFailed {
                attempt: 1,
                message: "No space".to_string(),
            },
        ]);
        assert_eq!(
            result.state,
            NewSessionStartState::Idle { attempt: 1 }
        );
        assert_eq!(
            result.effects,
            vec![
                NewSessionStartEffect::Toast {
                    attempt: 1,
                    title: ToastTitle::WorktreeCreateFailed,
                    message: "No space".to_string(),
                },
                NewSessionStartEffect::TabRollback {
                    attempt: 1,
                    worktree: None,
                },
            ]
        );

        // MCP 准备失败：已有检出。
        let events = vec![
            start(main_workspace(), &[("figma", true)], false),
            NewSessionStartEvent::McpFailed { attempt: 1 },
        ];
        let result = replay_from(
            events[1..].to_vec(),
            replay(events[..1].to_vec()).state,
        );
        assert_eq!(result.state, NewSessionStartState::Idle { attempt: 1 });
        assert_eq!(
            result.effects,
            vec![NewSessionStartEffect::TabRollback {
                attempt: 1,
                worktree: None,
            }]
        );

        // MCP 准备失败：已创建工作树，回滚保留工作树与 MCP 选择。
        let prefix = vec![
            start(fresh_workspace(), &[("figma", true)], false),
            NewSessionStartEvent::WorktreeCreated {
                attempt: 1,
                directory: "/wt".to_string(),
            },
        ];
        let state = replay(prefix.clone()).state;
        let result = replay_from(
            vec![NewSessionStartEvent::McpFailed { attempt: 1 }],
            state,
        );
        assert_eq!(
            result.effects,
            vec![NewSessionStartEffect::TabRollback {
                attempt: 1,
                worktree: Some(RollbackWorktree {
                    directory: "/wt".to_string(),
                    mcp: mcp(&[("figma", true)]),
                }),
            }]
        );

        // 会话创建失败：已创建工作树。
        let prefix = vec![
            start(fresh_workspace(), &[("figma", true)], false),
            NewSessionStartEvent::WorktreeCreated {
                attempt: 1,
                directory: "/wt".to_string(),
            },
            NewSessionStartEvent::McpPrepared { attempt: 1 },
        ];
        let state = replay(prefix.clone()).state;
        let result = replay_from(
            vec![NewSessionStartEvent::SessionFailed {
                attempt: 1,
                message: "Denied".to_string(),
            }],
            state,
        );
        assert_eq!(result.state, NewSessionStartState::Idle { attempt: 1 });
        assert_eq!(
            result.effects,
            vec![
                NewSessionStartEffect::Toast {
                    attempt: 1,
                    title: ToastTitle::SessionCreateFailed,
                    message: "Denied".to_string(),
                },
                NewSessionStartEffect::TabRollback {
                    attempt: 1,
                    worktree: Some(RollbackWorktree {
                        directory: "/wt".to_string(),
                        mcp: mcp(&[("figma", true)]),
                    }),
                },
            ]
        );
    }

    #[test]
    fn ignores_results_from_earlier_attempts() {
        let state = replay(vec![
            start(fresh_workspace(), &[], false),
            NewSessionStartEvent::WorktreeFailed {
                attempt: 1,
                message: "No space".to_string(),
            },
            start(fresh_workspace(), &[("figma", true)], false),
            NewSessionStartEvent::WorktreeCreated {
                attempt: 2,
                directory: "/wt".to_string(),
            },
        ])
        .state;
        assert!(matches!(
            state,
            NewSessionStartState::Mcp { attempt: 2, .. }
        ));

        let stale = vec![
            NewSessionStartEvent::WorktreeCreated {
                attempt: 1,
                directory: "/stale".to_string(),
            },
            NewSessionStartEvent::WorktreeFailed {
                attempt: 1,
                message: "late".to_string(),
            },
            NewSessionStartEvent::McpPrepared { attempt: 1 },
            NewSessionStartEvent::McpFailed { attempt: 1 },
            NewSessionStartEvent::SessionCreated { attempt: 1 },
            NewSessionStartEvent::SessionFailed {
                attempt: 1,
                message: "late".to_string(),
            },
        ];
        for event in stale {
            let result = transition_new_session_start(state.clone(), event);
            assert_eq!(result.state, state);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn accepts_start_only_while_idle() {
        let states = vec![
            replay(vec![start(fresh_workspace(), &[], false)]).state,
            replay(vec![start(main_workspace(), &[("figma", true)], false)]).state,
            replay(vec![start(main_workspace(), &[], false)]).state,
            replay(vec![
                start(main_workspace(), &[], false),
                NewSessionStartEvent::SessionCreated { attempt: 1 },
            ])
            .state,
            replay(vec![NewSessionStartEvent::Dispose]).state,
        ];
        for state in states {
            let result =
                transition_new_session_start(state.clone(), start(main_workspace(), &[], false));
            assert_eq!(result.state, state);
            assert!(result.effects.is_empty());
        }
    }

    #[test]
    fn dispose_aborts_active_attempt_and_ends_machine() {
        let active = replay(vec![
            start(main_workspace(), &[], false),
            NewSessionStartEvent::Dispose,
        ]);
        assert_eq!(
            active.effects.last(),
            Some(&NewSessionStartEffect::AttemptAbort { attempt: 1 })
        );
        assert!(replay(vec![NewSessionStartEvent::Dispose])
            .effects
            .is_empty());

        let finished = replay(vec![
            start(main_workspace(), &[], false),
            NewSessionStartEvent::SessionCreated { attempt: 1 },
            NewSessionStartEvent::Dispose,
        ]);
        assert_eq!(finished.steps.last(), Some(&("disposed", vec![])));

        let disposed = active.state;
        let result = transition_new_session_start(
            disposed.clone(),
            NewSessionStartEvent::SessionCreated { attempt: 1 },
        );
        assert_eq!(result.state, disposed);
        assert!(result.effects.is_empty());
    }

    #[test]
    fn view_names_worktree_creation_and_mcp_preparation() {
        let states = [
            replay(vec![start(fresh_workspace(), &[("figma", true)], false)]).state,
            replay(vec![
                start(fresh_workspace(), &[("figma", true)], false),
                NewSessionStartEvent::WorktreeCreated {
                    attempt: 1,
                    directory: "/wt".to_string(),
                },
            ])
            .state,
            replay(vec![start(main_workspace(), &[], false)]).state,
            create_new_session_start_state(),
        ];
        let views: Vec<(&str, bool)> = states
            .iter()
            .map(|state| {
                let view = view_new_session_start(state);
                (view.status, view.preparing_mcp)
            })
            .collect();
        assert_eq!(
            views,
            vec![
                ("session.new.worktree.creating", false),
                ("session.new.starting", true),
                ("session.new.starting", false),
                ("session.new.starting", false),
            ]
        );
    }
}
