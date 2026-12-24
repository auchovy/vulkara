# 语音输入（speaker）

在会话输入框旁加一个麦克风按钮：本地 SenseVoiceSmall 实时识别，说话停顿 1 秒后自动修正并发送到当前会话，同时实时打断正在进行的回复。

## 使用

- 仅在会话页显示麦克风，切到其他会话或页面自动收起，切回自动恢复；按 `Esc` 退出。
- 模型和 Python 环境不随插件分发，默认从用户目录查找，可通过环境变量覆盖。

## 配置

- `SPEAKER_MODEL_DIR`：模型目录，默认 `~/.vulkara/models/sensevoice-small`
- `SPEAKER_PYTHON`：Python 解释器，默认 `~/.vulkara/speaker/.venv` 下的解释器
- `SPEAKER_LANGUAGE`：识别语言，默认 `zh`
- `SPEAKER_THREADS`：CPU 线程数，默认最多 4
- `SPEAKER_ITN`：是否启用数字与标点规整，默认开启
- `SPEAKER_BRIDGE`：自定义 `bridge/server.py` 路径（排查问题用）

## 构建

```sh
cd plugins/speaker
bun run build
bun run typecheck
bun run typecheck:gui
bun run pack
```
