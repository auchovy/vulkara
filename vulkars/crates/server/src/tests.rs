//! 传输层集成测试：直接对路由器发请求，不占用真实端口。

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use futures_util::StreamExt;
use kernel::{Kernel, KernelConfig};
use serde_json::{Value, json};
use tower::ServiceExt;

fn test_config() -> KernelConfig {
    let isolated = std::env::temp_dir().join(format!(
        "vulkars-server-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0)
    ));
    KernelConfig {
        providers: Vec::new(),
        default_model: None,
        system_prompt: KernelConfig::default().system_prompt,
        max_steps: KernelConfig::default().max_steps,
        workspace_root: None,
        database_path: None,
        config_directory: Some(isolated.join("project")),
        config_global_directory: Some(isolated.join("global")),
        home_directory: Some(isolated.join("home")),
    }
}

async fn test_app() -> (Kernel, Router) {
    let kernel = Kernel::new(test_config()).await.unwrap();
    let app = crate::router(kernel.clone());
    (kernel, app)
}

async fn send(app: &Router, method: Method, uri: &str, body: Option<&str>) -> (StatusCode, String) {
    let mut builder = Request::builder().method(method).uri(uri);
    let body = match body {
        Some(text) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(text.to_owned())
        }
        None => Body::empty(),
    };
    let request = builder.body(body).unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, String::from_utf8(bytes.to_vec()).unwrap())
}

async fn send_json(
    app: &Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let text = body.map(|value| value.to_string());
    let (status, response) = send(app, method, uri, text.as_deref()).await;
    let value = if response.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&response).unwrap()
    };
    (status, value)
}

async fn create_session(app: &Router, title: Option<&str>) -> String {
    let body = title.map(|title| json!({ "title": title }));
    let (status, value) = send_json(app, Method::POST, "/api/session", body).await;
    assert_eq!(status, StatusCode::OK);
    value["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn info_returns_name_and_version() {
    let (_kernel, app) = test_app().await;
    let (status, value) = send_json(&app, Method::GET, "/api/info", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(value["name"], "vulkara");
    assert_eq!(value["version"], env!("CARGO_PKG_VERSION"));
}

#[tokio::test]
async fn session_lifecycle() {
    let (_kernel, app) = test_app().await;
    let id = create_session(&app, Some("hello")).await;

    let (status, list) = send_json(&app, Method::GET, "/api/session", None).await;
    assert_eq!(status, StatusCode::OK);
    let sessions = list.as_array().unwrap();
    assert!(sessions.iter().any(|item| item["id"] == id.as_str()));

    let (status, snapshot) =
        send_json(&app, Method::GET, &format!("/api/session/{id}"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(snapshot["session"]["id"], id.as_str());
    assert_eq!(snapshot["session"]["title"], "hello");
    assert_eq!(snapshot["messages"], json!([]));

    let (status, missing) = send_json(&app, Method::GET, "/api/session/ses_missing", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(missing["error"].is_string());
}

#[tokio::test]
async fn create_session_accepts_empty_body() {
    let (_kernel, app) = test_app().await;
    let (status, response) = send(&app, Method::POST, "/api/session", None).await;
    assert_eq!(status, StatusCode::OK);
    let value: Value = serde_json::from_str(&response).unwrap();
    assert!(value["id"].is_string());
    assert!(value.get("title").is_none());

    let (status, _) = send(&app, Method::POST, "/api/session", Some("{")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn prompt_requires_text_and_maps_errors() {
    let (_kernel, app) = test_app().await;
    let id = create_session(&app, None).await;
    let uri = format!("/api/session/{id}/prompt");

    let (status, value) = send_json(&app, Method::POST, &uri, Some(json!({}))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(value["error"].is_string());

    // 默认配置没有模型，提交有效提示词应命中 ModelNotConfigured。
    let (status, value) = send_json(&app, Method::POST, &uri, Some(json!({ "text": "hi" }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(value["error"].as_str().unwrap().contains("model"));
}

#[tokio::test]
async fn prompt_unknown_session_is_not_found() {
    let (_kernel, app) = test_app().await;
    let (status, value) = send_json(
        &app,
        Method::POST,
        "/api/session/ses_missing/prompt",
        Some(json!({ "text": "hi" })),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(value["error"].is_string());
}

#[tokio::test]
async fn interrupt_is_idempotent() {
    let (_kernel, app) = test_app().await;
    let id = create_session(&app, None).await;
    let uri = format!("/api/session/{id}/interrupt");
    let (status, response) = send(&app, Method::POST, &uri, None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(response.is_empty());
}

#[tokio::test]
async fn permission_reply_maps_errors() {
    let (_kernel, app) = test_app().await;
    let id = create_session(&app, None).await;
    let base = format!("/api/session/{id}/permission");

    let (status, value) = send_json(
        &app,
        Method::POST,
        &format!("{base}/per_missing/reply"),
        Some(json!({ "reply": "maybe" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(value["error"].is_string());

    let (status, value) = send_json(
        &app,
        Method::POST,
        &format!("{base}/per_missing/reply"),
        Some(json!({ "reply": "once" })),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(value["error"].is_string());
}

#[tokio::test]
async fn unknown_route_returns_json_not_found() {
    let (_kernel, app) = test_app().await;
    let (status, value) = send_json(&app, Method::GET, "/api/nope", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(value["error"], "not found");
}

#[tokio::test]
async fn event_stream_emits_data_frame() {
    let (_kernel, app) = test_app().await;
    let request = Request::builder()
        .method(Method::GET)
        .uri("/api/event")
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "text/event-stream"
    );

    // 订阅已在返回响应前建立，此处的建会话事件必被本流收到。
    let id = create_session(&app, Some("sse")).await;
    let mut stream = response.into_body().into_data_stream();
    let chunk = tokio::time::timeout(std::time::Duration::from_secs(2), stream.next())
        .await
        .expect("等待事件超时")
        .expect("事件流提前结束")
        .expect("读取事件流失败");
    let frame = String::from_utf8(chunk.to_vec()).unwrap();
    assert!(frame.starts_with("data: {"), "unexpected frame: {frame}");
    assert!(frame.ends_with("\n\n"), "unexpected frame: {frame}");
    let payload = frame.trim_start_matches("data: ").trim_end().to_owned();
    let value: Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(value["type"], "session.created");
    assert_eq!(value["session"]["id"], id.as_str());
}

#[tokio::test]
async fn config_provider_and_model_endpoints() {
    let (_kernel, app) = test_app().await;

    let (status, entries) = send_json(&app, Method::GET, "/api/config", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(entries.is_array());

    let (status, shells) = send_json(&app, Method::GET, "/api/config/shell", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(shells.is_array());

    let patch = json!({
        "providers": {
            "acme": {
                "name": "Acme",
                "settings": { "baseURL": "http://127.0.0.1:9/v1" },
                "models": {
                    "m1": {
                        "name": "Model One",
                        "releaseDate": "2025-01-01",
                        "limit": { "context": 128000, "output": 4096 }
                    }
                }
            }
        }
    });
    let (status, body) = send(
        &app,
        Method::PATCH,
        "/api/experimental/config",
        Some(&patch.to_string()),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "body: {body}");
    assert!(body.is_empty());

    let (status, entries) = send_json(&app, Method::GET, "/api/config", None).await;
    assert_eq!(status, StatusCode::OK);
    let has_acme = entries.as_array().unwrap().iter().any(|entry| {
        entry.get("type") == Some(&json!("document"))
            && entry["info"]["providers"]["acme"]["name"] == "Acme"
    });
    assert!(has_acme, "config entries: {entries}");

    let (status, providers) = send_json(
        &app,
        Method::GET,
        "/api/provider?location%5Bdirectory%5D=%2Ftmp%2Fdemo",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(providers["location"]["directory"], "/tmp/demo");
    assert!(providers["location"].get("workspaceID").is_none());
    assert_eq!(providers["location"]["project"]["directory"], "/tmp/demo");
    let list = providers["data"].as_array().unwrap();
    let acme = list.iter().find(|item| item["id"] == "acme").unwrap();
    assert_eq!(acme["name"], "Acme");
    assert_eq!(acme["activation"], "enabled");

    let (status, provider) = send_json(&app, Method::GET, "/api/provider/acme", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(provider["data"]["id"], "acme");

    let (status, missing) = send_json(&app, Method::GET, "/api/provider/missing", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(missing["error"].as_str().unwrap().contains("missing"));

    let (status, models) = send_json(&app, Method::GET, "/api/model", None).await;
    assert_eq!(status, StatusCode::OK);
    let list = models["data"].as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["id"], "m1");
    assert_eq!(list[0]["providerID"], "acme");
    assert_eq!(list[0]["name"], "Model One");

    let (status, images) = send_json(&app, Method::GET, "/api/model?types=image", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(images["data"], json!([]));

    let (status, default) = send_json(&app, Method::GET, "/api/model/default", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(default["data"]["id"], "m1");

    // 删除 provider 后目录同步重建，查询返回 404。
    let (status, _) = send(
        &app,
        Method::PATCH,
        "/api/experimental/config",
        Some(r#"{"providers":{"acme":null}}"#),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send_json(&app, Method::GET, "/api/provider/acme", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, default) = send_json(&app, Method::GET, "/api/model/default", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(default["data"].is_null());
}

#[tokio::test]
async fn provider_models_failure_carries_kind() {
    let (_kernel, app) = test_app().await;
    let (status, value) = send_json(
        &app,
        Method::POST,
        "/api/experimental/provider/models",
        Some(json!({ "baseURL": "http://127.0.0.1:1/v1" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(value["kind"], "provider.models.connection");
    assert!(value["error"].is_string());
}

#[tokio::test]
async fn credential_lifecycle_endpoints() {
    let (_kernel, app) = test_app().await;

    let (status, list) = send_json(&app, Method::GET, "/api/credential", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list, json!({ "data": [] }));

    let (status, created) = send_json(
        &app,
        Method::POST,
        "/api/credential",
        Some(json!({
            "id": "cred_test",
            "integrationID": "acme",
            "label": "main",
            "value": { "type": "key", "key": "secret" }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(created["data"]["id"], "cred_test");
    assert_eq!(created["data"]["active"], true);
    assert_eq!(created["data"]["value"]["key"], "secret");

    let (status, conflict) = send_json(
        &app,
        Method::POST,
        "/api/credential",
        Some(json!({
            "id": "cred_test",
            "integrationID": "acme",
            "value": { "type": "key", "key": "other" }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(conflict["error"].is_string());

    let (status, body) = send(
        &app,
        Method::PATCH,
        "/api/credential/cred_test",
        Some(r#"{"label":"renamed"}"#),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "body: {body}");
    let (_, list) = send_json(&app, Method::GET, "/api/credential", None).await;
    assert_eq!(list["data"][0]["label"], "renamed");

    let (status, body) = send(&app, Method::POST, "/api/credential/cred_test/activate", None).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "body: {body}");

    let (status, body) = send(&app, Method::DELETE, "/api/credential/cred_test", None).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "body: {body}");
    let (_, list) = send_json(&app, Method::GET, "/api/credential", None).await;
    assert_eq!(list, json!({ "data": [] }));
}
