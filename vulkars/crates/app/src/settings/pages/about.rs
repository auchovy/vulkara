//! 关于设置分页（对应 `packages/app/src/settings/about/about.tsx`）。

use gpui::{AnyElement, Context, FontWeight, IntoElement, div, prelude::*, px};

use ui::theme::Theme;

use crate::settings::Screen;

use super::{chip, note, page_body, page_header, row, section};

pub(crate) fn render(_screen: &Screen, theme: &Theme, _cx: &mut Context<Screen>) -> AnyElement {
    let version = row(
        theme,
        "版本信息",
        "当前安装的 Vulkara 版本。",
    )
    .child(chip(theme, concat!("Vulkara ", env!("CARGO_PKG_VERSION"))));

    let license = row(theme, "许可证", "采用 MIT 许可证发布。").child(chip(theme, "MIT"));

    let feedback = row(
        theme,
        "问题反馈",
        "遇到问题时，请前往项目仓库提交反馈。",
    )
    .child(chip(theme, "GitHub"));

    let intro = div()
        .w_full()
        .flex()
        .flex_col()
        .gap(px(6.))
        .child(
            div()
                .text_size(px(14.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(theme.colors.text_base)
                .child("开源 AI Agent 客户端"),
        )
        .child(
            div()
                .text_size(px(12.))
                .line_height(gpui::relative(1.5))
                .text_color(theme.colors.text_secondary)
                .child("连接你的模型、工具与项目，在一个桌面工作区里与 AI Agent 协作。"),
        )
        .child(
            div()
                .text_size(px(12.))
                .line_height(gpui::relative(1.5))
                .text_color(theme.colors.text_muted)
                .child("支持多服务端、项目工作区、会话管理与插件扩展，并可接入你自己的模型服务。"),
        );

    page_body(vec![
        page_header(theme, "关于", "开源 AI Agent 客户端").into_any_element(),
        section(
            theme,
            Some("版本信息"),
            vec![version.into_any_element(), license.into_any_element()],
        )
        .into_any_element(),
        section(theme, Some("产品"), vec![intro.into_any_element()]).into_any_element(),
        section(theme, Some("反馈"), vec![feedback.into_any_element()]).into_any_element(),
        note(theme, "作者：Luo TianSheng · © Luo TianSheng").into_any_element(),
    ])
    .into_any_element()
}
