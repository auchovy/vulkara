//! 供应商目录、热门顺序、Console 分组、同步重试与模型去重（对应 `packages/app/src/providers/catalog/*`）。

use std::collections::{BTreeMap, HashSet};

/// 客户端推荐并置顶的供应商顺序（对应 `catalog/order.ts`）。
pub const POPULAR_PROVIDERS: [&str; 11] = [
    "opencode-go",
    "anthropic",
    "openai",
    "google",
    "deepseek",
    "github-copilot",
    "zhipuai",
    "alibaba",
    "alibaba-cn",
    "moonshotai",
    "moonshotai-cn",
];

pub fn is_popular_provider(id: &str) -> bool {
    POPULAR_PROVIDERS.contains(&id)
}

/// 置顶供应商按顺序排前，其余供应商并列排在最后。
pub fn provider_rank(id: &str) -> usize {
    POPULAR_PROVIDERS
        .iter()
        .position(|item| *item == id)
        .unwrap_or(usize::MAX)
}

/// 冷启动时目录同步的重试参数（对应 `catalog/sync.ts`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SyncRetryPolicy {
    pub attempts: u32,
    pub delay_ms: u64,
    pub max_delay_ms: u64,
}

pub const SYNC_WHILE_BOOTING: SyncRetryPolicy = SyncRetryPolicy {
    attempts: 12,
    delay_ms: 1_000,
    max_delay_ms: 5_000,
};

/// 503 / 服务暂不可用时重试；其余错误立刻放弃。
pub fn is_service_unavailable_error(message: &str) -> bool {
    let lower = message.to_lowercase();

    lower.contains("503") || lower.contains("service unavailable") || lower.contains("暂不可用")
}

pub fn sync_should_retry(message: &str, attempt: u32, policy: SyncRetryPolicy) -> bool {
    attempt < policy.attempts && is_service_unavailable_error(message)
}

/// 下一次重试的退避时间：指数增长并封顶 `max_delay_ms`。
pub fn sync_retry_delay(attempt: u32, policy: SyncRetryPolicy) -> u64 {
    let shift = attempt.min(16);
    policy
        .delay_ms
        .saturating_mul(1u64 << shift)
        .min(policy.max_delay_ms)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderInfo {
    pub id: String,
    pub name: String,
    pub integration_id: Option<String>,
}

impl ProviderInfo {
    pub fn new(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            integration_id: None,
        }
    }

    pub fn with_integration(mut self, integration_id: impl Into<String>) -> Self {
        self.integration_id = Some(integration_id.into());
        self
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleProviderGroup {
    pub root: ProviderInfo,
    pub workspace: String,
    pub prefix: String,
    pub providers: Vec<ProviderInfo>,
}

/// 找出当前 Console 工作区托管的那组供应商，其余直接连接的供应商不归入其中。
pub fn console_provider_group(providers: &[ProviderInfo]) -> Option<ConsoleProviderGroup> {
    let root = providers
        .iter()
        .find(|provider| {
            provider.id == "opencode" && provider.integration_id.as_deref() == Some("opencode")
        })?
        .clone();
    let suffix = " / OpenCode";

    if !root.name.ends_with(suffix) {
        return None;
    }

    let workspace = root.name[..root.name.len() - suffix.len()].trim().to_string();

    if workspace.is_empty() {
        return None;
    }

    let prefix = format!("{workspace} / ");
    let grouped = providers
        .iter()
        .filter(|provider| {
            provider.integration_id.as_deref() == Some("opencode")
                && provider.name.starts_with(&prefix)
        })
        .cloned()
        .collect();

    Some(ConsoleProviderGroup {
        root,
        workspace,
        prefix,
        providers: grouped,
    })
}

pub fn console_provider_name(group: &ConsoleProviderGroup, name: &str) -> String {
    name.strip_prefix(&group.prefix)
        .unwrap_or(name)
        .to_string()
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelCost {
    pub input: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelInfo {
    pub id: String,
    pub provider_id: String,
    pub name: String,
    pub family: Option<String>,
    pub release_date: String,
    pub cost: Option<ModelCost>,
    pub variants: Vec<String>,
    pub enabled: bool,
    pub status: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ModelKey {
    pub provider_id: String,
    pub model_id: String,
}

impl ModelKey {
    pub fn new(provider_id: impl Into<String>, model_id: impl Into<String>) -> Self {
        Self {
            provider_id: provider_id.into(),
            model_id: model_id.into(),
        }
    }

    /// 模型选择的持久化 key：`providerID:modelID`。
    pub fn key(&self) -> String {
        format!("{}:{}", self.provider_id, self.model_id)
    }

    /// 模型变体的持久化 key：`providerID/modelID`。
    pub fn variant_key(&self) -> String {
        format!("{}/{}", self.provider_id, self.model_id)
    }
}

/// Vulkara 免费模型：`opencode` 下没有 cost 或 input 为 0 的模型。
pub fn is_free_model(model: &ModelInfo, provider_id: &str) -> bool {
    provider_id == "opencode"
        && model
            .cost
            .as_ref()
            .map_or(true, |cost| cost.input == Some(0.0))
}

/// 每个供应商内，按「family + 是否免费」分组，各取 release_date 最新的一项；
/// 日期相同保留先列出者。
pub fn latest_models(models: &[ModelInfo]) -> Vec<ModelKey> {
    let mut provider_order: Vec<String> = Vec::new();
    let mut by_provider: BTreeMap<String, Vec<&ModelInfo>> = BTreeMap::new();

    for model in models {
        if !by_provider.contains_key(&model.provider_id) {
            provider_order.push(model.provider_id.clone());
        }
        by_provider
            .entry(model.provider_id.clone())
            .or_default()
            .push(model);
    }

    let mut result = Vec::new();

    for provider_id in provider_order {
        let Some(group) = by_provider.get(&provider_id) else {
            continue;
        };
        let mut family_order: Vec<String> = Vec::new();
        let mut by_family: BTreeMap<String, Vec<&ModelInfo>> = BTreeMap::new();

        for model in group {
            let family = format!(
                "{}:{}",
                model.family.as_deref().unwrap_or("undefined"),
                is_free_model(model, &provider_id)
            );

            if !by_family.contains_key(&family) {
                family_order.push(family.clone());
            }
            by_family.entry(family).or_default().push(model);
        }

        for family in family_order {
            let Some(family_group) = by_family.get(&family) else {
                continue;
            };
            let mut best = family_group[0];

            for model in family_group.iter().skip(1) {
                if model.release_date > best.release_date {
                    best = model;
                }
            }

            result.push(ModelKey::new(best.provider_id.clone(), best.id.clone()));
        }
    }

    result
}

/// 按 `providerID:modelID` 去重，保留首次出现的顺序。
pub fn unique_models(models: &[ModelKey]) -> Vec<ModelKey> {
    let mut seen = HashSet::new();

    models
        .iter()
        .filter(|model| seen.insert(model.key()))
        .cloned()
        .collect()
}

/// 供应商目录列表按置顶顺序稳定排序。
pub fn sort_providers(providers: &[ProviderInfo]) -> Vec<ProviderInfo> {
    let mut indexed = providers
        .iter()
        .enumerate()
        .map(|(index, provider)| (index, provider_rank(&provider.id), provider))
        .collect::<Vec<_>>();

    indexed.sort_by(|left, right| left.1.cmp(&right.1).then(left.0.cmp(&right.0)));
    indexed.into_iter().map(|(_, _, provider)| provider.clone()).collect()
}

pub fn demo_providers() -> Vec<ProviderInfo> {
    vec![
        ProviderInfo::new("openai", "OpenAI"),
        ProviderInfo::new("anthropic", "Anthropic"),
        ProviderInfo::new("opencode-go", "OpenCode Go"),
        ProviderInfo::new("opencode", "Anomaly / OpenCode").with_integration("opencode"),
        ProviderInfo::new("console-openai", "Anomaly / OpenAI").with_integration("opencode"),
    ]
}

pub fn demo_models() -> Vec<ModelInfo> {
    vec![
        ModelInfo {
            id: "gpt-5.2".to_string(),
            provider_id: "openai".to_string(),
            name: "GPT-5.2".to_string(),
            family: Some("gpt-5".to_string()),
            release_date: "2026-01-15".to_string(),
            cost: Some(ModelCost { input: Some(2.0) }),
            variants: vec!["low".to_string(), "high".to_string(), "xhigh".to_string()],
            enabled: true,
            status: None,
        },
        ModelInfo {
            id: "gpt-5.1".to_string(),
            provider_id: "openai".to_string(),
            name: "GPT-5.1".to_string(),
            family: Some("gpt-5".to_string()),
            release_date: "2025-11-01".to_string(),
            cost: Some(ModelCost { input: Some(2.0) }),
            variants: vec!["low".to_string(), "high".to_string()],
            enabled: true,
            status: None,
        },
        ModelInfo {
            id: "claude-sonnet-4".to_string(),
            provider_id: "anthropic".to_string(),
            name: "Claude Sonnet 4 (latest)".to_string(),
            family: Some("claude".to_string()),
            release_date: "2025-09-30".to_string(),
            cost: Some(ModelCost { input: Some(3.0) }),
            variants: vec!["low".to_string(), "high".to_string()],
            enabled: true,
            status: None,
        },
        ModelInfo {
            id: "big-pickle".to_string(),
            provider_id: "opencode".to_string(),
            name: "Big Pickle".to_string(),
            family: Some("pickle".to_string()),
            release_date: "2024-01-01".to_string(),
            cost: None,
            variants: Vec::new(),
            enabled: true,
            status: None,
        },
        ModelInfo {
            id: "pickle-pro".to_string(),
            provider_id: "opencode".to_string(),
            name: "Pickle Pro".to_string(),
            family: Some("pickle".to_string()),
            release_date: "2025-06-01".to_string(),
            cost: Some(ModelCost { input: Some(1.0) }),
            variants: Vec::new(),
            enabled: true,
            status: None,
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(
        provider_id: &str,
        id: &str,
        family: Option<&str>,
        release_date: &str,
        cost: Option<f64>,
    ) -> ModelInfo {
        ModelInfo {
            id: id.to_string(),
            provider_id: provider_id.to_string(),
            name: id.to_string(),
            family: family.map(str::to_string),
            release_date: release_date.to_string(),
            cost: cost.map(|input| ModelCost { input: Some(input) }),
            variants: Vec::new(),
            enabled: true,
            status: None,
        }
    }

    #[test]
    fn pins_the_recommended_providers() {
        assert_eq!(
            POPULAR_PROVIDERS.to_vec(),
            vec![
                "opencode-go",
                "anthropic",
                "openai",
                "google",
                "deepseek",
                "github-copilot",
                "zhipuai",
                "alibaba",
                "alibaba-cn",
                "moonshotai",
                "moonshotai-cn",
            ]
        );
        assert_eq!(provider_rank("openai"), 2);
        assert!(is_popular_provider("deepseek"));
        assert!(is_popular_provider("moonshotai-cn"));
        assert!(is_popular_provider("zhipuai"));
        assert!(!is_popular_provider("opencode"));
        assert!(is_popular_provider("opencode-go"));
        assert_eq!(provider_rank("groq"), usize::MAX);
        assert!(!is_popular_provider("groq"));
    }

    #[test]
    fn groups_only_console_workspace_providers() {
        let direct = ProviderInfo::new("openai", "Anomaly / OpenAI").with_integration("openai");
        let providers = vec![
            ProviderInfo::new("opencode", "Anomaly / OpenCode").with_integration("opencode"),
            ProviderInfo::new("console-openai", "Anomaly / OpenAI").with_integration("opencode"),
            ProviderInfo::new("console-google", "Anomaly / Google").with_integration("opencode"),
            direct.clone(),
        ];
        let group = console_provider_group(&providers).expect("应识别 Console 分组");

        assert_eq!(group.workspace, "Anomaly");
        assert_eq!(
            group.providers.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["opencode", "console-openai", "console-google"]
        );
        assert_eq!(
            console_provider_name(&group, &group.providers[1].name),
            "OpenAI"
        );
        assert!(!group.providers.contains(&direct));
        assert_eq!(console_provider_name(&group, "Other / OpenAI"), "Other / OpenAI");
    }

    #[test]
    fn console_group_requires_workspace_and_suffix() {
        let no_suffix = vec![
            ProviderInfo::new("opencode", "Anomaly").with_integration("opencode"),
        ];
        assert!(console_provider_group(&no_suffix).is_none());

        let empty_workspace = vec![
            ProviderInfo::new("opencode", " / OpenCode").with_integration("opencode"),
        ];
        assert!(console_provider_group(&empty_workspace).is_none());

        let wrong_integration = vec![ProviderInfo::new("opencode", "Anomaly / OpenCode")];
        assert!(console_provider_group(&wrong_integration).is_none());
    }

    #[test]
    fn latest_models_groups_by_provider_and_family_and_free_flag() {
        let models = vec![
            model("openai", "gpt-5.1", Some("gpt-5"), "2025-11-01", Some(2.0)),
            model("openai", "gpt-5.2", Some("gpt-5"), "2026-01-15", Some(2.0)),
            model("openai", "gpt-5.2-tie", Some("gpt-5"), "2026-01-15", Some(2.0)),
            model("openai", "o4", None, "2025-04-01", Some(1.0)),
            model("opencode", "free-old", Some("pickle"), "2024-01-01", None),
            model("opencode", "free-new", Some("pickle"), "2025-01-01", Some(0.0)),
            model("opencode", "paid-new", Some("pickle"), "2025-06-01", Some(1.0)),
        ];
        let latest = latest_models(&models);

        assert_eq!(
            latest.iter().map(ModelKey::key).collect::<Vec<_>>(),
            vec![
                "openai:gpt-5.2",
                "openai:o4",
                "opencode:free-new",
                "opencode:paid-new",
            ]
        );
    }

    #[test]
    fn unique_models_keeps_first_and_removes_duplicates() {
        let input = vec![
            ModelKey::new("openai", "gpt-5"),
            ModelKey::new("openai", "gpt-5"),
            ModelKey::new("anthropic", "claude"),
            ModelKey::new("openai", "gpt-5"),
        ];
        let unique = unique_models(&input);

        assert_eq!(
            unique.iter().map(ModelKey::key).collect::<Vec<_>>(),
            vec!["openai:gpt-5", "anthropic:claude"]
        );
        assert_eq!(ModelKey::new("openai", "gpt-5").variant_key(), "openai/gpt-5");
    }

    #[test]
    fn free_models_depend_on_provider_and_cost() {
        assert!(is_free_model(
            &model("opencode", "a", None, "2025-01-01", None),
            "opencode"
        ));
        assert!(is_free_model(
            &model("opencode", "a", None, "2025-01-01", Some(0.0)),
            "opencode"
        ));
        assert!(!is_free_model(
            &model("opencode", "a", None, "2025-01-01", Some(0.01)),
            "opencode"
        ));
        assert!(!is_free_model(
            &model("openai", "a", None, "2025-01-01", None),
            "openai"
        ));
    }

    #[test]
    fn sort_providers_pins_popular_and_stabilizes_rest() {
        let providers = vec![
            ProviderInfo::new("groq", "Groq"),
            ProviderInfo::new("openai", "OpenAI"),
            ProviderInfo::new("zeta", "Zeta"),
            ProviderInfo::new("anthropic", "Anthropic"),
        ];
        let sorted = sort_providers(&providers);

        assert_eq!(
            sorted.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["anthropic", "openai", "groq", "zeta"]
        );
    }

    #[test]
    fn sync_retry_policy_matches_boot_requirements() {
        assert_eq!(SYNC_WHILE_BOOTING.attempts, 12);
        assert_eq!(SYNC_WHILE_BOOTING.delay_ms, 1_000);
        assert_eq!(SYNC_WHILE_BOOTING.max_delay_ms, 5_000);
        assert!(sync_should_retry("HTTP 503", 0, SYNC_WHILE_BOOTING));
        assert!(sync_should_retry("Service Unavailable", 11, SYNC_WHILE_BOOTING));
        assert!(!sync_should_retry("Service Unavailable", 12, SYNC_WHILE_BOOTING));
        assert!(!sync_should_retry("HTTP 400", 0, SYNC_WHILE_BOOTING));
        assert_eq!(sync_retry_delay(0, SYNC_WHILE_BOOTING), 1_000);
        assert_eq!(sync_retry_delay(1, SYNC_WHILE_BOOTING), 2_000);
        assert_eq!(sync_retry_delay(2, SYNC_WHILE_BOOTING), 4_000);
        assert_eq!(sync_retry_delay(3, SYNC_WHILE_BOOTING), 5_000);
        assert_eq!(sync_retry_delay(10, SYNC_WHILE_BOOTING), 5_000);
    }
}
