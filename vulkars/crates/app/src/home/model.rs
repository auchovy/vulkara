//! 首页共享模型：本机草稿入口、服务器/项目选择，以及路径与文案辅助。
//!
//! 对应 Electron `packages/app/src/home/model.ts` 与 `shell/shell.tsx`
//! 里“首页打开最近一份草稿，没有就新建一份”的约定。

use crate::navigation::Route;

/// 规范化目录键：Windows 路径统一正斜杠并小写（盘符与 UNC 不区分大小写），
/// 去掉尾斜杠但保留根路径；也就是 TS 的 `comparablePath` + Windows 比较规则。
pub fn path_key(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let windows_style = normalized.as_bytes().get(1) == Some(&b':') || normalized.starts_with("//");
    let lowered = if windows_style {
        normalized.to_lowercase()
    } else {
        normalized
    };
    let trimmed = lowered.trim_end_matches('/');
    if trimmed.is_empty() && lowered.starts_with('/') {
        return "/".to_string();
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return format!("{trimmed}/");
    }
    trimmed.to_string()
}

pub fn same_directory(a: &str, b: &str) -> bool {
    path_key(a) == path_key(b)
}

/// 取路径最后一段作为默认项目名。
pub fn get_filename(path: &str) -> &str {
    let trimmed = path.trim_end_matches(['/', '\\']);
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or(trimmed)
}

/// 会话显示标题：去掉首尾空白，空标题回退为「新会话」。
pub fn session_label(title: Option<&str>) -> String {
    match title.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => value.to_string(),
        None => "新会话".to_string(),
    }
}

/// 首页可用的服务器条目。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectServer {
    pub key: String,
    pub name: String,
    /// 需要先登录或重新配对，项目会显示登录入口。
    pub sign_in_required: bool,
    /// 插件服务器正在启动连接。
    pub connecting: bool,
    /// 服务器不可用（例如健康检查失败）。
    pub failed: bool,
}

impl ProjectServer {
    pub fn is_ready(&self) -> bool {
        !self.failed
    }
}

/// 项目条目（对应 `LocalProject`）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalProject {
    pub id: Option<String>,
    pub name: Option<String>,
    pub worktree: String,
    pub sandboxes: Vec<String>,
    pub time_active: Option<u64>,
    /// 所属服务器的连接键。
    pub server_key: String,
    /// 是否有未读通知。
    pub unread: bool,
    /// 内置全局项目（不能删除）。
    pub is_global: bool,
}

impl LocalProject {
    pub fn display_name(&self) -> &str {
        self.name
            .as_deref()
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| get_filename(&self.worktree))
    }

    pub fn directories(&self) -> Vec<&str> {
        std::iter::once(self.worktree.as_str())
            .chain(self.sandboxes.iter().map(String::as_str))
            .collect()
    }
}

/// 首页项目/服务器选择。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HomeProjectSelection {
    pub server: Option<String>,
    pub directory: Option<String>,
}

/// 可见服务器里的焦点服务器：选中的服务器可用则用它，否则回退到第一个。
pub fn focused_server<'a>(
    servers: &'a [ProjectServer],
    selection: &HomeProjectSelection,
) -> Option<&'a ProjectServer> {
    let wanted = selection.server.as_deref()?;
    servers
        .iter()
        .find(|server| server.key == wanted)
        .or_else(|| servers.first())
}

/// 当前选中的服务器键：选择指向不可见服务器时回退到第一个。
pub fn focused_server_key(
    servers: &[ProjectServer],
    selection: &HomeProjectSelection,
) -> Option<String> {
    if let Some(wanted) = selection.server.as_deref() {
        if servers.iter().any(|server| server.key == wanted) {
            return Some(wanted.to_string());
        }
    }
    servers.first().map(|server| server.key.clone())
}

/// 在给定项目列表里按目录匹配选中项目。
pub fn selected_project<'a>(
    projects: &'a [LocalProject],
    server_key: Option<&str>,
    directory: Option<&str>,
) -> Option<&'a LocalProject> {
    let directory = directory?;
    let key = path_key(directory);
    projects.iter().find(|project| {
        server_key.is_none_or(|server| project.server_key == server)
            && (path_key(&project.worktree) == key
                || project
                    .sandboxes
                    .iter()
                    .any(|sandbox| path_key(sandbox) == key))
    })
}

/// 点击项目时切换选中；再次点击同一个项目取消选中。
pub fn toggle_home_project_selection(
    selection: HomeProjectSelection,
    server_key: &str,
    project: &LocalProject,
) -> HomeProjectSelection {
    let same = selection.server.as_deref() == Some(server_key)
        && selection
            .directory
            .as_deref()
            .is_some_and(|directory| same_directory(directory, &project.worktree));
    if same {
        HomeProjectSelection {
            server: Some(server_key.to_string()),
            directory: None,
        }
    } else {
        HomeProjectSelection {
            server: Some(server_key.to_string()),
            directory: Some(project.worktree.clone()),
        }
    }
}

/// 首页会话过滤使用的项目目录集合。
pub fn selected_project_directories(
    projects: &[LocalProject],
    selection: &HomeProjectSelection,
) -> Option<Vec<String>> {
    let server_key = selection.server.as_deref();
    let project = selected_project(projects, server_key, selection.directory.as_deref())?;
    Some(
        project
            .directories()
            .into_iter()
            .map(str::to_string)
            .collect(),
    )
}

/// 本机草稿：首页与新建会话之间共享的未提交草稿。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalDraft {
    pub draft_id: String,
    pub server_key: Option<String>,
    pub project_name: Option<String>,
    pub directory: Option<String>,
    pub workspace: Option<String>,
    pub prompt: String,
    pub updated_at: i64,
}

/// 最近更新的本机草稿。
pub fn latest_local_draft(drafts: &[LocalDraft]) -> Option<&LocalDraft> {
    drafts.iter().max_by_key(|draft| draft.updated_at)
}

/// 首页「新会话/继续草稿」入口对应的路由。
///
/// 与 Electron 一致：首页打开最近一份草稿；没有草稿时新建一份。
pub fn open_home_draft_route(drafts: &[LocalDraft]) -> Route {
    Route::NewSession {
        draft_id: latest_local_draft(drafts).map(|draft| draft.draft_id.clone()),
    }
}

/// 本机草稿入口展示的标题。
pub fn local_draft_title(draft: &LocalDraft) -> String {
    if !draft.prompt.trim().is_empty() {
        let trimmed = draft.prompt.trim();
        let mut title: String = trimmed.chars().take(48).collect();
        if trimmed.chars().count() > 48 {
            title.push('…');
        }
        return title;
    }
    draft
        .project_name
        .clone()
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "未命名草稿".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str, directory: &str, server: &str) -> LocalProject {
        LocalProject {
            id: Some(format!("prj_{name}")),
            name: Some(name.to_string()),
            worktree: directory.to_string(),
            sandboxes: vec![format!("{directory}/sandbox")],
            time_active: None,
            server_key: server.to_string(),
            unread: false,
            is_global: false,
        }
    }

    #[test]
    fn path_helpers_normalize_separators_and_trailing_slashes() {
        assert_eq!(path_key("C:\\Repo\\Sub\\"), "c:/repo/sub");
        assert_eq!(path_key("/repo/sub/"), "/repo/sub");
        assert!(same_directory("D:\\Work\\Repo", "d:/work/repo/"));
        assert_eq!(get_filename("C:\\repo\\sub\\"), "sub");
        assert_eq!(get_filename("/"), "/");
    }

    #[test]
    fn session_label_trims_and_falls_back() {
        assert_eq!(session_label(Some("  标题  ")), "标题");
        assert_eq!(session_label(Some("   ")), "新会话");
        assert_eq!(session_label(None), "新会话");
    }

    #[test]
    fn focused_server_falls_back_to_first_visible() {
        let servers = vec![
            ProjectServer {
                key: "a".to_string(),
                name: "A".to_string(),
                sign_in_required: false,
                connecting: false,
                failed: false,
            },
            ProjectServer {
                key: "b".to_string(),
                name: "B".to_string(),
                sign_in_required: false,
                connecting: false,
                failed: false,
            },
        ];
        let mut selection = HomeProjectSelection {
            server: Some("missing".to_string()),
            directory: None,
        };
        assert_eq!(focused_server(&servers, &selection).unwrap().key, "a");
        assert_eq!(focused_server_key(&servers, &selection).as_deref(), Some("a"));
        selection.server = Some("b".to_string());
        assert_eq!(focused_server(&servers, &selection).unwrap().key, "b");
    }

    #[test]
    fn selection_toggles_and_matches_sandboxes() {
        let projects = vec![project("a", "/repo", "srv")];
        let mut selection = HomeProjectSelection {
            server: Some("srv".to_string()),
            directory: None,
        };
        selection = toggle_home_project_selection(selection.clone(), "srv", &projects[0]);
        assert_eq!(selection.directory.as_deref(), Some("/repo"));
        assert_eq!(
            selected_project_directories(&projects, &selection).unwrap(),
            vec!["/repo".to_string(), "/repo/sandbox".to_string()]
        );
        assert!(selected_project(&projects, Some("srv"), Some("/REPO/sandbox")).is_some());

        let cleared = toggle_home_project_selection(selection, "srv", &projects[0]);
        assert_eq!(cleared.directory, None);
    }

    #[test]
    fn local_draft_entry_opens_latest_draft() {
        let drafts = vec![
            LocalDraft {
                draft_id: "d1".to_string(),
                prompt: "旧草稿".to_string(),
                updated_at: 10,
                ..Default::default()
            },
            LocalDraft {
                draft_id: "d2".to_string(),
                prompt: "  新草稿  ".to_string(),
                updated_at: 20,
                ..Default::default()
            },
        ];
        assert_eq!(latest_local_draft(&drafts).unwrap().draft_id, "d2");
        assert_eq!(
            open_home_draft_route(&drafts),
            Route::NewSession {
                draft_id: Some("d2".to_string())
            }
        );
        assert_eq!(
            open_home_draft_route(&[]),
            Route::NewSession { draft_id: None }
        );
        assert_eq!(local_draft_title(&drafts[1]), "新草稿");
    }

    #[test]
    fn local_draft_title_truncates_long_prompts() {
        let draft = LocalDraft {
            prompt: "字".repeat(60),
            ..Default::default()
        };
        let title = local_draft_title(&draft);
        assert_eq!(title.chars().count(), 49);
        assert!(title.ends_with('…'));
    }
}
