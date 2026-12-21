//! 收件箱域模型：五种待办条目、映射、筛选、搜索、已读与处理记录。
//! 对应 Electron `packages/app/src/inbox/{model,filters}.ts`。

use std::collections::{BTreeMap, BTreeSet};

/// 列表与详情摘要保留的定时任务产出长度。
pub const OUTPUT_PREVIEW: usize = 280;

/// 收件箱筛选（与 `INBOX_FILTERS` 一致）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InboxFilter {
    All,
    Pending,
    Failed,
    Done,
}

pub const INBOX_FILTERS: [InboxFilter; 4] = [
    InboxFilter::All,
    InboxFilter::Pending,
    InboxFilter::Failed,
    InboxFilter::Done,
];

impl InboxFilter {
    pub fn label(self) -> &'static str {
        match self {
            Self::All => "全部",
            Self::Pending => "待处理",
            Self::Failed => "失败",
            Self::Done => "已完成",
        }
    }
}

/// 条目种类（对应 `InboxKind`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InboxKind {
    Question,
    Approval,
    Failure,
    Output,
    Result,
}

impl InboxKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Approval => "审批",
            Self::Question => "提问",
            Self::Failure => "失败",
            Self::Output => "产出",
            Self::Result => "结果",
        }
    }
}

/// 条目状态（对应 `InboxStatus`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InboxStatus {
    Pending,
    Done,
    Failed,
}

impl InboxStatus {
    pub fn label(self) -> &'static str {
        match self {
            Self::Pending => "待处理",
            Self::Done => "已完成",
            Self::Failed => "失败",
        }
    }
}

/// 条目可执行的动作（对应 `InboxAction`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InboxAction {
    Permission {
        session_id: String,
        request_id: String,
    },
    Form {
        session_id: String,
        form_id: String,
    },
    OpenSession {
        session_id: String,
    },
    OpenSchedule {
        schedule_id: String,
    },
    OpenKnowledge {
        library_id: String,
    },
    Plugin {
        server: String,
        plugin_id: String,
        inbox_id: String,
    },
}

/// 人如何关闭这一项；Done 历史保留决定本身。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InboxDecision {
    Once,
    Always,
    Reject,
    Answered,
    Dismissed,
}

impl InboxDecision {
    pub fn label(self) -> &'static str {
        match self {
            Self::Once => "仅此一次",
            Self::Always => "始终允许",
            Self::Reject => "已拒绝",
            Self::Answered => "已回复",
            Self::Dismissed => "已忽略",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InboxAnswer {
    pub label: String,
    pub value: String,
}

/// 关闭记录（对应 `InboxResolution`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InboxResolution {
    pub decision: InboxDecision,
    pub at: i64,
    /// 仅已回答的提问携带提交的标签与值。
    pub answers: Vec<InboxAnswer>,
}

/// 条目来源类型。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceKind {
    Session,
    Schedule,
    Knowledge,
    Plugin,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InboxSource {
    pub kind: SourceKind,
    pub id: String,
    pub name: Option<String>,
}

/// 一条收件箱事项（对应 `InboxItem`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InboxItem {
    /// 轮询之间保持稳定：服务端、种类与来源请求或记录。
    pub key: String,
    pub kind: InboxKind,
    pub status: InboxStatus,
    pub title: String,
    pub summary: String,
    pub source: InboxSource,
    pub project_id: Option<String>,
    pub created_at: i64,
    pub expires_at: Option<i64>,
    pub action: InboxAction,
    pub resolution: Option<InboxResolution>,
}

/// 会话摘要（映射来源条目所需的最少字段）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionRef {
    pub id: String,
    pub title: Option<String>,
    pub project_id: Option<String>,
}

/// 等待中的权限请求。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PermissionRequest {
    pub id: String,
    /// 代理想要执行的动作名。
    pub action: String,
    pub resources: Vec<String>,
}

/// 会话表单信息。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormInfo {
    pub id: String,
    pub title: String,
}

/// 定时任务的最近一次运行结果。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScheduleOutcome {
    Failed,
    Expired,
    Fired,
    Checked,
    Skipped,
    Disabled,
    Late,
    Other,
}

/// 定时任务摘要。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScheduleInfo {
    pub id: String,
    pub name: Option<String>,
    pub last_outcome: Option<ScheduleOutcome>,
    pub last_output: Option<String>,
    pub last_fired_at: Option<i64>,
    /// 任务记录最近更新时间，用于缺省的收到时间。
    pub updated_at: i64,
}

impl ScheduleInfo {
    pub fn created_at(&self) -> i64 {
        self.last_fired_at.unwrap_or(self.updated_at)
    }
}

/// 知识库索引状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KnowledgeStatus {
    Empty,
    Indexing,
    Ready,
    Failed,
}

/// 知识库摘要。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KnowledgeInfo {
    pub id: String,
    pub name: String,
    pub status: KnowledgeStatus,
    pub document_count: u32,
    pub indexed_at: Option<i64>,
    pub updated_at: i64,
}

impl KnowledgeInfo {
    pub fn created_at(&self) -> i64 {
        self.indexed_at.unwrap_or(self.updated_at)
    }
}

/// 插件发布到收件箱的记录。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginInboxRecord {
    pub id: String,
    pub plugin: String,
    pub status: InboxStatus,
    pub title: String,
    pub summary: String,
    pub created_at: i64,
    pub expires_at: Option<i64>,
    /// 服务端记录的已读状态。
    pub seen: bool,
}

/// 未命名来源的兜底名称。
const UNTITLED: &str = "未命名";

fn session_name(session: &SessionRef) -> String {
    session
        .title
        .as_deref()
        .filter(|title| !title.is_empty())
        .unwrap_or(UNTITLED)
        .to_string()
}

/// 映射一条等待中的权限请求：会话名说明来源，动作名说明代理想做什么。
pub fn permission_item(
    server: &str,
    session: &SessionRef,
    request: &PermissionRequest,
    created_at: i64,
) -> InboxItem {
    let name = session_name(session);
    InboxItem {
        key: format!("{server}\0approval\0{}", request.id),
        kind: InboxKind::Approval,
        status: InboxStatus::Pending,
        title: format!("需要批准：{}", request.action),
        summary: name.clone(),
        source: InboxSource {
            kind: SourceKind::Session,
            id: session.id.clone(),
            name: Some(name),
        },
        project_id: session.project_id.clone(),
        created_at,
        expires_at: None,
        action: InboxAction::Permission {
            session_id: session.id.clone(),
            request_id: request.id.clone(),
        },
        resolution: None,
    }
}

/// 映射一条未回答的会话表单：表单标题说明它在问什么。
pub fn question_item(
    server: &str,
    session: &SessionRef,
    form: &FormInfo,
    created_at: i64,
) -> InboxItem {
    let name = session_name(session);
    InboxItem {
        key: format!("{server}\0question\0{}", form.id),
        kind: InboxKind::Question,
        status: InboxStatus::Pending,
        title: format!("{name} 需要回答"),
        summary: form.title.clone(),
        source: InboxSource {
            kind: SourceKind::Session,
            id: session.id.clone(),
            name: Some(name),
        },
        project_id: session.project_id.clone(),
        created_at,
        expires_at: None,
        action: InboxAction::Form {
            session_id: session.id.clone(),
            form_id: form.id.clone(),
        },
        resolution: None,
    }
}

/// 映射最近一次运行失败的会话；其他结果或仍在运行的会话不算收件箱事项。
pub fn session_failure_item(server: &str, session: &SessionRef, created_at: i64) -> InboxItem {
    let name = session_name(session);
    InboxItem {
        key: format!("{server}\0failure\0session\0{}", session.id),
        kind: InboxKind::Failure,
        status: InboxStatus::Failed,
        title: format!("{name} 失败"),
        summary: "会话因错误停止".to_string(),
        source: InboxSource {
            kind: SourceKind::Session,
            id: session.id.clone(),
            name: Some(name),
        },
        project_id: session.project_id.clone(),
        created_at,
        expires_at: None,
        action: InboxAction::OpenSession {
            session_id: session.id.clone(),
        },
        resolution: None,
    }
}

/// 映射定时任务：失败或过期是失败；触发且有产出是待接受；其余不入收件箱。
pub fn schedule_item(server: &str, schedule: &ScheduleInfo) -> Option<InboxItem> {
    let name = schedule
        .name
        .as_deref()
        .filter(|name| !name.is_empty())
        .unwrap_or(UNTITLED)
        .to_string();
    let created_at = schedule.created_at();

    if matches!(
        schedule.last_outcome,
        Some(ScheduleOutcome::Failed | ScheduleOutcome::Expired)
    ) {
        let summary = if schedule.last_outcome == Some(ScheduleOutcome::Failed) {
            "最近一次运行失败"
        } else {
            "定时任务已过期"
        };
        return Some(InboxItem {
            key: format!("{server}\0failure\0schedule\0{}", schedule.id),
            kind: InboxKind::Failure,
            status: InboxStatus::Failed,
            title: format!("{name} 失败"),
            summary: summary.to_string(),
            source: InboxSource {
                kind: SourceKind::Schedule,
                id: schedule.id.clone(),
                name: Some(name),
            },
            project_id: None,
            created_at,
            expires_at: None,
            action: InboxAction::OpenSchedule {
                schedule_id: schedule.id.clone(),
            },
            resolution: None,
        });
    }

    if schedule.last_outcome != Some(ScheduleOutcome::Fired) {
        return None;
    }
    let output = schedule.last_output.as_deref()?.trim();
    if output.is_empty() {
        return None;
    }

    Some(InboxItem {
        key: format!("{server}\0output\0{}", schedule.id),
        kind: InboxKind::Output,
        status: InboxStatus::Pending,
        title: format!("{name} 有产出"),
        summary: preview(output),
        source: InboxSource {
            kind: SourceKind::Schedule,
            id: schedule.id.clone(),
            name: Some(name),
        },
        project_id: None,
        created_at,
        expires_at: None,
        action: InboxAction::OpenSchedule {
            schedule_id: schedule.id.clone(),
        },
        resolution: None,
    })
}

/// 映射完成索引或索引失败的知识库；空库与索引中不进入收件箱。
pub fn knowledge_item(server: &str, library: &KnowledgeInfo) -> Option<InboxItem> {
    let created_at = library.created_at();
    if library.status == KnowledgeStatus::Failed {
        return Some(InboxItem {
            key: format!("{server}\0failure\0knowledge\0{}", library.id),
            kind: InboxKind::Failure,
            status: InboxStatus::Failed,
            title: format!("{} 索引失败", library.name),
            summary: "索引任务失败".to_string(),
            source: InboxSource {
                kind: SourceKind::Knowledge,
                id: library.id.clone(),
                name: Some(library.name.clone()),
            },
            project_id: None,
            created_at,
            expires_at: None,
            action: InboxAction::OpenKnowledge {
                library_id: library.id.clone(),
            },
            resolution: None,
        });
    }
    if library.status != KnowledgeStatus::Ready {
        return None;
    }
    Some(InboxItem {
        key: format!("{server}\0result\0{}", library.id),
        kind: InboxKind::Result,
        status: InboxStatus::Done,
        title: "知识库已完成索引".to_string(),
        summary: format!("已索引 {} 个文档", library.document_count),
        source: InboxSource {
            kind: SourceKind::Knowledge,
            id: library.id.clone(),
            name: Some(library.name.clone()),
        },
        project_id: None,
        created_at,
        expires_at: None,
        action: InboxAction::OpenKnowledge {
            library_id: library.id.clone(),
        },
        resolution: None,
    })
}

fn preview(output: &str) -> String {
    let text = output.trim();
    let count = text.chars().count();
    if count > OUTPUT_PREVIEW {
        let mut short: String = text.chars().take(OUTPUT_PREVIEW - 1).collect();
        short.push('…');
        short
    } else {
        text.to_string()
    }
}

/// 插件条目的稳定键。
pub fn plugin_item_key(server: &str, plugin: &str, id: &str) -> String {
    format!("{server}\0plugin\0{plugin}\0{id}")
}

/// 映射插件发布的一条消息；宿主拥有行，`kind` 只决定图标，内容页归插件。
pub fn plugin_item(server: &str, record: &PluginInboxRecord) -> InboxItem {
    let kind = match record.status {
        InboxStatus::Failed => InboxKind::Failure,
        InboxStatus::Done => InboxKind::Result,
        InboxStatus::Pending => InboxKind::Output,
    };
    InboxItem {
        key: plugin_item_key(server, &record.plugin, &record.id),
        kind,
        status: record.status,
        title: record.title.clone(),
        summary: record.summary.clone(),
        source: InboxSource {
            kind: SourceKind::Plugin,
            id: record.plugin.clone(),
            name: Some(record.plugin.clone()),
        },
        project_id: None,
        created_at: record.created_at,
        expires_at: record.expires_at,
        action: InboxAction::Plugin {
            server: server.to_string(),
            plugin_id: record.plugin.clone(),
            inbox_id: record.id.clone(),
        },
        resolution: None,
    }
}

/// 聚合后的收件箱：实时条目、已处理历史与已读集合。
#[derive(Clone, Debug, Default)]
pub struct InboxState {
    live: Vec<InboxItem>,
    resolved: BTreeMap<String, InboxItem>,
    seen: BTreeSet<String>,
    plugin_seen: BTreeMap<String, bool>,
}

impl InboxState {
    pub fn new() -> Self {
        Self::default()
    }

    /// 轮询结果到达：用 fresh 列表替换实时条目，同时更新插件记录的已读状态。
    pub fn set_live(&mut self, live: Vec<InboxItem>) {
        self.live = live;
    }

    pub fn set_plugin_seen(&mut self, key: &str, seen: bool) {
        self.plugin_seen.insert(key.to_string(), seen);
    }

    /// 实时条目加上已处理历史：已处理过的条目显示为 Done 并带决定记录，按收到时间从新到旧。
    pub fn items(&self) -> Vec<InboxItem> {
        let live_keys: BTreeSet<&str> = self.live.iter().map(|item| item.key.as_str()).collect();
        let mut items: Vec<InboxItem> = self
            .live
            .iter()
            .map(|item| match self.resolved.get(&item.key) {
                Some(record) => {
                    let mut next = item.clone();
                    next.status = InboxStatus::Done;
                    next.resolution = record.resolution.clone();
                    next
                }
                None => item.clone(),
            })
            .collect();
        items.extend(
            self.resolved
                .values()
                .filter(|record| !live_keys.contains(record.key.as_str()))
                .cloned(),
        );
        items.sort_by(|left, right| right.created_at.cmp(&left.created_at));
        items
    }

    /// 记录一个人的决定，Done 历史因此能说明决定了什么。
    pub fn resolve(
        &mut self,
        item: &InboxItem,
        decision: InboxDecision,
        answers: Vec<InboxAnswer>,
        at: i64,
    ) {
        let mut record = item.clone();
        record.status = InboxStatus::Done;
        record.resolution = Some(InboxResolution {
            decision,
            at,
            answers,
        });
        self.resolved.insert(record.key.clone(), record);
    }

    /// 删除一条历史；插件消息由调用方通知服务端删除记录。
    pub fn remove(&mut self, item: &InboxItem) -> bool {
        self.seen.remove(&item.key);
        self.resolved.remove(&item.key).is_some()
    }

    /// 只有被保留的历史记录才能提供删除操作。
    pub fn history(&self, item: &InboxItem) -> bool {
        item.source.kind != SourceKind::Plugin && self.resolved.contains_key(&item.key)
    }

    pub fn unread(&self, item: &InboxItem) -> bool {
        if item.source.kind == SourceKind::Plugin {
            return !self.plugin_seen.get(&item.key).copied().unwrap_or(false);
        }
        !self.seen.contains(&item.key)
    }

    pub fn mark_seen(&mut self, item: &InboxItem) -> bool {
        if item.source.kind == SourceKind::Plugin {
            return self
                .plugin_seen
                .insert(item.key.clone(), true)
                .map(|previous| !previous)
                .unwrap_or(true);
        }
        if self.seen.contains(&item.key) {
            return false;
        }
        self.seen.insert(item.key.clone());
        true
    }

    /// 把过滤后的列表一次性标记已读；侧栏的“全部标记已读”使用它。
    pub fn mark_all_seen(&mut self, items: &[InboxItem]) {
        for item in items {
            self.mark_seen(item);
        }
    }

    pub fn unread_count(&self, items: &[InboxItem]) -> usize {
        items.iter().filter(|item| self.unread(item)).count()
    }

    pub fn resolved_count(&self) -> usize {
        self.resolved.len()
    }
}

/// 条目是否匹配筛选。
pub fn matches_filter(item: &InboxItem, filter: InboxFilter) -> bool {
    match filter {
        InboxFilter::All => true,
        InboxFilter::Pending => item.status != InboxStatus::Done,
        InboxFilter::Failed => item.status == InboxStatus::Failed,
        InboxFilter::Done => item.status == InboxStatus::Done,
    }
}

/// 条目是否匹配搜索词：标题、摘要与来源名。
pub fn matches_query(item: &InboxItem, needle: &str) -> bool {
    let needle = needle.trim().to_lowercase();
    if needle.is_empty() {
        return true;
    }
    let haystack = format!(
        "{}\n{}\n{}",
        item.title,
        item.summary,
        item.source.name.as_deref().unwrap_or("")
    )
    .to_lowercase();
    haystack.contains(&needle)
}

/// 按筛选与搜索词收窄条目，保持收到时间从新到旧的顺序。
pub fn filter_items(items: &[InboxItem], filter: InboxFilter, query: &str) -> Vec<InboxItem> {
    items
        .iter()
        .filter(|item| matches_filter(item, filter))
        .filter(|item| matches_query(item, query))
        .cloned()
        .collect()
}

/// 待处理分组：未完成（含失败）的条目。
pub fn pending_items(items: &[InboxItem], query: &str) -> Vec<InboxItem> {
    items
        .iter()
        .filter(|item| item.status != InboxStatus::Done)
        .filter(|item| matches_query(item, query))
        .cloned()
        .collect()
}

/// 已完成分组。
pub fn done_items(items: &[InboxItem], query: &str) -> Vec<InboxItem> {
    items
        .iter()
        .filter(|item| item.status == InboxStatus::Done)
        .filter(|item| matches_query(item, query))
        .cloned()
        .collect()
}

/// 搜索结果：待处理在前，已完成在后。
pub fn search_results(items: &[InboxItem], query: &str) -> Vec<InboxItem> {
    let mut results = pending_items(items, query);
    results.extend(done_items(items, query));
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, title: Option<&str>) -> SessionRef {
        SessionRef {
            id: id.to_string(),
            title: title.map(str::to_string),
            project_id: Some("proj".into()),
        }
    }

    #[test]
    fn permission_and_question_map_stable_keys_and_titles() {
        let approval = permission_item(
            "srv",
            &session("ses", Some("整理笔记")),
            &PermissionRequest {
                id: "req".into(),
                action: "bash".into(),
                resources: vec!["rm -rf tmp".into()],
            },
            100,
        );
        assert_eq!(approval.key, "srv\0approval\0req");
        assert_eq!(approval.kind, InboxKind::Approval);
        assert_eq!(approval.status, InboxStatus::Pending);
        assert_eq!(approval.title, "需要批准：bash");
        assert_eq!(approval.summary, "整理笔记");
        assert_eq!(
            approval.action,
            InboxAction::Permission {
                session_id: "ses".into(),
                request_id: "req".into(),
            }
        );

        let unnamed = permission_item(
            "srv",
            &session("ses2", None),
            &PermissionRequest {
                id: "req2".into(),
                action: "edit".into(),
                resources: vec![],
            },
            100,
        );
        assert_eq!(unnamed.summary, "未命名");

        let question = question_item(
            "srv",
            &session("ses", Some("整理笔记")),
            &FormInfo {
                id: "form".into(),
                title: "选择目录".into(),
            },
            90,
        );
        assert_eq!(question.key, "srv\0question\0form");
        assert_eq!(question.title, "整理笔记 需要回答");
        assert_eq!(question.summary, "选择目录");
        assert_eq!(question.kind, InboxKind::Question);

        let failure = session_failure_item("srv", &session("ses", Some("整理笔记")), 80);
        assert_eq!(failure.key, "srv\0failure\0session\0ses");
        assert_eq!(failure.status, InboxStatus::Failed);
        assert_eq!(failure.title, "整理笔记 失败");
        assert_eq!(failure.summary, "会话因错误停止");
        assert_eq!(
            failure.action,
            InboxAction::OpenSession {
                session_id: "ses".into()
            }
        );
    }

    #[test]
    fn schedule_mapping_handles_failure_output_and_quiet_outcomes() {
        let failed = ScheduleInfo {
            id: "task".into(),
            name: Some("晨间摘要".into()),
            last_outcome: Some(ScheduleOutcome::Failed),
            last_output: None,
            last_fired_at: Some(500),
            updated_at: 1,
        };
        let item = schedule_item("srv", &failed).unwrap();
        assert_eq!(item.key, "srv\0failure\0schedule\0task");
        assert_eq!(item.kind, InboxKind::Failure);
        assert_eq!(item.status, InboxStatus::Failed);
        assert_eq!(item.title, "晨间摘要 失败");
        assert_eq!(item.summary, "最近一次运行失败");
        assert_eq!(item.created_at, 500);

        let expired = ScheduleInfo {
            last_outcome: Some(ScheduleOutcome::Expired),
            last_fired_at: None,
            updated_at: 42,
            ..failed.clone()
        };
        let item = schedule_item("srv", &expired).unwrap();
        assert_eq!(item.key, "srv\0failure\0schedule\0task");
        assert_eq!(item.summary, "定时任务已过期");
        assert_eq!(item.created_at, 42);

        let long = "长".repeat(300);
        let fired = ScheduleInfo {
            id: "out".into(),
            name: None,
            last_outcome: Some(ScheduleOutcome::Fired),
            last_output: Some(format!("  {long}  ")),
            last_fired_at: Some(10),
            updated_at: 1,
        };
        let item = schedule_item("srv", &fired).unwrap();
        assert_eq!(item.key, "srv\0output\0out");
        assert_eq!(item.kind, InboxKind::Output);
        assert_eq!(item.status, InboxStatus::Pending);
        assert_eq!(item.title, "未命名 有产出");
        assert_eq!(item.summary.chars().count(), OUTPUT_PREVIEW);
        assert!(item.summary.ends_with('…'));

        let blank = ScheduleInfo {
            last_output: Some("   \n ".into()),
            ..fired.clone()
        };
        assert!(schedule_item("srv", &blank).is_none());

        let checked = ScheduleInfo {
            last_outcome: Some(ScheduleOutcome::Checked),
            ..fired
        };
        assert!(schedule_item("srv", &checked).is_none());
    }

    #[test]
    fn knowledge_and_plugin_mapping_follow_source_rules() {
        let ready = KnowledgeInfo {
            id: "lib".into(),
            name: "产品手册".into(),
            status: KnowledgeStatus::Ready,
            document_count: 12,
            indexed_at: Some(200),
            updated_at: 10,
        };
        let item = knowledge_item("srv", &ready).unwrap();
        assert_eq!(item.key, "srv\0result\0lib");
        assert_eq!(item.kind, InboxKind::Result);
        assert_eq!(item.status, InboxStatus::Done);
        assert_eq!(item.title, "知识库已完成索引");
        assert_eq!(item.summary, "已索引 12 个文档");
        assert_eq!(item.created_at, 200);

        let failed = KnowledgeInfo {
            status: KnowledgeStatus::Failed,
            ..ready.clone()
        };
        let item = knowledge_item("srv", &failed).unwrap();
        assert_eq!(item.key, "srv\0failure\0knowledge\0lib");
        assert_eq!(item.title, "产品手册 索引失败");
        assert_eq!(item.summary, "索引任务失败");

        let indexing = KnowledgeInfo {
            status: KnowledgeStatus::Indexing,
            ..ready
        };
        assert!(knowledge_item("srv", &indexing).is_none());

        let record = PluginInboxRecord {
            id: "msg".into(),
            plugin: "notes".into(),
            status: InboxStatus::Pending,
            title: "提示".into(),
            summary: "摘要".into(),
            created_at: 30,
            expires_at: Some(99),
            seen: false,
        };
        let item = plugin_item("srv", &record);
        assert_eq!(item.key, plugin_item_key("srv", "notes", "msg"));
        assert_eq!(item.key, "srv\0plugin\0notes\0msg");
        assert_eq!(item.kind, InboxKind::Output);
        assert_eq!(item.expires_at, Some(99));
        assert_eq!(item.source.kind, SourceKind::Plugin);
        assert_eq!(
            item.action,
            InboxAction::Plugin {
                server: "srv".into(),
                plugin_id: "notes".into(),
                inbox_id: "msg".into(),
            }
        );
    }

    fn item(key: &str, status: InboxStatus, created_at: i64, title: &str) -> InboxItem {
        InboxItem {
            key: key.into(),
            kind: InboxKind::Output,
            status,
            title: title.into(),
            summary: "摘要正文".into(),
            source: InboxSource {
                kind: SourceKind::Session,
                id: "ses".into(),
                name: Some("来源名".into()),
            },
            project_id: None,
            created_at,
            expires_at: None,
            action: InboxAction::OpenSession {
                session_id: "ses".into(),
            },
            resolution: None,
        }
    }

    #[test]
    fn filters_search_groups_and_orders() {
        let items = vec![
            item("a", InboxStatus::Pending, 10, "审批 bash"),
            item("b", InboxStatus::Failed, 30, "任务失败"),
            item("c", InboxStatus::Done, 20, "已完成报告"),
        ];

        assert_eq!(filter_items(&items, InboxFilter::All, "").len(), 3);
        let pending = filter_items(&items, InboxFilter::Pending, "");
        assert_eq!(pending.len(), 2);
        let failed = filter_items(&items, InboxFilter::Failed, "");
        assert_eq!(failed.len(), 1);
        let done = filter_items(&items, InboxFilter::Done, "");
        assert_eq!(done.len(), 1);

        assert_eq!(filter_items(&items, InboxFilter::All, "来源名").len(), 3);
        assert_eq!(filter_items(&items, InboxFilter::All, "总结").len(), 0);
        assert_eq!(filter_items(&items, InboxFilter::All, "已完成").len(), 1);

        let grouped_pending = pending_items(&items, "");
        assert_eq!(grouped_pending.len(), 2);
        let grouped_done = done_items(&items, "");
        assert_eq!(grouped_done.len(), 1);
        let results = search_results(&items, "报告");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].key, "c");
    }

    #[test]
    fn state_merges_history_and_tracks_read_state() {
        let mut state = InboxState::new();
        let live = vec![
            item("a", InboxStatus::Pending, 10, "甲"),
            item("b", InboxStatus::Failed, 30, "乙"),
        ];
        state.set_live(live.clone());

        assert_eq!(
            state.items().iter().map(|i| i.key.as_str()).collect::<Vec<_>>(),
            vec!["b", "a"]
        );
        assert!(state.unread(&live[0]));
        assert!(state.mark_seen(&live[0]));
        assert!(!state.unread(&live[0]));
        assert!(!state.mark_seen(&live[0]));
        assert_eq!(state.unread_count(&live), 1);

        state.resolve(
            &live[0],
            InboxDecision::Once,
            vec![],
            123,
        );
        let items = state.items();
        let resolved = items.iter().find(|i| i.key == "a").unwrap();
        assert_eq!(resolved.status, InboxStatus::Done);
        assert_eq!(resolved.resolution.as_ref().unwrap().decision, InboxDecision::Once);
        assert!(state.history(&live[0]));

        // 实时源删掉条目后，历史记录仍然保留。
        state.set_live(vec![live[1].clone()]);
        assert_eq!(state.items().len(), 2);
        assert!(state.items().iter().any(|i| i.key == "a"));

        assert!(state.remove(&live[0]));
        assert!(!state.history(&live[0]));
        assert_eq!(state.items().len(), 1);

        let mut plugin = item("p", InboxStatus::Pending, 5, "插件消息");
        plugin.source.kind = SourceKind::Plugin;
        state.set_live(vec![plugin.clone()]);
        assert!(state.unread(&plugin));
        state.set_plugin_seen("p", true);
        assert!(!state.unread(&plugin));
        assert!(!state.history(&plugin));
    }
}
