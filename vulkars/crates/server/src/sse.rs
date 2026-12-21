//! 把内核事件广播转成 SSE 响应。

use axum::body::Body;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::Response;
use futures_util::stream::unfold;
use kernel::Event;
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;

/// 构造持续转发内核事件的 SSE 响应。
pub fn event_response(receiver: broadcast::Receiver<Event>) -> Response {
    let stream = unfold(receiver, next_frame);
    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = StatusCode::OK;
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

/// 取下一条事件并编码成 `data: <JSON>\n\n` 帧；订阅滞后时跳过错过的区间。
async fn next_frame(
    mut receiver: broadcast::Receiver<Event>,
) -> Option<(
    Result<String, serde_json::Error>,
    broadcast::Receiver<Event>,
)> {
    loop {
        match receiver.recv().await {
            Ok(event) => return Some((encode_frame(&event), receiver)),
            Err(RecvError::Lagged(_)) => continue,
            Err(RecvError::Closed) => return None,
        }
    }
}

fn encode_frame(event: &Event) -> Result<String, serde_json::Error> {
    let payload = serde_json::to_string(event)?;
    Ok(format!("data: {payload}\n\n"))
}
