use std::fmt;
use std::path::PathBuf;

use protocol::model::{ModelRef, ProviderId};

/// 内核启动配置。
#[derive(Clone, Debug)]
pub struct KernelConfig {
    /// 模型提供商列表；按 id 与 [`ModelRef::provider`] 匹配。
    pub providers: Vec<ProviderConfig>,
    /// 默认模型；当前每个回合使用该模型。
    pub default_model: Option<ModelRef>,
    /// 系统提示词。
    pub system_prompt: String,
    /// 单个回合允许的最大模型步数。
    pub max_steps: usize,
    /// 工具工作区的宿主目录；挂载到虚拟路径 `/workspace`。
    /// 未配置时使用纯内存文件系统，不触碰宿主文件。
    pub workspace_root: Option<PathBuf>,
}

impl Default for KernelConfig {
    fn default() -> Self {
        Self {
            providers: Vec::new(),
            default_model: None,
            system_prompt: "You are Vulkara, an AI coding assistant.".to_owned(),
            max_steps: 16,
            workspace_root: None,
        }
    }
}

/// OpenAI 兼容 provider 的连接配置。
#[derive(Clone)]
pub struct ProviderConfig {
    pub id: ProviderId,
    /// 接口根地址，例如 `https://api.openai.com/v1`。
    pub base_url: String,
    pub api_key: Option<String>,
}

impl fmt::Debug for ProviderConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProviderConfig")
            .field("id", &self.id)
            .field("base_url", &self.base_url)
            .field("api_key", &self.api_key.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}
