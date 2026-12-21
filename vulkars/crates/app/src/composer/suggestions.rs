//! 建议补全下拉：触发解析、过滤、高亮选择与展示模型。
//!
//! 对应 Electron `packages/app/src/composer/suggestions/machine.ts`
//! 与 `editor/interaction.ts` 里的斜杠命令、文件提及和历史搜索。

use gpui::{Div, Stateful, div, prelude::*, px};

use ui::theme::Theme;

use super::attachments::ClickHandler;

/// 补全项的类别。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SuggestionKind {
    Command,
    File,
    Session,
    History,
}

/// 一条可选择的补全项。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Suggestion {
    pub id: String,
    pub kind: SuggestionKind,
    pub label: String,
    pub description: String,
}

impl Suggestion {
    pub fn command(label: &str, description: &str) -> Self {
        Self {
            id: format!("command:{label}"),
            kind: SuggestionKind::Command,
            label: label.to_string(),
            description: description.to_string(),
        }
    }

    pub fn file(name: &str, path: &str) -> Self {
        Self {
            id: format!("file:{path}"),
            kind: SuggestionKind::File,
            label: name.to_string(),
            description: path.to_string(),
        }
    }

    pub fn session(label: &str, description: &str) -> Self {
        Self {
            id: format!("session:{label}"),
            kind: SuggestionKind::Session,
            label: label.to_string(),
            description: description.to_string(),
        }
    }
}

/// 当前打开的补全类型。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PopoverKind {
    Command,
    Mention,
    History,
}

/// 草稿光标前文本解析出的补全触发。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Trigger {
    Command { query: String },
    Mention { query: String, start: usize },
}

/// 从光标前的文本判断是否正在输入触发符。
///
/// 顺序与 Electron 一致：先看 `@` 提及，再看行首 `/` 命令。
/// `mention_open` 为真时允许查询里带单个空格（多词会话标题）。
pub fn detect_trigger(
    before_cursor: &str,
    mention_open: bool,
) -> Option<Trigger> {
    if let Some(trigger) = detect_mention(before_cursor, mention_open) {
        return Some(trigger);
    }
    detect_command(before_cursor)
}

fn detect_command(before_cursor: &str) -> Option<Trigger> {
    let rest = before_cursor.strip_prefix('/')?;
    if rest.chars().any(char::is_whitespace) {
        return None;
    }
    Some(Trigger::Command {
        query: rest.to_string(),
    })
}

fn detect_mention(before_cursor: &str, open: bool) -> Option<Trigger> {
    let chars: Vec<char> = before_cursor.chars().collect();
    let at = chars.iter().rposition(|ch| *ch == '@')?;
    if at > 0 && !chars[at - 1].is_whitespace() {
        return None;
    }
    let raw: String = chars[at + 1..].iter().collect();
    if raw.contains("  ")
        || raw.chars().any(|ch| ch != ' ' && ch.is_whitespace())
    {
        return None;
    }
    if !open && raw.chars().any(char::is_whitespace) {
        return None;
    }
    Some(Trigger::Mention {
        query: raw.trim_start().to_string(),
        start: at,
    })
}

/// 由已提交草稿生成历史补全项；索引 0 为最新一条。
pub fn history_suggestions(entries: &[String]) -> Vec<Suggestion> {
    entries
        .iter()
        .enumerate()
        .map(|(index, text)| Suggestion {
            id: format!("history:{index}"),
            kind: SuggestionKind::History,
            label: text.clone(),
            description: String::new(),
        })
        .collect()
}

/// 默认斜杠命令集合；主 agent 可替换为服务端下发的命令列表。
pub fn default_commands() -> Vec<Suggestion> {
    vec![
        Suggestion::command("/clear", "清空当前对话"),
        Suggestion::command("/compact", "压缩当前对话历史"),
        Suggestion::command("/help", "查看可用命令与快捷键"),
        Suggestion::command("/init", "为当前项目生成说明文件"),
        Suggestion::command("/model", "切换当前模型"),
        Suggestion::command("/plan", "切换到计划模式"),
        Suggestion::command("/review", "审查当前工作区改动"),
        Suggestion::command("/undo", "撤销上一步操作"),
    ]
}

/// 补全下拉的展示与高亮状态；过滤后的第一项默认高亮。
#[derive(Clone, Debug, Default)]
pub struct SuggestionList {
    kind: Option<PopoverKind>,
    query: String,
    source: Vec<Suggestion>,
    items: Vec<Suggestion>,
    active: Option<usize>,
    chosen: bool,
}

impl SuggestionList {
    pub fn is_open(&self) -> bool {
        self.kind.is_some()
    }

    pub fn kind(&self) -> Option<PopoverKind> {
        self.kind
    }

    pub fn query(&self) -> &str {
        &self.query
    }

    pub fn items(&self) -> &[Suggestion] {
        &self.items
    }

    pub fn active_index(&self) -> Option<usize> {
        self.active
    }

    pub fn active(&self) -> Option<&Suggestion> {
        self.active.and_then(|index| self.items.get(index))
    }

    pub fn open_commands(&mut self, query: &str, candidates: &[Suggestion]) {
        self.open(PopoverKind::Command, query, candidates.to_vec());
    }

    pub fn open_mentions(&mut self, query: &str, candidates: &[Suggestion]) {
        self.open(PopoverKind::Mention, query, candidates.to_vec());
    }

    pub fn open_history(&mut self, query: &str, entries: &[String]) {
        self.open(PopoverKind::History, query, history_suggestions(entries));
    }

    /// 更新查询词并重新过滤，高亮回到第一项。
    pub fn set_query(&mut self, query: &str) {
        if self.kind.is_none() {
            return;
        }
        self.query = query.to_string();
        self.refilter();
    }

    pub fn close(&mut self) {
        self.kind = None;
        self.query.clear();
        self.source.clear();
        self.items.clear();
        self.active = None;
        self.chosen = false;
    }

    /// 移动高亮项；命令与提及循环，历史在两端截停。返回高亮是否变化。
    pub fn move_active(&mut self, delta: isize) -> bool {
        if self.items.is_empty() {
            return false;
        }
        let len = self.items.len();
        let next = match self.active {
            None if delta < 0 => len - 1,
            None => 0,
            Some(index) if self.kind == Some(PopoverKind::History) => {
                (index as isize + delta).clamp(0, len as isize - 1) as usize
            }
            Some(index) => {
                (index as isize + delta).rem_euclid(len as isize) as usize
            }
        };
        let changed = self.active != Some(next) || !self.chosen;
        self.active = Some(next);
        self.chosen = true;
        changed
    }

    /// 确认当前高亮项并关闭下拉。
    pub fn take_active(&mut self) -> Option<Suggestion> {
        let item = self.active().cloned()?;
        self.close();
        Some(item)
    }

    fn open(
        &mut self,
        kind: PopoverKind,
        query: &str,
        source: Vec<Suggestion>,
    ) {
        self.kind = Some(kind);
        self.query = query.to_string();
        self.source = source;
        self.refilter();
    }

    fn refilter(&mut self) {
        let Some(kind) = self.kind else {
            return;
        };
        self.items = filter(kind, &self.source, &self.query);
        self.active = (!self.items.is_empty()).then_some(0);
        self.chosen = false;
    }
}

fn filter(
    kind: PopoverKind,
    source: &[Suggestion],
    query: &str,
) -> Vec<Suggestion> {
    let needle = query.trim().to_lowercase();
    let spaced = query.chars().any(char::is_whitespace);
    match kind {
        PopoverKind::Command => source
            .iter()
            .filter(|item| item.label.to_lowercase().contains(&needle))
            .cloned()
            .collect(),
        PopoverKind::Mention => source
            .iter()
            .filter(|item| {
                // 只有会话标题含空格；查询带空格时不再回溯匹配文件。
                if spaced && item.kind != SuggestionKind::Session {
                    return false;
                }
                item.label.to_lowercase().contains(&needle)
            })
            .cloned()
            .collect(),
        PopoverKind::History => source
            .iter()
            .filter(|item| {
                item.label.to_lowercase().contains(&needle)
                    || item.description.to_lowercase().contains(&needle)
            })
            .cloned()
            .collect(),
    }
}

/// 渲染补全下拉；未打开或没有匹配项时返回 `None`。
pub fn render(
    theme: &Theme,
    list: &SuggestionList,
    on_pick: impl Fn(&str) -> ClickHandler,
) -> Option<Stateful<Div>> {
    if !list.is_open() || list.items().is_empty() {
        return None;
    }
    let kind = list.kind()?;
    let active = list.active_index();
    Some(
        div()
            .id("composer-suggestions")
            .w_full()
            .flex()
            .flex_col()
            .gap_1()
            .p_1()
            .rounded(px(12.))
            .bg(theme.colors.menu_bg)
            .border(px(1.))
            .border_color(theme.colors.border_base)
            .shadow(theme.menu_shadow())
            .child(header(theme, kind, list.items().len()))
            .children(list.items().iter().enumerate().map(|(index, item)| {
                row(theme, item, Some(index) == active, on_pick(&item.id))
            })),
    )
}

fn header(theme: &Theme, kind: PopoverKind, count: usize) -> Div {
    let title = match kind {
        PopoverKind::Command => "斜杠命令",
        PopoverKind::Mention => "提及上下文",
        PopoverKind::History => "历史记录",
    };
    div()
        .h(px(24.))
        .px(px(8.))
        .flex()
        .items_center()
        .justify_between()
        .text_size(px(11.))
        .line_height(px(16.))
        .text_color(theme.colors.text_muted)
        .child(title)
        .child(format!("{count} 项"))
}

fn row(
    theme: &Theme,
    item: &Suggestion,
    selected: bool,
    on_click: ClickHandler,
) -> Stateful<Div> {
    let row = div()
        .id(format!("composer-suggestion-{}", item.id))
        .min_h(px(30.))
        .px(px(8.))
        .py(px(4.))
        .flex()
        .items_center()
        .gap(px(8.))
        .rounded(px(8.))
        .text_size(px(13.))
        .line_height(px(20.))
        .text_color(theme.colors.text_base)
        .cursor_pointer()
        .when(selected, |el| el.bg(theme.colors.raised_bg))
        .when(!selected, |el| {
            el.hover(|style| style.bg(theme.colors.menu_item_hover))
        })
        .on_click(on_click);

    row.child(
        div()
            .flex_shrink_0()
            .w(px(18.))
            .flex()
            .justify_center()
            .text_size(px(12.))
            .text_color(kind_color(theme, item.kind))
            .child(kind_glyph(item.kind)),
    )
    .child(
        div()
            .flex_1()
            .min_w(px(0.))
            .flex()
            .flex_col()
            .child(div().truncate().child(item.label.clone()))
            .when(!item.description.is_empty(), |el| {
                el.child(
                    div()
                        .truncate()
                        .text_size(px(11.))
                        .line_height(px(16.))
                        .text_color(theme.colors.text_muted)
                        .child(item.description.clone()),
                )
            }),
    )
}

fn kind_glyph(kind: SuggestionKind) -> &'static str {
    match kind {
        SuggestionKind::Command => "/",
        SuggestionKind::File => "@",
        SuggestionKind::Session => "#",
        SuggestionKind::History => "↺",
    }
}

fn kind_color(theme: &Theme, kind: SuggestionKind) -> gpui::Rgba {
    match kind {
        SuggestionKind::Command => theme.colors.accent,
        SuggestionKind::File | SuggestionKind::Session => {
            theme.colors.text_secondary
        }
        SuggestionKind::History => theme.colors.text_muted,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_command_and_mention_triggers() {
        assert_eq!(
            detect_trigger("/cl", false),
            Some(Trigger::Command {
                query: "cl".into()
            })
        );
        assert_eq!(detect_trigger("/cl ear", false), None);
        assert_eq!(
            detect_trigger("看看 @src", false),
            Some(Trigger::Mention {
                query: "src".into(),
                start: 3
            })
        );
        assert_eq!(detect_trigger("mail@example", false), None);
        assert_eq!(
            detect_trigger("@计划 a", true),
            Some(Trigger::Mention {
                query: "计划 a".into(),
                start: 0
            })
        );
        assert_eq!(detect_trigger("@计划 a", false), None);
        assert_eq!(detect_trigger("@计划  a", true), None);
        assert_eq!(detect_trigger("普通文本", false), None);
    }

    #[test]
    fn filters_commands_mentions_and_history() {
        let commands = default_commands();
        let mut list = SuggestionList::default();
        list.open_commands("cl", &commands);
        assert_eq!(list.items().len(), 1);
        assert_eq!(list.items()[0].label, "/clear");
        list.set_query("撤销");
        assert!(list.items().is_empty());
        assert_eq!(list.active_index(), None);

        let context = vec![
            Suggestion::session("src 历史", ""),
            Suggestion::file("src/main.rs", "src/main.rs"),
        ];
        list.open_mentions("main", &context);
        assert_eq!(list.items().len(), 1);
        assert_eq!(list.items()[0].kind, SuggestionKind::File);
        list.open_mentions("src ", &context);
        assert_eq!(list.items().len(), 1);
        assert_eq!(list.items()[0].kind, SuggestionKind::Session);

        let entries = vec!["清空对话".to_string(), "压缩历史".to_string()];
        list.open_history("压缩", &entries);
        assert_eq!(list.items().len(), 1);
        assert_eq!(list.active().map(|item| item.label.as_str()), Some("压缩历史"));
        list.set_query("清空");
        assert_eq!(list.active().map(|item| item.label.as_str()), Some("清空对话"));
    }

    #[test]
    fn navigation_cycles_and_history_clamps() {
        let commands = default_commands();
        let mut list = SuggestionList::default();
        list.open_commands("", &commands);
        assert_eq!(list.active_index(), Some(0));
        assert!(list.move_active(-1));
        assert_eq!(list.active_index(), Some(commands.len() - 1));
        assert!(list.move_active(1));
        assert_eq!(list.active_index(), Some(0));

        let entries = vec!["第一条".to_string(), "第二条".to_string()];
        list.open_history("", &entries);
        assert!(list.move_active(-1));
        assert_eq!(list.active_index(), Some(0));
        assert!(list.move_active(1));
        assert_eq!(list.active_index(), Some(1));
        assert!(!list.move_active(1));
        assert_eq!(list.active_index(), Some(1));

        let picked = list.take_active().expect("应当有高亮项");
        assert_eq!(picked.kind, SuggestionKind::History);
        assert_eq!(picked.label, "第二条");
        assert!(!list.is_open());
    }
}
