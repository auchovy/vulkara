//! 本地服务的核心接口封装：会话、提示词、权限与事件订阅。

use protocol::id::{PermissionId, SessionId};
use protocol::permission::PermissionReply;
use protocol::server::ServerInfo;
use protocol::session::{SessionInfo, SessionSnapshot};
use reqwest::header::ACCEPT;
use serde::Serialize;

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

#[cfg(test)]
mod tests {
    use protocol::permission::PermissionReply;

    use super::{CreateSessionRequest, PermissionReplyRequest, PromptRequest};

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
    }
}
