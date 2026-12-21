//! 本地服务的核心接口封装：会话、配置、provider、模型、凭据、权限与事件订阅。

use protocol::config::{ConfigEntry, ConfigPatch, ShellOption};
use protocol::credential::{CredentialCreateInput, CredentialEntry};
use protocol::id::{CredentialId, PermissionId, SessionId};
use protocol::location::LocationResponse;
use protocol::model::{ModelInfo, ProviderId, ProviderInfo};
use protocol::permission::PermissionReply;
use protocol::provider::{ProviderModelsEntry, ProviderModelsInput, ProviderModelsResponse};
use protocol::server::ServerInfo;
use protocol::session::{SessionInfo, SessionSnapshot};
use reqwest::header::ACCEPT;
use serde::{Deserialize, Serialize};

use crate::error::ClientError;
use crate::events::EventStream;
use crate::transport;

/// 调用本地 `server` 的 HTTP/SSE 客户端。
#[derive(Clone)]
pub struct Client {
    http: reqwest::Client,
    base_url: String,
}

impl Client {
    /// 按服务地址创建客户端；末尾的 `/` 会被去掉。
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            http: reqwest::Client::new(),
            base_url: transport::normalize_base_url(base_url.into()),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base_url, path)
    }

    /// 带查询参数的 URL；参数值按 URL 查询串编码。
    fn url_with_query(&self, path: &str, params: &[(&str, String)]) -> String {
        let base = self.url(path);
        if params.is_empty() {
            return base;
        }
        let Ok(mut url) = reqwest::Url::parse(&base) else {
            return base;
        };
        {
            let mut pairs = url.query_pairs_mut();
            for (key, value) in params {
                pairs.append_pair(key, value);
            }
        }
        url.into()
    }

    /// `GET /api/info`：服务名称与版本。
    pub async fn info(&self) -> Result<ServerInfo, ClientError> {
        let response = transport::send(self.http.get(self.url("/api/info"))).await?;
        transport::read_json(response).await
    }

    /// `POST /api/session`：新建会话。
    pub async fn create_session(&self, title: Option<String>) -> Result<SessionInfo, ClientError> {
        let request = self
            .http
            .post(self.url("/api/session"))
            .json(&CreateSessionRequest { title });
        let response = transport::send(request).await?;
        transport::read_json(response).await
    }

    /// `GET /api/session`：列出全部会话。
    pub async fn list_sessions(&self) -> Result<Vec<SessionInfo>, ClientError> {
        let response = transport::send(self.http.get(self.url("/api/session"))).await?;
        transport::read_json(response).await
    }

    /// `GET /api/session/:session_id`：读取会话快照。
    pub async fn get_session(
        &self,
        session_id: &SessionId,
    ) -> Result<SessionSnapshot, ClientError> {
        let path = format!("/api/session/{}", session_id.as_str());
        let response = transport::send(self.http.get(self.url(&path))).await?;
        transport::read_json(response).await
    }

    /// `POST /api/session/:session_id/prompt`：提交用户提示词。
    pub async fn submit_prompt(
        &self,
        session_id: &SessionId,
        text: &str,
    ) -> Result<(), ClientError> {
        let path = format!("/api/session/{}/prompt", session_id.as_str());
        let request = self
            .http
            .post(self.url(&path))
            .json(&PromptRequest { text });
        transport::send(request).await?;
        Ok(())
    }

    /// `POST /api/session/:session_id/interrupt`：取消当前回合。
    pub async fn cancel_turn(&self, session_id: &SessionId) -> Result<(), ClientError> {
        let path = format!("/api/session/{}/interrupt", session_id.as_str());
        transport::send(self.http.post(self.url(&path))).await?;
        Ok(())
    }

    /// `POST /api/session/:session_id/permission/:request_id/reply`：
    /// 答复挂起的权限请求。
    pub async fn resolve_permission(
        &self,
        session_id: &SessionId,
        request_id: &PermissionId,
        reply: PermissionReply,
    ) -> Result<(), ClientError> {
        let path = format!(
            "/api/session/{}/permission/{}/reply",
            session_id.as_str(),
            request_id.as_str()
        );
        let request = self
            .http
            .post(self.url(&path))
            .json(&PermissionReplyRequest { reply });
        transport::send(request).await?;
        Ok(())
    }

    /// `GET /api/event`：订阅服务端事件流。
    pub async fn subscribe(&self) -> Result<EventStream, ClientError> {
        let request = self
            .http
            .get(self.url("/api/event"))
            .header(ACCEPT, "text/event-stream");
        let response = transport::send(request).await?;
        Ok(EventStream::new(response.bytes_stream()))
    }

    /// `GET /api/config`：读取配置来源列表。
    pub async fn get_config(
        &self,
        directory: Option<&str>,
    ) -> Result<Vec<ConfigEntry>, ClientError> {
        let url = self.url_with_query("/api/config", &location_params(directory));
        let response = transport::send(self.http.get(url)).await?;
        transport::read_json(response).await
    }

    /// `GET /api/config/shell`：列出可用 shell。
    pub async fn list_shells(&self) -> Result<Vec<ShellOption>, ClientError> {
        let response =
            transport::send(self.http.get(self.url("/api/config/shell"))).await?;
        transport::read_json(response).await
    }

    /// `PATCH /api/experimental/config`：写入全局配置补丁。
    pub async fn update_config(&self, patch: &ConfigPatch) -> Result<(), ClientError> {
        let request = self
            .http
            .patch(self.url("/api/experimental/config"))
            .json(patch);
        transport::send(request).await?;
        Ok(())
    }

    /// `GET /api/provider`：列出可用 provider。
    pub async fn list_providers(
        &self,
        directory: Option<&str>,
    ) -> Result<LocationResponse<Vec<ProviderInfo>>, ClientError> {
        let url = self.url_with_query("/api/provider", &location_params(directory));
        let response = transport::send(self.http.get(url)).await?;
        transport::read_json(response).await
    }

    /// `GET /api/provider/:provider_id`：读取单个 provider。
    pub async fn get_provider(
        &self,
        provider_id: &ProviderId,
        directory: Option<&str>,
    ) -> Result<LocationResponse<ProviderInfo>, ClientError> {
        let path = format!("/api/provider/{}", provider_id.as_str());
        let url = self.url_with_query(&path, &location_params(directory));
        let response = transport::send(self.http.get(url)).await?;
        transport::read_json(response).await
    }

    /// `POST /api/experimental/provider/models`：探测 OpenAI 兼容端点的模型列表。
    pub async fn list_provider_models(
        &self,
        input: &ProviderModelsInput,
    ) -> Result<Vec<ProviderModelsEntry>, ClientError> {
        let request = self
            .http
            .post(self.url("/api/experimental/provider/models"))
            .json(input);
        let response = transport::send(request).await?;
        let parsed: ProviderModelsResponse = transport::read_json(response).await?;
        Ok(parsed.data)
    }

    /// `GET /api/model`：列出可用模型；`types` 可重复传给服务端。
    pub async fn list_models(
        &self,
        types: Option<&[String]>,
        directory: Option<&str>,
    ) -> Result<LocationResponse<Vec<ModelInfo>>, ClientError> {
        let mut params = location_params(directory);
        if let Some(types) = types {
            for kind in types {
                params.push(("types", kind.clone()));
            }
        }
        let url = self.url_with_query("/api/model", &params);
        let response = transport::send(self.http.get(url)).await?;
        transport::read_json(response).await
    }

    /// `GET /api/model/default`：读取默认模型。
    pub async fn default_model(
        &self,
        directory: Option<&str>,
    ) -> Result<LocationResponse<Option<ModelInfo>>, ClientError> {
        let url = self.url_with_query("/api/model/default", &location_params(directory));
        let response = transport::send(self.http.get(url)).await?;
        transport::read_json(response).await
    }

    /// `GET /api/credential`：列出全部凭据。
    pub async fn list_credentials(&self) -> Result<Vec<CredentialEntry>, ClientError> {
        let response = transport::send(self.http.get(self.url("/api/credential"))).await?;
        let parsed: CredentialListResponse = transport::read_json(response).await?;
        Ok(parsed.data)
    }

    /// `POST /api/credential`：创建凭据。
    pub async fn create_credential(
        &self,
        input: &CredentialCreateInput,
    ) -> Result<CredentialEntry, ClientError> {
        let request = self
            .http
            .post(self.url("/api/credential"))
            .json(input);
        let response = transport::send(request).await?;
        let parsed: CredentialCreateResponse = transport::read_json(response).await?;
        Ok(parsed.data)
    }

    /// `PATCH /api/credential/:credential_id`：只更新凭据标签。
    pub async fn update_credential(
        &self,
        credential_id: &CredentialId,
        label: &str,
    ) -> Result<(), ClientError> {
        let path = format!("/api/credential/{}", credential_id.as_str());
        let request = self
            .http
            .patch(self.url(&path))
            .json(&CredentialLabelRequest { label });
        transport::send(request).await?;
        Ok(())
    }

    /// `POST /api/credential/:credential_id/activate`：激活凭据。
    pub async fn activate_credential(
        &self,
        credential_id: &CredentialId,
    ) -> Result<(), ClientError> {
        let path = format!("/api/credential/{}/activate", credential_id.as_str());
        transport::send(self.http.post(self.url(&path))).await?;
        Ok(())
    }

    /// `DELETE /api/credential/:credential_id`：删除凭据。
    pub async fn delete_credential(
        &self,
        credential_id: &CredentialId,
    ) -> Result<(), ClientError> {
        let path = format!("/api/credential/{}", credential_id.as_str());
        transport::send(self.http.delete(self.url(&path))).await?;
        Ok(())
    }
}

fn location_params(directory: Option<&str>) -> Vec<(&'static str, String)> {
    directory
        .map(|directory| vec![("location[directory]", directory.to_owned())])
        .unwrap_or_default()
}

#[derive(Serialize)]
struct CreateSessionRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
}

#[derive(Serialize)]
struct PromptRequest<'a> {
    text: &'a str,
}

#[derive(Serialize)]
struct PermissionReplyRequest {
    reply: PermissionReply,
}

#[derive(Serialize)]
struct CredentialLabelRequest<'a> {
    label: &'a str,
}

#[derive(Deserialize)]
struct CredentialListResponse {
    data: Vec<CredentialEntry>,
}

#[derive(Deserialize)]
struct CredentialCreateResponse {
    data: CredentialEntry,
}

#[cfg(test)]
mod tests {
    use protocol::config::ConfigPatch;
    use protocol::credential::CredentialValue;
    use protocol::permission::PermissionReply;

    use super::{
        Client, CreateSessionRequest, CredentialLabelRequest, PermissionReplyRequest, PromptRequest,
    };

    #[test]
    fn request_bodies_match_wire_contract() {
        let body = serde_json::to_value(CreateSessionRequest { title: None }).unwrap();
        assert_eq!(body, serde_json::json!({}));
        let body = serde_json::to_value(CreateSessionRequest {
            title: Some("demo".to_owned()),
        })
        .unwrap();
        assert_eq!(body, serde_json::json!({ "title": "demo" }));

        let body = serde_json::to_value(PromptRequest { text: "hello" }).unwrap();
        assert_eq!(body, serde_json::json!({ "text": "hello" }));

        let body = serde_json::to_value(PermissionReplyRequest {
            reply: PermissionReply::Once,
        })
        .unwrap();
        assert_eq!(body, serde_json::json!({ "reply": "once" }));
        let body = serde_json::to_value(PermissionReplyRequest {
            reply: PermissionReply::Always,
        })
        .unwrap();
        assert_eq!(body, serde_json::json!({ "reply": "always" }));
        let body = serde_json::to_value(PermissionReplyRequest {
            reply: PermissionReply::Reject,
        })
        .unwrap();
        assert_eq!(body, serde_json::json!({ "reply": "reject" }));

        let body = serde_json::to_value(CredentialLabelRequest { label: "main" }).unwrap();
        assert_eq!(body, serde_json::json!({ "label": "main" }));

        let patch = ConfigPatch {
            shell: Some(None),
            ..ConfigPatch::default()
        };
        let body = serde_json::to_value(&patch).unwrap();
        assert_eq!(body, serde_json::json!({ "shell": null }));

        let value = protocol::credential::CredentialCreateInput {
            id: None,
            integration_id: "acme".to_owned(),
            label: None,
            value: CredentialValue::Key {
                key: "secret".to_owned(),
                metadata: None,
            },
            activate: None,
        };
        assert_eq!(
            serde_json::to_value(value).unwrap(),
            serde_json::json!({
                "integrationID": "acme",
                "value": { "type": "key", "key": "secret" },
            })
        );
    }

    #[test]
    fn query_values_are_encoded_and_repeatable() {
        let client = Client::new("http://127.0.0.1:4096/");
        let types = ["text/image", "text"];
        let mut params = super::location_params(Some("/tmp/a b"));
        for kind in types {
            params.push(("types", kind.to_owned()));
        }
        let url = client.url_with_query("/api/model", &params);
        assert_eq!(
            url,
            "http://127.0.0.1:4096/api/model?location%5Bdirectory%5D=%2Ftmp%2Fa+b&types=text%2Fimage&types=text"
        );
    }
}
