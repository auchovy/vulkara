//! 提供商设置分页（对应 `packages/app/src/settings/providers`）。

use gpui::{AnyElement, Context, IntoElement, prelude::*};

use ui::theme::Theme;

use crate::settings::Screen;

use super::{action_button, chip, empty_state, note, page_body, page_header, row, section};

const POPULAR_PROVIDERS: &[(&str, &str)] = &[
    ("OpenAI", "通过 API 密钥连接，使用 GPT 系列模型。"),
    ("Anthropic", "通过 API 密钥连接，使用 Claude 系列模型。"),
    ("Google Gemini", "通过 API 密钥连接，使用 Gemini 系列模型。"),
    (
        "OpenRouter",
        "通过单一 API 密钥访问多家模型提供商。",
    ),
];

pub(crate) fn render(_screen: &Screen, theme: &Theme, cx: &mut Context<Screen>) -> AnyElement {
    let popular_rows: Vec<AnyElement> = POPULAR_PROVIDERS
        .iter()
        .map(|(name, description)| {
            row(theme, *name, *description)
                .child(chip(theme, "未连接"))
                .into_any_element()
        })
        .collect();

    page_body(vec![
        page_header(theme, "提供商", "可在此处配置提供商设置。").into_any_element(),
        section(
            theme,
            Some("已连接的提供商"),
            vec![empty_state(
                theme,
                "没有已连接的提供商",
                "连接提供商后，可以在这里管理 API 密钥与账户。",
            )
            .into_any_element()],
        )
        .into_any_element(),
        section(theme, Some("热门提供商"), popular_rows).into_any_element(),
        action_button(
            theme,
            ("settings-providers-custom", 0),
            "添加自定义提供商",
            |_| {},
            cx,
        )
        .into_any_element(),
        note(
            theme,
            "提供商目录与凭据存储由主程序接入；此处展示入口与状态占位。",
        )
        .into_any_element(),
    ])
    .into_any_element()
}
