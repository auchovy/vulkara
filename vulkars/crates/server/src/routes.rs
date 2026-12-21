//! 路由表：把 HTTP 方法与路径映射到 handler。

use axum::Router;
use axum::routing::{get, patch, post};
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
        .route("/api/config", get(handlers::get_config))
        .route("/api/config/shell", get(handlers::list_shells))
        .route(
            "/api/experimental/config",
            patch(handlers::update_config),
        )
        .route("/api/provider", get(handlers::list_providers))
        .route("/api/provider/{provider_id}", get(handlers::get_provider))
        .route(
            "/api/experimental/provider/models",
            post(handlers::list_provider_models),
        )
        .route("/api/model", get(handlers::list_models))
        .route("/api/model/default", get(handlers::default_model))
        .route(
            "/api/credential",
            get(handlers::list_credentials).post(handlers::create_credential),
        )
        .route(
            "/api/credential/{credential_id}",
            patch(handlers::update_credential).delete(handlers::delete_credential),
        )
        .route(
            "/api/credential/{credential_id}/activate",
            post(handlers::activate_credential),
        )
        .fallback(handlers::not_found)
        .with_state(kernel)
}
