//! 探索页屏幕：市场浏览、搜索与详情（对应 `packages/app/src/explore/market.tsx`、`plugins.tsx`、`skills.tsx`）。

use gpui::{
    ClickEvent, Context, Div, Entity, FocusHandle, FontWeight, IntoElement, KeyDownEvent, Render,
    SharedString, Stateful, Window, div, prelude::*, px,
};

use ui::theme::Theme;

use crate::navigation::{Navigation, Route};

use super::catalog::{
    CatalogPlugin, CatalogSkill, ExploreItem, ExploreSection, InstalledSkill, MarketEntry,
    MarketGroup, PluginInfo, PluginState, category_label, demo_catalog_plugins,
    demo_catalog_skills, demo_installed_plugins, demo_installed_skills, explore_groups, item_id,
};

pub struct Screen {
    navigation: Entity<Navigation>,
    section: ExploreSection,
    query: String,
    selected_id: Option<String>,
    search_focus: FocusHandle,
    installed_plugins: Vec<PluginInfo>,
    installed_skills: Vec<InstalledSkill>,
    catalog_plugins: Vec<CatalogPlugin>,
    catalog_skills: Vec<CatalogSkill>,
}

impl Screen {
    pub fn new(cx: &mut Context<Self>, navigation: Entity<Navigation>) -> Self {
        let (section, selected_id) = match navigation.read(cx).route() {
            Route::Explore { section, id } => (
                ExploreSection::from_route(section.as_deref()),
                id.clone(),
            ),
            _ => (ExploreSection::Plugins, None),
        };

        let screen = Self {
            navigation,
            section,
            query: String::new(),
            selected_id,
            search_focus: cx.focus_handle(),
            installed_plugins: demo_installed_plugins(),
            installed_skills: demo_installed_skills(),
            catalog_plugins: demo_catalog_plugins(),
            catalog_skills: demo_catalog_skills(),
        };

        cx.observe(&screen.navigation, |this, navigation, cx| {
            let route = navigation.read(cx).route().clone();
            this.sync_route(&route, cx);
        })
        .detach();

        screen
    }

    fn sync_route(&mut self, route: &Route, cx: &mut Context<Self>) {
        let Route::Explore { section, id } = route else {
            return;
        };

        let next_section = ExploreSection::from_route(section.as_deref());
        let changed = self.section != next_section || self.selected_id != *id;

        if changed {
            self.section = next_section;
            self.selected_id = id.clone();
            cx.notify();
        }
    }

    fn open_section(&mut self, section: ExploreSection, cx: &mut Context<Self>) {
        if self.section == section {
            return;
        }

        self.section = section;
        self.selected_id = None;
        self.query.clear();
        self.navigation.update(cx, |navigation, cx| {
            navigation.navigate(
                Route::Explore {
                    section: Some(section.id().to_string()),
                    id: None,
                },
                cx,
            );
        });
        cx.notify();
    }

    fn select_entry(&mut self, id: String, cx: &mut Context<Self>) {
        if self.selected_id.as_deref() == Some(id.as_str()) {
            return;
        }

        self.selected_id = Some(id.clone());
        let section = self.section;
        self.navigation.update(cx, |navigation, cx| {
            navigation.navigate(
                Route::Explore {
                    section: Some(section.id().to_string()),
                    id: Some(id),
                },
                cx,
            );
        });
        cx.notify();
    }

    fn groups(&self) -> Vec<MarketGroup> {
        explore_groups(
            self.section,
            &self.installed_plugins,
            &self.installed_skills,
            true,
            &self.catalog_plugins,
            &self.catalog_skills,
            &self.query,
        )
    }

    fn selected_entry(&self, groups: &[MarketGroup]) -> Option<MarketEntry> {
        let id = self.selected_id.as_deref()?;

        groups
            .iter()
            .flat_map(|group| group.sections.iter())
            .flat_map(|section| section.entries.iter())
            .find(|entry| entry.id == id)
            .cloned()
    }
}

impl Render for Screen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let groups = self.groups();
        let selected = self.selected_entry(&groups);

        let on_plugins = cx.listener(|this, _: &ClickEvent, _, cx| {
            this.open_section(ExploreSection::Plugins, cx);
        });
        let on_skills = cx.listener(|this, _: &ClickEvent, _, cx| {
            this.open_section(ExploreSection::Skills, cx);
        });

        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(self.header(&theme, cx, on_plugins, on_skills))
            .child(self.body(&theme, &groups, selected, cx))
    }
}

impl Screen {
    fn header(
        &self,
        theme: &Theme,
        cx: &mut Context<Self>,
        on_plugins: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static,
        on_skills: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static,
    ) -> Div {
        let section = self.section;

        div()
            .flex_shrink_0()
            .flex()
            .flex_col()
            .gap(px(12.))
            .px(px(24.))
            .pt(px(20.))
            .pb(px(12.))
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(4.))
                            .child(
                                div()
                                    .text_size(px(20.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child("探索"),
                            )
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .text_color(theme.colors.text_secondary)
                                    .child(section.description()),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .child(tab_button(
                                theme,
                                "explore-tab-plugins",
                                ExploreSection::Plugins.label(),
                                section == ExploreSection::Plugins,
                                on_plugins,
                            ))
                            .child(tab_button(
                                theme,
                                "explore-tab-skills",
                                ExploreSection::Skills.label(),
                                section == ExploreSection::Skills,
                                on_skills,
                            )),
                    ),
            )
            .child(search_box(theme, &self.query, &self.search_focus, cx))
    }

    fn body(
        &self,
        theme: &Theme,
        groups: &[MarketGroup],
        selected: Option<MarketEntry>,
        cx: &mut Context<Self>,
    ) -> Div {
        let list = if groups.is_empty() {
            div()
                .flex_1()
                .flex()
                .items_center()
                .justify_center()
                .p(px(24.))
                .text_size(px(13.))
                .text_color(theme.colors.text_muted)
                .child(if self.query.trim().is_empty() {
                    "暂无内容"
                } else {
                    "没有匹配的结果"
                })
                .into_any_element()
        } else {
            div()
                .id("explore-list")
                .flex_1()
                .min_w(px(0.))
                .min_h(px(0.))
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .gap(px(16.))
                .px(px(24.))
                .pb(px(24.))
                .children(groups.iter().map(|group| self.group_view(theme, group, cx)))
                .into_any_element()
        };

        div()
            .flex_1()
            .min_h(px(0.))
            .flex()
            .flex_row()
            .child(list)
            .child(self.detail_panel(theme, selected))
    }

    fn group_view(&self, theme: &Theme, group: &MarketGroup, cx: &mut Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .gap(px(12.))
            .child(
                div()
                    .text_size(px(13.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(theme.colors.text_secondary)
                    .child(group.title.clone()),
            )
            .children(group.sections.iter().map(|section| {
                div()
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .child(
                        div()
                            .text_size(px(12.))
                            .text_color(theme.colors.text_muted)
                            .child(section.title.clone()),
                    )
                    .child(
                        div()
                            .flex()
                            .flex_wrap()
                            .gap(px(10.))
                            .children(
                                section
                                    .entries
                                    .iter()
                                    .map(|entry| self.entry_card(theme, entry, cx)),
                            ),
                    )
            }))
    }

    fn entry_card(&self, theme: &Theme, entry: &MarketEntry, cx: &mut Context<Self>) -> Stateful<Div> {
        let selected = self.selected_id.as_deref() == Some(entry.id.as_str());
        let id = entry.id.clone();
        let on_click = cx.listener(move |this, _: &ClickEvent, _, cx| {
            this.select_entry(id.clone(), cx);
        });

        div()
            .id(SharedString::from(format!("explore-card-{}", entry.key)))
            .w(px(260.))
            .flex()
            .flex_col()
            .gap(px(8.))
            .p(px(12.))
            .rounded(theme.layout.menu_item_radius)
            .border(px(1.))
            .border_color(if selected {
                theme.colors.accent
            } else {
                theme.colors.hairline
            })
            .bg(if selected {
                theme.colors.raised_bg
            } else {
                theme.colors.sidebar_bg
            })
            .cursor_pointer()
            .hover(|style| style.bg(theme.colors.hover_bg))
            .on_click(on_click)
            .child(
                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(10.))
                    .child(
                        div()
                            .size(px(32.))
                            .flex_shrink_0()
                            .rounded(theme.layout.menu_item_radius)
                            .flex()
                            .items_center()
                            .justify_center()
                            .bg(tone_color(theme, entry.tone))
                            .text_color(theme.colors.main_bg)
                            .text_size(px(14.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(first_char(&entry.name)),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w(px(0.))
                            .flex()
                            .flex_col()
                            .gap(px(2.))
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .text_ellipsis()
                                    .child(entry.name.clone()),
                            )
                            .child(
                                div()
                                    .text_size(px(11.))
                                    .text_color(theme.colors.text_muted)
                                    .child(entry.source_label.clone()),
                            ),
                    )
                    .when_some(entry.badge.clone(), |el, badge| {
                        el.child(
                            div()
                                .flex_shrink_0()
                                .px(px(6.))
                                .py(px(2.))
                                .rounded(px(4.))
                                .bg(theme.colors.active_bg)
                                .text_size(px(11.))
                                .text_color(theme.colors.text_secondary)
                                .child(badge),
                        )
                    }),
            )
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(theme.colors.text_secondary)
                    .overflow_hidden()
                    .child(entry.description.clone()),
            )
    }

    fn detail_panel(&self, theme: &Theme, selected: Option<MarketEntry>) -> gpui::AnyElement {
        let Some(entry) = selected else {
            return div()
                .w(theme.layout.side_panel_width)
                .flex_shrink_0()
                .h_full()
                .border_l(px(1.))
                .border_color(theme.colors.hairline)
                .bg(theme.colors.sidebar_bg)
                .flex()
                .items_center()
                .justify_center()
                .p(px(20.))
                .text_size(px(13.))
                .text_color(theme.colors.text_muted)
                .child("选择一项查看详情")
                .into_any_element();
        };

        let item = entry.item.clone();
        let mut children: Vec<gpui::AnyElement> = Vec::new();
        children.push(
            div()
                .flex()
                .flex_row()
                .items_center()
                .gap(px(10.))
                .child(
                    div()
                        .size(px(36.))
                        .flex_shrink_0()
                        .rounded(theme.layout.menu_item_radius)
                        .flex()
                        .items_center()
                        .justify_center()
                        .bg(tone_color(theme, entry.tone))
                        .text_color(theme.colors.main_bg)
                        .text_size(px(15.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(first_char(&entry.name)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w(px(0.))
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(
                            div()
                                .text_size(px(15.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(entry.name.clone()),
                        )
                        .child(
                            div()
                                .text_size(px(11.))
                                .text_color(theme.colors.text_muted)
                                .child(format!("来源：{}", entry.source_label)),
                        ),
                )
                .into_any_element(),
        );

        children.push(
            div()
                .text_size(px(13.))
                .text_color(theme.colors.text_row)
                .child(if entry.description.is_empty() {
                    "暂无描述".to_string()
                } else {
                    entry.description.clone()
                })
                .into_any_element(),
        );

        match item {
            ExploreItem::Plugin(plugin) => {
                if let PluginState::Failed { error, .. } = &plugin.state {
                    let message = if error.is_empty() {
                        "插件未能正常加载。".to_string()
                    } else {
                        error.clone()
                    };
                    children.push(detail_note(theme, "加载失败", message).into_any_element());
                }

                if let Some(display) = &plugin.display {
                    if let Some(author) = display
                        .author
                        .as_deref()
                        .filter(|author| !author.is_empty())
                    {
                        children.push(
                            detail_kv(theme, "作者", author.to_string()).into_any_element(),
                        );
                    }

                    if let Some(repository) = display
                        .repository
                        .as_deref()
                        .filter(|repository| !repository.is_empty())
                    {
                        children.push(
                            detail_kv(theme, "仓库", repository.to_string()).into_any_element(),
                        );
                    }

                    if let Some(tools) = display.tools.as_ref().filter(|tools| !tools.is_empty()) {
                        children.push(
                            detail_list(theme, "工具", tools).into_any_element(),
                        );
                    }

                    if let Some(skills) = display.skills.as_ref().filter(|skills| !skills.is_empty()) {
                        let names = skills
                            .iter()
                            .map(|skill| skill.name.clone())
                            .collect::<Vec<_>>();
                        children.push(
                            detail_list(theme, "附带技能", &names).into_any_element(),
                        );
                    }
                }
            }
            ExploreItem::Skill(skill) => {
                children.push(detail_kv(theme, "路径", skill.path.clone()).into_any_element());
                children.push(
                    detail_kv(
                        theme,
                        "自动调用",
                        if skill.autoinvoke { "开启" } else { "关闭" }.to_string(),
                    )
                    .into_any_element(),
                );
                children.push(
                    detail_note(theme, "SKILL.md", skill.content.clone()).into_any_element(),
                );
            }
            ExploreItem::CatalogPlugin(entry) => {
                children.push(
                    detail_kv(theme, "作者", entry.author.clone()).into_any_element(),
                );
                children.push(
                    detail_kv(theme, "包名", entry.package.clone()).into_any_element(),
                );
                if let Some(details) = entry.details.clone() {
                    children.push(
                        detail_note(theme, "详情", details).into_any_element(),
                    );
                }
                if !entry.tools.is_empty() {
                    children.push(detail_list(theme, "工具", &entry.tools).into_any_element());
                }
                if !entry.mcp_servers.is_empty() {
                    children.push(
                        detail_list(theme, "MCP 服务器", &entry.mcp_servers).into_any_element(),
                    );
                }
                if !entry.skills.is_empty() {
                    let skills = entry
                        .skills
                        .iter()
                        .map(|skill| skill.name.clone())
                        .collect::<Vec<_>>();
                    children.push(detail_list(theme, "附带技能", &skills).into_any_element());
                }
                if let Some(version) = entry.version.clone() {
                    children.push(
                        detail_kv(theme, "版本", version).into_any_element(),
                    );
                }
            }
            ExploreItem::CatalogSkill(entry) => {
                children.push(
                    detail_kv(
                        theme,
                        "分类",
                        entry
                            .category
                            .map_or_else(|| "其他".to_string(), |category| category_label(category).to_string()),
                    )
                    .into_any_element(),
                );
                let instructions = if entry.instructions.trim().is_empty() {
                    "# ".to_string() + &entry.title + "\n\n" + &entry.description
                } else {
                    entry.instructions.clone()
                };
                children.push(
                    detail_note(theme, "指令预览", instructions).into_any_element(),
                );
            }
        }

        children.push(
            div()
                .mt(px(4.))
                .h(px(30.))
                .px(px(12.))
                .flex()
                .items_center()
                .justify_center()
                .rounded(theme.layout.menu_item_radius)
                .bg(if entry.install_label.is_some() {
                    theme.colors.accent
                } else {
                    theme.colors.active_bg
                })
                .text_color(if entry.install_label.is_some() {
                    theme.colors.main_bg
                } else {
                    theme.colors.text_secondary
                })
                .text_size(px(12.))
                .font_weight(FontWeight::MEDIUM)
                .child(if entry.failed {
                    "查看原因"
                } else if entry.badge.as_deref() == Some("有更新") {
                    "更新"
                } else if entry.install_label.is_some() {
                    "安装"
                } else {
                    "已安装"
                })
                .into_any_element(),
        );

        div()
            .id("explore-detail")
            .w(theme.layout.side_panel_width)
            .flex_shrink_0()
            .h_full()
            .min_h(px(0.))
            .border_l(px(1.))
            .border_color(theme.colors.hairline)
            .bg(theme.colors.sidebar_bg)
            .flex()
            .flex_col()
            .gap(px(12.))
            .overflow_y_scroll()
            .p(px(20.))
            .children(children)
            .into_any_element()
    }
}

fn tab_button(
    theme: &Theme,
    id: &'static str,
    label: &'static str,
    active: bool,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> Stateful<Div> {
    div()
        .id(id)
        .h(px(28.))
        .px(px(12.))
        .flex()
        .items_center()
        .rounded(theme.layout.menu_item_radius)
        .text_size(px(13.))
        .text_color(if active {
            theme.colors.text_base
        } else {
            theme.colors.text_secondary
        })
        .when(active, |el| el.bg(theme.colors.raised_bg))
        .when(!active, |el| {
            el.cursor_pointer()
                .hover(|style| style.bg(theme.colors.hover_bg))
                .on_click(on_click)
        })
        .child(label)
}

fn search_box(
    theme: &Theme,
    query: &str,
    focus: &FocusHandle,
    cx: &mut Context<Screen>,
) -> Stateful<Div> {
    let on_key = cx.listener(|this, event: &KeyDownEvent, _, cx| {
        let key = event.keystroke.key.to_lowercase();

        if key == "backspace" {
            if this.query.pop().is_some() {
                cx.notify();
            }
            return;
        }

        if key == "escape" {
            if !this.query.is_empty() {
                this.query.clear();
                cx.notify();
            }
            return;
        }

        if let Some(ch) = event.keystroke.key_char.as_deref() {
            if !ch.is_empty() && !ch.chars().any(|c| c.is_control()) {
                this.query.push_str(ch);
                cx.notify();
            }
        }
    });
    let on_click = cx.listener(|this, _: &ClickEvent, window, cx| {
        window.focus(&this.search_focus, cx);
    });
    let placeholder = if query.is_empty() {
        "搜索".to_string() + "…"
    } else {
        query.to_string()
    };

    div()
        .id("explore-search")
        .h(px(32.))
        .w_full()
        .flex()
        .items_center()
        .gap(px(8.))
        .px(px(10.))
        .rounded(theme.layout.menu_item_radius)
        .border(px(1.))
        .border_color(theme.colors.hairline)
        .bg(theme.colors.raised_bg)
        .text_size(px(13.))
        .text_color(if query.is_empty() {
            theme.colors.text_muted
        } else {
            theme.colors.text_base
        })
        .track_focus(focus)
        .on_key_down(on_key)
        .on_click(on_click)
        .child("搜索")
        .child(placeholder)
}

fn tone_color(theme: &Theme, tone: usize) -> gpui::Rgba {
    match tone % 8 {
        0 => theme.colors.accent,
        1 => theme.colors.success,
        2 => theme.colors.avatar_bg,
        3 => theme.colors.text_secondary,
        4 => theme.colors.text_weak,
        5 => theme.colors.accent,
        6 => theme.colors.success,
        _ => theme.colors.avatar_bg,
    }
}

fn first_char(value: &str) -> String {
    value
        .chars()
        .next()
        .map(|ch| ch.to_string())
        .unwrap_or_else(|| "?".to_string())
}

fn detail_kv(theme: &Theme, label: &str, value: String) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(
            div()
                .text_size(px(11.))
                .text_color(theme.colors.text_muted)
                .child(label.to_string()),
        )
        .child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_row)
                .child(value),
        )
}

fn detail_list(theme: &Theme, label: &str, values: &[String]) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(
            div()
                .text_size(px(11.))
                .text_color(theme.colors.text_muted)
                .child(label.to_string()),
        )
        .children(values.iter().map(|value| {
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_row)
                .child(value.clone())
        }))
}

fn detail_note(theme: &Theme, label: &str, value: String) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(6.))
        .p(px(10.))
        .rounded(theme.layout.menu_item_radius)
        .border(px(1.))
        .border_color(theme.colors.hairline)
        .bg(theme.colors.raised_bg)
        .child(
            div()
                .text_size(px(11.))
                .text_color(theme.colors.text_muted)
                .child(label.to_string()),
        )
        .child(
            div()
                .text_size(px(12.))
                .text_color(theme.colors.text_row)
                .child(value),
        )
}

#[allow(dead_code)]
fn entry_key(item: &ExploreItem) -> String {
    item_id(item)
}
