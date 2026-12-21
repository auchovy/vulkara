//! 通知相关模型（对应 `packages/app/src/shell/notifications/` 的
//! `machine.ts`、`sound.ts`、`toast.tsx` 以及 `packages/ui` 的 toast）。
//!
//! 会话已读上报与旧版未读列表迁移都按显式状态机建模：转换是纯函数，
//! 返回新状态与副作用列表，定时器和网络 I/O 交给驱动层。

use std::collections::{BTreeMap, BTreeSet};

// ---------------------------------------------------------------------------
// 会话已读上报状态机
// ---------------------------------------------------------------------------

pub const VIEW_RETRY_DELAY: u64 = 250;
pub const VIEW_RETRY_MAX_DELAY: u64 = 5_000;
pub const VIEW_RETRY_LIMIT: u32 = 6;

/// 单个根会话的 `session.view` 上报状态。`attempt` 标识一次请求，
/// 旧请求的结果不能结算新请求；`Reporting` 同时覆盖请求中与退避等待。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewReportState {
    Unreported {
        attempt: u64,
    },
    Reporting {
        idle: i64,
        attempt: u64,
        failures: u32,
    },
    Reported {
        idle: i64,
        attempt: u64,
    },
    Failed {
        idle: i64,
        attempt: u64,
    },
    Disposed,
}

pub const INITIAL_VIEW_REPORT_STATE: ViewReportState =
    ViewReportState::Unreported { attempt: 0 };

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ViewReportEvent {
    View { idle: i64 },
    ReportSucceeded { attempt: u64 },
    ReportFailed { attempt: u64, not_found: bool },
    Connected,
    Disposed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ViewReportEffect {
    Send {
        idle: i64,
        attempt: u64,
        delay_ms: u64,
    },
    SendCancel,
    Forget,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ViewReportTransition {
    pub state: ViewReportState,
    pub effects: Vec<ViewReportEffect>,
}

/// 第 `failures` 次失败后的重试退避：250ms 起倍增，封顶 5s。
pub fn view_retry_delay(failures: u32) -> u64 {
    let exponent = failures.saturating_sub(1).min(16);
    (VIEW_RETRY_DELAY * (1u64 << exponent)).min(VIEW_RETRY_MAX_DELAY)
}

fn view_report_unchanged(state: ViewReportState) -> ViewReportTransition {
    ViewReportTransition {
        state,
        effects: Vec::new(),
    }
}

fn start_view_report(state: ViewReportState, idle: i64) -> ViewReportTransition {
    let attempt = match state {
        ViewReportState::Unreported { attempt }
        | ViewReportState::Reporting { attempt, .. }
        | ViewReportState::Reported { attempt, .. }
        | ViewReportState::Failed { attempt, .. } => attempt + 1,
        ViewReportState::Disposed => return view_report_unchanged(state),
    };
    let send = ViewReportEffect::Send {
        idle,
        attempt,
        delay_ms: 0,
    };
    ViewReportTransition {
        state: ViewReportState::Reporting {
            idle,
            attempt,
            failures: 0,
        },
        effects: if matches!(state, ViewReportState::Reporting { .. }) {
            vec![ViewReportEffect::SendCancel, send]
        } else {
            vec![send]
        },
    }
}

pub fn transition_view_report(
    state: ViewReportState,
    event: ViewReportEvent,
) -> ViewReportTransition {
    if matches!(state, ViewReportState::Disposed) {
        return view_report_unchanged(state);
    }
    if matches!(event, ViewReportEvent::Disposed) {
        return ViewReportTransition {
            state: ViewReportState::Disposed,
            effects: if matches!(state, ViewReportState::Reporting { .. }) {
                vec![ViewReportEffect::SendCancel]
            } else {
                Vec::new()
            },
        };
    }

    match event {
        ViewReportEvent::View { idle } => {
            if let ViewReportState::Reporting { idle: current, .. }
            | ViewReportState::Reported { idle: current, .. } = state
            {
                if idle <= current {
                    return view_report_unchanged(state);
                }
            }
            let next_idle = match state {
                ViewReportState::Failed { idle: current, .. } => current.max(idle),
                _ => idle,
            };
            start_view_report(state, next_idle)
        }
        ViewReportEvent::Connected => match state {
            ViewReportState::Failed { idle, .. } => start_view_report(state, idle),
            _ => view_report_unchanged(state),
        },
        ViewReportEvent::ReportSucceeded { attempt } => match state {
            ViewReportState::Reporting {
                idle,
                attempt: current,
                ..
            } if current == attempt => ViewReportTransition {
                state: ViewReportState::Reported {
                    idle,
                    attempt: current,
                },
                effects: Vec::new(),
            },
            _ => view_report_unchanged(state),
        },
        ViewReportEvent::ReportFailed { attempt, not_found } => match state {
            ViewReportState::Reporting {
                idle,
                attempt: current,
                failures,
            } if current == attempt => {
                if not_found {
                    return ViewReportTransition {
                        state: ViewReportState::Unreported { attempt: current },
                        effects: vec![ViewReportEffect::Forget],
                    };
                }
                if failures >= VIEW_RETRY_LIMIT {
                    return ViewReportTransition {
                        state: ViewReportState::Failed {
                            idle,
                            attempt: current,
                        },
                        effects: Vec::new(),
                    };
                }
                let next_failures = failures + 1;
                ViewReportTransition {
                    state: ViewReportState::Reporting {
                        idle,
                        attempt: current,
                        failures: next_failures,
                    },
                    effects: vec![ViewReportEffect::Send {
                        idle,
                        attempt: current,
                        delay_ms: view_retry_delay(next_failures),
                    }],
                }
            }
            _ => view_report_unchanged(state),
        },
        ViewReportEvent::Disposed => view_report_unchanged(state),
    }
}

// ---------------------------------------------------------------------------
// 旧版未读列表迁移状态机
// ---------------------------------------------------------------------------

pub const LEGACY_MIGRATION_DELAY: u64 = 5_000;
pub const LEGACY_MIGRATION_RETRY_MAX_DELAY: u64 = 30_000;
pub const LEGACY_MIGRATION_RETRY_LIMIT: u32 = 3;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LegacyListItem {
    pub session: Option<String>,
    pub viewed: bool,
}

/// 旧版列表的未读携带信息：`started` 是本客户端首次发现列表的时间，
/// 之后才进入空闲的会话一律视为新会话。
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct LegacyCarry {
    pub unseen: BTreeSet<String>,
    pub started: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LegacyViewReport {
    pub session_id: String,
    pub idle: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LegacyMigrationState {
    Loading,
    Idle {
        carry: LegacyCarry,
        reported: BTreeMap<String, i64>,
        attempt: u64,
    },
    Migrating {
        carry: LegacyCarry,
        reported: BTreeMap<String, i64>,
        attempt: u64,
        failures: u32,
    },
    Done {
        reported: BTreeMap<String, i64>,
    },
    Disposed,
}

pub const INITIAL_LEGACY_MIGRATION_STATE: LegacyMigrationState =
    LegacyMigrationState::Loading;

impl LegacyMigrationState {
    pub fn reported(&self) -> Option<&BTreeMap<String, i64>> {
        match self {
            Self::Idle { reported, .. }
            | Self::Migrating { reported, .. }
            | Self::Done { reported } => Some(reported),
            Self::Loading | Self::Disposed => None,
        }
    }

    fn carry(&self) -> Option<&LegacyCarry> {
        match self {
            Self::Idle { carry, .. } | Self::Migrating { carry, .. } => Some(carry),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LegacyMigrationEvent {
    Hydrated {
        list: Option<Vec<LegacyListItem>>,
        started: Option<i64>,
        now: i64,
        connected: bool,
    },
    ConnectionChanged {
        connected: bool,
    },
    SessionsReported {
        reports: Vec<LegacyViewReport>,
    },
    RunSucceeded {
        attempt: u64,
    },
    RunFailed {
        attempt: u64,
    },
    Disposed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LegacyMigrationEffect {
    PersistStarted { started: i64 },
    PersistRemove,
    Run { attempt: u64, delay_ms: u64 },
    RunCancel,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LegacyMigrationTransition {
    pub state: LegacyMigrationState,
    pub effects: Vec<LegacyMigrationEffect>,
}

/// 第 `failures` 次失败后的重试退避：5s 起倍增，封顶 30s。
pub fn legacy_retry_delay(failures: u32) -> u64 {
    let exponent = failures.saturating_sub(1).min(16);
    (LEGACY_MIGRATION_DELAY * (1u64 << exponent))
        .min(LEGACY_MIGRATION_RETRY_MAX_DELAY)
}

fn legacy_unchanged(state: LegacyMigrationState) -> LegacyMigrationTransition {
    LegacyMigrationTransition {
        state,
        effects: Vec::new(),
    }
}

fn migrate_legacy(
    state: &LegacyMigrationState,
    attempt: u64,
    failures: u32,
    delay_ms: u64,
) -> LegacyMigrationTransition {
    let (carry, reported) = match state {
        LegacyMigrationState::Idle { carry, reported, .. }
        | LegacyMigrationState::Migrating {
            carry, reported, ..
        } => (carry.clone(), reported.clone()),
        _ => return legacy_unchanged(state.clone()),
    };
    LegacyMigrationTransition {
        state: LegacyMigrationState::Migrating {
            carry,
            reported,
            attempt,
            failures,
        },
        effects: vec![LegacyMigrationEffect::Run {
            attempt,
            delay_ms,
        }],
    }
}

fn hydrate_legacy(
    list: Option<Vec<LegacyListItem>>,
    started: Option<i64>,
    now: i64,
    connected: bool,
) -> LegacyMigrationTransition {
    let Some(list) = list else {
        return LegacyMigrationTransition {
            state: LegacyMigrationState::Done {
                reported: BTreeMap::new(),
            },
            effects: Vec::new(),
        };
    };
    let resolved_started = started.unwrap_or(now);
    let unseen = list
        .into_iter()
        .filter(|item| !item.viewed)
        .filter_map(|item| item.session)
        .collect();
    let state = LegacyMigrationState::Idle {
        carry: LegacyCarry {
            unseen,
            started: resolved_started,
        },
        reported: BTreeMap::new(),
        attempt: 0,
    };
    let mut effects = Vec::new();
    if started.is_none() {
        effects.push(LegacyMigrationEffect::PersistStarted {
            started: resolved_started,
        });
    }
    if !connected {
        return LegacyMigrationTransition { state, effects };
    }
    let next = migrate_legacy(&state, 1, 0, LEGACY_MIGRATION_DELAY);
    effects.extend(next.effects);
    LegacyMigrationTransition {
        state: next.state,
        effects,
    }
}

pub fn transition_legacy_migration(
    state: LegacyMigrationState,
    event: LegacyMigrationEvent,
) -> LegacyMigrationTransition {
    if matches!(state, LegacyMigrationState::Disposed) {
        return legacy_unchanged(state);
    }
    if matches!(event, LegacyMigrationEvent::Disposed) {
        return LegacyMigrationTransition {
            state: LegacyMigrationState::Disposed,
            effects: if matches!(state, LegacyMigrationState::Migrating { .. }) {
                vec![LegacyMigrationEffect::RunCancel]
            } else {
                Vec::new()
            },
        };
    }

    if matches!(state, LegacyMigrationState::Loading) {
        return match event {
            LegacyMigrationEvent::Hydrated {
                list,
                started,
                now,
                connected,
            } => hydrate_legacy(list, started, now, connected),
            _ => legacy_unchanged(state),
        };
    }
    if matches!(event, LegacyMigrationEvent::Hydrated { .. }) {
        return legacy_unchanged(state);
    }

    if let LegacyMigrationEvent::SessionsReported { reports } = &event {
        let Some(existing) = state.reported() else {
            return legacy_unchanged(state);
        };
        let updates: Vec<&LegacyViewReport> = reports
            .iter()
            .filter(|report| {
                report.idle
                    > existing
                        .get(&report.session_id)
                        .copied()
                        .unwrap_or(i64::MIN)
            })
            .collect();
        if updates.is_empty() {
            return legacy_unchanged(state);
        }
        let mut reported = existing.clone();
        for report in updates {
            let next = report
                .idle
                .max(reported.get(&report.session_id).copied().unwrap_or(i64::MIN));
            reported.insert(report.session_id.clone(), next);
        }
        let next_state = match &state {
            LegacyMigrationState::Idle { carry, attempt, .. } => {
                LegacyMigrationState::Idle {
                    carry: carry.clone(),
                    reported,
                    attempt: *attempt,
                }
            }
            LegacyMigrationState::Migrating {
                carry,
                attempt,
                failures,
                ..
            } => LegacyMigrationState::Migrating {
                carry: carry.clone(),
                reported,
                attempt: *attempt,
                failures: *failures,
            },
            LegacyMigrationState::Done { .. } => {
                LegacyMigrationState::Done { reported }
            }
            _ => state.clone(),
        };
        return LegacyMigrationTransition {
            state: next_state,
            effects: Vec::new(),
        };
    }

    if matches!(state, LegacyMigrationState::Done { .. }) {
        return legacy_unchanged(state);
    }

    if let LegacyMigrationEvent::ConnectionChanged { connected } = &event {
        return match (&state, *connected) {
            (LegacyMigrationState::Idle { attempt, .. }, true) => {
                migrate_legacy(
                    &state,
                    *attempt + 1,
                    0,
                    LEGACY_MIGRATION_DELAY,
                )
            }
            (
                LegacyMigrationState::Migrating {
                    carry,
                    reported,
                    attempt,
                    ..
                },
                false,
            ) => LegacyMigrationTransition {
                state: LegacyMigrationState::Idle {
                    carry: carry.clone(),
                    reported: reported.clone(),
                    attempt: *attempt,
                },
                effects: vec![LegacyMigrationEffect::RunCancel],
            },
            _ => legacy_unchanged(state),
        };
    }

    let LegacyMigrationState::Migrating {
        carry,
        reported,
        attempt: current,
        failures,
    } = &state
    else {
        return legacy_unchanged(state);
    };
    match event {
        LegacyMigrationEvent::RunSucceeded { attempt } if attempt == *current => {
            LegacyMigrationTransition {
                state: LegacyMigrationState::Done {
                    reported: reported.clone(),
                },
                effects: vec![LegacyMigrationEffect::PersistRemove],
            }
        }
        LegacyMigrationEvent::RunFailed { attempt } if attempt == *current => {
            if *failures >= LEGACY_MIGRATION_RETRY_LIMIT {
                return LegacyMigrationTransition {
                    state: LegacyMigrationState::Idle {
                        carry: carry.clone(),
                        reported: reported.clone(),
                        attempt: *current,
                    },
                    effects: Vec::new(),
                };
            }
            let next_failures = *failures + 1;
            migrate_legacy(
                &state,
                *current + 1,
                next_failures,
                legacy_retry_delay(next_failures),
            )
        }
        _ => legacy_unchanged(state),
    }
}

// ---------------------------------------------------------------------------
// 未读选择器
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct SessionTime {
    pub idle: Option<i64>,
    pub viewed: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnreadSession {
    pub id: String,
    pub time: SessionTime,
}

/// 服务器认为的未读：最新终态执行晚于任意客户端上次查看的时间。
pub fn is_session_unread(time: &SessionTime) -> bool {
    let Some(idle) = time.idle else {
        return false;
    };
    match time.viewed {
        None => true,
        Some(viewed) => idle > viewed,
    }
}

/// 本客户端当前是否把会话显示为未读；旧列表迁移完成前尊重旧列表。
pub fn select_session_unread(
    state: &LegacyMigrationState,
    session: Option<&UnreadSession>,
) -> bool {
    if matches!(
        state,
        LegacyMigrationState::Loading | LegacyMigrationState::Disposed
    ) {
        return false;
    }
    let Some(session) = session else {
        return false;
    };
    let Some(idle) = session.time.idle else {
        return false;
    };
    if !is_session_unread(&session.time) {
        return false;
    }
    let Some(reported) = state.reported() else {
        return false;
    };
    if idle <= reported.get(&session.id).copied().unwrap_or(i64::MIN) {
        return false;
    }
    if matches!(state, LegacyMigrationState::Done { .. }) {
        return true;
    }
    let Some(carry) = state.carry() else {
        return false;
    };
    carry.unseen.contains(&session.id) || idle > carry.started
}

/// 服务器未读但本客户端显示已读的会话，由旧列表携带信息补报。
pub fn select_legacy_hidden_reports(
    state: &LegacyMigrationState,
    sessions: &[UnreadSession],
) -> Vec<LegacyViewReport> {
    sessions
        .iter()
        .filter(|session| {
            session
                .time
                .idle
                .is_some_and(|_| is_session_unread(&session.time))
                && !select_session_unread(state, Some(session))
        })
        .filter_map(|session| {
            session.time.idle.map(|idle| LegacyViewReport {
                session_id: session.id.clone(),
                idle,
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Toast 队列模型
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ToastVariant {
    #[default]
    Info,
    Success,
    Error,
    Warning,
    Loading,
}

impl ToastVariant {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Success => "success",
            Self::Error => "error",
            Self::Warning => "warning",
            Self::Loading => "loading",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ToastActionVariant {
    #[default]
    Primary,
    Secondary,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToastAction {
    pub label: String,
    pub variant: ToastActionVariant,
    /// 点击后关闭 toast。
    pub dismiss_on_click: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct ToastOptions {
    pub title: Option<String>,
    pub description: Option<String>,
    pub variant: ToastVariant,
    pub duration_ms: Option<u64>,
    pub persistent: bool,
    pub actions: Vec<ToastAction>,
}

impl ToastOptions {
    pub fn new(title: impl Into<String>) -> Self {
        Self {
            title: Some(title.into()),
            ..Default::default()
        }
    }

    pub fn with_description(mut self, description: impl Into<String>) -> Self {
        self.description = Some(description.into());
        self
    }

    pub fn with_variant(mut self, variant: ToastVariant) -> Self {
        self.variant = variant;
        self
    }

    fn same_presentation(&self, other: &ToastOptions) -> bool {
        self.title == other.title
            && self.description == other.description
            && self.variant == other.variant
            && self.duration_ms == other.duration_ms
            && self.persistent == other.persistent
            && self.actions.len() == other.actions.len()
            && self.actions.iter().zip(&other.actions).all(|(first, second)| {
                first.label == second.label
                    && first.variant == second.variant
                    && first.dismiss_on_click == second.dismiss_on_click
            })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Toast {
    pub id: u64,
    pub options: ToastOptions,
    /// 重复展示同一 toast 时递增，供界面做脉冲提示。
    pub pulses: u64,
}

/// 对应 `showToast` 的去重与队列规则：同一表现的 toast 若在队尾则
/// 原地更新并脉冲；若不在队尾则移除旧条目后重新追加。
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct ToastQueue {
    toasts: Vec<Toast>,
    next_id: u64,
}

impl ToastQueue {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn toasts(&self) -> &[Toast] {
        &self.toasts
    }

    pub fn len(&self) -> usize {
        self.toasts.len()
    }

    pub fn is_empty(&self) -> bool {
        self.toasts.is_empty()
    }

    pub fn show(&mut self, options: ToastOptions) -> u64 {
        let active = self
            .toasts
            .iter()
            .position(|toast| toast.options.same_presentation(&options));
        if let Some(index) = active {
            if index + 1 == self.toasts.len() {
                let toast = &mut self.toasts[index];
                toast.options = options;
                toast.pulses += 1;
                return toast.id;
            }
            self.toasts.remove(index);
        }
        let id = self.next_id.max(1);
        self.next_id = id + 1;
        self.toasts.push(Toast {
            id,
            options,
            pulses: 0,
        });
        id
    }

    pub fn dismiss(&mut self, id: u64) -> bool {
        let before = self.toasts.len();
        self.toasts.retain(|toast| toast.id != id);
        before != self.toasts.len()
    }

    pub fn dismiss_all(&mut self) {
        self.toasts.clear();
    }
}

// ---------------------------------------------------------------------------
// 提示音选项（对应 `notifications/sound.ts`）
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SoundOption {
    pub id: &'static str,
    /// i18n 文案键，对应 `zh.ts` 的 `sound.option.*`。
    pub label: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SoundSeries {
    pub prefix: &'static str,
    /// i18n 文案键，对应 `zh.ts` 的 `sound.series.*`。
    pub label: &'static str,
}

pub const SOUND_SERIES: &[SoundSeries] = &[
    SoundSeries {
        prefix: "alert",
        label: "sound.series.alert",
    },
    SoundSeries {
        prefix: "bip-bop",
        label: "sound.series.bipBop",
    },
    SoundSeries {
        prefix: "staplebops",
        label: "sound.series.staplebops",
    },
    SoundSeries {
        prefix: "nope",
        label: "sound.series.nope",
    },
    SoundSeries {
        prefix: "yup",
        label: "sound.series.yup",
    },
];

pub const SOUND_OPTIONS: &[SoundOption] = &[
    SoundOption { id: "alert-01", label: "sound.option.alert01" },
    SoundOption { id: "alert-02", label: "sound.option.alert02" },
    SoundOption { id: "alert-03", label: "sound.option.alert03" },
    SoundOption { id: "alert-04", label: "sound.option.alert04" },
    SoundOption { id: "alert-05", label: "sound.option.alert05" },
    SoundOption { id: "alert-06", label: "sound.option.alert06" },
    SoundOption { id: "alert-07", label: "sound.option.alert07" },
    SoundOption { id: "alert-08", label: "sound.option.alert08" },
    SoundOption { id: "alert-09", label: "sound.option.alert09" },
    SoundOption { id: "alert-10", label: "sound.option.alert10" },
    SoundOption {
        id: "bip-bop-01",
        label: "sound.option.bipbop01",
    },
    SoundOption {
        id: "bip-bop-02",
        label: "sound.option.bipbop02",
    },
    SoundOption {
        id: "bip-bop-03",
        label: "sound.option.bipbop03",
    },
    SoundOption {
        id: "bip-bop-04",
        label: "sound.option.bipbop04",
    },
    SoundOption {
        id: "bip-bop-05",
        label: "sound.option.bipbop05",
    },
    SoundOption {
        id: "bip-bop-06",
        label: "sound.option.bipbop06",
    },
    SoundOption {
        id: "bip-bop-07",
        label: "sound.option.bipbop07",
    },
    SoundOption {
        id: "bip-bop-08",
        label: "sound.option.bipbop08",
    },
    SoundOption {
        id: "bip-bop-09",
        label: "sound.option.bipbop09",
    },
    SoundOption {
        id: "bip-bop-10",
        label: "sound.option.bipbop10",
    },
    SoundOption {
        id: "staplebops-01",
        label: "sound.option.staplebops01",
    },
    SoundOption {
        id: "staplebops-02",
        label: "sound.option.staplebops02",
    },
    SoundOption {
        id: "staplebops-03",
        label: "sound.option.staplebops03",
    },
    SoundOption {
        id: "staplebops-04",
        label: "sound.option.staplebops04",
    },
    SoundOption {
        id: "staplebops-05",
        label: "sound.option.staplebops05",
    },
    SoundOption {
        id: "staplebops-06",
        label: "sound.option.staplebops06",
    },
    SoundOption {
        id: "staplebops-07",
        label: "sound.option.staplebops07",
    },
    SoundOption {
        id: "nope-01",
        label: "sound.option.nope01",
    },
    SoundOption {
        id: "nope-02",
        label: "sound.option.nope02",
    },
    SoundOption {
        id: "nope-03",
        label: "sound.option.nope03",
    },
    SoundOption {
        id: "nope-04",
        label: "sound.option.nope04",
    },
    SoundOption {
        id: "nope-05",
        label: "sound.option.nope05",
    },
    SoundOption {
        id: "nope-06",
        label: "sound.option.nope06",
    },
    SoundOption {
        id: "nope-07",
        label: "sound.option.nope07",
    },
    SoundOption {
        id: "nope-08",
        label: "sound.option.nope08",
    },
    SoundOption {
        id: "nope-09",
        label: "sound.option.nope09",
    },
    SoundOption {
        id: "nope-10",
        label: "sound.option.nope10",
    },
    SoundOption {
        id: "nope-11",
        label: "sound.option.nope11",
    },
    SoundOption {
        id: "nope-12",
        label: "sound.option.nope12",
    },
    SoundOption {
        id: "yup-01",
        label: "sound.option.yup01",
    },
    SoundOption {
        id: "yup-02",
        label: "sound.option.yup02",
    },
    SoundOption {
        id: "yup-03",
        label: "sound.option.yup03",
    },
    SoundOption {
        id: "yup-04",
        label: "sound.option.yup04",
    },
    SoundOption {
        id: "yup-05",
        label: "sound.option.yup05",
    },
    SoundOption {
        id: "yup-06",
        label: "sound.option.yup06",
    },
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn view_report_starts_new_attempt_and_ignores_older_idle() {
        let state = INITIAL_VIEW_REPORT_STATE;
        let started = transition_view_report(state, ViewReportEvent::View { idle: 100 });
        assert_eq!(
            started.state,
            ViewReportState::Reporting {
                idle: 100,
                attempt: 1,
                failures: 0,
            }
        );
        assert_eq!(
            started.effects,
            vec![ViewReportEffect::Send {
                idle: 100,
                attempt: 1,
                delay_ms: 0,
            }]
        );

        let same_or_older = transition_view_report(
            started.state,
            ViewReportEvent::View { idle: 90 },
        );
        assert_eq!(same_or_older.state, started.state);
        assert!(same_or_older.effects.is_empty());

        let newer = transition_view_report(
            started.state,
            ViewReportEvent::View { idle: 120 },
        );
        assert_eq!(
            newer.effects,
            vec![
                ViewReportEffect::SendCancel,
                ViewReportEffect::Send {
                    idle: 120,
                    attempt: 2,
                    delay_ms: 0,
                },
            ]
        );
    }

    #[test]
    fn view_report_retries_with_backoff_then_fails_and_recovers() {
        let started = transition_view_report(
            INITIAL_VIEW_REPORT_STATE,
            ViewReportEvent::View { idle: 50 },
        );
        assert_eq!(view_retry_delay(1), 250);
        assert_eq!(view_retry_delay(2), 500);
        assert_eq!(view_retry_delay(5), 4000);
        assert_eq!(view_retry_delay(6), 5000);
        assert_eq!(view_retry_delay(20), 5000);

        let mut state = started.state;
        let mut delays = Vec::new();
        for failures in 1..=VIEW_RETRY_LIMIT {
            let next = transition_view_report(
                state,
                ViewReportEvent::ReportFailed {
                    attempt: 1,
                    not_found: false,
                },
            );
            let ViewReportState::Reporting {
                failures: actual,
                ..
            } = next.state
            else {
                panic!("未达到重试上限前应保持上报中");
            };
            assert_eq!(actual, failures);
            match next.effects.as_slice() {
                [ViewReportEffect::Send { delay_ms, .. }] => delays.push(*delay_ms),
                other => panic!("意外的副作用：{other:?}"),
            }
            state = next.state;
        }
        assert_eq!(delays, vec![250, 500, 1000, 2000, 4000, 5000]);

        let failed = transition_view_report(
            state,
            ViewReportEvent::ReportFailed {
                attempt: 1,
                not_found: false,
            },
        );
        assert_eq!(
            failed.state,
            ViewReportState::Failed {
                idle: 50,
                attempt: 1,
            }
        );
        assert!(failed.effects.is_empty());

        // 失败状态下任意再次查看都会重试，并保留更大的水位。
        let retried = transition_view_report(
            failed.state,
            ViewReportEvent::View { idle: 40 },
        );
        assert_eq!(
            retried.state,
            ViewReportState::Reporting {
                idle: 50,
                attempt: 2,
                failures: 0,
            }
        );
        assert_eq!(
            retried.effects,
            vec![ViewReportEffect::Send {
                idle: 50,
                attempt: 2,
                delay_ms: 0,
            }]
        );

        let connected = transition_view_report(
            failed.state,
            ViewReportEvent::Connected,
        );
        assert_eq!(
            connected.state,
            ViewReportState::Reporting {
                idle: 50,
                attempt: 2,
                failures: 0,
            }
        );
        assert!(matches!(
            connected.effects.as_slice(),
            [ViewReportEffect::Send { delay_ms: 0, .. }]
        ));
    }

    #[test]
    fn view_report_handles_stale_results_not_found_and_dispose() {
        let started = transition_view_report(
            INITIAL_VIEW_REPORT_STATE,
            ViewReportEvent::View { idle: 10 },
        );
        let stale = transition_view_report(
            started.state,
            ViewReportEvent::ReportSucceeded { attempt: 9 },
        );
        assert_eq!(stale.state, started.state);
        assert!(stale.effects.is_empty());

        let succeeded = transition_view_report(
            started.state,
            ViewReportEvent::ReportSucceeded { attempt: 1 },
        );
        assert_eq!(
            succeeded.state,
            ViewReportState::Reported {
                idle: 10,
                attempt: 1,
            }
        );

        let newer = transition_view_report(
            succeeded.state,
            ViewReportEvent::View { idle: 20 },
        );
        assert_eq!(
            newer.effects.len(),
            1,
            "已上报状态不需要取消旧请求"
        );

        let not_found = transition_view_report(
            newer.state,
            ViewReportEvent::ReportFailed {
                attempt: 2,
                not_found: true,
            },
        );
        assert_eq!(
            not_found.state,
            ViewReportState::Unreported { attempt: 2 }
        );
        assert_eq!(not_found.effects, vec![ViewReportEffect::Forget]);

        let disposed = transition_view_report(
            started.state,
            ViewReportEvent::Disposed,
        );
        assert_eq!(disposed.state, ViewReportState::Disposed);
        assert_eq!(disposed.effects, vec![ViewReportEffect::SendCancel]);
        let after = transition_view_report(
            disposed.state,
            ViewReportEvent::View { idle: 100 },
        );
        assert_eq!(after.state, ViewReportState::Disposed);
        assert!(after.effects.is_empty());

        let cancelled = transition_view_report(
            succeeded.state,
            ViewReportEvent::Disposed,
        );
        assert_eq!(cancelled.state, ViewReportState::Disposed);
        assert!(cancelled.effects.is_empty());
    }

    fn hydrated_state(
        list: Option<Vec<LegacyListItem>>,
        started: Option<i64>,
        now: i64,
        connected: bool,
    ) -> LegacyMigrationTransition {
        transition_legacy_migration(
            INITIAL_LEGACY_MIGRATION_STATE,
            LegacyMigrationEvent::Hydrated {
                list,
                started,
                now,
                connected,
            },
        )
    }

    #[test]
    fn legacy_hydrate_without_list_finishes_and_with_list_persists_started() {
        let done = hydrated_state(None, None, 100, true);
        assert_eq!(
            done.state,
            LegacyMigrationState::Done {
                reported: BTreeMap::new(),
            }
        );
        assert!(done.effects.is_empty());

        let idle = hydrated_state(
            Some(vec![
                LegacyListItem {
                    session: Some("a".into()),
                    viewed: false,
                },
                LegacyListItem {
                    session: Some("b".into()),
                    viewed: true,
                },
                LegacyListItem {
                    session: Some("a".into()),
                    viewed: false,
                },
                LegacyListItem {
                    session: None,
                    viewed: false,
                },
            ]),
            None,
            100,
            false,
        );
        assert_eq!(
            idle.state,
            LegacyMigrationState::Idle {
                carry: LegacyCarry {
                    unseen: ["a".into()].into_iter().collect(),
                    started: 100,
                },
                reported: BTreeMap::new(),
                attempt: 0,
            }
        );
        assert_eq!(
            idle.effects,
            vec![LegacyMigrationEffect::PersistStarted { started: 100 }]
        );

        let migrated = hydrated_state(
            Some(vec![LegacyListItem {
                session: Some("a".into()),
                viewed: false,
            }]),
            Some(10),
            100,
            true,
        );
        assert!(matches!(
            migrated.state,
            LegacyMigrationState::Migrating {
                attempt: 1,
                failures: 0,
                ..
            }
        ));
        assert_eq!(
            migrated.effects,
            vec![LegacyMigrationEffect::Run {
                attempt: 1,
                delay_ms: 5_000,
            }]
        );

        let still_loading = transition_legacy_migration(
            INITIAL_LEGACY_MIGRATION_STATE,
            LegacyMigrationEvent::RunSucceeded { attempt: 1 },
        );
        assert_eq!(
            still_loading.state,
            INITIAL_LEGACY_MIGRATION_STATE
        );
    }

    #[test]
    fn legacy_migration_retries_cancels_and_recovers() {
        let state = hydrated_state(
            Some(vec![]),
            Some(10),
            100,
            true,
        )
        .state;

        let cancelled = transition_legacy_migration(
            state.clone(),
            LegacyMigrationEvent::ConnectionChanged { connected: false },
        );
        assert_eq!(
            cancelled.state,
            LegacyMigrationState::Idle {
                carry: LegacyCarry {
                    unseen: BTreeSet::new(),
                    started: 10,
                },
                reported: BTreeMap::new(),
                attempt: 1,
            }
        );
        assert_eq!(
            cancelled.effects,
            vec![LegacyMigrationEffect::RunCancel]
        );

        let reconnected = transition_legacy_migration(
            cancelled.state,
            LegacyMigrationEvent::ConnectionChanged { connected: true },
        );
        assert!(matches!(
            reconnected.state,
            LegacyMigrationState::Migrating { attempt: 2, failures: 0, .. }
        ));
        assert_eq!(
            reconnected.effects,
            vec![LegacyMigrationEffect::Run {
                attempt: 2,
                delay_ms: 5_000,
            }]
        );

        // 依次检查三次退避，然后用当前 attempt 触发最终放弃并回到 idle。
        let mut state = hydrated_state(Some(vec![]), Some(10), 100, true).state;
        let expected = [(1u64, 5_000u64), (2, 10_000), (3, 20_000)];
        for (index, (attempt, delay)) in expected.into_iter().enumerate() {
            let next = transition_legacy_migration(
                state,
                LegacyMigrationEvent::RunFailed { attempt },
            );
            assert_eq!(
                next.state,
                LegacyMigrationState::Migrating {
                    carry: LegacyCarry {
                        unseen: BTreeSet::new(),
                        started: 10,
                    },
                    reported: BTreeMap::new(),
                    attempt: attempt + 1,
                    failures: index as u32 + 1,
                }
            );
            assert_eq!(
                next.effects,
                vec![LegacyMigrationEffect::Run {
                    attempt: attempt + 1,
                    delay_ms: delay,
                }]
            );
            state = next.state;
        }
        let gave_up = transition_legacy_migration(
            state,
            LegacyMigrationEvent::RunFailed { attempt: 4 },
        );
        assert_eq!(
            gave_up.state,
            LegacyMigrationState::Idle {
                carry: LegacyCarry {
                    unseen: BTreeSet::new(),
                    started: 10,
                },
                reported: BTreeMap::new(),
                attempt: 4,
            }
        );
        assert!(gave_up.effects.is_empty());

        let done = transition_legacy_migration(
            hydrated_state(Some(vec![]), Some(10), 100, true).state,
            LegacyMigrationEvent::RunSucceeded { attempt: 1 },
        );
        assert_eq!(
            done.state,
            LegacyMigrationState::Done {
                reported: BTreeMap::new(),
            }
        );
        assert_eq!(done.effects, vec![LegacyMigrationEffect::PersistRemove]);

        let stale = transition_legacy_migration(
            hydrated_state(Some(vec![]), Some(10), 100, true).state,
            LegacyMigrationEvent::RunSucceeded { attempt: 99 },
        );
        assert!(matches!(
            stale.state,
            LegacyMigrationState::Migrating { .. }
        ));

        let disposed = transition_legacy_migration(
            hydrated_state(Some(vec![]), Some(10), 100, true).state,
            LegacyMigrationEvent::Disposed,
        );
        assert_eq!(disposed.state, LegacyMigrationState::Disposed);
        assert_eq!(disposed.effects, vec![LegacyMigrationEffect::RunCancel]);
        let disposed_idle = transition_legacy_migration(
            hydrated_state(Some(vec![]), Some(10), 100, false).state,
            LegacyMigrationEvent::Disposed,
        );
        assert_eq!(disposed_idle.state, LegacyMigrationState::Disposed);
        assert!(disposed_idle.effects.is_empty());
    }

    #[test]
    fn legacy_sessions_reported_updates_even_after_done() {
        let state = hydrated_state(Some(vec![]), Some(10), 100, false).state;
        let updated = transition_legacy_migration(
            state,
            LegacyMigrationEvent::SessionsReported {
                reports: vec![
                    LegacyViewReport {
                        session_id: "a".into(),
                        idle: 50,
                    },
                    LegacyViewReport {
                        session_id: "a".into(),
                        idle: 30,
                    },
                ],
            },
        );
        assert!(matches!(
            &updated.state,
            LegacyMigrationState::Idle { reported, .. }
                if reported.get("a") == Some(&50)
        ));

        let done = LegacyMigrationState::Done {
            reported: [("a".to_string(), 50)].into_iter().collect(),
        };
        let done_update = transition_legacy_migration(
            done.clone(),
            LegacyMigrationEvent::SessionsReported {
                reports: vec![LegacyViewReport {
                    session_id: "b".into(),
                    idle: 70,
                }],
            },
        );
        assert!(matches!(
            &done_update.state,
            LegacyMigrationState::Done { reported }
                if reported.get("b") == Some(&70)
        ));
        let unchanged = transition_legacy_migration(
            done,
            LegacyMigrationEvent::ConnectionChanged { connected: true },
        );
        assert!(matches!(
            unchanged.state,
            LegacyMigrationState::Done { .. }
        ));
    }

    #[test]
    fn unread_selectors_honour_carry_and_reported_watermarks() {
        let session = |id: &str, idle: Option<i64>, viewed: Option<i64>| UnreadSession {
            id: id.into(),
            time: SessionTime { idle, viewed },
        };
        assert!(!is_session_unread(&SessionTime {
            idle: None,
            viewed: None,
        }));
        assert!(is_session_unread(&SessionTime {
            idle: Some(10),
            viewed: None,
        }));
        assert!(!is_session_unread(&SessionTime {
            idle: Some(10),
            viewed: Some(10),
        }));
        assert!(is_session_unread(&SessionTime {
            idle: Some(11),
            viewed: Some(10),
        }));

        let loading = INITIAL_LEGACY_MIGRATION_STATE;
        assert!(!select_session_unread(
            &loading,
            Some(&session("a", Some(50), None)),
        ));

        let state = hydrated_state(
            Some(vec![LegacyListItem {
                session: Some("old".into()),
                viewed: false,
            }]),
            Some(100),
            120,
            false,
        )
        .state;
        let old = session("old", Some(80), None);
        let fresh = session("new", Some(101), None);
        assert!(select_session_unread(&state, Some(&old)));
        assert!(select_session_unread(&state, Some(&fresh)));
        assert!(!select_session_unread(
            &state,
            Some(&session("seen", Some(50), Some(50))),
        ));
        assert!(!select_session_unread(
            &state,
            Some(&session("lying-idle", None, None)),
        ));
        assert!(!select_session_unread(&state, None));

        let hidden = select_legacy_hidden_reports(
            &state,
            &[old.clone(), fresh.clone(), session("seen", Some(50), Some(50))],
        );
        assert!(hidden.is_empty());

        let after_report = transition_legacy_migration(
            state,
            LegacyMigrationEvent::SessionsReported {
                reports: vec![LegacyViewReport {
                    session_id: "old".into(),
                    idle: 80,
                }],
            },
        )
        .state;
        assert!(!select_session_unread(&after_report, Some(&old)));
        let hidden = select_legacy_hidden_reports(&after_report, &[old, fresh]);
        assert_eq!(
            hidden,
            vec![LegacyViewReport {
                session_id: "old".into(),
                idle: 80,
            }]
        );

        let done = transition_legacy_migration(
            hydrated_state(Some(vec![LegacyListItem {
                session: Some("x".into()),
                viewed: false,
            }]), Some(10), 20, true)
                .state,
            LegacyMigrationEvent::RunSucceeded { attempt: 1 },
        )
        .state;
        assert!(select_session_unread(
            &done,
            Some(&session("any", Some(5), None)),
        ));
        assert!(!select_session_unread(
            &done,
            Some(&session("any", Some(1), Some(1))),
        ));
    }

    #[test]
    fn toast_queue_dedupes_only_at_tail_and_pulses() {
        let mut queue = ToastQueue::new();
        let first = ToastOptions::new("保存成功")
            .with_description("配置已保存")
            .with_variant(ToastVariant::Success);
        let first_id = queue.show(first.clone());
        assert_eq!(queue.len(), 1);
        assert_eq!(queue.toasts()[0].pulses, 0);

        let repeated_id = queue.show(first.clone());
        assert_eq!(repeated_id, first_id);
        assert_eq!(queue.len(), 1);
        assert_eq!(queue.toasts()[0].pulses, 1);

        let second = ToastOptions::new("出现错误").with_variant(ToastVariant::Error);
        let second_id = queue.show(second);
        assert_ne!(second_id, first_id);
        assert_eq!(queue.len(), 2);

        // 同一个表现不在队尾：移除旧条目并重新追加。
        let moved_id = queue.show(first);
        assert_ne!(moved_id, first_id);
        assert_eq!(queue.len(), 2);
        assert_eq!(
            queue.toasts().iter().map(|toast| toast.id).collect::<Vec<_>>(),
            vec![second_id, moved_id]
        );
        assert_eq!(
            queue.toasts()[1].options.variant,
            ToastVariant::Success
        );

        assert!(queue.dismiss(moved_id));
        assert!(!queue.dismiss(moved_id));
        assert_eq!(queue.len(), 1);
        queue.dismiss_all();
        assert!(queue.is_empty());

        let with_action = ToastOptions {
            actions: vec![ToastAction {
                label: "重试".into(),
                variant: ToastActionVariant::Primary,
                dismiss_on_click: true,
            }],
            ..ToastOptions::default()
        };
        let id = queue.show(with_action.clone());
        let again = queue.show(ToastOptions {
            duration_ms: Some(1000),
            ..with_action
        });
        assert_ne!(id, again, "时长不同视为不同的 toast");
        assert_eq!(queue.len(), 2);
    }

    #[test]
    fn sound_options_cover_all_series_in_order() {
        assert_eq!(
            SOUND_SERIES
                .iter()
                .map(|series| series.prefix)
                .collect::<Vec<_>>(),
            vec!["alert", "bip-bop", "staplebops", "nope", "yup"]
        );
        assert_eq!(SOUND_OPTIONS.len(), 45);
        assert_eq!(SOUND_OPTIONS.first().unwrap().id, "alert-01");
        assert_eq!(SOUND_OPTIONS.last().unwrap().id, "yup-06");
        for option in SOUND_OPTIONS {
            assert!(
                SOUND_SERIES
                    .iter()
                    .any(|series| option.id.starts_with(series.prefix)),
                "未知音色：{}",
                option.id
            );
            assert!(option.label.starts_with("sound.option."));
        }
        let unique: BTreeSet<&str> = SOUND_OPTIONS
            .iter()
            .map(|option| option.id)
            .collect();
        assert_eq!(unique.len(), SOUND_OPTIONS.len());
    }
}
