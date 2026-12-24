# 语音输入（speaker）

在会话输入框旁加一个麦克风按钮：本地 SenseVoiceSmall 实时识别，说话停顿 1 秒后自动修正并发送到当前会话，同时实时打断正在进行的回复。

## 使用

- 仅在会话页显示麦克风，切到其他会话或页面自动收起，切回自动恢复；按 `Esc` 退出。
- 模型和 Python 环境不随插件分发，默认从用户目录查找，可通过环境变量覆盖。

## 配置

- `SPEAKER_MODEL_DIR`：模型目录，默认 `~/.vulkara/models/sensevoice-small`
- `SPEAKER_PYTHON`：Python 解释器，默认 `~/.vulkara/speaker/.venv` 下的解释器
- `SPEAKER_LANGUAGE`：识别语言，默认 `zh`

## 构建

```sh
cd plugins/speaker
bun run build
bun run typecheck
bun run typecheck:gui
bun run pack
```
