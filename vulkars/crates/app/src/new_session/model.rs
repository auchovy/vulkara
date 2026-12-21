//! 新建会话的选择模型与启动校验（对应 Electron `packages/app/src/new-session/`）。
//!
//! 纯逻辑集中在这里：位置（服务器）、项目、工作区、模型与 agent 的选择，
//! 以及提交前的启动校验。界面只读这里派生的结果。

use super::machine::{McpStates, NewSessionWorkspace};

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

/// 取路径最后一段作为显示名。
pub fn get_filename(path: &str) -> &str {
    let trimmed = path.trim_end_matches(['/', '\\']);
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or(trimmed)
}

/// 位置选择器里的服务器条目。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServerKind {
    Current,
    Remote,
    Plugin,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PromptServer {
    pub key: String,
    pub name: String,
    /// 当前服务器名字旁的提示（例如「这台电脑」）。
    pub hint: Option<String>,
    pub kind: ServerKind,
    /// 插件服务器的短徽标，例如 `SSH`。
    pub label: Option<String>,
}

/// 项目下由服务端登记的工作树。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectWorktree {
    pub directory: String,
    pub strategy: Option<String>,
}

/// 新建会话可选择的工作区目标。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum DefaultDestination {
    #[default]
    Main,
    New,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct PromptProject {
    pub name: Option<String>,
    pub id: Option<String>,
    pub worktree: String,
    pub vcs: Option<String>,
    pub sandboxes: Vec<String>,
    pub worktrees: Vec<ProjectWorktree>,
    pub time_active: Option<u64>,
    /// 本客户端在这台服务器上使用过该项目。
    pub used: bool,
    pub server: Option<PromptServer>,
}

impl PromptProject {
    pub fn display_name(&self) -> &str {
        self.name
            .as_deref()
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| get_filename(&self.worktree))
    }

    pub fn is_git(&self) -> bool {
        self.vcs.as_deref() == Some("git")
    }
}

/// 与服务端目录、项目 ID 匹配当前项目。
pub fn resolve_current_project<'a>(
    directory: &str,
    server_key: Option<&str>,
    project_id: Option<&str>,
    projects: &'a [PromptProject],
) -> Option<&'a PromptProject> {
    let key = path_key(directory);
    let on_server = |project: &&PromptProject| {
        server_key.is_none_or(|wanted| {
            project
                .server
                .as_ref()
                .is_none_or(|server| server.key == wanted)
        })
    };
    let mut candidates = projects.iter().filter(on_server);
    let mut by_path = candidates.clone().filter(|project| {
        path_key(&project.worktree) == key
            || project.sandboxes.iter().any(|dir| path_key(dir) == key)
    });
    if let Some(project) = by_path.next() {
        return Some(project);
    }
    let wanted_id = project_id?;
    candidates.find(|project| project.id.as_deref() == Some(wanted_id))
}

/// 同一列表里的项目是否指向同一服务器上的同一目录。
pub fn matches_project(a: &PromptProject, b: Option<&PromptProject>) -> bool {
    let Some(other) = b else {
        return false;
    };
    path_key(&other.worktree) == path_key(&a.worktree)
        && other.server.as_ref().map(|server| &server.key)
            == a.server.as_ref().map(|server| &server.key)
}

/// 跨服务器的一个列表：用过的优先，其余按最近活跃排序。
pub fn sort_prompt_projects(projects: &[PromptProject]) -> Vec<PromptProject> {
    let mut sorted = projects.to_vec();
    sorted.sort_by(|a, b| {
        b.used
            .cmp(&a.used)
            .then_with(|| b.time_active.unwrap_or(0).cmp(&a.time_active.unwrap_or(0)))
    });
    sorted
}

/// 位置选择器搜索：按显示名、目录或所属服务器名匹配。
pub fn project_matches_query(project: &PromptProject, query: &str) -> bool {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return true;
    }
    let display = project.display_name().to_lowercase();
    let directory = project.worktree.to_lowercase();
    let server = project
        .server
        .as_ref()
        .map(|server| server.name.to_lowercase())
        .unwrap_or_default();
    display.contains(&query) || directory.contains(&query) || server.contains(&query)
}

pub fn workspace_matches_query(title: &str, directory: &str, query: &str) -> bool {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return true;
    }
    title.to_lowercase().contains(&query) || directory.to_lowercase().contains(&query)
}

/// 远端或插件项目在列表里附带的服务器名；当前服务器不显示标签。
pub fn project_server_label(project: &PromptProject) -> Option<&str> {
    project
        .server
        .as_ref()
        .filter(|server| server.kind != ServerKind::Current)
        .map(|server| server.name.as_str())
}

pub fn model_matches_query(model: &ModelOption, query: &str) -> bool {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return true;
    }
    model.name.to_lowercase().contains(&query) || model.provider.to_lowercase().contains(&query)
}

/// 工作区目标值：`"main"`、`"create"`，或已存在工作树目录。
pub const WORKTREE_MAIN: &str = "main";
pub const WORKTREE_CREATE: &str = "create";

/// 工作区选择器中的一条候选。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceEntry {
    pub id: String,
    /// 传给工作区选择逻辑的值：`"main"`、`"create"` 或目录。
    pub value: String,
    pub directory: String,
    pub title: String,
}

pub fn workspace_directories(project: &PromptProject) -> Vec<String> {
    project
        .sandboxes
        .iter()
        .filter(|directory| !same_directory(&project.worktree, directory))
        .cloned()
        .collect()
}

/// 服务端清单与项目缓存合并后的非根工作树目录（去重）。
pub fn workspace_selection_directories(
    project: &PromptProject,
    listed: &[ProjectWorktree],
) -> Vec<String> {
    let mut directories: Vec<String> = Vec::new();
    for item in listed
        .iter()
        .chain(project.worktrees.iter())
        .map(|item| &item.directory)
        .chain(project.sandboxes.iter())
    {
        if same_directory(&project.worktree, item) {
            continue;
        }
        if directories
            .iter()
            .any(|existing| same_directory(existing, item))
        {
            continue;
        }
        directories.push(item.clone());
    }
    directories
}

pub fn workspace_entries(project: &PromptProject, listed: &[ProjectWorktree]) -> Vec<WorkspaceEntry> {
    let mut entries = vec![
        WorkspaceEntry {
            id: "main".to_string(),
            value: WORKTREE_MAIN.to_string(),
            directory: project.worktree.clone(),
            title: "本地仓库".to_string(),
        },
        WorkspaceEntry {
            id: "create".to_string(),
            value: WORKTREE_CREATE.to_string(),
            directory: project.worktree.clone(),
            title: "新建工作树".to_string(),
        },
    ];
    entries.extend(workspace_selection_directories(project, listed).into_iter().map(
        |directory| WorkspaceEntry {
            id: format!("worktree:{directory}"),
            value: directory.clone(),
            directory: directory.clone(),
            title: get_filename(&directory).to_string(),
        },
    ));
    entries
}

pub fn is_workspace_directory(project: Option<&PromptProject>, directory: &str) -> bool {
    let Some(project) = project else {
        return false;
    };
    if same_directory(&project.worktree, directory) {
        return false;
    }
    workspace_directories(project)
        .iter()
        .any(|workspace| contains_directory(workspace, directory))
}

pub fn is_workspace_selection(project: Option<&PromptProject>, selection: &str) -> bool {
    if selection == WORKTREE_MAIN || selection == WORKTREE_CREATE {
        return true;
    }
    let Some(project) = project else {
        return false;
    };
    if same_directory(&project.worktree, selection) {
        return true;
    }
    is_workspace_directory(Some(project), selection)
}

/// 是否位于父目录之内（含相等或带分隔符子路径）。
pub fn contains_directory(parent: &str, child: &str) -> bool {
    let parent = path_key(parent);
    let child = path_key(child);
    if child == parent {
        return true;
    }
    if parent.ends_with('/') {
        child.starts_with(&parent)
    } else {
        child.starts_with(&format!("{parent}/"))
    }
}

pub fn workspace_default_selection(setting: DefaultDestination) -> &'static str {
    match setting {
        DefaultDestination::Main => WORKTREE_MAIN,
        DefaultDestination::New => WORKTREE_CREATE,
    }
}

/// 对应 `resolveNewSessionWorktree`。
pub fn resolve_new_session_worktree(
    enabled: bool,
    selected: Option<&str>,
    fallback: Option<&str>,
) -> String {
    if !enabled {
        return WORKTREE_MAIN.to_string();
    }
    selected
        .or(fallback)
        .unwrap_or(WORKTREE_MAIN)
        .to_string()
}

/// 对应 `resolveNewSessionBranch`。
pub fn resolve_new_session_branch(
    worktree: &str,
    directory: &str,
    create_branch: Option<&str>,
    worktree_branch: impl Fn(&str) -> Option<String>,
) -> Option<String> {
    if worktree == WORKTREE_CREATE && create_branch.is_some() {
        return create_branch.map(str::to_string);
    }
    let target = if worktree == WORKTREE_MAIN || worktree == WORKTREE_CREATE {
        directory
    } else {
        worktree
    };
    worktree_branch(target)
}

/// 对应 `resolveNewSessionGit`。
pub fn resolve_new_session_git(project_vcs: Option<&str>, branch: Option<&str>) -> bool {
    project_vcs == Some("git") || branch.is_some()
}

/// 对应 `cycleNewSessionWorktree`。
pub fn cycle_new_session_worktree(current: &str, existing: Option<&str>) -> String {
    if current == WORKTREE_MAIN {
        return WORKTREE_CREATE.to_string();
    }
    if current == WORKTREE_CREATE {
        return existing.unwrap_or(WORKTREE_MAIN).to_string();
    }
    WORKTREE_MAIN.to_string()
}

/// 模型与 agent 选择项。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelOption {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub available: bool,
}

impl ModelOption {
    pub fn label(&self) -> String {
        if self.available {
            self.name.clone()
        } else {
            format!("{}（不可用）", self.name)
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentOption {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

/// 已加载到某个项目的工作树清单。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorktreeListing {
    pub project_id: String,
    pub items: Vec<ProjectWorktree>,
}

/// 位置选择器当前打开的浮层。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PickerPane {
    /// 项目列表（可按服务器过滤）。
    Projects,
    /// 某个项目的工作区列表。
    Worktrees { project_id: Option<String> },
    /// 服务器列表。
    Servers,
}

/// 新建会话屏幕的纯状态。
#[derive(Clone, Debug, Default)]
pub struct NewSessionModel {
    pub servers: Vec<PromptServer>,
    pub projects: Vec<PromptProject>,
    pub server_key: Option<String>,
    pub directory: String,
    pub project_id: Option<String>,
    pub selected_worktree: Option<String>,
    pub selected_branch: Option<String>,
    pub default_destination: DefaultDestination,
    pub current_branch: Option<String>,
    pub worktree_listing: Option<WorktreeListing>,
    pub models: Vec<ModelOption>,
    pub agents: Vec<AgentOption>,
    pub selected_model: Option<String>,
    pub selected_agent: Option<String>,
    pub prompt: String,
    pub picker: Option<PickerPane>,
    pub picker_query: String,
    pub model_picker_open: bool,
    pub agent_picker_open: bool,
}

impl NewSessionModel {
    pub fn current_project(&self) -> Option<&PromptProject> {
        resolve_current_project(
            &self.directory,
            self.server_key.as_deref(),
            self.project_id.as_deref(),
            &self.projects,
        )
    }

    pub fn ordered_projects(&self) -> Vec<PromptProject> {
        sort_prompt_projects(&self.projects)
    }

    /// 选中项目；没有精确匹配时回退到排序后的第一个项目。
    pub fn selected_project(&self) -> Option<PromptProject> {
        self.current_project()
            .cloned()
            .or_else(|| self.ordered_projects().into_iter().next())
    }

    /// 某个项目的工作树列表：已加载的清单优先，否则回退到项目缓存。
    pub fn listed_worktrees(&self, project: &PromptProject) -> Vec<ProjectWorktree> {
        if let (Some(listing), Some(project_id)) = (&self.worktree_listing, &project.id) {
            if listing.project_id == *project_id {
                return listing.items.clone();
            }
        }
        project.worktrees.clone()
    }

    /// Git 工作区栏是否可见。
    pub fn git_visible(&self) -> bool {
        let project = self.current_project();
        resolve_new_session_git(
            project.and_then(|item| item.vcs.as_deref()),
            self.current_branch.as_deref(),
        )
    }

    /// 当前工作区选择值（`main`、`create` 或目录）。
    pub fn workspace_value(&self) -> String {
        let visible = self.git_visible();
        let fallback = workspace_default_selection(self.default_destination);
        if !visible {
            return resolve_new_session_worktree(false, None, None);
        }
        let selected = self.selected_worktree.as_deref().filter(|selection| {
            let Some(project) = self.current_project() else {
                return false;
            };
            selection_is_valid(project, selection, &self.listed_worktrees(project))
        });
        resolve_new_session_worktree(true, selected, Some(fallback))
    }

    /// 已存在的工作树选中值（供循环切换时跳过已移除项）。
    pub fn remembered_existing_worktree(&self) -> Option<String> {
        let project = self.current_project()?;
        let selected = self.selected_worktree.as_deref()?;
        if selected == WORKTREE_MAIN || selected == WORKTREE_CREATE {
            return None;
        }
        let directories = workspace_selection_directories(project, &self.listed_worktrees(project));
        directories
            .into_iter()
            .find(|directory| same_directory(directory, selected))
    }

    /// 分支显示值。工作树分支由服务端按目录同步，这里只持有当前检出的分支。
    pub fn branch(&self) -> Option<String> {
        let value = self.workspace_value();
        let project = self.current_project();
        resolve_new_session_branch(
            &value,
            &self.directory,
            self.selected_branch.as_deref(),
            |target| {
                let project_root = project
                    .map(|item| item.worktree.as_str())
                    .unwrap_or(self.directory.as_str());
                let same_checkout = if value == WORKTREE_CREATE {
                    same_directory(target, project_root)
                } else {
                    same_directory(target, &self.directory)
                };
                same_checkout.then(|| self.current_branch.clone()).flatten()
            },
        )
    }

    pub fn select_project(&mut self, project: &PromptProject) {
        if matches_project(project, self.current_project()) {
            return;
        }
        self.directory = project.worktree.clone();
        self.project_id = project.id.clone();
        self.server_key = project.server.as_ref().map(|server| server.key.clone());
        self.selected_worktree = None;
        self.selected_branch = None;
        self.worktree_listing = None;
    }

    pub fn select_workspace(&mut self, value: impl Into<String>) {
        self.selected_branch = None;
        self.selected_worktree = Some(value.into());
    }

    pub fn select_branch(&mut self, branch: Option<String>) {
        self.selected_branch = branch;
    }

    pub fn cycle_workspace(&mut self) {
        let current = self.workspace_value();
        let existing = self.remembered_existing_worktree();
        let next = cycle_new_session_worktree(&current, existing.as_deref());
        self.select_workspace(next);
    }

    /// 选中的模型；未选时取第一个可用模型。
    pub fn effective_model(&self) -> Option<&ModelOption> {
        let selected = self
            .selected_model
            .as_deref()
            .and_then(|id| self.models.iter().find(|model| model.id == id));
        match selected {
            Some(model) if model.available => Some(model),
            _ => self.models.iter().find(|model| model.available),
        }
    }

    pub fn effective_agent(&self) -> Option<&AgentOption> {
        let selected = self
            .selected_agent
            .as_deref()
            .and_then(|id| self.agents.iter().find(|agent| agent.id == id));
        selected.or_else(|| self.agents.first())
    }

    /// 位置选择器条目：服务器列表里的当前目标。
    pub fn location_servers(&self) -> Vec<PromptServer> {
        if self.servers.len() <= 1 {
            return Vec::new();
        }
        self.servers.clone()
    }

    /// 启动前的完整校验。
    pub fn validate_start(&self, session_id: &str) -> Result<StartRequest, StartValidationError> {
        let project = self
            .current_project()
            .ok_or(StartValidationError::MissingProject)?;
        if project.worktree.trim().is_empty() && self.directory.trim().is_empty() {
            return Err(StartValidationError::MissingDirectory);
        }

        let model = match self.selected_model.as_deref() {
            Some(id) => {
                let chosen = self
                    .models
                    .iter()
                    .find(|item| item.id == id)
                    .ok_or(StartValidationError::MissingModel)?;
                if !chosen.available {
                    return Err(StartValidationError::ModelUnavailable(chosen.label()));
                }
                chosen
            }
            None => self
                .models
                .iter()
                .find(|item| item.available)
                .ok_or(StartValidationError::MissingModel)?,
        };

        if self.git_visible() {
            if let Some(selected) = self.selected_worktree.as_deref() {
                let listed = self.listed_worktrees(project);
                if !selection_is_valid(project, selected, &listed) {
                    return Err(StartValidationError::InvalidWorkspace(selected.to_string()));
                }
            }
        }

        let value = self.workspace_value();
        let workspace = if value == WORKTREE_CREATE {
            if let Some(branch) = self.selected_branch.as_deref() {
                if !is_valid_branch_name(branch) {
                    return Err(StartValidationError::InvalidBranch(branch.to_string()));
                }
            }
            let directory = project.worktree.clone();
            return Ok(StartRequest {
                session_id: session_id.to_string(),
                directory,
                workspace: NewSessionWorkspace::New {
                    project_directory: project.worktree.clone(),
                    branch: self.selected_branch.clone(),
                },
                mcp: McpStates::new(),
                model_id: Some(model.id.clone()),
                agent_id: self.effective_agent().map(|agent| agent.id.clone()),
                prompt: self.prompt.clone(),
            });
        } else if value == WORKTREE_MAIN || same_directory(&project.worktree, &value) {
            (
                project.worktree.clone(),
                NewSessionWorkspace::Existing {
                    directory: project.worktree.clone(),
                },
            )
        } else {
            let listed = self.listed_worktrees(project);
            let known = workspace_selection_directories(project, &listed)
                .into_iter()
                .find(|directory| same_directory(directory, &value));
            match known {
                Some(directory) => (
                    directory.clone(),
                    NewSessionWorkspace::Existing { directory },
                ),
                None => return Err(StartValidationError::InvalidWorkspace(value)),
            }
        };
        let (directory, workspace) = workspace;
        let agent = self.effective_agent();
        Ok(StartRequest {
            session_id: session_id.to_string(),
            directory,
            workspace,
            mcp: McpStates::new(),
            model_id: Some(model.id.clone()),
            agent_id: agent.map(|item| item.id.clone()),
            prompt: self.prompt.clone(),
        })
    }
}

/// 选择值是否可用于该项目的 Git 工作区：内置选项、主检出、沙箱或工作树清单。
fn selection_is_valid(project: &PromptProject, selection: &str, listed: &[ProjectWorktree]) -> bool {
    if is_workspace_selection(Some(project), selection)
        || same_directory(&project.worktree, selection)
    {
        return true;
    }
    workspace_selection_directories(project, listed)
        .iter()
        .any(|directory| same_directory(directory, selection))
}

/// 通过校验后交给启动状态机与驱动层的启动请求。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartRequest {
    pub session_id: String,
    /// 会话运行目录；创建工作树时为项目根目录。
    pub directory: String,
    pub workspace: NewSessionWorkspace,
    pub mcp: McpStates,
    pub model_id: Option<String>,
    pub agent_id: Option<String>,
    pub prompt: String,
}

/// 启动校验失败的原因。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StartValidationError {
    MissingProject,
    MissingDirectory,
    MissingModel,
    ModelUnavailable(String),
    InvalidWorkspace(String),
    InvalidBranch(String),
}

impl StartValidationError {
    pub fn message(&self) -> String {
        match self {
            StartValidationError::MissingProject => "请先选择项目".to_string(),
            StartValidationError::MissingDirectory => "项目目录不可用".to_string(),
            StartValidationError::MissingModel => "请先选择模型".to_string(),
            StartValidationError::ModelUnavailable(label) => {
                format!("模型不可用：{label}")
            }
            StartValidationError::InvalidWorkspace(value) => {
                format!("工作区不可用：{value}")
            }
            StartValidationError::InvalidBranch(branch) => {
                format!("分支名无效：{branch}")
            }
        }
    }
}

/// Git 分支名校验：拒绝空白、控制字符与常见非法字符组合。
pub fn is_valid_branch_name(name: &str) -> bool {
    if name.is_empty() || name.starts_with('-') || name.ends_with('/') || name.ends_with('.') {
        return false;
    }
    if name.starts_with('/') || name.contains("//") || name.contains("..") || name.ends_with(".lock") {
        return false;
    }
    !name.chars().any(|ch| {
        ch.is_whitespace()
            || ch.is_control()
            || matches!(ch, '~' | '^' | ':' | '?' | '*' | '[' | '\\')
    })
}

/// 当前启动阶段的界面文案。
pub fn start_status_label(status: &str) -> &'static str {
    match status {
        "session.new.worktree.creating" => "正在创建 worktree",
        _ => "正在启动会话",
    }
}

/// 启动页主文案（对应 `session.new.welcome.subtitle`）。
pub const WELCOME_SUBTITLE: &str = "在任意项目里开始一段对话，或直接描述你想构建的东西。";
pub const PREPARING_DESCRIPTION: &str = "会话就绪后就会显示你的消息。";
pub const PREPARING_MCP: &str = "正在准备工具与服务。";

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str, directory: &str) -> PromptProject {
        PromptProject {
            name: Some(name.to_string()),
            id: Some(format!("prj_{name}")),
            worktree: directory.to_string(),
            vcs: Some("git".to_string()),
            sandboxes: vec!["/repo/sandbox".to_string()],
            worktrees: vec![ProjectWorktree {
                directory: "/repo/wt-a".to_string(),
                strategy: Some("worktree".to_string()),
            }],
            ..Default::default()
        }
    }

    #[test]
    fn path_keys_normalize_windows_and_posix_paths() {
        assert_eq!(path_key("C:\\Repo\\Sub\\"), "c:/repo/sub");
        assert_eq!(path_key("/repo/sub/"), "/repo/sub");
        assert!(same_directory("D:\\Work\\Repo", "d:/work/repo/"));
        assert!(contains_directory("C:\\Repo", "c:/repo/sub"));
        assert!(!contains_directory("C:\\Repo", "c:/repository"));
    }

    #[test]
    fn filename_and_matching_helpers_follow_ts() {
        assert_eq!(get_filename("/repo/sub"), "sub");
        assert_eq!(get_filename("C:\\repo\\sub\\"), "sub");
        assert_eq!(get_filename("/"), "/");

        let a = project("a", "/repo");
        let mut b = project("b", "/REPO/");
        b.id = Some("other".to_string());
        assert!(matches_project(&a, Some(&b)));
        assert_eq!(resolve_current_project("/repo/sandbox", None, None, &[a.clone()]).unwrap().id, a.id);
        assert_eq!(
            resolve_current_project("/elsewhere", Some("srv"), Some("prj_a"), &[a.clone()])
                .unwrap()
                .id,
            a.id
        );
    }

    #[test]
    fn projects_sort_used_first_then_recent_activity() {
        let mut used = project("used", "/used");
        used.used = true;
        used.time_active = Some(1);
        let mut recent = project("recent", "/recent");
        recent.time_active = Some(10);
        let stale = project("stale", "/stale");
        let sorted = sort_prompt_projects(&[stale.clone(), recent.clone(), used.clone()]);
        let names: Vec<&str> = sorted.iter().map(|item| item.display_name()).collect();
        assert_eq!(names, vec!["used", "recent", "stale"]);
    }

    #[test]
    fn workspace_selection_directories_deduplicates_and_skips_root() {
        let mut p = project("a", "/repo");
        p.worktrees.push(ProjectWorktree {
            directory: "/repo/sandbox".to_string(),
            strategy: None,
        });
        let listed = vec![ProjectWorktree {
            directory: "/REPO/wt-a/".to_string(),
            strategy: Some("worktree".to_string()),
        }];
        assert_eq!(
            workspace_selection_directories(&p, &listed),
            vec!["/REPO/wt-a/".to_string(), "/repo/sandbox".to_string()]
        );

        let entries = workspace_entries(&p, &listed);
        assert_eq!(entries[0].value, "main");
        assert_eq!(entries[1].value, "create");
        assert_eq!(entries[2].value, "/REPO/wt-a/");
    }

    #[test]
    fn workspace_resolution_and_cycle_follow_controller() {
        assert_eq!(resolve_new_session_worktree(false, Some("create"), Some("new")), "main");
        assert_eq!(resolve_new_session_worktree(true, Some("create"), Some("main")), "create");
        assert_eq!(resolve_new_session_worktree(true, None, Some("create")), "create");
        assert_eq!(resolve_new_session_worktree(true, None, None), "main");

        assert_eq!(
            resolve_new_session_branch("create", "/repo", Some("feat/x"), |_| None),
            Some("feat/x".to_string())
        );
        assert_eq!(
            resolve_new_session_branch("/repo/wt", "/repo", None, |dir| {
                (dir == "/repo/wt").then(|| "main".to_string())
            }),
            Some("main".to_string())
        );

        assert!(resolve_new_session_git(Some("git"), None));
        assert!(resolve_new_session_git(None, Some("main")));
        assert!(!resolve_new_session_git(Some("none"), None));

        assert_eq!(cycle_new_session_worktree("main", Some("/wt")), "create");
        assert_eq!(cycle_new_session_worktree("create", Some("/wt")), "/wt");
        assert_eq!(cycle_new_session_worktree("create", None), "main");
        assert_eq!(cycle_new_session_worktree("/wt", Some("/wt")), "main");
    }

    #[test]
    fn workspace_selection_classification_matches_ts() {
        let p = project("a", "/repo");
        assert!(is_workspace_selection(None, "main"));
        assert!(is_workspace_selection(None, "create"));
        assert!(!is_workspace_selection(None, "/repo"));
        assert!(is_workspace_selection(Some(&p), "/repo/sandbox/child"));
        assert!(!is_workspace_selection(Some(&p), "/elsewhere"));
        assert_eq!(workspace_default_selection(DefaultDestination::New), "create");
        assert_eq!(workspace_default_selection(DefaultDestination::Main), "main");
    }

    #[test]
    fn select_project_resets_workspace_choice() {
        let p = project("a", "/repo");
        let mut model = NewSessionModel {
            projects: vec![p.clone()],
            directory: "/repo".to_string(),
            project_id: p.id.clone(),
            selected_worktree: Some("/repo/wt-a".to_string()),
            selected_branch: Some("dev".to_string()),
            current_branch: Some("main".to_string()),
            default_destination: DefaultDestination::Main,
            models: vec![ModelOption {
                id: "m1".to_string(),
                name: "Model 1".to_string(),
                provider: "p".to_string(),
                available: true,
            }],
            agents: vec![AgentOption {
                id: "a1".to_string(),
                name: "默认".to_string(),
                description: None,
            }],
            ..Default::default()
        };
        assert_eq!(model.workspace_value(), "/repo/wt-a");
        model.cycle_workspace();
        assert_eq!(model.workspace_value(), "main");

        model.select_workspace("create");
        model.select_branch(Some("feat".to_string()));
        assert_eq!(model.branch().as_deref(), Some("feat"));
        assert!(model.validate_start("ses_1").is_ok());
    }

    #[test]
    fn validate_start_reports_missing_and_invalid_inputs() {
        let p = project("a", "/repo");
        let mut model = NewSessionModel {
            projects: vec![p.clone()],
            directory: "/repo".to_string(),
            project_id: p.id.clone(),
            current_branch: Some("main".to_string()),
            ..Default::default()
        };
        assert_eq!(model.validate_start("ses_1"), Err(StartValidationError::MissingModel));

        model.models = vec![ModelOption {
            id: "m1".to_string(),
            name: "Model 1".to_string(),
            provider: "p".to_string(),
            available: true,
        }];
        model.agents = vec![AgentOption {
            id: "a1".to_string(),
            name: "默认".to_string(),
            description: None,
        }];
        model.selected_model = Some("m1".to_string());
        model.prompt = "你好".to_string();
        let request = model.validate_start("ses_1").unwrap();
        assert_eq!(request.model_id.as_deref(), Some("m1"));
        assert_eq!(request.agent_id.as_deref(), Some("a1"));
        assert_eq!(
            request.workspace,
            NewSessionWorkspace::Existing {
                directory: "/repo".to_string()
            }
        );

        model.selected_worktree = Some("create".to_string());
        model.selected_branch = Some("bad branch".to_string());
        assert_eq!(
            model.validate_start("ses_1"),
            Err(StartValidationError::InvalidBranch("bad branch".to_string()))
        );
        model.selected_branch = None;
        assert_eq!(
            model.validate_start("ses_1").unwrap().workspace,
            NewSessionWorkspace::New {
                project_directory: "/repo".to_string(),
                branch: None
            }
        );

        model.selected_worktree = Some("/missing".to_string());
        assert_eq!(
            model.validate_start("ses_1"),
            Err(StartValidationError::InvalidWorkspace("/missing".to_string()))
        );

        let mut none = NewSessionModel::default();
        assert_eq!(none.validate_start("ses_1"), Err(StartValidationError::MissingProject));
        none.projects = vec![p];
        none.directory = "/repo".to_string();
        assert_eq!(none.validate_start("ses_1"), Err(StartValidationError::MissingModel));
    }

    #[test]
    fn branch_name_validation_rejects_git_edge_cases() {
        assert!(is_valid_branch_name("feature/login"));
        assert!(is_valid_branch_name("dev-1.0"));
        for bad in ["", " a", "-x", "a//b", "a..b", "a.lock", "a~1", "a:b", "a\\b", "a/"] {
            assert!(!is_valid_branch_name(bad), "{bad} should be rejected");
        }
    }

    #[test]
    fn start_status_labels_are_localized() {
        assert_eq!(start_status_label("session.new.worktree.creating"), "正在创建 worktree");
        assert_eq!(start_status_label("session.new.starting"), "正在启动会话");
    }
}
