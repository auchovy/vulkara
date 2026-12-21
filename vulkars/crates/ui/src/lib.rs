//! Vulkara 的 GPUI 设计系统：主题 token 与基础控件。
//!
//! 配色和尺寸取自 `packages/ui/src/styles/tokens`。组件不直接写色值；新增 token 先落在
//! [`theme`]，再被各功能 crate 引用。

pub mod theme;
pub mod widgets;
