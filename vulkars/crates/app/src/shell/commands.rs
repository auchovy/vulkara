//! 命令注册表、快捷键与命令面板搜索模型（对应
//! `packages/app/src/shell/commands/command.tsx`、`palette.ts`、`search.ts`）。
//!
//! 这里只做纯逻辑：注册项过滤、快捷键解析与签名、键位表、命令面板条目
//! 的构造、匹配与排序。界面与执行分发由壳层驱动层接线。

use std::cmp::Ordering;
use std::collections::BTreeMap;

pub const SUGGESTED_PREFIX: &str = "suggested.";
pub const DEFAULT_PALETTE_KEYBIND: &str = "mod+k,mod+shift+p";
pub const COMMAND_SEARCH_ID: &str = "commands.search";
pub const COMMAND_PALETTE_ID: &str = "command.palette";
pub const ENTRY_LIMIT: usize = 5;
pub const COMMON_COMMAND_IDS: [&str; 4] = [
    "session.new",
    "workspace.new",
    "session.previous",
    "session.next",
];
pub const COMMON_VIEW_COMMAND_IDS: [&str; 1] = ["review.toggle"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandSection {
    General,
    Session,
    Navigation,
    Model,
    Terminal,
    Prompt,
}

impl CommandSection {
    pub const ALL: [Self; 6] = [
        Self::General,
        Self::Session,
        Self::Navigation,
        Self::Model,
        Self::Terminal,
        Self::Prompt,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::General => "general",
            Self::Session => "session",
            Self::Navigation => "navigation",
            Self::Model => "model",
            Self::Terminal => "terminal",
            Self::Prompt => "prompt",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "general" => Some(Self::General),
            "session" => Some(Self::Session),
            "navigation" => Some(Self::Navigation),
            "model" => Some(Self::Model),
            "terminal" => Some(Self::Terminal),
            "prompt" => Some(Self::Prompt),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandSource {
    Palette,
    Keybind,
    Slash,
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct CommandOption {
    pub id: String,
    pub plugin: Option<String>,
    pub title: String,
    pub description: Option<String>,
    /// 命令面板额外匹配的关键词，以空格分隔。
    pub keywords: Option<String>,
    pub category: Option<String>,
    /// 设置 > 快捷键里的分组；宿主命令留空，按 id 前缀归类。
    pub section: Option<CommandSection>,
    pub keybind: Option<String>,
    /// 跟随该命令的自定义快捷键；设置 > 快捷键只列出被跟随的命令。
    pub follows: Option<String>,
    pub slash: Option<String>,
    pub slash_arguments: bool,
    /// 紧跟在同名斜杠命令后展示。
    pub slash_after: Option<String>,
    pub suggested: bool,
    /// 命令面板未输入查询时展示；宿主命令改用 id 顺序。
    pub featured: bool,
    pub disabled: bool,
    pub hidden: bool,
    /// 快捷键在文本框聚焦时也生效。
    pub editable: bool,
}

impl CommandOption {
    pub fn new(id: impl Into<String>, title: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            ..Default::default()
        }
    }

    pub fn with_keybind(mut self, keybind: impl Into<String>) -> Self {
        self.keybind = Some(keybind.into());
        self
    }

    pub fn with_description(mut self, description: impl Into<String>) -> Self {
        self.description = Some(description.into());
        self
    }

    pub fn with_category(mut self, category: impl Into<String>) -> Self {
        self.category = Some(category.into());
        self
    }

    pub fn with_keywords(mut self, keywords: impl Into<String>) -> Self {
        self.keywords = Some(keywords.into());
        self
    }

    pub fn with_slash(mut self, slash: impl Into<String>) -> Self {
        self.slash = Some(slash.into());
        self
    }

    pub fn with_plugin(mut self, plugin: impl Into<String>) -> Self {
        self.plugin = Some(plugin.into());
        self
    }

    pub fn with_section(mut self, section: CommandSection) -> Self {
        self.section = Some(section);
        self
    }

    pub fn featured(mut self) -> Self {
        self.featured = true;
        self
    }

    pub fn suggested(mut self) -> Self {
        self.suggested = true;
        self
    }

    pub fn disabled(mut self) -> Self {
        self.disabled = true;
        self
    }

    pub fn hidden(mut self) -> Self {
        self.hidden = true;
        self
    }

    pub fn editable(mut self) -> Self {
        self.editable = true;
        self
    }
}

/// 命令面板可展示的命令：排除禁用、隐藏、建议和 `file.open`。
pub fn command_palette_options(options: &[CommandOption]) -> Vec<CommandOption> {
    options
        .iter()
        .filter(|option| {
            !option.disabled
                && !option.hidden
                && !option.id.starts_with(SUGGESTED_PREFIX)
                && option.id != "file.open"
        })
        .cloned()
        .collect()
}

/// 去掉 `suggested.` 前缀，得到自定义快捷键绑定的动作 id。
pub fn action_id(id: &str) -> &str {
    id.strip_prefix(SUGGESTED_PREFIX).unwrap_or(id)
}

// ---------------------------------------------------------------------------
// 快捷键解析与匹配
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Default, Hash)]
pub struct Keybind {
    pub key: String,
    pub ctrl: bool,
    pub meta: bool,
    pub shift: bool,
    pub alt: bool,
}

impl Keybind {
    pub fn signature(&self) -> String {
        keybind_signature(&self.key, self.ctrl, self.meta, self.shift, self.alt)
    }
}

pub fn normalize_key(key: &str) -> String {
    match key {
        "," => "comma".to_string(),
        "+" => "plus".to_string(),
        " " => "space".to_string(),
        other => other.to_lowercase(),
    }
}

/// `+` 与 `=` 在不同的键盘布局下是同一个键，Shift 不再区分它们。
pub fn key_identity(key: &str) -> &str {
    if key == "plus" {
        "="
    } else {
        key
    }
}

pub fn keybind_signature(
    key: &str,
    ctrl: bool,
    meta: bool,
    shift: bool,
    alt: bool,
) -> String {
    let id = key_identity(key);
    let mask = u8::from(ctrl)
        | (u8::from(meta) << 1)
        | (u8::from(shift && id != "=") << 2)
        | (u8::from(alt) << 3);
    format!("{id}:{mask}")
}

/// 按 `+` 拆分组合键，并保留尾随 `+` 作为真实的加号键。
pub fn keybind_combo_parts(combo: &str) -> Vec<String> {
    let parts: Vec<&str> = combo.split('+').collect();
    if parts.last().is_some_and(|part| !part.is_empty()) {
        return parts.into_iter().map(str::to_string).collect();
    }
    let mut result: Vec<String> = parts[..parts.len() - 1]
        .iter()
        .filter(|part| !part.is_empty())
        .map(|part| (*part).to_string())
        .collect();
    result.push("+".into());
    result
}

/// 按指定平台语义解析快捷键串；`mac` 决定 `mod` 映射到 Meta 还是 Ctrl。
pub fn parse_keybind_with(config: &str, mac: bool) -> Vec<Keybind> {
    if config.is_empty() || config == "none" {
        return Vec::new();
    }
    config
        .split(',')
        .map(|combo| {
            let normalized = combo.trim().to_lowercase();
            let mut keybind = Keybind::default();
            for part in keybind_combo_parts(&normalized) {
                match part.as_str() {
                    "ctrl" | "control" => keybind.ctrl = true,
                    "meta" | "cmd" | "command" => keybind.meta = true,
                    "mod" => {
                        if mac {
                            keybind.meta = true;
                        } else {
                            keybind.ctrl = true;
                        }
                    }
                    "alt" | "option" => keybind.alt = true,
                    "shift" => keybind.shift = true,
                    other => keybind.key = normalize_key(other),
                }
            }
            keybind
        })
        .collect()
}

pub fn parse_keybind(config: &str) -> Vec<Keybind> {
    parse_keybind_with(config, cfg!(target_os = "macos"))
}

/// 判断按键事件是否命中任一快捷键；`event.key` 会先归一化。
pub fn match_keybind(keybinds: &[Keybind], event: &Keybind) -> bool {
    let event_key = normalize_key(&event.key);
    let event_key = key_identity(&event_key);
    keybinds.iter().any(|keybind| {
        let key = key_identity(&keybind.key);
        key == event_key
            && keybind.ctrl == event.ctrl
            && keybind.meta == event.meta
            && (key == "=" || keybind.shift == event.shift)
            && keybind.alt == event.alt
    })
}

/// 把每个快捷键签名映射到命令列表；自定义绑定插在同签名的默认绑定前面。
pub fn command_keymap(
    options: &[CommandOption],
    custom: impl Fn(&str) -> bool,
) -> BTreeMap<String, Vec<CommandOption>> {
    let mut map: BTreeMap<String, Vec<CommandOption>> = BTreeMap::new();
    for option in options {
        if option.id.starts_with(SUGGESTED_PREFIX) || option.disabled {
            continue;
        }
        let Some(config) = &option.keybind else {
            continue;
        };
        for keybind in parse_keybind(config) {
            if keybind.key.is_empty() {
                continue;
            }
            let signature = keybind.signature();
            let entry = map.entry(signature).or_default();
            if custom(action_id(&option.id)) {
                entry.insert(0, option.clone());
            } else {
                entry.push(option.clone());
            }
        }
    }
    map
}

/// 宿主命令默认注册项。插件与功能模块的命令由各自的驱动层追加。
pub fn default_host_commands() -> Vec<CommandOption> {
    vec![
        CommandOption::new(COMMAND_PALETTE_ID, "搜索一切")
            .with_keybind(DEFAULT_PALETTE_KEYBIND)
            .hidden(),
        CommandOption::new(COMMAND_SEARCH_ID, "搜索命令").with_category("视图"),
        CommandOption::new("sidebar.toggle", "切换侧边栏")
            .with_keybind("mod+shift+b")
            .with_category("视图"),
        CommandOption::new("terminal.toggle", "切换底部面板")
            .with_keybind("mod+`")
            .with_category("视图"),
        CommandOption::new("settings.open", "打开设置")
            .with_keybind("mod+comma")
            .with_category("设置"),
        CommandOption::new("destination.home", "首页")
            .with_keybind("mod+1")
            .with_category("视图"),
        CommandOption::new("destination.inbox", "收件箱")
            .with_keybind("mod+2")
            .with_category("视图"),
        CommandOption::new("destination.knowledge", "知识库")
            .with_keybind("mod+3")
            .with_category("视图"),
        CommandOption::new("destination.scheduled", "定时任务")
            .with_keybind("mod+4")
            .with_category("视图"),
        CommandOption::new("perfMonitor.toggle", "显示性能监视器").hidden(),
    ]
}

// ---------------------------------------------------------------------------
// 命令面板条目（对应 `palette.ts` 与 `search.ts`）
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum EntryType {
    Command,
    Session,
    Setting,
    File,
}

impl EntryType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Command => "command",
            Self::Session => "session",
            Self::Setting => "setting",
            Self::File => "file",
        }
    }

    /// 搜索结果里的分组优先次序：命令、会话、设置、文件。
    pub fn rank(self) -> u8 {
        match self {
            Self::Command => 0,
            Self::Session => 1,
            Self::Setting => 2,
            Self::File => 3,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct CommandPaletteEntry {
    pub id: String,
    pub entry_type: EntryType,
    pub title: String,
    pub description: Option<String>,
    pub keywords: Option<String>,
    pub keybind: Option<String>,
    pub category: String,
    pub option: Option<CommandOption>,
    pub path: Option<String>,
    pub directory: Option<String>,
    pub session_id: Option<String>,
    pub server: Option<String>,
    /// 会话归属的工作区目录（对应 TS 的 `LocalProject` 目录部分）。
    pub project: Option<String>,
    pub archived: Option<i64>,
    pub updated: Option<i64>,
    /// 设置项标识（对应 TS 的 `SettingsSearchResult`）。
    pub setting: Option<String>,
}

impl Default for EntryType {
    fn default() -> Self {
        Self::Command
    }
}

pub fn create_command_palette_command_entry(
    option: &CommandOption,
    category: &str,
) -> CommandPaletteEntry {
    CommandPaletteEntry {
        id: format!("command:{}", option.id),
        entry_type: EntryType::Command,
        title: option.title.clone(),
        description: option.description.clone(),
        keywords: option.keywords.clone(),
        keybind: option.keybind.clone(),
        category: category.to_string(),
        option: Some(option.clone()),
        ..Default::default()
    }
}

pub fn create_command_palette_file_entry(
    path: &str,
    category: &str,
) -> CommandPaletteEntry {
    CommandPaletteEntry {
        id: format!("file:{path}"),
        entry_type: EntryType::File,
        title: path.to_string(),
        category: category.to_string(),
        path: Some(path.to_string()),
        ..Default::default()
    }
}

/// 按条目 id 去重，保留首次出现的顺序。
pub fn unique_command_palette_entries(
    items: &[CommandPaletteEntry],
) -> Vec<CommandPaletteEntry> {
    let mut seen = std::collections::BTreeSet::new();
    items
        .iter()
        .filter(|item| seen.insert(item.id.clone()))
        .cloned()
        .collect()
}

/// 命令面板打开且无查询时的首屏命令：常用宿主命令、特色插件命令、
/// 视图切换；都没有对应注册项时退回首 ELIGIBLE 条。
pub fn preferred_command_palette_entries(
    options: &[CommandOption],
    category: &str,
) -> Vec<CommandPaletteEntry> {
    let all = command_palette_options(options);
    let mut ids: Vec<&str> = COMMON_COMMAND_IDS.to_vec();
    ids.extend(
        all.iter()
            .filter(|option| option.featured)
            .map(|option| option.id.as_str()),
    );
    ids.extend(COMMON_VIEW_COMMAND_IDS);
    let order: BTreeMap<&str, usize> = ids
        .iter()
        .enumerate()
        .map(|(index, id)| (*id, index))
        .collect();
    let mut picked: Vec<&CommandOption> = all
        .iter()
        .filter(|option| order.contains_key(option.id.as_str()))
        .collect();
    if !picked.is_empty() {
        picked.sort_by_key(|option| order[option.id.as_str()]);
        return picked
            .into_iter()
            .map(|option| create_command_palette_command_entry(option, category))
            .collect();
    }
    all.iter()
        .take(ENTRY_LIMIT)
        .map(|option| create_command_palette_command_entry(option, category))
        .collect()
}

/// 本地过滤：空白查询全部通过；空查询之外按标题、描述、分类、关键词、
/// 路径和会话 id 匹配，会话条目不匹配分组名。
pub fn matches_command_palette_entry(entry: &CommandPaletteEntry, query: &str) -> bool {
    let value = query.trim().to_lowercase();
    if value.is_empty() {
        return true;
    }
    let category =
        (entry.entry_type != EntryType::Session).then_some(entry.category.as_str());
    [
        Some(entry.title.as_str()),
        entry.description.as_deref(),
        category,
        entry.keywords.as_deref(),
        entry.path.as_deref(),
        entry.session_id.as_deref(),
    ]
    .into_iter()
    .flatten()
    .any(|text| text.to_lowercase().contains(&value))
}

/// 结果排序：命令、会话、设置、文件；会话里已打开的标签在前，再按更新时间降序。
pub fn rank_command_palette_entries(
    mut entries: Vec<CommandPaletteEntry>,
    open: impl Fn(&CommandPaletteEntry) -> bool,
) -> Vec<CommandPaletteEntry> {
    entries.sort_by(|first, second| {
        first
            .entry_type
            .rank()
            .cmp(&second.entry_type.rank())
            .then_with(|| {
                if first.entry_type == EntryType::Session
                    && second.entry_type == EntryType::Session
                {
                    open(second)
                        .cmp(&open(first))
                        .then_with(|| {
                            second.updated.unwrap_or(0).cmp(&first.updated.unwrap_or(0))
                        })
                } else {
                    Ordering::Equal
                }
            })
    });
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_and_parse_keybinds_cover_aliases_and_trailing_plus() {
        assert_eq!(normalize_key(","), "comma");
        assert_eq!(normalize_key("+"), "plus");
        assert_eq!(normalize_key(" "), "space");
        assert_eq!(normalize_key("K"), "k");

        assert!(parse_keybind_with("", false).is_empty());
        assert!(parse_keybind_with("none", false).is_empty());

        let combo = parse_keybind_with(" Mod+Shift+B,Bad ", false);
        assert_eq!(combo.len(), 2);
        assert!(combo[0].ctrl && combo[0].shift && !combo[0].meta);
        assert_eq!(combo[0].key, "b");
        assert_eq!(combo[1].key, "bad");

        let mac = parse_keybind_with("mod+k", true);
        assert!(mac[0].meta && !mac[0].ctrl);
        let windows = parse_keybind_with("mod+k", false);
        assert!(windows[0].ctrl && !windows[0].meta);

        let plus = parse_keybind_with("ctrl++", false);
        assert_eq!(plus[0].key, "plus");
        assert!(plus[0].ctrl);
        let comma = parse_keybind_with("mod+comma", false);
        assert_eq!(comma[0].key, "comma");
        assert!(comma[0].ctrl);
        assert_eq!(
            keybind_combo_parts("ctrl+"),
            vec!["ctrl".to_string(), "+".to_string()]
        );
    }

    #[test]
    fn signatures_treat_plus_and_equals_as_same_key() {
        let plus = parse_keybind_with("ctrl+shift++", false);
        let equals = parse_keybind_with("ctrl+=", false);
        assert_eq!(
            keybind_signature("plus", true, false, true, false),
            keybind_signature("=", true, false, false, false)
        );
        assert!(match_keybind(&plus, &equals[0]));
        assert!(match_keybind(&equals, &Keybind {
            key: "+".into(),
            ctrl: true,
            ..Default::default()
        }));
        assert_eq!(
            keybind_signature("k", false, true, false, false),
            "k:2"
        );
        assert_eq!(
            keybind_signature("k", true, true, true, true),
            "k:15"
        );
    }

    #[test]
    fn keymap_skips_ineligible_and_puts_custom_bindings_first() {
        let options = vec![
            CommandOption::new("suggested.foo", "建议").with_keybind("ctrl+k"),
            CommandOption::new("disabled", "禁用")
                .with_keybind("ctrl+k")
                .disabled(),
            CommandOption::new("no-keybind", "无键位"),
            CommandOption::new("first", "一").with_keybind("ctrl+k"),
            CommandOption::new("second", "二").with_keybind("ctrl+k"),
            CommandOption::new("empty", "空").with_keybind("ctrl+"),
        ];
        let map = command_keymap(&options, |id| id == "second");
        let list = map.get("k:1").unwrap();
        assert_eq!(
            list.iter().map(|option| option.id.as_str()).collect::<Vec<_>>(),
            vec!["second", "first"]
        );
        assert!(!map.values().flatten().any(|option| option.id == "disabled"));
        assert!(!map.values().flatten().any(|option| option.id == "no-keybind"));
        // `ctrl+` 解析出加号键，签名是 `=:1`。
        let plus = map.get("=:1").unwrap();
        assert_eq!(plus[0].id, "empty");
    }

    #[test]
    fn palette_options_filter_disabled_hidden_suggested_and_file_open() {
        let options = vec![
            CommandOption::new("visible", "可见"),
            CommandOption::new("hidden", "隐藏").hidden(),
            CommandOption::new("disabled", "禁用").disabled(),
            CommandOption::new("suggested.x", "建议").suggested(),
            CommandOption::new("file.open", "打开文件"),
        ];
        let ids: Vec<String> = command_palette_options(&options)
            .into_iter()
            .map(|option| option.id)
            .collect();
        assert_eq!(ids, vec!["visible".to_string()]);
        assert_eq!(action_id("suggested.x"), "x");
        assert_eq!(action_id("visible"), "visible");
    }

    #[test]
    fn preferred_entries_follow_common_featured_view_order_or_first_five() {
        let options = vec![
            CommandOption::new("session.next", "下一个会话"),
            CommandOption::new("review.toggle", "切换侧面板"),
            CommandOption::new("session.new", "新建会话"),
            CommandOption::new("workspace.new", "新建工作区"),
            CommandOption::new("session.previous", "上一个会话"),
            CommandOption::new("plugin.featured", "特色").featured(),
        ];
        let entries = preferred_command_palette_entries(&options, "命令");
        let ids: Vec<&str> = entries
            .iter()
            .map(|entry| entry.option.as_ref().unwrap().id.as_str())
            .collect();
        assert_eq!(
            ids,
            vec![
                "session.new",
                "workspace.new",
                "session.previous",
                "session.next",
                "plugin.featured",
                "review.toggle",
            ]
        );
        assert_eq!(entries[0].id, "command:session.new");
        assert_eq!(entries[0].entry_type, EntryType::Command);
        assert_eq!(entries[0].title, "新建会话");

        let others: Vec<CommandOption> = (0..7)
            .map(|index| CommandOption::new(format!("other.{index}"), format!("{index}")))
            .collect();
        let fallback = preferred_command_palette_entries(&others, "命令");
        assert_eq!(fallback.len(), ENTRY_LIMIT);
        assert_eq!(fallback[0].title, "0");
        assert_eq!(fallback[4].title, "4");
    }

    #[test]
    fn matches_entries_by_text_and_skips_session_category() {
        let mut entry = create_command_palette_command_entry(
            &CommandOption::new("session.new", "新建会话")
                .with_description("打开新会话")
                .with_keywords("new chat"),
            "命令",
        );
        assert!(matches_command_palette_entry(&entry, ""));
        assert!(matches_command_palette_entry(&entry, "  "));
        assert!(matches_command_palette_entry(&entry, "新建"));
        assert!(matches_command_palette_entry(&entry, "CHAT"));
        assert!(matches_command_palette_entry(&entry, "命令"));
        assert!(matches_command_palette_entry(&entry, "session.new"));
        assert!(!matches_command_palette_entry(&entry, "不存在"));

        entry.entry_type = EntryType::Session;
        entry.category = "会话".into();
        entry.title = "调试登录".into();
        entry.session_id = Some("s-123".into());
        entry.description = None;
        entry.keywords = None;
        entry.option = None;
        assert!(matches_command_palette_entry(&entry, "调试"));
        assert!(matches_command_palette_entry(&entry, "s-123"));
        assert!(!matches_command_palette_entry(&entry, "会话"));

        let file = create_command_palette_file_entry("src/root.rs", "文件");
        assert_eq!(file.id, "file:src/root.rs");
        assert!(matches_command_palette_entry(&file, "root.rs"));
    }

    #[test]
    fn ranks_by_type_then_open_sessions_then_updated_descending() {
        let session = |id: &str, updated: Option<i64>, archived: Option<i64>| {
            CommandPaletteEntry {
                id: format!("session:local:{id}"),
                entry_type: EntryType::Session,
                title: id.into(),
                category: "会话".into(),
                session_id: Some(id.into()),
                updated,
                archived,
                ..Default::default()
            }
        };
        let entries = vec![
            CommandPaletteEntry {
                id: "setting".into(),
                entry_type: EntryType::Setting,
                title: "设置".into(),
                category: "设置".into(),
                setting: Some("setting-1".into()),
                ..Default::default()
            },
            session("a", Some(10), None),
            CommandPaletteEntry {
                id: "file".into(),
                entry_type: EntryType::File,
                title: "a.rs".into(),
                category: "文件".into(),
                path: Some("a.rs".into()),
                ..Default::default()
            },
            CommandPaletteEntry {
                id: "command".into(),
                entry_type: EntryType::Command,
                title: "命令".into(),
                category: "命令".into(),
                ..Default::default()
            },
            session("b", Some(20), None),
            session("c", Some(5), Some(1)),
        ];
        let ranked = rank_command_palette_entries(entries, |entry| {
            entry.id == "session:local:a" || entry.id == "session:local:c"
        });
        let ids: Vec<&str> = ranked.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "command",
                "session:local:a",
                "session:local:c",
                "session:local:b",
                "setting",
                "file",
            ]
        );
    }

    #[test]
    fn unique_entries_keep_first_occurrence() {
        let entries = vec![
            CommandPaletteEntry {
                id: "a".into(),
                title: "一".into(),
                ..Default::default()
            },
            CommandPaletteEntry {
                id: "b".into(),
                title: "二".into(),
                ..Default::default()
            },
            CommandPaletteEntry {
                id: "a".into(),
                title: "重复".into(),
                ..Default::default()
            },
        ];
        let unique = unique_command_palette_entries(&entries);
        assert_eq!(unique.len(), 2);
        assert_eq!(unique[0].title, "一");
    }

    #[test]
    fn default_host_commands_have_expected_palette_entries() {
        let commands = default_host_commands();
        let palette = command_palette_options(&commands);
        let ids: Vec<&str> = palette.iter().map(|option| option.id.as_str()).collect();
        assert!(ids.contains(&"sidebar.toggle"));
        assert!(ids.contains(&"settings.open"));
        assert!(!ids.contains(&COMMAND_PALETTE_ID));
        assert!(!ids.iter().any(|id| *id == "perfMonitor.toggle"));
        let map = command_keymap(&commands, |_| false);
        let sidebar_sig = parse_keybind("mod+shift+b")[0].signature();
        assert_eq!(
            map.get(&sidebar_sig).map(|list| list[0].id.as_str()),
            Some("sidebar.toggle")
        );
        let palette_sig = parse_keybind(DEFAULT_PALETTE_KEYBIND)[1].signature();
        assert_eq!(
            map.get(&palette_sig).map(|list| list[0].id.as_str()),
            Some(COMMAND_PALETTE_ID)
        );
    }
}
