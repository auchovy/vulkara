//! Vulkara 的共享领域类型与服务端协议（对应 `packages/schema` 和 `packages/protocol`）。
//!
//! 这里只放跨进程、跨模块共用的数据定义，不依赖 GPUI、存储或桌面平台层。
pub mod account;
pub mod agent;
pub mod config;
pub mod credential;
pub mod error;
pub mod event;
pub mod id;
pub mod location;
pub mod message;
pub mod model;
pub mod permission;
pub mod provider;
pub mod server;
pub mod session;
pub mod settings;
pub mod workspace;
