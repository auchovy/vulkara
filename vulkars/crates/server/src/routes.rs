//! 路由表：把 HTTP 方法与路径映射到 handler。

use axum::Router;
use axum::routing::{get, post};
use kernel::Kernel;

use crate::handlers;

/// 构建绑定到指定内核的 HTTP 路由器。
pub fn router(kernel: Kernel) -> Router {
    Router::new()
        .route("/api/info", get(handlers::info))
        .route(
            "/api/session",
            get(handlers::list_sessions).post(handlers::create_session),
        )
        .route("/api/session/{session_id}", get(handlers::get_session))
        .route(
            "/api/session/{session_id}/prompt",
            post(handlers::submit_prompt),
        )
        .route(
            "/api/session/{session_id}/interrupt",
            post(handlers::interrupt),
        )
        .route(
            "/api/session/{session_id}/permission/{request_id}/reply",
            post(handlers::reply_permission),
        )
        .route("/api/event", get(handlers::events))
        .fallback(handlers::not_found)
        .with_state(kernel)
}
