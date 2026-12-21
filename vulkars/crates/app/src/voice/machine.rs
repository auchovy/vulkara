//! 语音的三个纯状态机：通话、委派与回复播报。
//! 对应 Electron `packages/app/src/voice/{call-machine,machine,reply-machine}.ts`。

use std::collections::BTreeMap;

pub use super::model::{HeardReply, ToolCall, VoiceEvent, VoiceFailureReason, VoiceSpeaker};
use super::model::VoiceReply;

// ---------------------------------------------------------------------------
// 通话状态机（call-machine.ts）
// ---------------------------------------------------------------------------

/// 限制模块加载、麦克风授权、活跃通话 IPC 与 WebRTC 加入的总时长；高于加入自身的 35 秒超时。
pub const CONNECT_TIMEOUT: u64 = 45_000;

/// 限制拆除时长，之后才能再次呼叫；高于传输层 1 秒的关闭握手。
pub const END_TIMEOUT: u64 = 2_000;

/// 面板里保留的最多字幕条数。
pub const MAX_CAPTIONS: usize = 4;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VoiceCaption {
    pub utterance: u64,
    pub speaker: VoiceSpeaker,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VoiceViewedSession {
    pub id: String,
    pub title: Option<String>,
}

/// 通话从呼叫到挂断期间跨掉线、重新加入保留的数据。
struct CallSeed<TCtx> {
    attempt: u64,
    server: String,
    ctx: TCtx,
    viewing: VoiceViewedSession,
    muted: bool,
    captions: Vec<VoiceCaption>,
}

/// 一次语音通话的生命周期。
#[derive(Clone, Debug, PartialEq)]
pub enum VoiceCallState<TCtx = ()> {
    Idle {
        attempt: u64,
    },
    /// `joined` 是交给后端的会话；连接中切换导航时，连接成功后同步过去。
    Connecting {
        attempt: u64,
        server: String,
        ctx: TCtx,
        viewing: VoiceViewedSession,
        joined: VoiceViewedSession,
        muted: bool,
        captions: Vec<VoiceCaption>,
    },
    Connected {
        attempt: u64,
        server: String,
        ctx: TCtx,
        viewing: VoiceViewedSession,
        muted: bool,
        captions: Vec<VoiceCaption>,
        level: f64,
    },
    Dropped {
        attempt: u64,
        server: String,
        ctx: TCtx,
        viewing: VoiceViewedSession,
        muted: bool,
        captions: Vec<VoiceCaption>,
        failure: VoiceFailureReason,
    },
    /// 已按下挂断；在上一通电话的音频与 IPC 释放之前，呼叫保持不可用。
    Ending {
        attempt: u64,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum VoiceCallEvent<TCtx = ()> {
    Start {
        server: String,
        ctx: TCtx,
        session: VoiceViewedSession,
    },
    Rejoin,
    End,
    Disposed,
    MuteToggled,
    SessionViewed {
        server: String,
        session: VoiceViewedSession,
    },
    ConnectSucceeded {
        attempt: u64,
    },
    ConnectFailed {
        attempt: u64,
        failure: VoiceFailureReason,
    },
    ConnectTimeout {
        attempt: u64,
    },
    /// 传输关闭，或在它上面发送失败。
    CallDropped {
        attempt: u64,
        failure: VoiceFailureReason,
    },
    LevelUpdated {
        attempt: u64,
        mic: f64,
        speaker: f64,
    },
    CaptionUpdated {
        attempt: u64,
        utterance: u64,
        speaker: VoiceSpeaker,
        text: String,
    },
    EndSettled {
        attempt: u64,
    },
    EndTimeout {
        attempt: u64,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum VoiceCallEffect<TCtx = ()> {
    /// 打开传输；驱动层派发 `connect.succeeded` 或 `connect.failed`，并在 `timeout` 后派发 `connect.timeout`。
    Connect {
        attempt: u64,
        server: String,
        ctx: TCtx,
        viewing: VoiceViewedSession,
        muted: bool,
        timeout: u64,
    },
    /// 传输已就绪；`sync` 是连接期间用户切到的会话。
    Activate {
        attempt: u64,
        sync: Option<VoiceViewedSession>,
    },
    Instructions {
        attempt: u64,
        viewing: VoiceViewedSession,
    },
    Mute {
        attempt: u64,
        muted: bool,
    },
    /// 关闭掉线尝试的传输；通话保留无委派的状态供重新加入使用。
    Disconnect {
        attempt: u64,
    },
    /// 释放整通电话；完成后派发 `end.settled`，或在 `timeout` 后派发 `end.timeout`。
    Teardown {
        attempt: u64,
        timeout: u64,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct VoiceCallTransition<TCtx = ()> {
    pub state: VoiceCallState<TCtx>,
    pub effects: Vec<VoiceCallEffect<TCtx>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct VoiceCallView {
    pub can_start: bool,
    pub panel_open: bool,
    pub connecting: bool,
    pub can_mute: bool,
    pub can_rejoin: bool,
    pub muted: bool,
    pub level: f64,
    pub title: String,
    pub failure: Option<VoiceFailureReason>,
    pub captions: Vec<VoiceCaption>,
    pub latest_caption: Option<VoiceCaption>,
}

pub fn create_voice_call_state<TCtx>() -> VoiceCallState<TCtx> {
    VoiceCallState::Idle { attempt: 0 }
}

pub fn transition_voice_call<TCtx: Clone>(
    state: VoiceCallState<TCtx>,
    event: VoiceCallEvent<TCtx>,
) -> VoiceCallTransition<TCtx> {
    match event {
        VoiceCallEvent::Start {
            server,
            ctx,
            session,
        } => {
            let VoiceCallState::Idle { attempt } = &state else {
                return unchanged_call(state);
            };
            connect_call(CallSeed {
                attempt: attempt + 1,
                server,
                ctx,
                viewing: session,
                muted: false,
                captions: Vec::new(),
            })
        }
        VoiceCallEvent::Rejoin => match state {
            VoiceCallState::Dropped {
                attempt,
                server,
                ctx,
                viewing,
                muted,
                captions,
                failure: _,
            } => connect_call(CallSeed {
                attempt: attempt + 1,
                server,
                ctx,
                viewing,
                muted,
                captions,
            }),
            other => unchanged_call(other),
        },
        VoiceCallEvent::End => match state {
            other @ (VoiceCallState::Idle { .. } | VoiceCallState::Ending { .. }) => {
                unchanged_call(other)
            }
            other => {
                let attempt = active_attempt(&other).unwrap_or(0) + 1;
                VoiceCallTransition {
                    state: VoiceCallState::Ending { attempt },
                    effects: vec![VoiceCallEffect::Teardown {
                        attempt,
                        timeout: END_TIMEOUT,
                    }],
                }
            }
        },
        VoiceCallEvent::Disposed => match state {
            other @ VoiceCallState::Idle { .. } => unchanged_call(other),
            VoiceCallState::Ending { attempt } => VoiceCallTransition {
                state: VoiceCallState::Idle {
                    attempt: attempt + 1,
                },
                effects: Vec::new(),
            },
            other => {
                let attempt = active_attempt(&other).unwrap_or(0) + 1;
                VoiceCallTransition {
                    state: VoiceCallState::Idle { attempt },
                    effects: vec![VoiceCallEffect::Teardown {
                        attempt,
                        timeout: END_TIMEOUT,
                    }],
                }
            }
        },
        VoiceCallEvent::EndSettled { attempt: event_attempt }
        | VoiceCallEvent::EndTimeout { attempt: event_attempt } => match state {
            VoiceCallState::Ending { attempt } if attempt == event_attempt => VoiceCallTransition {
                state: VoiceCallState::Idle { attempt },
                effects: Vec::new(),
            },
            other => unchanged_call(other),
        },
        VoiceCallEvent::SessionViewed { server, session } => {
            let blocked = match &state {
                VoiceCallState::Idle { .. } | VoiceCallState::Ending { .. } => true,
                VoiceCallState::Connecting {
                    server: current,
                    viewing,
                    ..
                }
                | VoiceCallState::Connected {
                    server: current,
                    viewing,
                    ..
                }
                | VoiceCallState::Dropped {
                    server: current,
                    viewing,
                    ..
                } => current != &server || same_session(viewing, &session),
            };
            if blocked {
                return unchanged_call(state);
            }
            match state {
                VoiceCallState::Connected {
                    attempt,
                    server: current_server,
                    ctx,
                    viewing: _,
                    muted,
                    captions,
                    level,
                } => VoiceCallTransition {
                    state: VoiceCallState::Connected {
                        attempt,
                        server: current_server,
                        ctx,
                        viewing: session.clone(),
                        muted,
                        captions,
                        level,
                    },
                    effects: vec![VoiceCallEffect::Instructions {
                        attempt,
                        viewing: session,
                    }],
                },
                VoiceCallState::Connecting {
                    attempt,
                    server: current_server,
                    ctx,
                    viewing: _,
                    joined,
                    muted,
                    captions,
                } => VoiceCallTransition {
                    state: VoiceCallState::Connecting {
                        attempt,
                        server: current_server,
                        ctx,
                        viewing: session,
                        joined,
                        muted,
                        captions,
                    },
                    effects: Vec::new(),
                },
                VoiceCallState::Dropped {
                    attempt,
                    server: current_server,
                    ctx,
                    viewing: _,
                    muted,
                    captions,
                    failure,
                } => VoiceCallTransition {
                    state: VoiceCallState::Dropped {
                        attempt,
                        server: current_server,
                        ctx,
                        viewing: session,
                        muted,
                        captions,
                        failure,
                    },
                    effects: Vec::new(),
                },
                other => unchanged_call(other),
            }
        }
        VoiceCallEvent::MuteToggled => match state {
            VoiceCallState::Connected {
                attempt,
                server,
                ctx,
                viewing,
                muted,
                captions,
                level,
            } => {
                let next_muted = !muted;
                VoiceCallTransition {
                    state: VoiceCallState::Connected {
                        attempt,
                        server,
                        ctx,
                        viewing,
                        muted: next_muted,
                        captions,
                        level,
                    },
                    effects: vec![VoiceCallEffect::Mute {
                        attempt,
                        muted: next_muted,
                    }],
                }
            }
            other => unchanged_call(other),
        },
        VoiceCallEvent::ConnectSucceeded {
            attempt: event_attempt,
        } => {
            let Some(current) = active_attempt(&state) else {
                return unchanged_call(state);
            };
            if current != event_attempt {
                return unchanged_call(state);
            }
            match state {
                VoiceCallState::Connecting {
                    attempt,
                    server,
                    ctx,
                    viewing,
                    joined,
                    muted,
                    captions,
                } => {
                    let sync = if same_session(&joined, &viewing) {
                        None
                    } else {
                        Some(viewing.clone())
                    };
                    VoiceCallTransition {
                        state: VoiceCallState::Connected {
                            attempt,
                            server,
                            ctx,
                            viewing,
                            muted,
                            captions,
                            level: 0.0,
                        },
                        effects: vec![VoiceCallEffect::Activate { attempt, sync }],
                    }
                }
                other => unchanged_call(other),
            }
        }
        VoiceCallEvent::ConnectFailed {
            attempt: event_attempt,
            failure,
        } => {
            let Some(current) = active_attempt(&state) else {
                return unchanged_call(state);
            };
            if current != event_attempt {
                return unchanged_call(state);
            }
            if matches!(&state, VoiceCallState::Connecting { .. }) {
                drop_call(state, failure)
            } else {
                unchanged_call(state)
            }
        }
        VoiceCallEvent::ConnectTimeout {
            attempt: event_attempt,
        } => {
            let Some(current) = active_attempt(&state) else {
                return unchanged_call(state);
            };
            if current != event_attempt {
                return unchanged_call(state);
            }
            if matches!(&state, VoiceCallState::Connecting { .. }) {
                drop_call(state, VoiceFailureReason::Connection)
            } else {
                unchanged_call(state)
            }
        }
        VoiceCallEvent::CallDropped {
            attempt: event_attempt,
            failure,
        } => {
            let Some(current) = active_attempt(&state) else {
                return unchanged_call(state);
            };
            if current != event_attempt {
                return unchanged_call(state);
            }
            // 第一个失败胜出：它引起的关闭会让加入与后续发送也失败。
            if matches!(&state, VoiceCallState::Dropped { .. }) {
                return unchanged_call(state);
            }
            drop_call(state, failure)
        }
        VoiceCallEvent::LevelUpdated {
            attempt: event_attempt,
            mic,
            speaker,
        } => {
            let Some(current) = active_attempt(&state) else {
                return unchanged_call(state);
            };
            if current != event_attempt {
                return unchanged_call(state);
            }
            let VoiceCallState::Connected { muted, level, .. } = &state else {
                return unchanged_call(state);
            };
            let next_level = {
                let raw = if *muted { speaker } else { mic.max(speaker) };
                (raw * 5.0).min(1.0)
            };
            if next_level == *level {
                return unchanged_call(state);
            }
            let VoiceCallState::Connected {
                attempt,
                server,
                ctx,
                viewing,
                muted,
                captions,
                level: _,
            } = state
            else {
                unreachable!("上面已确认处于已连接状态");
            };
            VoiceCallTransition {
                state: VoiceCallState::Connected {
                    attempt,
                    server,
                    ctx,
                    viewing,
                    muted,
                    captions,
                    level: next_level,
                },
                effects: Vec::new(),
            }
        }
        VoiceCallEvent::CaptionUpdated {
            attempt: event_attempt,
            utterance,
            speaker,
            text,
        } => {
            let Some(current) = active_attempt(&state) else {
                return unchanged_call(state);
            };
            if current != event_attempt {
                return unchanged_call(state);
            }
            let captions = match &state {
                VoiceCallState::Connecting { captions, .. }
                | VoiceCallState::Connected { captions, .. } => captions.clone(),
                _ => return unchanged_call(state),
            };
            if text.is_empty() {
                return unchanged_call(state);
            }
            if let Some(last) = captions.last() {
                if last.utterance == utterance {
                    if last.text == text {
                        return unchanged_call(state);
                    }
                    let mut next_captions = captions.clone();
                    if let Some(last) = next_captions.last_mut() {
                        last.text = text;
                    }
                    return VoiceCallTransition {
                        state: replace_captions(state, next_captions),
                        effects: Vec::new(),
                    };
                }
            }
            let mut next_captions = captions.clone();
            next_captions.push(VoiceCaption {
                utterance,
                speaker,
                text,
            });
            if next_captions.len() > MAX_CAPTIONS {
                let excess = next_captions.len() - MAX_CAPTIONS;
                next_captions.drain(0..excess);
            }
            VoiceCallTransition {
                state: replace_captions(state, next_captions),
                effects: Vec::new(),
            }
        }
    }
}

pub fn voice_call_view<TCtx>(state: &VoiceCallState<TCtx>) -> VoiceCallView {
    match state {
        VoiceCallState::Idle { .. } | VoiceCallState::Ending { .. } => VoiceCallView {
            can_start: matches!(state, VoiceCallState::Idle { .. }),
            panel_open: false,
            connecting: false,
            can_mute: false,
            can_rejoin: false,
            muted: false,
            level: 0.0,
            title: String::new(),
            failure: None,
            captions: Vec::new(),
            latest_caption: None,
        },
        VoiceCallState::Connecting {
            viewing,
            muted,
            captions,
            ..
        } => {
            let captions = captions.clone();
            let latest_caption = captions.last().cloned();
            VoiceCallView {
                can_start: false,
                panel_open: true,
                connecting: true,
                can_mute: false,
                can_rejoin: false,
                muted: *muted,
                level: 0.0,
                title: title_of(viewing),
                failure: None,
                captions,
                latest_caption,
            }
        }
        VoiceCallState::Connected {
            viewing,
            muted,
            captions,
            level,
            ..
        } => {
            let captions = captions.clone();
            let latest_caption = captions.last().cloned();
            VoiceCallView {
                can_start: false,
                panel_open: true,
                connecting: false,
                can_mute: true,
                can_rejoin: false,
                muted: *muted,
                level: *level,
                title: title_of(viewing),
                failure: None,
                captions,
                latest_caption,
            }
        }
        VoiceCallState::Dropped {
            viewing,
            muted,
            captions,
            failure,
            ..
        } => {
            let captions = captions.clone();
            let latest_caption = captions.last().cloned();
            VoiceCallView {
                can_start: false,
                panel_open: true,
                connecting: false,
                can_mute: false,
                can_rejoin: true,
                muted: *muted,
                level: 0.0,
                title: title_of(viewing),
                failure: Some(*failure),
                captions,
                latest_caption,
            }
        }
    }
}

/// 通话打开期间，语音视为正在屏幕上展示的会话。
pub fn viewed_session<TCtx>(state: &VoiceCallState<TCtx>) -> Option<&VoiceViewedSession> {
    match state {
        VoiceCallState::Idle { .. } | VoiceCallState::Ending { .. } => None,
        VoiceCallState::Connecting { viewing, .. }
        | VoiceCallState::Connected { viewing, .. }
        | VoiceCallState::Dropped { viewing, .. } => Some(viewing),
    }
}

pub fn is_muted<TCtx>(state: &VoiceCallState<TCtx>) -> bool {
    match state {
        VoiceCallState::Connecting { muted, .. }
        | VoiceCallState::Connected { muted, .. }
        | VoiceCallState::Dropped { muted, .. } => *muted,
        VoiceCallState::Idle { .. } | VoiceCallState::Ending { .. } => false,
    }
}

pub fn is_connecting<TCtx>(state: &VoiceCallState<TCtx>, attempt: u64) -> bool {
    matches!(state, VoiceCallState::Connecting { attempt: current, .. } if *current == attempt)
}

pub fn is_connected<TCtx>(state: &VoiceCallState<TCtx>) -> bool {
    matches!(state, VoiceCallState::Connected { .. })
}

fn title_of(viewing: &VoiceViewedSession) -> String {
    viewing
        .title
        .clone()
        .unwrap_or_else(|| viewing.id.clone())
}

fn same_session(a: &VoiceViewedSession, b: &VoiceViewedSession) -> bool {
    a.id == b.id && a.title == b.title
}

fn active_attempt<TCtx>(state: &VoiceCallState<TCtx>) -> Option<u64> {
    match state {
        VoiceCallState::Idle { .. } | VoiceCallState::Ending { .. } => None,
        VoiceCallState::Connecting { attempt, .. }
        | VoiceCallState::Connected { attempt, .. }
        | VoiceCallState::Dropped { attempt, .. } => Some(*attempt),
    }
}

fn connect_call<TCtx: Clone>(seed: CallSeed<TCtx>) -> VoiceCallTransition<TCtx> {
    let CallSeed {
        attempt,
        server,
        ctx,
        viewing,
        muted,
        captions,
    } = seed;
    let joined = viewing.clone();
    VoiceCallTransition {
        state: VoiceCallState::Connecting {
            attempt,
            server: server.clone(),
            ctx: ctx.clone(),
            viewing: viewing.clone(),
            joined,
            muted,
            captions,
        },
        effects: vec![VoiceCallEffect::Connect {
            attempt,
            server,
            ctx,
            viewing,
            muted,
            timeout: CONNECT_TIMEOUT,
        }],
    }
}

fn drop_call<TCtx>(
    state: VoiceCallState<TCtx>,
    failure: VoiceFailureReason,
) -> VoiceCallTransition<TCtx> {
    match state {
        VoiceCallState::Connecting {
            attempt,
            server,
            ctx,
            viewing,
            muted,
            captions,
            ..
        } => VoiceCallTransition {
            state: VoiceCallState::Dropped {
                attempt,
                server,
                ctx,
                viewing,
                muted,
                captions,
                failure,
            },
            effects: vec![VoiceCallEffect::Disconnect { attempt }],
        },
        VoiceCallState::Connected {
            attempt,
            server,
            ctx,
            viewing,
            muted,
            captions,
            ..
        } => VoiceCallTransition {
            state: VoiceCallState::Dropped {
                attempt,
                server,
                ctx,
                viewing,
                muted,
                captions,
                failure,
            },
            effects: vec![VoiceCallEffect::Disconnect { attempt }],
        },
        other => unchanged_call(other),
    }
}

fn replace_captions<TCtx>(
    state: VoiceCallState<TCtx>,
    captions: Vec<VoiceCaption>,
) -> VoiceCallState<TCtx> {
    match state {
        VoiceCallState::Connecting {
            attempt,
            server,
            ctx,
            viewing,
            joined,
            muted,
            ..
        } => VoiceCallState::Connecting {
            attempt,
            server,
            ctx,
            viewing,
            joined,
            muted,
            captions,
        },
        VoiceCallState::Connected {
            attempt,
            server,
            ctx,
            viewing,
            muted,
            level,
            ..
        } => VoiceCallState::Connected {
            attempt,
            server,
            ctx,
            viewing,
            muted,
            captions,
            level,
        },
        VoiceCallState::Dropped {
            attempt,
            server,
            ctx,
            viewing,
            muted,
            failure,
            ..
        } => VoiceCallState::Dropped {
            attempt,
            server,
            ctx,
            viewing,
            muted,
            captions,
            failure,
        },
        other => other,
    }
}

fn unchanged_call<TCtx>(state: VoiceCallState<TCtx>) -> VoiceCallTransition<TCtx> {
    VoiceCallTransition {
        state,
        effects: Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// 委派状态机（machine.ts）
// ---------------------------------------------------------------------------

pub const MAX_ROUNDS: u32 = 50;

/// 委派者从委派开始，或从工具输出恢复它开始，完成一次响应的时限。
pub const RESPONSE_TIMEOUT: u64 = 60_000;

/// 一轮里每个工具调用的时限；高于 `wait_for_session` 服务端 90 秒等待。
pub const TOOL_TIMEOUT: u64 = 100_000;

/// 一轮中超时仍未完成调用的输出。
pub const TIMED_OUT: &str =
    "{\"error\":\"Tool request timed out. Do not claim it succeeded or resend an uncertain admission.\"}";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolOutput {
    pub call_id: String,
    pub output: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DelegationPhase {
    /// 等待委派者响应结束，同时收集它发出的函数调用。
    Responding {
        attempt: u64,
        response_id: Option<String>,
        calls: Vec<ToolCall>,
    },
    /// 按顺序在本地运行上一轮响应的函数调用；Live 等待每个调用的输出。
    Running {
        attempt: u64,
        outputs: Vec<ToolOutput>,
        pending: Vec<String>,
    },
}

impl DelegationPhase {
    pub fn attempt(&self) -> u64 {
        match self {
            Self::Responding { attempt, .. } | Self::Running { attempt, .. } => *attempt,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Delegation {
    pub id: String,
    /// 工具默认操作的会话；`open_session` 会移动它。
    pub session_id: String,
    pub transcript: Vec<String>,
    pub rounds: u32,
    /// 该委派收到过的所有函数调用，避免重播的条目再次执行。
    pub call_ids: Vec<String>,
    pub phase: DelegationPhase,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct VoiceDelegationState {
    /// 上一个尝试编号。每个阶段取新编号，迟到的计时器或轮次会被忽略。
    pub seq: u64,
    /// 打开的委派，最旧在前。
    pub delegations: Vec<Delegation>,
    /// 已完成的响应；Live 可能重复终态事件。
    pub finished: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResponseOutcome {
    Completed,
    Failed,
    Incomplete,
    Cancelled,
}

impl ResponseOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Incomplete => "incomplete",
            Self::Cancelled => "cancelled",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VoiceDelegationEvent {
    DelegationCreated {
        id: String,
        session_id: String,
        transcript: Vec<String>,
    },
    /// 响应事件给出所属委派，或在 Live 不知道时留空。
    ResponseCreated {
        delegation_id: Option<String>,
        response_id: Option<String>,
    },
    ResponseCall {
        delegation_id: Option<String>,
        response_id: Option<String>,
        call: ToolCall,
    },
    ResponseFinished {
        delegation_id: Option<String>,
        response_id: Option<String>,
        outcome: ResponseOutcome,
    },
    /// 一轮中的一个调用完成；`session_id` 是之后工具的默认会话。
    ToolCompleted {
        id: String,
        attempt: u64,
        session_id: String,
        output: ToolOutput,
    },
    /// `channel_open` 表示计时器触发时 Live 数据通道还能否接收工具输出。
    DelegationTimeout {
        id: String,
        attempt: u64,
        channel_open: bool,
    },
    CallReset,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FinishOutcome {
    Answered,
    Discarded,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DelegationRequest {
    pub id: String,
    pub session_id: String,
    pub transcript: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VoiceDelegationEffect {
    /// 替换委派的计时器；触发时以该尝试编号派发 `delegation.timeout`。
    Deadline {
        id: String,
        attempt: u64,
        ms: u64,
    },
    /// 按顺序运行调用，并在每个调用完成时以该尝试编号派发 `tool.completed`。
    Round {
        id: String,
        attempt: u64,
        request: DelegationRequest,
        calls: Vec<ToolCall>,
    },
    /// 中止委派正在运行的工具；状态机已经忽略迟到的结果。
    Abort { id: String },
    /// 把输出发给 Live，并请求委派者继续。
    Outputs { outputs: Vec<ToolOutput> },
    /// 清除委派的计时器与工具。已回答的记录用尽；被丢弃的记录会再次提供。
    Finish { id: String, outcome: FinishOutcome },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VoiceDelegationTransition {
    pub state: VoiceDelegationState,
    pub effects: Vec<VoiceDelegationEffect>,
}

pub fn create_voice_delegation_state() -> VoiceDelegationState {
    VoiceDelegationState::default()
}

pub fn has_delegation(state: &VoiceDelegationState, id: &str) -> bool {
    state.delegations.iter().any(|delegation| delegation.id == id)
}

/// 只要还有委派打开，会话回复就等待，避免盖过它的回答。
pub fn delegating(state: &VoiceDelegationState) -> bool {
    !state.delegations.is_empty()
}

pub fn transition_voice_delegation(
    state: VoiceDelegationState,
    event: VoiceDelegationEvent,
) -> VoiceDelegationTransition {
    match event {
        VoiceDelegationEvent::DelegationCreated {
            id,
            session_id,
            transcript,
        } => {
            if has_delegation(&state, &id) {
                return unchanged_delegation(state);
            }
            let attempt = state.seq + 1;
            let mut next = state;
            next.seq = attempt;
            next.delegations.push(Delegation {
                id: id.clone(),
                session_id,
                transcript,
                rounds: 0,
                call_ids: Vec::new(),
                phase: DelegationPhase::Responding {
                    attempt,
                    response_id: None,
                    calls: Vec::new(),
                },
            });
            VoiceDelegationTransition {
                state: next,
                effects: vec![VoiceDelegationEffect::Deadline {
                    id,
                    attempt,
                    ms: RESPONSE_TIMEOUT,
                }],
            }
        }
        VoiceDelegationEvent::CallReset => {
            let mut next = state;
            let delegations = std::mem::take(&mut next.delegations);
            next.finished
                .extend(delegations.iter().filter_map(abandoned));
            let effects = delegations
                .iter()
                .map(|delegation| VoiceDelegationEffect::Finish {
                    id: delegation.id.clone(),
                    outcome: FinishOutcome::Discarded,
                })
                .collect();
            VoiceDelegationTransition {
                state: next,
                effects,
            }
        }
        VoiceDelegationEvent::DelegationTimeout {
            id,
            attempt,
            channel_open,
        } => {
            let Some(index) = state
                .delegations
                .iter()
                .position(|delegation| delegation.id == id)
            else {
                return unchanged_delegation(state);
            };
            let delegation = state.delegations[index].clone();
            if delegation.phase.attempt() != attempt {
                return unchanged_delegation(state);
            }
            if let DelegationPhase::Running {
                outputs, pending, ..
            } = &delegation.phase
            {
                if channel_open {
                    // Live 等待每个调用的输出；错误让委派者告诉用户，而不是永远等待。
                    // 已完成的调用保留真实输出，避免把已交付的消息报成不确定。
                    let mut combined = outputs.clone();
                    combined.extend(pending.iter().map(|call_id| ToolOutput {
                        call_id: call_id.clone(),
                        output: TIMED_OUT.to_string(),
                    }));
                    let mut resumed = resume_delegation(state, delegation.clone(), combined);
                    let mut effects = vec![VoiceDelegationEffect::Abort {
                        id: delegation.id.clone(),
                    }];
                    effects.extend(resumed.effects);
                    resumed.effects = effects;
                    return resumed;
                }
            }
            let mut next = state;
            if let Some(response_id) = abandoned(&delegation) {
                next.finished.push(response_id);
            }
            finish_delegation(next, &delegation, FinishOutcome::Discarded)
        }
        VoiceDelegationEvent::ToolCompleted {
            id,
            attempt,
            session_id,
            output,
        } => {
            let Some(index) = state
                .delegations
                .iter()
                .position(|delegation| delegation.id == id)
            else {
                return unchanged_delegation(state);
            };
            let found = state.delegations[index].clone();
            let DelegationPhase::Running {
                attempt: phase_attempt,
                pending,
                ..
            } = &found.phase
            else {
                return unchanged_delegation(state);
            };
            if *phase_attempt != attempt || !pending.contains(&output.call_id) {
                return unchanged_delegation(state);
            }
            let mut delegation = found;
            delegation.session_id = session_id;
            if let DelegationPhase::Running {
                outputs,
                pending,
                attempt: _,
            } = &mut delegation.phase
            {
                outputs.push(output.clone());
                pending.retain(|call_id| call_id != &output.call_id);
            }
            let remaining = match &delegation.phase {
                DelegationPhase::Running { outputs, .. } => outputs.clone(),
                DelegationPhase::Responding { .. } => unreachable!("上面已确认处于运行状态"),
            };
            let is_pending = matches!(&delegation.phase, DelegationPhase::Running { pending, .. } if !pending.is_empty());
            if is_pending {
                VoiceDelegationTransition {
                    state: replace_delegation(state, delegation),
                    effects: Vec::new(),
                }
            } else {
                resume_delegation(state, delegation, remaining)
            }
        }
        VoiceDelegationEvent::ResponseCreated {
            delegation_id,
            response_id,
        } => responded_delegation(
            state,
            ResponseEvent::Created {
                delegation_id,
                response_id,
            },
        ),
        VoiceDelegationEvent::ResponseCall {
            delegation_id,
            response_id,
            call,
        } => responded_delegation(
            state,
            ResponseEvent::Call {
                delegation_id,
                response_id,
                call,
            },
        ),
        VoiceDelegationEvent::ResponseFinished {
            delegation_id,
            response_id,
            outcome,
        } => responded_delegation(
            state,
            ResponseEvent::Finished {
                delegation_id,
                response_id,
                outcome,
            },
        ),
    }
}

/// 把 Live 事件映射为委派状态机事件，并从解码结果里取响应 ID。
pub fn response_event(event: &VoiceEvent) -> Option<VoiceDelegationEvent> {
    if event.event_type != "response.event" {
        return None;
    }
    let nested = event.event.as_ref()?;
    let routed_delegation = event.delegation_id.clone();
    let routed_response = nested
        .response
        .as_ref()
        .map(|response| response.id.clone())
        .or_else(|| nested.response_id.clone());
    match nested.event_type.as_str() {
        "response.created" => Some(VoiceDelegationEvent::ResponseCreated {
            delegation_id: routed_delegation,
            response_id: routed_response,
        }),
        "response.output_item.done" => {
            let item = nested.item.as_ref()?;
            if item.item_type != "function_call" {
                return None;
            }
            let call_id = item.call_id.clone().filter(|value| !value.is_empty())?;
            let name = item.name.clone().filter(|value| !value.is_empty())?;
            Some(VoiceDelegationEvent::ResponseCall {
                delegation_id: routed_delegation,
                response_id: routed_response,
                call: ToolCall {
                    call_id,
                    name,
                    arguments: item.arguments.clone().unwrap_or_else(|| "{}".to_string()),
                },
            })
        }
        other => {
            let outcome = match other {
                "response.completed" => ResponseOutcome::Completed,
                "response.failed" => ResponseOutcome::Failed,
                "response.incomplete" => ResponseOutcome::Incomplete,
                "response.cancelled" => ResponseOutcome::Cancelled,
                _ => return None,
            };
            Some(VoiceDelegationEvent::ResponseFinished {
                delegation_id: routed_delegation,
                response_id: routed_response,
                outcome,
            })
        }
    }
}

enum ResponseEvent {
    Created {
        delegation_id: Option<String>,
        response_id: Option<String>,
    },
    Call {
        delegation_id: Option<String>,
        response_id: Option<String>,
        call: ToolCall,
    },
    Finished {
        delegation_id: Option<String>,
        response_id: Option<String>,
        outcome: ResponseOutcome,
    },
}

impl ResponseEvent {
    fn delegation_id(&self) -> Option<&str> {
        match self {
            Self::Created { delegation_id, .. }
            | Self::Call { delegation_id, .. }
            | Self::Finished { delegation_id, .. } => delegation_id.as_deref(),
        }
    }

    fn response_id(&self) -> Option<&str> {
        match self {
            Self::Created { response_id, .. }
            | Self::Call { response_id, .. }
            | Self::Finished { response_id, .. } => response_id.as_deref(),
        }
    }
}

fn responded_delegation(
    state: VoiceDelegationState,
    event: ResponseEvent,
) -> VoiceDelegationTransition {
    let Some(delegation) = owner(&state, event.delegation_id(), event.response_id()) else {
        return unchanged_delegation(state);
    };
    let event_response = truthy(event.response_id());
    let mut phase = delegation.phase.clone();
    if let DelegationPhase::Responding { response_id, .. } = &mut phase {
        if response_id.is_none() {
            *response_id = event_response.clone();
        }
    }

    match event {
        ResponseEvent::Created { .. } => {
            let updated = Delegation { phase, ..delegation };
            VoiceDelegationTransition {
                state: replace_delegation(state, updated),
                effects: Vec::new(),
            }
        }
        ResponseEvent::Call { call, .. } => {
            if state
                .delegations
                .iter()
                .any(|item| item.call_ids.contains(&call.call_id))
            {
                return unchanged_delegation(state);
            }
            let calls = match &mut phase {
                DelegationPhase::Responding { calls, .. } => calls,
                DelegationPhase::Running { .. } => {
                    return unchanged_delegation(state);
                }
            };
            calls.push(call.clone());
            let updated = Delegation {
                call_ids: {
                    let mut ids = delegation.call_ids.clone();
                    ids.push(call.call_id);
                    ids
                },
                phase,
                ..delegation
            };
            VoiceDelegationTransition {
                state: replace_delegation(state, updated),
                effects: Vec::new(),
            }
        }
        ResponseEvent::Finished { outcome, .. } => {
            let key = match event.response_id() {
                Some(id) => id.to_string(),
                None => match &phase {
                    DelegationPhase::Responding { response_id, .. } => {
                        response_id.clone().unwrap_or_default()
                    }
                    DelegationPhase::Running { .. } => String::new(),
                },
            };
            if key.is_empty() {
                return unchanged_delegation(state);
            }
            if state.finished.iter().any(|finished| finished == &key) {
                return unchanged_delegation(state);
            }
            let mut next = state;
            next.finished.push(key);
            let calls = match &phase {
                DelegationPhase::Responding { calls, .. } => calls.clone(),
                DelegationPhase::Running { .. } => Vec::new(),
            };

            // 取消、失败或失控的响应只结束自己的委派；通话继续。
            if outcome != ResponseOutcome::Completed
                || (!calls.is_empty() && delegation.rounds >= MAX_ROUNDS)
            {
                return finish_delegation(next, &delegation, FinishOutcome::Discarded);
            }
            if calls.is_empty() {
                return finish_delegation(next, &delegation, FinishOutcome::Answered);
            }

            let attempt = next.seq + 1;
            next.seq = attempt;
            let pending = calls
                .iter()
                .map(|call| call.call_id.clone())
                .collect::<Vec<_>>();
            let updated = Delegation {
                rounds: delegation.rounds + 1,
                phase: DelegationPhase::Running {
                    attempt,
                    outputs: Vec::new(),
                    pending,
                },
                ..delegation.clone()
            };
            let next = replace_delegation(next, updated);
            VoiceDelegationTransition {
                state: next,
                effects: vec![
                    VoiceDelegationEffect::Deadline {
                        id: delegation.id.clone(),
                        attempt,
                        ms: calls.len() as u64 * TOOL_TIMEOUT,
                    },
                    VoiceDelegationEffect::Round {
                        id: delegation.id.clone(),
                        attempt,
                        request: DelegationRequest {
                            id: delegation.id.clone(),
                            session_id: delegation.session_id.clone(),
                            transcript: delegation.transcript.clone(),
                        },
                        calls,
                    },
                ],
            }
        }
    }
}

// 在响应结束前终止的委派，不能让该响应自由绑定到更新的委派上。
fn abandoned(delegation: &Delegation) -> Option<String> {
    match &delegation.phase {
        DelegationPhase::Responding {
            response_id: Some(response_id),
            ..
        } => Some(response_id.clone()),
        _ => None,
    }
}

fn resume_delegation(
    mut state: VoiceDelegationState,
    mut delegation: Delegation,
    outputs: Vec<ToolOutput>,
) -> VoiceDelegationTransition {
    let attempt = state.seq + 1;
    state.seq = attempt;
    delegation.phase = DelegationPhase::Responding {
        attempt,
        response_id: None,
        calls: Vec::new(),
    };
    let id = delegation.id.clone();
    let state = replace_delegation(state, delegation);
    VoiceDelegationTransition {
        state,
        effects: vec![
            VoiceDelegationEffect::Outputs { outputs },
            VoiceDelegationEffect::Deadline {
                id,
                attempt,
                ms: RESPONSE_TIMEOUT,
            },
        ],
    }
}

// 没有委派 ID 时，响应属于已经绑定它的委派，否则属于最旧且仍在等待响应的委派。
// 正在运行工具的委派还没有请求新的响应。
fn owner(
    state: &VoiceDelegationState,
    delegation_id: Option<&str>,
    response_id: Option<&str>,
) -> Option<Delegation> {
    if let Some(id) = truthy(delegation_id) {
        return state
            .delegations
            .iter()
            .find(|item| item.id == id && is_responding(item))
            .cloned();
    }
    let response_id = truthy(response_id);
    if let Some(id) = &response_id {
        if state.finished.iter().any(|finished| finished == id) {
            return None;
        }
    }
    let waiting: Vec<&Delegation> = state
        .delegations
        .iter()
        .filter(|item| is_responding(item))
        .collect();
    match response_id {
        None => waiting.first().map(|item| (*item).clone()),
        Some(id) => waiting
            .iter()
            .find(|item| match &item.phase {
                DelegationPhase::Responding {
                    response_id: Some(current),
                    ..
                } => current == &id,
                _ => false,
            })
            .map(|item| (*item).clone())
            .or_else(|| {
                waiting
                    .iter()
                    .find(|item| {
                        matches!(
                            &item.phase,
                            DelegationPhase::Responding {
                                response_id: None,
                                ..
                            }
                        )
                    })
                    .map(|item| (*item).clone())
            }),
    }
}

fn is_responding(delegation: &Delegation) -> bool {
    matches!(delegation.phase, DelegationPhase::Responding { .. })
}

fn truthy(value: Option<&str>) -> Option<String> {
    value
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn replace_delegation(
    mut state: VoiceDelegationState,
    delegation: Delegation,
) -> VoiceDelegationState {
    if let Some(existing) = state
        .delegations
        .iter_mut()
        .find(|item| item.id == delegation.id)
    {
        *existing = delegation;
    }
    state
}

fn finish_delegation(
    mut state: VoiceDelegationState,
    delegation: &Delegation,
    outcome: FinishOutcome,
) -> VoiceDelegationTransition {
    state
        .delegations
        .retain(|item| item.id != delegation.id);
    VoiceDelegationTransition {
        state,
        effects: vec![VoiceDelegationEffect::Finish {
            id: delegation.id.clone(),
            outcome,
        }],
    }
}

fn unchanged_delegation(state: VoiceDelegationState) -> VoiceDelegationTransition {
    VoiceDelegationTransition {
        state,
        effects: Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// 回复播报状态机（reply-machine.ts）
// ---------------------------------------------------------------------------

/// 限制单个会话的历史读取；挂起的读取会阻塞之后的全部播报。
pub const FETCH_TIMEOUT: u64 = 15_000;

/// 失败读取的首次重试等待；之后每次翻倍。
pub const RETRY_DELAY: u64 = 1_000;

/// 一个会话在等待下一个空闲事件前，最多重试的失败读取次数。
pub const MAX_RETRIES: u32 = 4;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VoiceReplyStatus {
    Idle,
    Fetching { session_id: String },
    /// 正在等待语音闸门放行下一条播报。
    Holding,
    Announcing,
    Backoff,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VoiceReplyState {
    pub status: VoiceReplyStatus,
    /// 每一步都取新编号，迟到的读取、计时器或播报会被忽略。
    pub attempt: u64,
    pub connected: bool,
    pub delegating: bool,
    /// 需要读取历史的会话，最旧在前。
    pub sessions: Vec<String>,
    /// 等待播报的回复，最旧在前。
    pub announcements: Vec<VoiceReply>,
    /// 每个会话连续失败的读取次数。
    pub failures: BTreeMap<String, u32>,
    /// 正在等待退避计时器的会话。
    pub retry: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VoiceReplyEvent {
    /// 通话传输已就绪；`session_ids` 是语音向其发送过工作的全部会话。
    CallConnected { session_ids: Vec<String> },
    CallDisconnected,
    /// 委派打开期间播报等待，避免盖过它的回答。
    DelegationsChanged { delegating: bool },
    SessionsDirty { session_ids: Vec<String> },
    /// 某次委派把这些回复朗读了出来。
    RepliesHeard { heard: Vec<HeardReply> },
    FetchSucceeded {
        attempt: u64,
        session_id: String,
        replies: Vec<VoiceReply>,
    },
    FetchFailed {
        attempt: u64,
        session_id: String,
    },
    GateOpened { attempt: u64 },
    RetryDue { attempt: u64 },
    AnnounceSucceeded { attempt: u64, reply: VoiceReply },
    Disposed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VoiceReplyEffect {
    /// 读取会话历史；驱动层派发 `fetch.succeeded` 或 `fetch.failed`，并在 `timeout` 后判为失败。
    Fetch {
        attempt: u64,
        session_id: String,
        timeout: u64,
    },
    FetchAbort,
    /// 语音闸门放行播报后派发 `gate.opened`。
    Hold { attempt: u64 },
    /// 在 `ms` 毫秒后派发 `retry.due`。
    Retry { attempt: u64, ms: u64 },
    /// 取消挂起的 `hold` 或 `retry`。
    WaitClear,
    /// 把回复作为 Live 评论发送；发送完成后派发 `announce.succeeded`。
    Announce { attempt: u64, reply: VoiceReply },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VoiceReplyTransition {
    pub state: VoiceReplyState,
    pub effects: Vec<VoiceReplyEffect>,
}

pub fn create_voice_reply_state(attempt: u64) -> VoiceReplyState {
    VoiceReplyState {
        status: VoiceReplyStatus::Idle,
        attempt,
        connected: false,
        delegating: false,
        sessions: Vec::new(),
        announcements: Vec::new(),
        failures: BTreeMap::new(),
        retry: Vec::new(),
    }
}

pub fn transition_voice_reply(
    state: VoiceReplyState,
    event: VoiceReplyEvent,
) -> VoiceReplyTransition {
    match event {
        VoiceReplyEvent::CallConnected { session_ids } => {
            if state.connected {
                return dirty_reply(state, &session_ids);
            }
            let mut next = state;
            next.connected = true;
            enqueue_reply(&mut next, &session_ids);
            advance_reply(next, Vec::new())
        }
        VoiceReplyEvent::CallDisconnected => {
            if !state.connected {
                return unchanged_reply(state);
            }
            pause_reply(state, Some(false), None)
        }
        VoiceReplyEvent::DelegationsChanged { delegating } => {
            if delegating == state.delegating {
                return unchanged_reply(state);
            }
            // 评论已经在发送中；它的结果决定后续。
            if state.status == VoiceReplyStatus::Announcing {
                let mut next = state;
                next.delegating = delegating;
                return VoiceReplyTransition {
                    state: next,
                    effects: Vec::new(),
                };
            }
            if delegating {
                return pause_reply(state, None, Some(true));
            }
            let mut next = state;
            next.delegating = false;
            advance_reply(next, Vec::new())
        }
        VoiceReplyEvent::SessionsDirty { session_ids } => dirty_reply(state, &session_ids),
        VoiceReplyEvent::RepliesHeard { heard } => {
            let announcements: Vec<VoiceReply> = state
                .announcements
                .iter()
                .filter(|reply| {
                    !heard.iter().any(|item| {
                        item.session_id.as_str() == reply.session_id.as_str()
                            && item.message_id.as_str() == reply.message_id.as_str()
                    })
                })
                .cloned()
                .collect();
            if announcements.len() == state.announcements.len() {
                return unchanged_reply(state);
            }
            let was_holding = state.status == VoiceReplyStatus::Holding;
            let now_empty = announcements.is_empty();
            let mut next = state;
            next.announcements = announcements;
            if was_holding && now_empty {
                return advance_reply(next, vec![VoiceReplyEffect::WaitClear]);
            }
            VoiceReplyTransition {
                state: next,
                effects: Vec::new(),
            }
        }
        VoiceReplyEvent::FetchSucceeded {
            attempt: event_attempt,
            session_id,
            replies,
        } => {
            let matches_state = state.attempt == event_attempt
                && matches!(
                    &state.status,
                    VoiceReplyStatus::Fetching { session_id: current } if current == &session_id
                );
            if !matches_state {
                return unchanged_reply(state);
            }
            let mut next = state;
            next.failures.remove(&session_id);
            let existing = std::mem::take(&mut next.announcements);
            let additions: Vec<VoiceReply> = replies
                .into_iter()
                .filter(|reply| !existing.iter().any(|item| same_reply(item, reply)))
                .collect();
            next.announcements = existing;
            next.announcements.extend(additions);
            advance_reply(next, Vec::new())
        }
        VoiceReplyEvent::FetchFailed {
            attempt: event_attempt,
            session_id,
        } => {
            let matches_state = state.attempt == event_attempt
                && matches!(
                    &state.status,
                    VoiceReplyStatus::Fetching { session_id: current } if current == &session_id
                );
            if !matches_state {
                return unchanged_reply(state);
            }
            let mut next = state;
            next.sessions.retain(|id| id != &session_id);
            let count = next.failures.get(&session_id).copied().unwrap_or(0) + 1;
            next.failures.insert(session_id.clone(), count);
            // 失败的会话等待自己的退避；它绝不拖延其他会话的读取。
            if count <= MAX_RETRIES && !next.retry.iter().any(|id| id == &session_id) {
                next.retry.push(session_id);
            }
            advance_reply(next, Vec::new())
        }
        VoiceReplyEvent::GateOpened {
            attempt: event_attempt,
        } => {
            if state.status != VoiceReplyStatus::Holding || state.attempt != event_attempt {
                return unchanged_reply(state);
            }
            let Some(reply) = state.announcements.first().cloned() else {
                return unchanged_reply(state);
            };
            let attempt = state.attempt;
            let mut next = state;
            next.status = VoiceReplyStatus::Announcing;
            VoiceReplyTransition {
                state: next,
                effects: vec![VoiceReplyEffect::Announce { attempt, reply }],
            }
        }
        VoiceReplyEvent::RetryDue {
            attempt: event_attempt,
        } => {
            if state.status != VoiceReplyStatus::Backoff || state.attempt != event_attempt {
                return unchanged_reply(state);
            }
            let mut next = state;
            let retry = std::mem::take(&mut next.retry);
            for id in retry {
                if !next.sessions.iter().any(|existing| existing == &id) {
                    next.sessions.push(id);
                }
            }
            advance_reply(next, Vec::new())
        }
        VoiceReplyEvent::AnnounceSucceeded {
            attempt: event_attempt,
            reply,
        } => {
            // 已发送的回复即使通话随后暂停也算听到，绝不能再次播报。
            let announcements: Vec<VoiceReply> = state
                .announcements
                .iter()
                .filter(|item| !same_reply(item, &reply))
                .cloned()
                .collect();
            let removed = announcements.len() != state.announcements.len();
            if state.status == VoiceReplyStatus::Announcing && state.attempt == event_attempt {
                let mut next = state;
                next.announcements = announcements;
                return advance_reply(next, Vec::new());
            }
            if !removed {
                return unchanged_reply(state);
            }
            let mut next = state;
            next.announcements = announcements;
            VoiceReplyTransition {
                state: next,
                effects: Vec::new(),
            }
        }
        VoiceReplyEvent::Disposed => {
            let effects = stop_reply(&state);
            VoiceReplyTransition {
                state: create_voice_reply_state(state.attempt + 1),
                effects,
            }
        }
    }
}

/// 每条回复只做一次有界追加，归因随内容一起送出，并保持在 Live 的 500 token 追加限制内。
pub fn reply_commentary(reply: &VoiceReply) -> String {
    let replaced = replace_code_blocks(&reply.text);
    let text: String = replaced.chars().take(800).collect();
    let title: String = reply.title.chars().take(100).collect();
    let instruction: String = reply.instruction.chars().take(100).collect();
    let title = serde_json::to_string(&title).unwrap_or_else(|_| "\"\"".to_string());
    let instruction = serde_json::to_string(&instruction).unwrap_or_else(|_| "\"\"".to_string());
    format!("Result from session {title}, request {instruction}: {text}")
}

fn replace_code_blocks(text: &str) -> String {
    let mut output = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("```") {
        output.push_str(&rest[..start]);
        let after = &rest[start + 3..];
        match after.find("```") {
            Some(end) => {
                output.push_str("[code in session]");
                rest = &after[end + 3..];
            }
            None => {
                output.push_str(&rest[start..]);
                return output;
            }
        }
    }
    output.push_str(rest);
    output
}

/// 没有正在运行的任务时开始下一步：先播报，再读取，最后重试。
fn advance_reply(mut next: VoiceReplyState, mut effects: Vec<VoiceReplyEffect>) -> VoiceReplyTransition {
    if !next.connected || next.delegating {
        next.status = VoiceReplyStatus::Idle;
        return VoiceReplyTransition { state: next, effects };
    }
    let attempt = next.attempt + 1;
    if !next.announcements.is_empty() {
        next.attempt = attempt;
        next.status = VoiceReplyStatus::Holding;
        effects.push(VoiceReplyEffect::Hold { attempt });
        return VoiceReplyTransition { state: next, effects };
    }
    if let Some(session_id) = next
        .sessions
        .first()
        .cloned()
        .filter(|id| !id.is_empty())
    {
        next.sessions.remove(0);
        next.attempt = attempt;
        next.status = VoiceReplyStatus::Fetching {
            session_id: session_id.clone(),
        };
        effects.push(VoiceReplyEffect::Fetch {
            attempt,
            session_id,
            timeout: FETCH_TIMEOUT,
        });
        return VoiceReplyTransition { state: next, effects };
    }
    if !next.retry.is_empty() {
        let failures = next
            .retry
            .iter()
            .map(|id| next.failures.get(id).copied().unwrap_or(1))
            .min()
            .unwrap_or(1);
        next.attempt = attempt;
        next.status = VoiceReplyStatus::Backoff;
        effects.push(VoiceReplyEffect::Retry {
            attempt,
            ms: RETRY_DELAY * 2u64.pow(failures.saturating_sub(1)),
        });
        return VoiceReplyTransition { state: next, effects };
    }
    next.status = VoiceReplyStatus::Idle;
    VoiceReplyTransition { state: next, effects }
}

fn dirty_reply(mut state: VoiceReplyState, session_ids: &[String]) -> VoiceReplyTransition {
    let sessions_len = state.sessions.len();
    let retry_len = state.retry.len();
    let failures_len = state.failures.len();
    enqueue_reply(&mut state, session_ids);
    if state.sessions.len() == sessions_len
        && state.retry.len() == retry_len
        && state.failures.len() == failures_len
    {
        return unchanged_reply(state);
    }
    if state.status == VoiceReplyStatus::Idle {
        return advance_reply(state, Vec::new());
    }
    // 健康的会话立即读取，而不是排在另一个会话的退避之后。
    if state.status == VoiceReplyStatus::Backoff {
        return advance_reply(state, vec![VoiceReplyEffect::WaitClear]);
    }
    VoiceReplyTransition {
        state,
        effects: Vec::new(),
    }
}

/// 新的空闲事件会清除会话的失败记录；正在读取的会话会在其后再次读取。
fn enqueue_reply(state: &mut VoiceReplyState, session_ids: &[String]) {
    for id in session_ids {
        if !state.sessions.iter().any(|existing| existing == id) {
            state.sessions.push(id.clone());
        }
    }
    for id in session_ids {
        state.failures.remove(id);
    }
    state
        .retry
        .retain(|id| !session_ids.iter().any(|session| session == id));
}

fn pause_reply(
    state: VoiceReplyState,
    connected: Option<bool>,
    delegating: Option<bool>,
) -> VoiceReplyTransition {
    let interrupted = match &state.status {
        VoiceReplyStatus::Fetching { session_id } => Some(session_id.clone()),
        _ => None,
    };
    let effects = stop_reply(&state);
    let mut next = state;
    next.status = VoiceReplyStatus::Idle;
    next.attempt += 1;
    if let Some(connected) = connected {
        next.connected = connected;
    }
    if let Some(delegating) = delegating {
        next.delegating = delegating;
    }
    // 被打断的读取在通话重新可以播报后从头开始。
    if let Some(session_id) = interrupted {
        next.sessions.insert(0, session_id);
    }
    VoiceReplyTransition {
        state: next,
        effects,
    }
}

fn stop_reply(state: &VoiceReplyState) -> Vec<VoiceReplyEffect> {
    match &state.status {
        VoiceReplyStatus::Fetching { .. } => vec![VoiceReplyEffect::FetchAbort],
        VoiceReplyStatus::Holding | VoiceReplyStatus::Backoff => vec![VoiceReplyEffect::WaitClear],
        VoiceReplyStatus::Idle | VoiceReplyStatus::Announcing => Vec::new(),
    }
}

fn same_reply(a: &VoiceReply, b: &VoiceReply) -> bool {
    a.session_id == b.session_id && a.message_id == b.message_id
}

fn unchanged_reply(state: VoiceReplyState) -> VoiceReplyTransition {
    VoiceReplyTransition {
        state,
        effects: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, title: &str) -> VoiceViewedSession {
        VoiceViewedSession {
            id: id.to_string(),
            title: Some(title.to_string()),
        }
    }

    fn reply(session_id: &str, message_id: &str, text: &str) -> VoiceReply {
        VoiceReply {
            session_id: session_id.to_string(),
            prompt_id: format!("prompt-{message_id}"),
            title: "会话".to_string(),
            instruction: "查一下".to_string(),
            message_id: message_id.to_string(),
            text: text.to_string(),
        }
    }

    #[test]
    fn call_starts_connects_and_syncs_navigation() {
        let state = create_voice_call_state::<&'static str>();
        let start = transition_voice_call(
            state,
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: "ctx",
                session: session("s1", "甲"),
            },
        );
        assert!(matches!(
            &start.state,
            VoiceCallState::Connecting { attempt: 1, .. }
        ));
        assert_eq!(
            start.effects,
            vec![VoiceCallEffect::Connect {
                attempt: 1,
                server: "local".to_string(),
                ctx: "ctx",
                viewing: session("s1", "甲"),
                muted: false,
                timeout: CONNECT_TIMEOUT,
            }]
        );

        // 连接中不能再次 Start。
        let again = transition_voice_call(
            start.state.clone(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: "ctx",
                session: session("s2", "乙"),
            },
        );
        assert!(again.effects.is_empty());

        // 连接中切换会话只更新 viewing，连接成功后同步过去。
        let viewed = transition_voice_call(
            start.state.clone(),
            VoiceCallEvent::SessionViewed {
                server: "local".to_string(),
                session: session("s2", "乙"),
            },
        );
        assert!(viewed.effects.is_empty());
        let connected = transition_voice_call(
            viewed.state,
            VoiceCallEvent::ConnectSucceeded { attempt: 1 },
        );
        assert_eq!(
            connected.effects,
            vec![VoiceCallEffect::Activate {
                attempt: 1,
                sync: Some(session("s2", "乙")),
            }]
        );
        assert!(is_connected(&connected.state));

        let moved = transition_voice_call(
            connected.state,
            VoiceCallEvent::SessionViewed {
                server: "local".to_string(),
                session: session("s3", "丙"),
            },
        );
        assert_eq!(
            moved.effects,
            vec![VoiceCallEffect::Instructions {
                attempt: 1,
                viewing: session("s3", "丙"),
            }]
        );
        assert_eq!(voice_call_view(&moved.state).title, "丙");
    }

    #[test]
    fn call_end_waits_for_teardown_and_ignores_stale_attempts() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let ending = transition_voice_call(started.state, VoiceCallEvent::End);
        assert!(matches!(
            &ending.state,
            VoiceCallState::Ending { attempt: 2 }
        ));
        assert_eq!(
            ending.effects,
            vec![VoiceCallEffect::Teardown {
                attempt: 2,
                timeout: END_TIMEOUT,
            }]
        );

        let stale = transition_voice_call(
            ending.state.clone(),
            VoiceCallEvent::EndSettled { attempt: 1 },
        );
        assert!(matches!(stale.state, VoiceCallState::Ending { attempt: 2 }));
        let settled = transition_voice_call(stale.state, VoiceCallEvent::EndTimeout { attempt: 2 });
        assert!(matches!(
            settled.state,
            VoiceCallState::Idle { attempt: 2 }
        ));
        assert!(settled.effects.is_empty());

        // 结束态直接销毁不再重复拆除。
        let disposed = transition_voice_call(ending.state, VoiceCallEvent::Disposed);
        assert!(matches!(
            disposed.state,
            VoiceCallState::Idle { attempt: 3 }
        ));
        assert!(disposed.effects.is_empty());
    }

    #[test]
    fn call_drop_keeps_first_failure_and_rejoin_bumps_attempt() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let failed = transition_voice_call(
            started.state,
            VoiceCallEvent::ConnectFailed {
                attempt: 1,
                failure: VoiceFailureReason::Microphone,
            },
        );
        assert!(matches!(
            &failed.state,
            VoiceCallState::Dropped {
                attempt: 1,
                failure: VoiceFailureReason::Microphone,
                ..
            }
        ));
        assert_eq!(failed.effects, vec![VoiceCallEffect::Disconnect { attempt: 1 }]);

        let late = transition_voice_call(
            failed.state.clone(),
            VoiceCallEvent::CallDropped {
                attempt: 1,
                failure: VoiceFailureReason::Connection,
            },
        );
        assert_eq!(voice_call_view(&late.state).failure, Some(VoiceFailureReason::Microphone));

        let rejoined = transition_voice_call(late.state, VoiceCallEvent::Rejoin);
        assert!(matches!(
            &rejoined.state,
            VoiceCallState::Connecting { attempt: 2, .. }
        ));
        let view = voice_call_view(&rejoined.state);
        assert!(view.panel_open && view.connecting && !view.can_mute && !view.can_rejoin);
    }

    #[test]
    fn call_captions_grow_in_place_and_keep_last_four() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let connected = transition_voice_call(started.state, VoiceCallEvent::ConnectSucceeded { attempt: 1 });
        let mut state = connected.state;

        let first = transition_voice_call(
            state,
            VoiceCallEvent::CaptionUpdated {
                attempt: 1,
                utterance: 7,
                speaker: VoiceSpeaker::User,
                text: "你好".to_string(),
            },
        );
        state = first.state;
        let grown = transition_voice_call(
            state,
            VoiceCallEvent::CaptionUpdated {
                attempt: 1,
                utterance: 7,
                speaker: VoiceSpeaker::User,
                text: "你好呀".to_string(),
            },
        );
        state = grown.state;
        let view = voice_call_view(&state);
        assert_eq!(view.captions.len(), 1);
        assert_eq!(view.latest_caption.unwrap().text, "你好呀");

        for utterance in 8..12 {
            state = transition_voice_call(
                state,
                VoiceCallEvent::CaptionUpdated {
                    attempt: 1,
                    utterance,
                    speaker: VoiceSpeaker::Assistant,
                    text: format!("第{utterance}句"),
                },
            )
            .state;
        }
        let view = voice_call_view(&state);
        assert_eq!(view.captions.len(), MAX_CAPTIONS);
        assert_eq!(view.captions[0].utterance, 8);

        // 过期 attempt 与空文本都不会改动状态。
        let stale = transition_voice_call(
            state.clone(),
            VoiceCallEvent::CaptionUpdated {
                attempt: 0,
                utterance: 99,
                speaker: VoiceSpeaker::User,
                text: "过期".to_string(),
            },
        );
        assert_eq!(voice_call_view(&stale.state).captions, view.captions);
        let empty = transition_voice_call(
            state,
            VoiceCallEvent::CaptionUpdated {
                attempt: 1,
                utterance: 12,
                speaker: VoiceSpeaker::User,
                text: String::new(),
            },
        );
        assert!(empty.effects.is_empty());
        assert_eq!(voice_call_view(&empty.state).captions, view.captions);
    }

    #[test]
    fn call_level_respects_mute_and_toggles_only_when_connected() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let connected = transition_voice_call(started.state, VoiceCallEvent::ConnectSucceeded { attempt: 1 });
        let level = transition_voice_call(
            connected.state.clone(),
            VoiceCallEvent::LevelUpdated {
                attempt: 1,
                mic: 0.1,
                speaker: 0.05,
            },
        );
        assert_eq!(voice_call_view(&level.state).level, 0.5);

        let muted = transition_voice_call(level.state, VoiceCallEvent::MuteToggled);
        assert_eq!(muted.effects, vec![VoiceCallEffect::Mute { attempt: 1, muted: true }]);
        let quiet = transition_voice_call(
            muted.state,
            VoiceCallEvent::LevelUpdated {
                attempt: 1,
                mic: 0.9,
                speaker: 0.02,
            },
        );
        assert_eq!(voice_call_view(&quiet.state).level, 0.1);

        let disconnected = transition_voice_call(
            connected.state,
            VoiceCallEvent::ConnectFailed {
                attempt: 1,
                failure: VoiceFailureReason::Connection,
            },
        );
        let ignored = transition_voice_call(disconnected.state, VoiceCallEvent::MuteToggled);
        assert!(ignored.effects.is_empty());
        assert!(voice_call_view(&ignored.state).failure.is_some());
    }

    #[test]
    fn call_dispose_active_emits_teardown() {
        let started = transition_voice_call(
            create_voice_call_state::<()>(),
            VoiceCallEvent::Start {
                server: "local".to_string(),
                ctx: (),
                session: session("s1", "甲"),
            },
        );
        let disposed = transition_voice_call(started.state, VoiceCallEvent::Disposed);
        assert!(matches!(disposed.state, VoiceCallState::Idle { attempt: 2 }));
        assert_eq!(
            disposed.effects,
            vec![VoiceCallEffect::Teardown {
                attempt: 2,
                timeout: END_TIMEOUT,
            }]
        );
    }

    fn create_delegation() -> VoiceDelegationTransition {
        transition_voice_delegation(
            create_voice_delegation_state(),
            VoiceDelegationEvent::DelegationCreated {
                id: "d1".to_string(),
                session_id: "s1".to_string(),
                transcript: vec!["user: 帮我看日志".to_string()],
            },
        )
    }

    #[test]
    fn delegation_runs_rounds_and_resumes_with_outputs() {
        let created = create_delegation();
        assert_eq!(
            created.effects,
            vec![VoiceDelegationEffect::Deadline {
                id: "d1".to_string(),
                attempt: 1,
                ms: RESPONSE_TIMEOUT,
            }]
        );
        assert!(has_delegation(&created.state, "d1"));
        assert!(delegating(&created.state));

        let created_response = transition_voice_delegation(
            created.state,
            VoiceDelegationEvent::ResponseCreated {
                delegation_id: None,
                response_id: Some("r1".to_string()),
            },
        );
        let called = transition_voice_delegation(
            created_response.state,
            VoiceDelegationEvent::ResponseCall {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                call: ToolCall {
                    call_id: "c1".to_string(),
                    name: "read_session".to_string(),
                    arguments: "{}".to_string(),
                },
            },
        );
        let duplicate = transition_voice_delegation(
            called.state.clone(),
            VoiceDelegationEvent::ResponseCall {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                call: ToolCall {
                    call_id: "c1".to_string(),
                    name: "read_session".to_string(),
                    arguments: "{}".to_string(),
                },
            },
        );
        assert_eq!(duplicate.state.delegations[0].phase.attempt(), 1);

        let finished = transition_voice_delegation(
            duplicate.state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                outcome: ResponseOutcome::Completed,
            },
        );
        assert!(matches!(
            &finished.state.delegations[0].phase,
            DelegationPhase::Running { attempt: 2, pending, .. } if pending == &vec!["c1".to_string()]
        ));
        assert_eq!(
            finished.effects,
            vec![
                VoiceDelegationEffect::Deadline {
                    id: "d1".to_string(),
                    attempt: 2,
                    ms: TOOL_TIMEOUT,
                },
                VoiceDelegationEffect::Round {
                    id: "d1".to_string(),
                    attempt: 2,
                    request: DelegationRequest {
                        id: "d1".to_string(),
                        session_id: "s1".to_string(),
                        transcript: vec!["user: 帮我看日志".to_string()],
                    },
                    calls: vec![ToolCall {
                        call_id: "c1".to_string(),
                        name: "read_session".to_string(),
                        arguments: "{}".to_string(),
                    }],
                },
            ]
        );
        assert_eq!(finished.state.finished, vec!["r1".to_string()]);

        let stale_tool = transition_voice_delegation(
            finished.state.clone(),
            VoiceDelegationEvent::ToolCompleted {
                id: "d1".to_string(),
                attempt: 1,
                session_id: "s2".to_string(),
                output: ToolOutput {
                    call_id: "c1".to_string(),
                    output: "迟到的输出".to_string(),
                },
            },
        );
        assert!(stale_tool.effects.is_empty());

        let completed = transition_voice_delegation(
            finished.state,
            VoiceDelegationEvent::ToolCompleted {
                id: "d1".to_string(),
                attempt: 2,
                session_id: "s2".to_string(),
                output: ToolOutput {
                    call_id: "c1".to_string(),
                    output: "日志正常".to_string(),
                },
            },
        );
        assert_eq!(
            completed.effects,
            vec![
                VoiceDelegationEffect::Outputs {
                    outputs: vec![ToolOutput {
                        call_id: "c1".to_string(),
                        output: "日志正常".to_string(),
                    }],
                },
                VoiceDelegationEffect::Deadline {
                    id: "d1".to_string(),
                    attempt: 3,
                    ms: RESPONSE_TIMEOUT,
                },
            ]
        );
        assert_eq!(completed.state.delegations[0].session_id, "s2");
        assert!(matches!(
            &completed.state.delegations[0].phase,
            DelegationPhase::Responding { attempt: 3, response_id: None, calls } if calls.is_empty()
        ));

        let answered = transition_voice_delegation(
            completed.state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: Some("d1".to_string()),
                response_id: Some("r2".to_string()),
                outcome: ResponseOutcome::Completed,
            },
        );
        assert_eq!(
            answered.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Answered,
            }]
        );
        assert!(!delegating(&answered.state));

        // 重复终态事件不会再次结束。
        let repeated = transition_voice_delegation(
            answered.state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: None,
                response_id: Some("r2".to_string()),
                outcome: ResponseOutcome::Completed,
            },
        );
        assert!(repeated.effects.is_empty());
    }

    #[test]
    fn delegation_timeout_keeps_finished_outputs_and_resets() {
        let created = create_delegation();
        let running = transition_voice_delegation(
            transition_voice_delegation(
                transition_voice_delegation(
                    transition_voice_delegation(
                        created.state,
                        VoiceDelegationEvent::ResponseCreated {
                            delegation_id: None,
                            response_id: Some("r1".to_string()),
                        },
                    )
                    .state,
                    VoiceDelegationEvent::ResponseCall {
                        delegation_id: None,
                        response_id: Some("r1".to_string()),
                        call: ToolCall {
                            call_id: "c1".to_string(),
                            name: "a".to_string(),
                            arguments: "{}".to_string(),
                        },
                    },
                )
                .state,
                VoiceDelegationEvent::ResponseCall {
                    delegation_id: None,
                    response_id: Some("r1".to_string()),
                    call: ToolCall {
                        call_id: "c2".to_string(),
                        name: "b".to_string(),
                        arguments: "{}".to_string(),
                    },
                },
            )
            .state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                outcome: ResponseOutcome::Completed,
            },
        );
        let partial = transition_voice_delegation(
            running.state.clone(),
            VoiceDelegationEvent::ToolCompleted {
                id: "d1".to_string(),
                attempt: 2,
                session_id: "s1".to_string(),
                output: ToolOutput {
                    call_id: "c1".to_string(),
                    output: "已确认".to_string(),
                },
            },
        );
        assert!(partial.effects.is_empty());

        // 通道仍开着：已完成的输出与超时占位一起送回，并中止仍在运行的工具。
        let timed_out = transition_voice_delegation(
            partial.state.clone(),
            VoiceDelegationEvent::DelegationTimeout {
                id: "d1".to_string(),
                attempt: 2,
                channel_open: true,
            },
        );
        assert_eq!(
            timed_out.effects,
            vec![
                VoiceDelegationEffect::Abort { id: "d1".to_string() },
                VoiceDelegationEffect::Outputs {
                    outputs: vec![
                        ToolOutput {
                            call_id: "c1".to_string(),
                            output: "已确认".to_string(),
                        },
                        ToolOutput {
                            call_id: "c2".to_string(),
                            output: TIMED_OUT.to_string(),
                        },
                    ],
                },
                VoiceDelegationEffect::Deadline {
                    id: "d1".to_string(),
                    attempt: 3,
                    ms: RESPONSE_TIMEOUT,
                },
            ]
        );

        // 通道已关：丢弃并记录已绑定的响应 ID，防止它绑定到新委派。
        let closed = transition_voice_delegation(
            running.state,
            VoiceDelegationEvent::DelegationTimeout {
                id: "d1".to_string(),
                attempt: 2,
                channel_open: false,
            },
        );
        assert_eq!(
            closed.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Discarded,
            }]
        );
        assert!(closed.state.finished.contains(&"r1".to_string()));

        let reset = transition_voice_delegation(
            partial.state.clone(),
            VoiceDelegationEvent::CallReset,
        );
        assert_eq!(
            reset.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Discarded,
            }]
        );
        assert!(reset.state.finished.contains(&"r1".to_string()));
        assert!(!delegating(&reset.state));
    }

    #[test]
    fn delegation_failed_outcome_discards_and_respects_max_rounds() {
        let created = create_delegation();
        let failed = transition_voice_delegation(
            created.state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: Some("d1".to_string()),
                response_id: Some("r1".to_string()),
                outcome: ResponseOutcome::Failed,
            },
        );
        assert_eq!(
            failed.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Discarded,
            }]
        );
        assert!(failed.state.finished.contains(&"r1".to_string()));

        // 达到 50 轮上限后，即使响应完成且带调用也丢弃。
        let mut state = create_voice_delegation_state();
        state.seq = 1;
        state.delegations.push(Delegation {
            id: "d1".to_string(),
            session_id: "s1".to_string(),
            transcript: Vec::new(),
            rounds: MAX_ROUNDS,
            call_ids: vec!["c1".to_string()],
            phase: DelegationPhase::Responding {
                attempt: 2,
                response_id: Some("r1".to_string()),
                calls: vec![ToolCall {
                    call_id: "c1".to_string(),
                    name: "a".to_string(),
                    arguments: "{}".to_string(),
                }],
            },
        });
        let capped = transition_voice_delegation(
            state,
            VoiceDelegationEvent::ResponseFinished {
                delegation_id: Some("d1".to_string()),
                response_id: None,
                outcome: ResponseOutcome::Completed,
            },
        );
        assert_eq!(
            capped.effects,
            vec![VoiceDelegationEffect::Finish {
                id: "d1".to_string(),
                outcome: FinishOutcome::Discarded,
            }]
        );
    }

    #[test]
    fn response_event_decodes_function_calls_and_outcomes() {
        let event = switch_decode(
            r#"{"type":"response.event","event_id":"e1","delegation_id":"d1","event":{"type":"response.output_item.done","response_id":"r1","item":{"type":"function_call","call_id":"c1","name":"open_session","arguments":"{\"session_id\":\"s2\"}"}}}"#,
        );
        assert_eq!(
            response_event(&event),
            Some(VoiceDelegationEvent::ResponseCall {
                delegation_id: Some("d1".to_string()),
                response_id: Some("r1".to_string()),
                call: ToolCall {
                    call_id: "c1".to_string(),
                    name: "open_session".to_string(),
                    arguments: "{\"session_id\":\"s2\"}".to_string(),
                },
            })
        );

        let message = switch_decode(
            r#"{"type":"response.event","event":{"type":"response.output_item.done","response_id":"r1","item":{"type":"message"}}}"#,
        );
        assert_eq!(response_event(&message), None);

        let completed = switch_decode(
            r#"{"type":"response.event","event":{"type":"response.completed","response":{"id":"r1","status":"completed"}}}"#,
        );
        assert_eq!(
            response_event(&completed),
            Some(VoiceDelegationEvent::ResponseFinished {
                delegation_id: None,
                response_id: Some("r1".to_string()),
                outcome: ResponseOutcome::Completed,
            })
        );

        let other = switch_decode(r#"{"type":"transcript.delta","delta":"你好"}"#);
        assert_eq!(response_event(&other), None);
    }

    fn switch_decode(raw: &str) -> VoiceEvent {
        super::super::model::decode_event(raw).expect("事件应能解码")
    }

    #[test]
    fn reply_announces_fetched_result_and_handles_heard() {
        let initial = create_voice_reply_state(0);
        let connected = transition_voice_reply(
            initial,
            VoiceReplyEvent::CallConnected {
                session_ids: vec!["s1".to_string()],
            },
        );
        assert_eq!(
            connected.effects,
            vec![VoiceReplyEffect::Fetch {
                attempt: 1,
                session_id: "s1".to_string(),
                timeout: FETCH_TIMEOUT,
            }]
        );
        assert_eq!(
            connected.state.status,
            VoiceReplyStatus::Fetching {
                session_id: "s1".to_string()
            }
        );

        // 旧 attempt 的读取结果被忽略。
        let stale = transition_voice_reply(
            connected.state.clone(),
            VoiceReplyEvent::FetchSucceeded {
                attempt: 0,
                session_id: "s1".to_string(),
                replies: vec![reply("s1", "m-old", "旧")],
            },
        );
        assert!(stale.state.announcements.is_empty());

        let fetched = transition_voice_reply(
            connected.state,
            VoiceReplyEvent::FetchSucceeded {
                attempt: 1,
                session_id: "s1".to_string(),
                replies: vec![reply("s1", "m1", "答案")],
            },
        );
        assert_eq!(
            fetched.effects,
            vec![VoiceReplyEffect::Hold { attempt: 2 }]
        );
        assert_eq!(fetched.state.status, VoiceReplyStatus::Holding);

        let opened = transition_voice_reply(
            fetched.state.clone(),
            VoiceReplyEvent::GateOpened { attempt: 1 },
        );
        assert!(opened.effects.is_empty());

        let announced = transition_voice_reply(
            fetched.state,
            VoiceReplyEvent::GateOpened { attempt: 2 },
        );
        assert_eq!(
            announced.effects,
            vec![VoiceReplyEffect::Announce {
                attempt: 2,
                reply: reply("s1", "m1", "答案"),
            }]
        );
        assert_eq!(announced.state.status, VoiceReplyStatus::Announcing);

        let done = transition_voice_reply(
            announced.state,
            VoiceReplyEvent::AnnounceSucceeded {
                attempt: 2,
                reply: reply("s1", "m1", "答案"),
            },
        );
        assert!(done.state.announcements.is_empty());
        assert_eq!(done.state.status, VoiceReplyStatus::Idle);

        // 等待播报期间被委派听到：清掉等待并进入下一轮。
        let holding = transition_voice_reply(
            transition_voice_reply(
                transition_voice_reply(
                    create_voice_reply_state(0),
                    VoiceReplyEvent::CallConnected {
                        session_ids: vec!["s1".to_string()],
                    },
                )
                .state,
                VoiceReplyEvent::FetchSucceeded {
                    attempt: 1,
                    session_id: "s1".to_string(),
                    replies: vec![reply("s1", "m1", "答案")],
                },
            )
            .state,
            VoiceReplyEvent::RepliesHeard {
                heard: vec![HeardReply {
                    session_id: "s1".to_string(),
                    message_id: "m1".to_string(),
                }],
            },
        );
        assert_eq!(holding.effects, vec![VoiceReplyEffect::WaitClear]);
        assert!(holding.state.announcements.is_empty());
        assert_eq!(holding.state.status, VoiceReplyStatus::Idle);
    }

    #[test]
    fn reply_retries_with_backoff_and_clears_on_dirty() {
        let initial = create_voice_reply_state(0);
        let connected = transition_voice_reply(
            initial,
            VoiceReplyEvent::CallConnected {
                session_ids: vec!["bad".to_string()],
            },
        );
        let failed = transition_voice_reply(
            connected.state,
            VoiceReplyEvent::FetchFailed {
                attempt: 1,
                session_id: "bad".to_string(),
            },
        );
        assert_eq!(failed.state.status, VoiceReplyStatus::Backoff);
        assert_eq!(
            failed.effects,
            vec![VoiceReplyEffect::Retry {
                attempt: 2,
                ms: RETRY_DELAY,
            }]
        );

        let retried = transition_voice_reply(
            failed.state,
            VoiceReplyEvent::RetryDue { attempt: 2 },
        );
        assert_eq!(
            retried.state.status,
            VoiceReplyStatus::Fetching {
                session_id: "bad".to_string(),
            }
        );
        assert_eq!(retried.state.attempt, 3);

        let failed_again = transition_voice_reply(
            retried.state,
            VoiceReplyEvent::FetchFailed {
                attempt: 3,
                session_id: "bad".to_string(),
            },
        );
        assert_eq!(failed_again.state.status, VoiceReplyStatus::Backoff);
        assert_eq!(
            failed_again.effects,
            vec![VoiceReplyEffect::Retry {
                attempt: 4,
                ms: RETRY_DELAY * 2,
            }]
        );

        // 新的空闲事件清除失败记录并恢复立即读取。
        let dirty = transition_voice_reply(
            failed_again.state,
            VoiceReplyEvent::SessionsDirty {
                session_ids: vec!["bad".to_string()],
            },
        );
        assert_eq!(
            dirty.effects,
            vec![
                VoiceReplyEffect::WaitClear,
                VoiceReplyEffect::Fetch {
                    attempt: 5,
                    session_id: "bad".to_string(),
                    timeout: FETCH_TIMEOUT,
                },
            ]
        );
        assert_eq!(
            dirty.state.status,
            VoiceReplyStatus::Fetching {
                session_id: "bad".to_string(),
            }
        );
        assert!(dirty.state.failures.is_empty());
        assert!(dirty.state.retry.is_empty());
    }

    #[test]
    fn reply_pauses_while_delegating_and_resumes_after() {
        let connected = transition_voice_reply(
            create_voice_reply_state(0),
            VoiceReplyEvent::CallConnected {
                session_ids: vec!["s1".to_string()],
            },
        );
        let paused = transition_voice_reply(
            connected.state,
            VoiceReplyEvent::DelegationsChanged { delegating: true },
        );
        assert_eq!(paused.effects, vec![VoiceReplyEffect::FetchAbort]);
        assert_eq!(paused.state.status, VoiceReplyStatus::Idle);
        assert_eq!(paused.state.sessions, vec!["s1".to_string()]);

        let resumed = transition_voice_reply(
            paused.state,
            VoiceReplyEvent::DelegationsChanged { delegating: false },
        );
        assert_eq!(
            resumed.effects,
            vec![VoiceReplyEffect::Fetch {
                attempt: 3,
                session_id: "s1".to_string(),
                timeout: FETCH_TIMEOUT,
            }]
        );
    }

    #[test]
    fn reply_commentary_replaces_code_and_truncates() {
        let reply = VoiceReply {
            session_id: "s1".to_string(),
            prompt_id: "p1".to_string(),
            title: "标题".to_string(),
            instruction: "指令".to_string(),
            message_id: "m1".to_string(),
            text: format!("前文```rust\nfn main() {{}}\n```后文{}", "长".repeat(900)),
        };
        let commentary = reply_commentary(&reply);
        assert!(commentary.starts_with("Result from session \"标题\", request \"指令\": 前文[code in session]后文"));
        let body = commentary
            .split(": 前文[code in session]后文")
            .nth(1)
            .expect("应包含正文");
        assert_eq!(body.chars().count(), 800 - "前文[code in session]后文".chars().count());
        assert!(!commentary.contains("```"));
    }
}
