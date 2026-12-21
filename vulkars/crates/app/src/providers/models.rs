//! 模型可见性、最近使用、收藏、变体、搜索与代理规则（对应 `packages/app/src/providers/models/*`）。

use std::collections::{HashMap, HashSet};

use gpui::{
    ClickEvent, Context, FocusHandle, KeyDownEvent, Render, SharedString, Window, div, prelude::*,
    px,
};

use ui::theme::Theme;

use super::catalog::{
    ModelInfo, ModelKey, demo_models, is_free_model, latest_models, unique_models,
};

pub const RECENT_LIMIT: usize = 5;

/// luxon 的六个月窗口（平均月长度 30.436875 天），保持与旧前端一致的毫秒数。
pub const SIX_MONTHS_MS: i64 = 15_778_476_000;

pub fn model_key(key: &ModelKey) -> String {
    key.key()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Visibility {
    Show,
    Hide,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelVisibilityEntry {
    pub provider_id: String,
    pub model_id: String,
    pub visibility: Visibility,
}

/// `YYYY-MM-DD` 与 ISO 时间转 epoch 毫秒；无法解析返回 None（对应 `Date.parse` 的 NaN）。
pub fn parse_release_date_ms(value: &str) -> Option<i64> {
    let date = value.trim();
    let bytes = date.as_bytes();

    if bytes.len() < 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }

    let year = date.get(0..4)?.parse::<i64>().ok()?;
    let month = date.get(5..7)?.parse::<i64>().ok()?;
    let day = date.get(8..10)?.parse::<i64>().ok()?;

    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let mut millis = days_from_civil(year, month, day) * 86_400_000;

    if bytes.len() > 10 {
        let time = date.get(11..)?.trim_end_matches('Z');
        let parts = time.split(':').collect::<Vec<_>>();

        if parts.len() < 2 {
            return None;
        }

        let hour = parts[0].parse::<i64>().ok()?;
        let minute = parts[1].parse::<i64>().ok()?;
        let second_part = parts.get(2).copied().unwrap_or("0");
        let second = second_part
            .split('+')
            .next()
            .and_then(|part| part.split('-').next())
            .unwrap_or(second_part)
            .parse::<f64>()
            .ok()?;

        if !(0..=23).contains(&hour) || !(0..=59).contains(&minute) || !(0.0..=60.0).contains(&second) {
            return None;
        }

        millis += hour * 3_600_000 + minute * 60_000 + (second * 1000.0) as i64;
    }

    Some(millis)
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let month_prime = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * month_prime + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub fn is_recent_release(release_ms: i64, now_ms: i64) -> bool {
    (now_ms - release_ms).abs() < SIX_MONTHS_MS
}

/// 最近窗口内各家族的最新模型 key 集合。
pub fn recent_latest_keys(models: &[ModelInfo], now_ms: i64) -> Vec<ModelKey> {
    let recent = models
        .iter()
        .filter(|model| {
            parse_release_date_ms(&model.release_date)
                .map(|released| is_recent_release(released, now_ms))
                .unwrap_or(false)
        })
        .cloned()
        .collect::<Vec<_>>();

    latest_models(&recent)
}

pub fn free_model_keys(models: &[ModelInfo]) -> Vec<ModelKey> {
    models
        .iter()
        .filter(|model| is_free_model(model, &model.provider_id))
        .map(|model| ModelKey::new(model.provider_id.clone(), model.id.clone()))
        .collect()
}

#[derive(Clone, Debug, Default)]
pub struct ModelsState {
    pub user: Vec<ModelVisibilityEntry>,
    pub recent: Vec<ModelKey>,
    pub favorite: Vec<ModelKey>,
    pub variant: HashMap<String, String>,
}

impl ModelsState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn visibility(&self, model: &ModelKey) -> Option<Visibility> {
        self.user
            .iter()
            .rev()
            .find(|entry| entry.provider_id == model.provider_id && entry.model_id == model.model_id)
            .map(|entry| entry.visibility)
    }

    pub fn set_visibility(&mut self, model: &ModelKey, visible: bool) {
        let state = if visible { Visibility::Show } else { Visibility::Hide };

        if let Some(entry) = self
            .user
            .iter_mut()
            .find(|entry| entry.provider_id == model.provider_id && entry.model_id == model.model_id)
        {
            entry.visibility = state;
            return;
        }

        self.user.push(ModelVisibilityEntry {
            provider_id: model.provider_id.clone(),
            model_id: model.model_id.clone(),
            visibility: state,
        });
    }

    /// 将模型放入最近列表顶部，去重并截断到 `RECENT_LIMIT`。
    pub fn push_recent(&mut self, model: ModelKey) {
        let mut next = unique_models(&[model].into_iter().chain(self.recent.iter().cloned()).collect::<Vec<_>>());
        next.truncate(RECENT_LIMIT);
        self.recent = next;
    }

    /// 最新收藏排在最前；已在收藏中则移除。
    pub fn toggle_favorite(&mut self, model: &ModelKey) {
        let before = self.favorite.len();
        self.favorite
            .retain(|item| item.provider_id != model.provider_id || item.model_id != model.model_id);

        if self.favorite.len() == before {
            self.favorite.insert(0, model.clone());
        }
    }

    pub fn is_favorite(&self, model: &ModelKey) -> bool {
        self.favorite
            .iter()
            .any(|item| item.provider_id == model.provider_id && item.model_id == model.model_id)
    }

    pub fn get_variant(&self, model: &ModelKey) -> Option<&str> {
        self.variant.get(&model.variant_key()).map(String::as_str)
    }

    pub fn set_variant(&mut self, model: &ModelKey, value: Option<&str>) {
        self.variant
            .insert(model.variant_key(), value.unwrap_or("default").to_string());
    }

    pub fn visible(
        &self,
        model: &ModelKey,
        latest: &HashSet<String>,
        free: &HashSet<String>,
        release_parsed: bool,
    ) -> bool {
        match self.visibility(model) {
            Some(Visibility::Hide) => false,
            Some(Visibility::Show) => true,
            None => {
                let key = model.key();
                latest.contains(&key) || free.contains(&key) || !release_parsed
            }
        }
    }
}

/// 模型选择列表：搜索、可见性、收藏与变体交互。
pub struct ModelList {
    models: Vec<ModelInfo>,
    state: ModelsState,
    query: String,
    selected: Option<ModelKey>,
    search_focus: FocusHandle,
    now_ms: i64,
}

impl ModelList {
    pub fn new(cx: &mut Context<Self>, models: Vec<ModelInfo>) -> Self {
        Self {
            models,
            state: ModelsState::new(),
            query: String::new(),
            selected: None,
            search_focus: cx.focus_handle(),
            now_ms: 0,
        }
    }

    pub fn demo(cx: &mut Context<Self>) -> Self {
        Self::new(cx, demo_models())
    }

    pub fn selected(&self) -> Option<&ModelKey> {
        self.selected.as_ref()
    }

    pub fn visible_entries(&self) -> Vec<ModelInfo> {
        let latest = recent_latest_keys(&self.models, self.now_ms)
            .into_iter()
            .map(|key| key.key())
            .collect::<HashSet<_>>();
        let free = free_model_keys(&self.models)
            .into_iter()
            .map(|key| key.key())
            .collect::<HashSet<_>>();

        self.models
            .iter()
            .filter(|model| {
                let key = ModelKey::new(model.provider_id.clone(), model.id.clone());
                let parsed = parse_release_date_ms(&model.release_date).is_some();
                self.state.visible(&key, &latest, &free, parsed)
            })
            .filter(|model| {
                let fields = [
                    model.name.as_str(),
                    model.id.as_str(),
                    model.provider_id.as_str(),
                ];
                matches_model_search(&self.query, &fields)
            })
            .cloned()
            .collect()
    }

    fn toggle_favorite(&mut self, key: ModelKey, cx: &mut Context<Self>) {
        self.state.toggle_favorite(&key);
        cx.notify();
    }

    fn select(&mut self, key: ModelKey, cx: &mut Context<Self>) {
        self.state.push_recent(key.clone());
        self.selected = Some(key);
        cx.notify();
    }

    fn cycle_variant(&mut self, model: &ModelInfo, cx: &mut Context<Self>) {
        let key = ModelKey::new(model.provider_id.clone(), model.id.clone());
        let configured = self.state.get_variant(&key);
        let input = VariantInput {
            variants: model.variants.clone(),
            selected: None,
            configured: configured.map(str::to_string),
            preferred: None,
        };
        let next = cycle_model_variant(&input);
        self.state.set_variant(&key, next.as_deref());
        cx.notify();
    }
}

impl Render for ModelList {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::from_appearance(window.appearance());
        let entries = self.visible_entries();
        let query = self.query.clone();
        let placeholder = if query.is_empty() {
            "搜索模型".to_string()
        } else {
            query.clone()
        };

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
        let on_focus = cx.listener(|this, _: &ClickEvent, window, cx| {
            window.focus(&this.search_focus, cx);
        });

        let rows = entries
            .iter()
            .map(|model| {
                let key = ModelKey::new(model.provider_id.clone(), model.id.clone());
                let selected = self.selected.as_ref() == Some(&key);
                let favorite = self.state.is_favorite(&key);
                let row_key = key.clone();
                let on_select = cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.select(row_key.clone(), cx);
                });
                let fav_key = key.clone();
                let on_favorite = cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.toggle_favorite(fav_key.clone(), cx);
                });
                let variant_model = model.clone();
                let has_variants = !model.variants.is_empty();
                let variant = self
                    .state
                    .get_variant(&key)
                    .map(str::to_string)
                    .or_else(|| {
                        let input = VariantInput {
                            variants: model.variants.clone(),
                            selected: None,
                            configured: None,
                            preferred: None,
                        };
                        resolve_model_variant(&input)
                    });
                let on_variant = cx.listener(move |this, _: &ClickEvent, _, cx| {
                    this.cycle_variant(&variant_model, cx);
                });
                let display_name = display_model_name(&model.name);

                div()
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .h(px(34.))
                    .px(px(8.))
                    .rounded(theme.layout.menu_item_radius)
                    .when(selected, |el| el.bg(theme.colors.raised_bg))
                    .hover(|style| style.bg(theme.colors.hover_bg))
                    .child(
                        div()
                            .id(SharedString::from(format!("model-select-{}", key.key())))
                            .flex_1()
                            .min_w(px(0.))
                            .flex()
                            .flex_col()
                            .cursor_pointer()
                            .on_click(on_select)
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .text_color(theme.colors.text_base)
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .text_ellipsis()
                                    .child(display_name),
                            )
                            .child(
                                div()
                                    .text_size(px(11.))
                                    .text_color(theme.colors.text_muted)
                                    .child(model.provider_id.clone()),
                            ),
                    )
                    .when_some(variant, |el, variant| {
                        let label = if has_variants { variant.clone() } else { variant };
                        el.child(
                            div()
                                .id(SharedString::from(format!("model-variant-{}", key.key())))
                                .h(px(22.))
                                .px(px(6.))
                                .flex()
                                .items_center()
                                .rounded(px(4.))
                                .bg(theme.colors.active_bg)
                                .text_size(px(11.))
                                .text_color(theme.colors.text_secondary)
                                .when(has_variants, |el| {
                                    el.cursor_pointer().on_click(on_variant)
                                })
                                .child(label),
                        )
                    })
                    .child(
                        div()
                            .id(SharedString::from(format!("model-favorite-{}", key.key())))
                            .h(px(22.))
                            .px(px(6.))
                            .flex()
                            .items_center()
                            .rounded(px(4.))
                            .text_size(px(11.))
                            .text_color(if favorite {
                                theme.colors.accent
                            } else {
                                theme.colors.text_muted
                            })
                            .cursor_pointer()
                            .on_click(on_favorite)
                            .child(if favorite { "已收藏" } else { "收藏" }),
                    )
            })
            .collect::<Vec<_>>();

        div()
            .flex()
            .flex_col()
            .gap(px(8.))
            .p(px(12.))
            .bg(theme.colors.main_bg)
            .text_color(theme.colors.text_base)
            .child(
                div()
                    .id("model-search")
                    .h(px(30.))
                    .px(px(8.))
                    .flex()
                    .items_center()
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
                    .track_focus(&self.search_focus)
                    .on_key_down(on_key)
                    .on_click(on_focus)
                    .child(placeholder),
            )
            .child(
                div()
                    .id("model-list")
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .overflow_y_scroll()
                    .when(rows.is_empty(), |el| {
                        el.child(
                            div()
                                .p(px(16.))
                                .text_size(px(12.))
                                .text_color(theme.colors.text_muted)
                                .child("没有匹配的模型"),
                        )
                    })
                    .children(rows),
            )
    }
}

pub fn display_model_name(name: &str) -> String {
    name.replace("(latest)", "").trim().to_string()
}

pub fn is_latest_name(name: &str) -> bool {
    name.contains("(latest)")
}

// ---------------------------------------------------------------------------
// 变体
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentModel {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentInfo {
    pub model: Option<AgentModel>,
    pub variant: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VariantModel {
    pub provider_id: String,
    pub model_id: String,
    pub variants: Option<Vec<String>>,
}

/// 代理配置的变体只对同一模型生效，并要求模型本身声明了变体。
pub fn get_configured_agent_variant(
    agent: Option<&AgentInfo>,
    model: Option<&VariantModel>,
) -> Option<String> {
    let agent = agent?;
    let variant = agent.variant.as_ref()?;
    let agent_model = agent.model.as_ref()?;
    let model = model?;

    if model.variants.is_none() {
        return None;
    }

    if agent_model.provider_id != model.provider_id || agent_model.model_id != model.model_id {
        return None;
    }

    Some(variant.clone())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SelectedVariant {
    /// TS 中的 `null`：显式选择默认，覆盖保存值或配置。
    Default,
    Value(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VariantInput {
    pub variants: Vec<String>,
    /// `None` 表示 TS 的 `undefined`（未选择）；`Some(Default)` 表示 `null`。
    pub selected: Option<SelectedVariant>,
    pub configured: Option<String>,
    pub preferred: Option<String>,
}

pub fn resolve_model_variant(input: &VariantInput) -> Option<String> {
    if input.selected == Some(SelectedVariant::Default) {
        return None;
    }

    let value = match &input.selected {
        Some(SelectedVariant::Value(value)) => Some(value.as_str()),
        Some(SelectedVariant::Default) => unreachable!(),
        None => input
            .preferred
            .as_deref()
            .or(input.configured.as_deref()),
    }?;

    if value.is_empty() || value == "default" {
        return None;
    }

    input
        .variants
        .iter()
        .any(|variant| variant == value)
        .then(|| value.to_string())
}

pub fn cycle_model_variant(input: &VariantInput) -> Option<String> {
    match resolve_model_variant(input) {
        Some(current) => input
            .variants
            .iter()
            .position(|variant| *variant == current)
            .and_then(|index| input.variants.get(index + 1))
            .cloned(),
        None => input.variants.first().cloned(),
    }
}

// ---------------------------------------------------------------------------
// 搜索
// ---------------------------------------------------------------------------

pub fn normalize_model_search(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .map(|ch| if ch.is_alphanumeric() { ch } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn compact_model_search(value: &str) -> String {
    normalize_model_search(value).replace(' ', "")
}

pub fn matches_model_search(query: &str, values: &[&str]) -> bool {
    let search = normalize_model_search(query);

    if search.is_empty() {
        return true;
    }

    let compact = compact_model_search(query);

    values.iter().any(|value| {
        normalize_model_search(value).contains(&search)
            || compact_model_search(value).contains(&compact)
    })
}

// ---------------------------------------------------------------------------
// 代理
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentEntry {
    pub name: String,
    pub native: Option<bool>,
}

pub fn has_custom_agent(items: &[AgentEntry]) -> bool {
    items.iter().any(|item| item.native == Some(false))
}

/// 优先命中请求的代理，其次 `build`，最后第一项。
pub fn resolve_agent<'a>(items: &'a [AgentEntry], name: Option<&str>) -> Option<&'a AgentEntry> {
    items
        .iter()
        .find(|item| Some(item.name.as_str()) == name)
        .or_else(|| items.iter().find(|item| item.name == "build"))
        .or_else(|| items.first())
}

// ---------------------------------------------------------------------------
// 配置中的模型
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfiguredModel {
    pub provider_id: String,
    pub model_id: String,
    pub variant: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConfiguredModelValue {
    Text(String),
    Object {
        provider_id: String,
        model: String,
        variant: Option<String>,
    },
}

/// 配置里的 `"provider/model"` 或对象值，解析为模型选择。
pub fn parse_configured_model(value: Option<ConfiguredModelValue>) -> Option<ConfiguredModel> {
    match value? {
        ConfiguredModelValue::Text(text) => {
            let mut parts = text.split('/');
            let provider_id = parts.next()?.to_string();
            let rest = parts.collect::<Vec<_>>().join("/");

            if provider_id.is_empty() || rest.is_empty() {
                return None;
            }

            Some(ConfiguredModel {
                provider_id,
                model_id: rest,
                variant: None,
            })
        }
        ConfiguredModelValue::Object {
            provider_id,
            model,
            variant,
        } => Some(ConfiguredModel {
            provider_id,
            model_id: model,
            variant,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::catalog::{ModelCost, demo_models};

    const VARIANTS: [&str; 3] = ["low", "high", "xhigh"];

    fn variant_input(
        selected: Option<SelectedVariant>,
        configured: Option<&str>,
        preferred: Option<&str>,
    ) -> VariantInput {
        VariantInput {
            variants: VARIANTS.iter().map(|value| value.to_string()).collect(),
            selected,
            configured: configured.map(str::to_string),
            preferred: preferred.map(str::to_string),
        }
    }

    #[test]
    fn configured_agent_variant_applies_only_to_matching_model() {
        let agent = AgentInfo {
            model: Some(AgentModel {
                provider_id: "openai".to_string(),
                model_id: "gpt-5.2".to_string(),
            }),
            variant: Some("xhigh".to_string()),
        };
        let matching = VariantModel {
            provider_id: "openai".to_string(),
            model_id: "gpt-5.2".to_string(),
            variants: Some(VARIANTS.iter().map(|v| v.to_string()).collect()),
        };
        let other = VariantModel {
            provider_id: "anthropic".to_string(),
            model_id: "claude-sonnet-4".to_string(),
            variants: Some(VARIANTS.iter().map(|v| v.to_string()).collect()),
        };

        assert_eq!(
            get_configured_agent_variant(Some(&agent), Some(&matching)),
            Some("xhigh".to_string())
        );
        assert_eq!(get_configured_agent_variant(Some(&agent), Some(&other)), None);
        assert_eq!(
            get_configured_agent_variant(
                Some(&agent),
                Some(&VariantModel {
                    variants: None,
                    ..matching
                })
            ),
            None
        );
        assert_eq!(get_configured_agent_variant(None, Some(&other)), None);
    }

    #[test]
    fn resolve_prefers_selected_over_configuration() {
        assert_eq!(
            resolve_model_variant(&variant_input(
                Some(SelectedVariant::Value("high".to_string())),
                Some("xhigh"),
                None,
            )),
            Some("high".to_string())
        );
        assert_eq!(
            resolve_model_variant(&variant_input(Some(SelectedVariant::Default), Some("xhigh"), None)),
            None
        );
    }

    #[test]
    fn cycles_from_configured_to_next_and_last_to_default() {
        assert_eq!(
            cycle_model_variant(&variant_input(None, Some("high"), None)),
            Some("xhigh".to_string())
        );
        assert_eq!(
            cycle_model_variant(&variant_input(None, Some("xhigh"), None)),
            None
        );
        assert_eq!(
            cycle_model_variant(&variant_input(Some(SelectedVariant::Default), Some("xhigh"), None)),
            Some("low".to_string())
        );
    }

    #[test]
    fn saved_variant_prefers_configuration_including_explicit_default() {
        let input = VariantInput {
            variants: vec!["low".to_string(), "high".to_string()],
            selected: None,
            configured: Some("high".to_string()),
            preferred: Some("low".to_string()),
        };
        assert_eq!(resolve_model_variant(&input), Some("low".to_string()));

        let explicit_default = VariantInput {
            preferred: Some("default".to_string()),
            ..input.clone()
        };
        assert_eq!(resolve_model_variant(&explicit_default), None);

        let selected_default = VariantInput {
            preferred: Some("low".to_string()),
            selected: Some(SelectedVariant::Default),
            ..input.clone()
        };
        assert_eq!(resolve_model_variant(&selected_default), None);

        let selected_high = VariantInput {
            preferred: Some("low".to_string()),
            selected: Some(SelectedVariant::Value("high".to_string())),
            ..input.clone()
        };
        assert_eq!(resolve_model_variant(&selected_high), Some("high".to_string()));

        let high_preferred = VariantInput {
            preferred: Some("high".to_string()),
            ..input.clone()
        };
        assert_eq!(cycle_model_variant(&high_preferred), None);

        let default_preferred = VariantInput {
            preferred: Some("default".to_string()),
            ..input
        };
        assert_eq!(cycle_model_variant(&default_preferred), Some("low".to_string()));
    }

    #[test]
    fn normalizes_unavailable_selections() {
        let unavailable = VariantInput {
            variants: vec!["low".to_string()],
            selected: Some(SelectedVariant::Value("high".to_string())),
            configured: Some("low".to_string()),
            preferred: None,
        };
        assert_eq!(resolve_model_variant(&unavailable), None);

        let unavailable_preferred = VariantInput {
            variants: vec!["low".to_string()],
            selected: None,
            configured: Some("low".to_string()),
            preferred: Some("high".to_string()),
        };
        assert_eq!(resolve_model_variant(&unavailable_preferred), None);

        let empty = VariantInput {
            variants: Vec::new(),
            selected: None,
            configured: None,
            preferred: None,
        };
        assert_eq!(cycle_model_variant(&empty), None);
    }

    #[test]
    fn matches_model_search_normalizes_punctuation_and_spaces() {
        let cases: [(&str, &[&str], bool); 6] = [
            ("gpt 5", &["GPT-5.5"], true),
            ("gpt-5", &["GPT-5.5"], true),
            ("gpt5", &["GPT-5.5"], true),
            ("open ai", &["GPT-5.5", "gpt-5.5", "OpenAI"], true),
            ("gpt 5", &["GPT-5.5", "gpt-5.5", "OpenAI"], true),
            ("claude", &["GPT-5.5", "gpt-5.5", "OpenAI"], false),
        ];

        for (query, fields, expected) in cases {
            assert_eq!(matches_model_search(query, fields), expected, "{query}");
        }
        assert!(matches_model_search("  ", &["anything"]));
        assert_eq!(normalize_model_search("  GPT-5.5!! "), "gpt 5 5");
    }

    #[test]
    fn detects_custom_agents_and_resolves_default() {
        let native = AgentEntry {
            name: "plan".to_string(),
            native: Some(true),
        };
        let custom = AgentEntry {
            name: "custom".to_string(),
            native: Some(false),
        };
        let unspecified = AgentEntry {
            name: "other".to_string(),
            native: None,
        };

        assert!(has_custom_agent(&[native.clone(), custom.clone()]));
        assert!(!has_custom_agent(&[native.clone(), unspecified]));

        let agents = vec![
            AgentEntry {
                name: "plan".to_string(),
                native: None,
            },
            AgentEntry {
                name: "build".to_string(),
                native: None,
            },
            AgentEntry {
                name: "custom".to_string(),
                native: None,
            },
        ];

        assert_eq!(
            resolve_agent(&agents, Some("custom")).map(|a| a.name.as_str()),
            Some("custom")
        );
        assert_eq!(
            resolve_agent(&agents, None).map(|a| a.name.as_str()),
            Some("build")
        );
        assert_eq!(
            resolve_agent(&agents, Some("missing")).map(|a| a.name.as_str()),
            Some("build")
        );
        let only_custom = vec![AgentEntry {
            name: "custom".to_string(),
            native: None,
        }];
        assert_eq!(
            resolve_agent(&only_custom, Some("missing")).map(|a| a.name.as_str()),
            Some("custom")
        );
        assert!(resolve_agent(&[], None).is_none());
    }

    #[test]
    fn parses_release_dates_and_window() {
        assert_eq!(parse_release_date_ms("1970-01-01"), Some(0));
        assert_eq!(parse_release_date_ms("1970-01-02"), Some(86_400_000));
        assert_eq!(parse_release_date_ms("not-a-date"), None);
        assert_eq!(parse_release_date_ms("2025-13-01"), None);
        assert!(parse_release_date_ms("2025-06-01T12:00:00Z").is_some());

        let now = parse_release_date_ms("2026-01-01").unwrap();
        let recent = parse_release_date_ms("2025-12-01").unwrap();
        let old = parse_release_date_ms("2024-01-01").unwrap();
        assert!(is_recent_release(recent, now));
        assert!(!is_recent_release(old, now));
    }

    #[test]
    fn visibility_respects_user_overrides_latest_free_and_unknown_dates() {
        let models = demo_models();
        let now = parse_release_date_ms("2026-02-01").unwrap();
        let latest = recent_latest_keys(&models, now)
            .into_iter()
            .map(|key| key.key())
            .collect::<HashSet<_>>();
        let free = free_model_keys(&models)
            .into_iter()
            .map(|key| key.key())
            .collect::<HashSet<_>>();
        let mut state = ModelsState::new();

        let old_paid = ModelKey::new("openai", "gpt-5.1");
        assert!(!state.visible(&old_paid, &latest, &free, true));
        state.set_visibility(&old_paid, true);
        assert!(state.visible(&old_paid, &latest, &free, true));

        let newest = ModelKey::new("openai", "gpt-5.2");
        state.set_visibility(&newest, false);
        assert!(!state.visible(&newest, &latest, &free, true));

        let free_old = ModelKey::new("opencode", "big-pickle");
        assert!(state.visible(&free_old, &latest, &free, true));

        let unknown = ModelKey::new("openai", "unknown-date");
        assert!(state.visible(&unknown, &latest, &free, false));
    }

    #[test]
    fn recent_is_deduplicated_and_limited_to_five() {
        let mut state = ModelsState::new();

        for index in 0..7 {
            state.push_recent(ModelKey::new("openai", format!("m{index}")));
        }
        assert_eq!(state.recent.len(), RECENT_LIMIT);
        assert_eq!(state.recent[0].model_id, "m6");

        state.push_recent(ModelKey::new("openai", "m3"));
        assert_eq!(state.recent.len(), RECENT_LIMIT);
        assert_eq!(state.recent[0].model_id, "m3");
        assert_eq!(
            state
                .recent
                .iter()
                .filter(|key| key.model_id == "m3")
                .count(),
            1
        );
    }

    #[test]
    fn favorites_insert_newest_first_and_toggle_off() {
        let mut state = ModelsState::new();
        let first = ModelKey::new("openai", "gpt-5.2");
        let second = ModelKey::new("anthropic", "claude");

        state.toggle_favorite(&first);
        state.toggle_favorite(&second);
        assert_eq!(
            state.favorite.iter().map(ModelKey::key).collect::<Vec<_>>(),
            vec!["anthropic:claude", "openai:gpt-5.2"]
        );
        assert!(state.is_favorite(&first));

        state.toggle_favorite(&second);
        assert_eq!(
            state.favorite.iter().map(ModelKey::key).collect::<Vec<_>>(),
            vec!["openai:gpt-5.2"]
        );
        assert!(!state.is_favorite(&second));
    }

    #[test]
    fn variant_storage_uses_provider_slash_model_and_stores_default() {
        let mut state = ModelsState::new();
        let key = ModelKey::new("openai", "gpt-5.2");

        state.set_variant(&key, Some("high"));
        assert_eq!(state.get_variant(&key), Some("high"));

        state.set_variant(&key, None);
        assert_eq!(state.get_variant(&key), Some("default"));
        assert_eq!(state.variant.get("openai/gpt-5.2").map(String::as_str), Some("default"));
    }

    #[test]
    fn parses_configured_models_and_display_names() {
        assert_eq!(
            parse_configured_model(Some(ConfiguredModelValue::Text("openai/gpt-5.2".to_string()))),
            Some(ConfiguredModel {
                provider_id: "openai".to_string(),
                model_id: "gpt-5.2".to_string(),
                variant: None,
            })
        );
        assert_eq!(
            parse_configured_model(Some(ConfiguredModelValue::Text("openrouter/a/b".to_string()))),
            Some(ConfiguredModel {
                provider_id: "openrouter".to_string(),
                model_id: "a/b".to_string(),
                variant: None,
            })
        );
        assert_eq!(
            parse_configured_model(Some(ConfiguredModelValue::Object {
                provider_id: "openai".to_string(),
                model: "gpt-5".to_string(),
                variant: Some("high".to_string()),
            })),
            Some(ConfiguredModel {
                provider_id: "openai".to_string(),
                model_id: "gpt-5".to_string(),
                variant: Some("high".to_string()),
            })
        );
        assert!(parse_configured_model(None).is_none());
        assert!(parse_configured_model(Some(ConfiguredModelValue::Text("broken".to_string()))).is_none());

        assert_eq!(display_model_name("Claude Sonnet 4 (latest)"), "Claude Sonnet 4");
        assert!(is_latest_name("Claude Sonnet 4 (latest)"));
        assert!(!is_latest_name("GPT-5.2"));
    }

    #[test]
    fn free_model_keys_only_include_opencode_free_models() {
        let models = vec![
            ModelInfo {
                id: "free".to_string(),
                provider_id: "opencode".to_string(),
                name: "Free".to_string(),
                family: None,
                release_date: "2024-01-01".to_string(),
                cost: None,
                variants: Vec::new(),
                enabled: true,
                status: None,
            },
            ModelInfo {
                id: "paid".to_string(),
                provider_id: "opencode".to_string(),
                name: "Paid".to_string(),
                family: None,
                release_date: "2025-01-01".to_string(),
                cost: Some(ModelCost { input: Some(1.0) }),
                variants: Vec::new(),
                enabled: true,
                status: None,
            },
        ];

        assert_eq!(
            free_model_keys(&models)
                .iter()
                .map(ModelKey::key)
                .collect::<Vec<_>>(),
            vec!["opencode:free"]
        );
    }
}
