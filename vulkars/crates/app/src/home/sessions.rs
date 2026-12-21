//! 首页会话列表模型（对应 Electron `packages/app/src/home/sessions/`）。
//!
//! 纯逻辑：索引保留与合并、记录构建、搜索过滤、置顶排序、日期分组、
//! 归档/打开策略以及列表加载状态机。界面只读取这里派生的结果。

use std::collections::BTreeMap;

use super::model::{LocalProject, get_filename, path_key, same_directory, session_label};

pub const HOME_V2_SESSION_PAGE_LIMIT: usize = 5_000;
pub const HOME_SESSION_LIMIT: usize = 64;
pub const SESSION_RECENT_LIMIT: usize = 50;
/// 近期窗口：4 小时（毫秒）。
pub const SESSION_RECENT_WINDOW: i64 = 4 * 60 * 60 * 1000;
pub const HOME_SESSION_INDEX_LIMIT: usize = HOME_SESSION_LIMIT + SESSION_RECENT_LIMIT;

/// 首页会话条目（对应客户端 `SessionInfo` 的首页子集）。
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct HomeSession {
    pub id: String,
    pub project_id: Option<String>,
    pub title: Option<String>,
    pub directory: String,
    pub created: i64,
    pub updated: Option<i64>,
    /// 最近一次运行停止的时间；没有运行过时回退到 `updated`。
    pub idle: Option<i64>,
    pub archived: Option<i64>,
    pub parent_id: Option<String>,
    pub subagent: bool,
    /// 服务端标记的置顶状态（仅用于回写比对）。
    pub pinned: bool,
}

impl HomeSession {
    pub fn activity_time(&self) -> i64 {
        self.updated.unwrap_or(self.created)
    }

    pub fn is_visible_root(&self) -> bool {
        !self.subagent && self.parent_id.is_none() && self.archived.is_none()
    }
}

/// 过滤子会话与已归档会话。
pub fn parse_home_session_index(sessions: &[HomeSession]) -> Vec<HomeSession> {
    sessions
        .iter()
        .filter(|session| session.is_visible_root())
        .cloned()
        .collect()
}

/// 合并远端索引与本地已知会话：本地覆盖远端，按 id 去重，再过滤不可见项。
pub fn merge_home_session_index(fetched: &[HomeSession], known: &[HomeSession]) -> Vec<HomeSession> {
    let mut by_id: BTreeMap<&str, &HomeSession> = BTreeMap::new();
    for session in fetched.iter().chain(known.iter()) {
        by_id.insert(session.id.as_str(), session);
    }
    let merged: Vec<HomeSession> = by_id.into_values().cloned().collect();
    parse_home_session_index(&merged)
}

/// 每个目录保留最新 `limit` 条，并把超出部分中仍在近期窗口内的会话保留在尾部。
pub fn retain_home_sessions(sessions: &[HomeSession], limit: usize, now: i64) -> Vec<HomeSession> {
    let mut groups: Vec<(String, Vec<HomeSession>)> = Vec::new();
    for session in sessions {
        let key = path_key(&session.directory);
        match groups.iter_mut().find(|(existing, _)| *existing == key) {
            Some((_, items)) => items.push(session.clone()),
            None => groups.push((key, vec![session.clone()])),
        }
    }

    groups
        .into_iter()
        .flat_map(|(_, mut items)| {
            items.sort_by(compare_session_time);
            let tail: Vec<HomeSession> = items
                .iter()
                .skip(limit)
                .filter(|session| session.activity_time() > now - SESSION_RECENT_WINDOW)
                .take(SESSION_RECENT_LIMIT)
                .cloned()
                .collect();
            items.truncate(limit);
            items.extend(tail);
            items
        })
        .collect()
}

/// 更新时间倒序；时间相同按 id 正序，保证结果稳定。
pub fn compare_session_time(a: &HomeSession, b: &HomeSession) -> std::cmp::Ordering {
    b.activity_time()
        .cmp(&a.activity_time())
        .then_with(|| a.id.cmp(&b.id))
}

pub fn session_place(session: &HomeSession) -> i64 {
    session.idle.unwrap_or_else(|| session.activity_time())
}

/// 按项目内停靠位置排序：最近停止的排在最前，相同位置回退到活动时间。
pub fn order_by_session_place(mut sessions: Vec<HomeSession>) -> Vec<HomeSession> {
    sessions.sort_by(|a, b| {
        session_place(b)
            .cmp(&session_place(a))
            .then_with(|| compare_session_time(a, b))
    });
    sessions
}

/// 项目头像的定位信息：目录末段 + 分支。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HomeSessionLocation {
    pub worktree: String,
    pub branch: Option<String>,
}

pub fn home_session_location(directory: &str, branch: Option<&str>) -> HomeSessionLocation {
    let name = get_filename(directory);
    HomeSessionLocation {
        worktree: if name.is_empty() {
            directory.to_string()
        } else {
            name.to_string()
        },
        branch: branch.map(str::to_string),
    }
}

/// 会话所属项目：先按目录/沙箱匹配，再按项目 ID 匹配。
pub fn home_project_for_session<'a>(
    session: &HomeSession,
    projects: &'a [LocalProject],
) -> Option<&'a LocalProject> {
    let directory = path_key(&session.directory);
    projects
        .iter()
        .find(|project| {
            path_key(&project.worktree) == directory
                || project
                    .sandboxes
                    .iter()
                    .any(|sandbox| path_key(sandbox) == directory)
        })
        .or_else(|| {
            session.project_id.as_deref().and_then(|id| {
                projects
                    .iter()
                    .find(|project| project.id.as_deref() == Some(id))
            })
        })
}

/// 首页展示记录：会话、所属项目与项目显示名。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HomeSessionRecord {
    pub session: HomeSession,
    pub project: LocalProject,
    pub project_name: String,
}

/// 构建首页记录。`project_directories` 为 `Some` 时按选中项目的目录过滤并
/// 改用停靠位置排序；`resolve_project` 模拟服务端上下文里的项目解析。
pub fn build_home_session_records(
    sessions: &[HomeSession],
    project_directories: Option<&[String]>,
    projects: &[LocalProject],
    resolve_project: Option<&dyn Fn(&HomeSession) -> Option<LocalProject>>,
) -> Vec<HomeSessionRecord> {
    let directories = project_directories.map(|selected| {
        selected
            .iter()
            .map(|directory| path_key(directory))
            .collect::<Vec<_>>()
    });
    let filtered: Vec<HomeSession> = match &directories {
        Some(directories) => sessions
            .iter()
            .filter(|session| directories.contains(&path_key(&session.directory)))
            .cloned()
            .collect(),
        None => sessions.to_vec(),
    };

    let mut unique: BTreeMap<&str, &HomeSession> = BTreeMap::new();
    for session in &filtered {
        unique.insert(session.id.as_str(), session);
    }
    let mut sorted: Vec<HomeSession> = unique.into_values().cloned().collect();
    sorted.sort_by(compare_session_time);
    let ordered = if directories.is_some() {
        order_by_session_place(sorted)
    } else {
        sorted
    };

    ordered
        .into_iter()
        .map(|session| {
            let project = resolve_project
                .and_then(|resolve| resolve(&session))
                .or_else(|| home_project_for_session(&session, projects).cloned())
                .unwrap_or_else(|| LocalProject {
                    id: session.project_id.clone(),
                    worktree: session.directory.clone(),
                    server_key: String::new(),
                    ..Default::default()
                });
            let project_name = project.display_name().to_string();
            HomeSessionRecord {
                session,
                project,
                project_name,
            }
        })
        .collect()
}

pub fn home_session_search_key(record: &HomeSessionRecord) -> String {
    format!(
        "{}:{}",
        path_key(&record.session.directory),
        record.session.id
    )
}

/// 置顶会话 ID 列表：最新置顶排在最前。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PinnedSessions {
    ids: Vec<String>,
}

impl PinnedSessions {
    pub fn from_ids(ids: Vec<String>) -> Self {
        Self { ids }
    }

    pub fn ids(&self) -> &[String] {
        &self.ids
    }

    pub fn is_pinned(&self, session_id: &str) -> bool {
        self.ids.iter().any(|id| id == session_id)
    }

    pub fn toggle(&mut self, session_id: &str) {
        if self.is_pinned(session_id) {
            self.ids.retain(|id| id != session_id);
        } else {
            self.ids.insert(0, session_id.to_string());
        }
    }

    pub fn remove(&mut self, session_ids: &[String]) {
        self.ids
            .retain(|id| !session_ids.iter().any(|removed| removed == id));
    }
}

/// 置顶行越过数量上限并保持置顶顺序，其余行按原顺序补足。
pub fn merge_pinned_records(
    records: &[HomeSessionRecord],
    pinned_ids: &[String],
    limit: usize,
) -> Vec<HomeSessionRecord> {
    let promoted: Vec<HomeSessionRecord> = pinned_ids
        .iter()
        .filter_map(|id| records.iter().find(|item| &item.session.id == id).cloned())
        .collect();
    let mut merged = promoted;
    merged.extend(
        records
            .iter()
            .filter(|record| !pinned_ids.iter().any(|id| id == &record.session.id))
            .cloned(),
    );
    merged.truncate(limit);
    merged
}

/// 一个日期分组。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HomeSessionGroupId {
    Pinned,
    Today,
    Yesterday,
    Older,
}

impl HomeSessionGroupId {
    pub fn key(self) -> &'static str {
        match self {
            HomeSessionGroupId::Pinned => "pinned",
            HomeSessionGroupId::Today => "today",
            HomeSessionGroupId::Yesterday => "yesterday",
            HomeSessionGroupId::Older => "older",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HomeSessionGroup {
    pub id: HomeSessionGroupId,
    pub title: String,
    pub sessions: Vec<HomeSessionRecord>,
}

/// 本地日序号（`年*10000 + 月*100 + 日`，按 UTC 日历划分）。
///
/// 用整数键比较即可判断“今天/昨天”，避免引入时区依赖。
pub fn local_day(timestamp_ms: i64) -> i64 {
    let days = timestamp_ms.div_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    year * 10_000 + month * 100 + day
}

/// 由 Unix 天数换算公历日期（Howard Hinnant 的 `civil_from_days` 算法）。
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 按 `pinned / today / yesterday / older` 分组；无今天和昨天时“更早”
/// 使用「最近会话」标题（对应 `sidebar.project.recentSessions`）。
pub fn group_sessions(
    records: &[HomeSessionRecord],
    pinned_ids: &[String],
    today: i64,
    yesterday: i64,
) -> Vec<HomeSessionGroup> {
    let is_pinned = |record: &HomeSessionRecord| {
        pinned_ids
            .iter()
            .any(|id| id == &record.session.id)
    };
    let pinned: Vec<HomeSessionRecord> =
        records.iter().filter(|record| is_pinned(record)).cloned().collect();
    let today_sessions: Vec<HomeSessionRecord> = records
        .iter()
        .filter(|record| !is_pinned(record))
        .filter(|record| local_day(record.session.activity_time()) == today)
        .cloned()
        .collect();
    let yesterday_sessions: Vec<HomeSessionRecord> = records
        .iter()
        .filter(|record| !is_pinned(record))
        .filter(|record| local_day(record.session.activity_time()) == yesterday)
        .cloned()
        .collect();
    let older_sessions: Vec<HomeSessionRecord> = records
        .iter()
        .filter(|record| !is_pinned(record))
        .filter(|record| {
            let value = local_day(record.session.activity_time());
            value != today && value != yesterday
        })
        .cloned()
        .collect();

    let older_title = if today_sessions.is_empty() && yesterday_sessions.is_empty() {
        "最近会话"
    } else {
        "更早"
    };

    [
        (HomeSessionGroupId::Pinned, "已置顶", pinned),
        (HomeSessionGroupId::Today, "今天", today_sessions),
        (HomeSessionGroupId::Yesterday, "昨天", yesterday_sessions),
        (HomeSessionGroupId::Older, older_title, older_sessions),
    ]
    .into_iter()
    .filter(|(_, _, sessions)| !sessions.is_empty())
    .map(|(id, title, sessions)| HomeSessionGroup {
        id,
        title: title.to_string(),
        sessions,
    })
    .collect()
}

/// 会话列表加载状态机（对应 `sessions/machine.ts`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HomeSessionsState {
    Loading,
    Ready { count: usize },
    Empty,
    Error { message: String, count: usize },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HomeSessionsEvent {
    Refresh,
    Loaded { count: usize },
    Failed { message: String },
    Reset,
}

/// 刷新保留用户正在阅读的内容，只有首次加载才清空列表。
pub fn transition_home_sessions(
    state: HomeSessionsState,
    event: HomeSessionsEvent,
) -> HomeSessionsState {
    match event {
        HomeSessionsEvent::Refresh => match state {
            HomeSessionsState::Ready { .. } | HomeSessionsState::Error { .. } => state,
            _ => HomeSessionsState::Loading,
        },
        HomeSessionsEvent::Loaded { count } => {
            if count > 0 {
                HomeSessionsState::Ready { count }
            } else {
                HomeSessionsState::Empty
            }
        }
        HomeSessionsEvent::Failed { message } => {
            let count = match state {
                HomeSessionsState::Ready { count } | HomeSessionsState::Error { count, .. } => count,
                _ => 0,
            };
            HomeSessionsState::Error { message, count }
        }
        HomeSessionsEvent::Reset => HomeSessionsState::Loading,
    }
}

/// 列表状态机宿主：屏幕状态只通过 `dispatch` 推进。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HomeSessionsMachine {
    pub state: HomeSessionsState,
}

impl Default for HomeSessionsMachine {
    fn default() -> Self {
        Self {
            state: HomeSessionsState::Loading,
        }
    }
}

impl HomeSessionsMachine {
    pub fn dispatch(&mut self, event: HomeSessionsEvent) -> &HomeSessionsState {
        self.state = transition_home_sessions(self.state.clone(), event);
        &self.state
    }
}

/// 会话搜索：按标题与项目名过滤；精确命中的会话若不在列表里则置顶。
pub fn filter_home_sessions<'a>(
    records: &'a [HomeSessionRecord],
    query: &str,
    exact: Option<&'a HomeSessionRecord>,
) -> Vec<&'a HomeSessionRecord> {
    let value = query.trim().to_lowercase();
    if value.is_empty() {
        return Vec::new();
    }
    let filtered: Vec<&HomeSessionRecord> = records
        .iter()
        .filter(|record| {
            let haystack = format!(
                "{} {}",
                session_label(record.session.title.as_deref()),
                record.project_name
            )
            .to_lowercase();
            haystack.contains(&value)
        })
        .collect();
    let exact = exact.filter(|record| {
        !filtered
            .iter()
            .any(|item| item.session.id == record.session.id)
    });
    match exact {
        Some(record) => std::iter::once(record).chain(filtered).collect(),
        None => filtered,
    }
}

/// 首页搜索框占位文案：优先选中项目名，其次多服务器时的当前服务器名。
pub fn search_placeholder(project_name: Option<&str>, server_label: Option<&str>) -> String {
    match (project_name, server_label) {
        (Some(project), _) if !project.is_empty() => format!("在 {project} 中搜索会话"),
        (None, Some(server)) if !server.is_empty() => format!("在 {server} 中搜索会话"),
        _ => "搜索会话".to_string(),
    }
}

/// 搜索移动：返回下一个高亮项的记录键（越界时循环）。
pub fn next_search_key(
    records: &[HomeSessionRecord],
    active: &str,
    delta: isize,
) -> Option<String> {
    if records.is_empty() {
        return None;
    }
    let index = records
        .iter()
        .position(|record| home_session_search_key(record) == active);
    let base = index.map_or(0, |index| index as isize);
    let len = records.len() as isize;
    let next = (base + delta).rem_euclid(len) as usize;
    Some(home_session_search_key(&records[next]))
}

pub fn looks_like_session_id(value: &str) -> bool {
    value.len() > 20 && value.starts_with("ses_")
}

/// 点击打开策略：中键始终后台打开；macOS 用 Cmd、其他平台用 Ctrl，且不与
/// Shift/Alt/另一修饰键组合。
pub fn should_open_session_in_background(
    button: u8,
    mac: bool,
    meta: bool,
    ctrl: bool,
    shift: bool,
    alt: bool,
) -> bool {
    if button == 1 {
        return true;
    }
    if button != 0 || shift || alt {
        return false;
    }
    if mac {
        meta && !ctrl
    } else {
        ctrl && !meta
    }
}

/// 重命名计划：空白或与原标题相同返回 `None`（无需请求）。
pub fn plan_session_rename(title: &str, current: Option<&str>) -> Option<String> {
    let next = title.trim();
    if next.is_empty() || next == session_label(current) {
        return None;
    }
    Some(next.to_string())
}

/// 会话操作声明的副作用：界面把点击转成计划，驱动层负责实际请求。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HomeSessionEffect {
    Open {
        session_id: String,
        directory: String,
        background: bool,
    },
    Archive {
        session_id: String,
        directory: String,
    },
    Unarchive {
        session_id: String,
    },
    Rename {
        session_id: String,
        title: String,
    },
    Remove {
        session_id: String,
    },
    Delete {
        session_id: String,
        directory: String,
    },
}

/// 归档计划：成功移除会话（含待清理的标签通知）。
pub struct HomeSessionArchivePlan {
    pub effect: HomeSessionEffect,
    pub session_ids: Vec<String>,
}

pub fn plan_archive_session(session: &HomeSession, descendants: &[String]) -> HomeSessionArchivePlan {
    let mut session_ids = vec![session.id.clone()];
    session_ids.extend(descendants.iter().cloned());
    HomeSessionArchivePlan {
        effect: HomeSessionEffect::Archive {
            session_id: session.id.clone(),
            directory: session.directory.clone(),
        },
        session_ids,
    }
}

pub fn plan_open_session(session: &HomeSession, background: bool) -> HomeSessionEffect {
    HomeSessionEffect::Open {
        session_id: session.id.clone(),
        directory: session.directory.clone(),
        background,
    }
}

pub fn plan_delete_session(session: &HomeSession, descendants: &[String]) -> Vec<HomeSessionEffect> {
    let mut effects = vec![HomeSessionEffect::Remove {
        session_id: session.id.clone(),
    }];
    effects.extend(descendants.iter().map(|id| HomeSessionEffect::Remove {
        session_id: id.clone(),
    }));
    effects.push(HomeSessionEffect::Delete {
        session_id: session.id.clone(),
        directory: session.directory.clone(),
    });
    effects
}

/// 从当前记录里移除指定会话（归档/删除后的乐观更新）。
pub fn remove_session_records(
    records: &mut Vec<HomeSessionRecord>,
    session_ids: &[String],
) -> Vec<HomeSessionRecord> {
    let removed: Vec<HomeSessionRecord> = records
        .iter()
        .filter(|record| session_ids.iter().any(|id| id == &record.session.id))
        .cloned()
        .collect();
    records.retain(|record| !session_ids.iter().any(|id| id == &record.session.id));
    removed
}

/// 本机会话树后代 ID（按父链接展开，不含根自身）。
pub fn session_tree_descendants(sessions: &[HomeSession], root_id: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut frontier = vec![root_id.to_string()];
    while let Some(parent) = frontier.pop() {
        for session in sessions {
            if session.parent_id.as_deref() == Some(parent.as_str())
                && !result.iter().any(|id| id == &session.id)
                && session.id != root_id
            {
                result.push(session.id.clone());
                frontier.push(session.id.clone());
            }
        }
    }
    result
}

/// 检查两个目录是否位于同一路径键；供界面快速比较项目目录。
pub fn session_matches_directory(session: &HomeSession, directory: &str) -> bool {
    same_directory(&session.directory, directory)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: i64 = 60_000;
    const NOW: i64 = 1_750_000_000_000;

    fn session(id: &str, directory: &str, updated: i64) -> HomeSession {
        HomeSession {
            id: id.to_string(),
            project_id: Some("project".to_string()),
            title: Some(id.to_string()),
            directory: directory.to_string(),
            created: updated,
            updated: Some(updated),
            ..Default::default()
        }
    }

    fn history(directory: &str, count: usize) -> Vec<HomeSession> {
        (0..count)
            .map(|index| {
                let updated = NOW - (index as i64 + 1) * MINUTE;
                session(
                    &format!("{directory}-{index:05}"),
                    directory,
                    updated,
                )
            })
            .collect()
    }

    fn ids(sessions: &[HomeSession]) -> Vec<String> {
        sessions.iter().map(|item| item.id.clone()).collect()
    }

    fn project(name: &str, directory: &str) -> LocalProject {
        LocalProject {
            id: Some(format!("prj_{name}")),
            name: Some(name.to_string()),
            worktree: directory.to_string(),
            sandboxes: vec![format!("{directory}/sandbox")],
            server_key: "local".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn parses_only_visible_roots_and_drops_archived() {
        let mut root = session("root", "/repo", 10);
        let mut child = session("child", "/repo", 10);
        child.parent_id = Some("root".to_string());
        let mut archived = session("archived", "/repo", 10);
        archived.archived = Some(20);
        let mut subagent = session("sub", "/repo", 10);
        subagent.subagent = true;
        root.idle = Some(1);
        let result = parse_home_session_index(&[root.clone(), child, archived, subagent]);
        assert_eq!(ids(&result), vec!["root".to_string()]);
        assert_eq!(result[0], root);
    }

    #[test]
    fn merge_prefers_known_and_filters_hidden() {
        let fetched = vec![session("a", "/repo", 10), session("b", "/repo", 20)];
        let mut known = session("a", "/repo", 30);
        known.title = Some("本地标题".to_string());
        let mut archived = session("b", "/repo", 40);
        archived.archived = Some(50);
        let merged = merge_home_session_index(&fetched, &[known, archived]);
        assert_eq!(ids(&merged), vec!["a".to_string()]);
        assert_eq!(merged[0].title.as_deref(), Some("本地标题"));
    }

    #[test]
    fn retain_bounds_each_directory_and_keeps_recent_window() {
        let mut all = history("/repo", 200);
        all.extend(history("/quiet", 3));
        let result = retain_home_sessions(&all, HOME_SESSION_LIMIT, NOW);
        let repo: Vec<&HomeSession> = result
            .iter()
            .filter(|item| item.directory == "/repo")
            .collect();
        let quiet: Vec<&HomeSession> = result
            .iter()
            .filter(|item| item.directory == "/quiet")
            .collect();
        assert_eq!(repo.len(), HOME_SESSION_LIMIT + SESSION_RECENT_LIMIT);
        assert_eq!(quiet.len(), 3);
        assert_eq!(repo[0].id, "/repo-00000");
    }

    #[test]
    fn retain_keeps_hot_directory_window_beyond_limit() {
        let hot: Vec<HomeSession> = (0..300)
            .map(|index| {
                session(
                    &format!("hot-{index:05}"),
                    "/hot",
                    NOW - index as i64 * 1000,
                )
            })
            .collect();
        let result = retain_home_sessions(&hot, HOME_SESSION_LIMIT, NOW);
        assert_eq!(result.len(), HOME_SESSION_LIMIT + SESSION_RECENT_LIMIT);
        assert_eq!(result[0].id, "hot-00000");
    }

    #[test]
    fn retain_order_and_recent_filter_follow_ts() {
        let recent = session("recent", "/a", NOW - 1000);
        let old = session("old", "/a", NOW - SESSION_RECENT_WINDOW - 1000);
        let result = retain_home_sessions(&[old.clone(), recent.clone()], 1, NOW);
        assert_eq!(ids(&result), vec!["recent".to_string()]);

        // 超出窗口的尾巴不保留。
        let result = retain_home_sessions(&[recent.clone(), old.clone()], 1, NOW + SESSION_RECENT_WINDOW);
        assert_eq!(ids(&result), vec!["recent".to_string()]);

        let a = session("a", "/repo", 10);
        let b = session("b", "/repo", 10);
        assert_eq!(compare_session_time(&a, &b), std::cmp::Ordering::Less);
    }

    #[test]
    fn records_filter_sandboxes_and_sort_by_place_when_scoped() {
        let mut standard = session("standard", "/repo", 100);
        standard.idle = Some(90);
        let mut stopped_later = session("stopped", "/repo/sandbox", 80);
        stopped_later.idle = Some(120);
        let outside = session("outside", "/other", 200);
        let projects = vec![project("app", "/repo")];
        let unscoped = build_home_session_records(
            &[standard.clone(), stopped_later.clone(), outside.clone()],
            None,
            &projects,
            None,
        );
        assert_eq!(
            unscoped.iter().map(|item| item.session.id.as_str()).collect::<Vec<_>>(),
            vec!["outside", "standard", "stopped"]
        );
        assert_eq!(unscoped[0].project_name, "other");

        let directories = vec!["/repo".to_string(), "/repo/sandbox".to_string()];
        let scoped = build_home_session_records(
            &[standard, stopped_later, outside],
            Some(&directories),
            &projects,
            Some(&|item| {
                (item.project_id.as_deref() == Some("project")).then(|| projects[0].clone())
            }),
        );
        assert_eq!(
            scoped.iter().map(|item| item.session.id.as_str()).collect::<Vec<_>>(),
            vec!["stopped", "standard"]
        );
        assert_eq!(scoped[0].project_name, "app");
    }

    #[test]
    fn pinned_rows_survive_limit_in_pinned_order() {
        let records: Vec<HomeSessionRecord> = (0..4)
            .map(|index| {
                let item = session(&format!("s{index}"), "/repo", 100 - index as i64);
                HomeSessionRecord {
                    session: item,
                    project: project("app", "/repo"),
                    project_name: "app".to_string(),
                }
            })
            .collect();
        let pinned = vec!["s3".to_string(), "s1".to_string()];
        let merged = merge_pinned_records(&records, &pinned, 3);
        assert_eq!(
            merged
                .iter()
                .map(|item| item.session.id.as_str())
                .collect::<Vec<_>>(),
            vec!["s3", "s1", "s0"]
        );
    }

    #[test]
    fn pinned_store_toggle_order_and_remove() {
        let mut pins = PinnedSessions::default();
        pins.toggle("a");
        pins.toggle("b");
        assert_eq!(pins.ids(), &["b".to_string(), "a".to_string()]);
        assert!(pins.is_pinned("a"));
        pins.toggle("a");
        assert_eq!(pins.ids(), &["b".to_string()]);
        pins.remove(&["b".to_string()]);
        assert!(pins.ids().is_empty());
    }

    #[test]
    fn groups_split_by_day_and_today_or_yesterday() {
        let today = local_day(NOW);
        let yesterday = today - 1;
        let make = |id: &str, at: i64| HomeSessionRecord {
            session: session(id, "/repo", at),
            project: project("app", "/repo"),
            project_name: "app".to_string(),
        };
        let records = vec![
            make("pinned", NOW),
            make("today", NOW),
            make("older", NOW - 3 * 86_400_000),
        ];
        let groups = group_sessions(&records, &["pinned".to_string()], today, yesterday);
        let keys: Vec<&str> = groups.iter().map(|group| group.id.key()).collect();
        assert_eq!(keys, vec!["pinned", "today", "older"]);
        assert_eq!(groups[2].title, "更早");

        // 没有今天/昨天时，older 分组显示「最近会话」。
        let only_old = vec![make("older", NOW - 3 * 86_400_000)];
        let groups = group_sessions(&only_old, &[], today, yesterday);
        assert_eq!(groups[0].id, HomeSessionGroupId::Older);
        assert_eq!(groups[0].title, "最近会话");

        // 昨天分组正确。
        let yesterday_at = NOW - 86_400_000;
        let yesterday_day = local_day(yesterday_at);
        let records = vec![make("y", yesterday_at)];
        let groups = group_sessions(&records, &[], today, yesterday_day);
        assert_eq!(groups[0].id, HomeSessionGroupId::Yesterday);
        assert_eq!(groups[0].title, "昨天");
    }

    #[test]
    fn machine_keeps_ready_on_refresh_and_tracks_failure() {
        let mut machine = HomeSessionsMachine::default();
        assert_eq!(
            machine.dispatch(HomeSessionsEvent::Refresh),
            &HomeSessionsState::Loading
        );
        assert_eq!(
            machine.dispatch(HomeSessionsEvent::Loaded { count: 2 }),
            &HomeSessionsState::Ready { count: 2 }
        );
        assert_eq!(
            machine.dispatch(HomeSessionsEvent::Refresh),
            &HomeSessionsState::Ready { count: 2 }
        );
        assert_eq!(
            machine.dispatch(HomeSessionsEvent::Failed {
                message: "网络错误".to_string()
            }),
            &HomeSessionsState::Error {
                message: "网络错误".to_string(),
                count: 2,
            }
        );
        assert_eq!(
            machine.dispatch(HomeSessionsEvent::Loaded { count: 0 }),
            &HomeSessionsState::Empty
        );
        assert_eq!(
            machine.dispatch(HomeSessionsEvent::Reset),
            &HomeSessionsState::Loading
        );
    }

    #[test]
    fn search_filters_title_and_project_and_prepends_exact() {
        let records = vec![HomeSessionRecord {
            session: session("ses_1", "/repo", 10),
            project: project("设计稿", "/repo"),
            project_name: "设计稿".to_string(),
        }];
        let exact = HomeSessionRecord {
            session: session("ses_exact", "/other", 5),
            project: project("其它", "/other"),
            project_name: "其它".to_string(),
        };
        assert_eq!(filter_home_sessions(&records, "设计", None).len(), 1);
        assert_eq!(filter_home_sessions(&records, "ses_1", None).len(), 1);
        let with_exact = filter_home_sessions(&records, "ses_1", Some(&exact));
        assert_eq!(with_exact[0].session.id, "ses_exact");
        assert_eq!(with_exact.len(), 2);
        assert!(filter_home_sessions(&records, "  ", None).is_empty());
    }

    #[test]
    fn search_placeholder_and_navigation_follow_ts() {
        assert_eq!(search_placeholder(Some("app"), Some("srv")), "在 app 中搜索会话");
        assert_eq!(search_placeholder(None, Some("srv")), "在 srv 中搜索会话");
        assert_eq!(search_placeholder(None, None), "搜索会话");

        let records: Vec<HomeSessionRecord> = ["a", "b", "c"]
            .iter()
            .map(|id| HomeSessionRecord {
                session: session(id, "/repo", 10),
                project: project("app", "/repo"),
                project_name: "app".to_string(),
            })
            .collect();
        let keys: Vec<String> = records.iter().map(home_session_search_key).collect();
        assert_eq!(keys[0], "/repo:a");
        assert_eq!(next_search_key(&records, "", 1).as_deref(), Some("/repo:b"));
        assert_eq!(next_search_key(&records, "/repo:a", -1).as_deref(), Some("/repo:c"));
        assert_eq!(next_search_key(&records, "/repo:c", 1).as_deref(), Some("/repo:a"));
        assert!(next_search_key(&[], "", 1).is_none());
    }

    #[test]
    fn open_background_policy_matches_ts() {
        assert!(should_open_session_in_background(1, true, false, false, false, false));
        assert!(!should_open_session_in_background(2, false, false, true, false, false));
        assert!(!should_open_session_in_background(0, true, true, false, true, false));
        assert!(should_open_session_in_background(0, true, true, false, false, false));
        assert!(!should_open_session_in_background(0, true, true, true, false, false));
        assert!(should_open_session_in_background(0, false, false, true, false, false));
        assert!(!should_open_session_in_background(0, false, true, false, false, false));
        assert!(!should_open_session_in_background(0, false, false, false, false, true));
    }

    #[test]
    fn rename_and_open_plans() {
        let item = session("s1", "/repo/a", 10);
        assert_eq!(plan_session_rename("  ", Some("s1")), None);
        assert_eq!(plan_session_rename("s1", Some("s1")), None);
        assert_eq!(plan_session_rename(" 新标题 ", Some("s1")), Some("新标题".to_string()));

        let location = home_session_location("/repo/app", Some("main"));
        assert_eq!(location.worktree, "app");
        assert_eq!(location.branch.as_deref(), Some("main"));
        let empty = home_session_location("", None);
        assert_eq!(empty.worktree, "");

        let open = plan_open_session(&item, true);
        assert_eq!(
            open,
            HomeSessionEffect::Open {
                session_id: "s1".to_string(),
                directory: "/repo/a".to_string(),
                background: true,
            }
        );
        let archive = plan_archive_session(&item, &["child".to_string()]);
        assert_eq!(archive.session_ids, vec!["s1".to_string(), "child".to_string()]);
        assert_eq!(
            archive.effect,
            HomeSessionEffect::Archive {
                session_id: "s1".to_string(),
                directory: "/repo/a".to_string(),
            }
        );
        let delete = plan_delete_session(&item, &["child".to_string()]);
        assert_eq!(delete.len(), 3);
    }

    #[test]
    fn tree_descendants_follow_parent_links() {
        let mut child = session("child", "/repo", 10);
        child.parent_id = Some("root".to_string());
        let mut grandchild = session("grand", "/repo", 10);
        grandchild.parent_id = Some("child".to_string());
        let other = session("other", "/repo", 10);
        let result = session_tree_descendants(&[child, grandchild, other], "root");
        assert_eq!(result.len(), 2);
        assert!(result.contains(&"child".to_string()));
        assert!(result.contains(&"grand".to_string()));
    }

    #[test]
    fn remove_session_records_drops_removed_ids() {
        let records = vec![
            HomeSessionRecord {
                session: session("a", "/repo", 10),
                project: project("app", "/repo"),
                project_name: "app".to_string(),
            },
            HomeSessionRecord {
                session: session("b", "/repo", 10),
                project: project("app", "/repo"),
                project_name: "app".to_string(),
            },
        ];
        let mut records = records;
        let removed = remove_session_records(&mut records, &["a".to_string()]);
        assert_eq!(removed.len(), 1);
        assert_eq!(records[0].session.id, "b");
        assert!(session_matches_directory(&records[0].session, "/REPO/"));
        assert!(looks_like_session_id("ses_0123456789abcdefghijklmnop"));
        assert!(!looks_like_session_id("ses_1"));
    }
}
