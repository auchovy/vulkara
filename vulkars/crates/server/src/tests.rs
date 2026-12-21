//! 传输层集成测试：直接对路由器发请求，不占用真实端口。

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use futures_util::StreamExt;
use kernel::{Kernel, KernelConfig};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn test_app() -> (Kernel, Router) {
    let kernel = Kernel::new(KernelConfig::default()).await.unwrap();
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
