//! 后端 HTTP/SSE 传输层（对应 `packages/server`）。
//!
//! 这里只做协议适配：把请求转成 `kernel` 命令或只读查询，把 `kernel` 事件
//! 转成 SSE 帧。不得持有模型客户端、工具实现或直接发起外部调用。

pub mod config;
mod error;
mod handlers;
mod location;
mod routes;
mod sse;

#[cfg(test)]
mod tests;

use std::io;

use kernel::Kernel;
use tokio::net::TcpListener;

/// 构建绑定到指定内核的 HTTP 路由器。
pub fn router(kernel: Kernel) -> axum::Router {
    routes::router(kernel)
}

/// 在给定监听器上提供 HTTP 服务，直到服务退出。
pub async fn serve(listener: TcpListener, kernel: Kernel) -> io::Result<()> {
    axum::serve(listener, router(kernel)).await
}
