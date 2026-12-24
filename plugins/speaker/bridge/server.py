#!/usr/bin/env python3
"""SenseVoiceSmall 常驻转写服务，供 Vulkara speaker 插件调用。

由桌面客户端主进程拉起，只监听本机：
  WS   /ws?language=zh   接收 16kHz 单声道 float32 PCM（二进制帧），推送 partial / final / done
  GET  /health           返回 ok 与模型目录

模型不随插件分发：--model-dir 或 SPEAKER_MODEL_DIR 指定，默认 ~/.vulkara/models/sensevoice-small。
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import signal
import time
from collections import deque
from pathlib import Path

import numpy as np
import sherpa_onnx
from aiohttp import WSMsgType, web

SAMPLE_RATE = 16000
LANGUAGES = ("auto", "zh", "en", "ja", "ko", "yue")
DEFAULT_MODEL_DIR = Path(os.environ.get("SPEAKER_MODEL_DIR", str(Path.home() / ".vulkara" / "models" / "sensevoice-small")))
PARTIAL_INTERVAL = 0.15
MIN_PARTIAL_SECONDS = 0.2
VAD_MIN_SILENCE = 1.0


def env_int(name: str, default: int) -> int:
    try:
        return max(1, int(os.environ.get(name, default)))
    except ValueError:
        return default


THREADS = env_int("SPEAKER_THREADS", min(4, os.cpu_count() or 4))
USE_ITN = os.environ.get("SPEAKER_ITN", "1").strip().lower() not in ("0", "false", "no", "off")


def recognize(recognizer: sherpa_onnx.OfflineRecognizer, samples: np.ndarray | list[float]):
    samples = np.asarray(samples, dtype=np.float32)
    if samples.size == 0:
        return None
    stream = recognizer.create_stream()
    stream.accept_waveform(SAMPLE_RATE, samples)
    recognizer.decode_stream(stream)
    return stream.result


def clean_lang(result) -> str:
    return (getattr(result, "lang", "") or "?").strip("<>|")


def build_vad(model_dir: Path, min_silence: float) -> sherpa_onnx.VoiceActivityDetector:
    config = sherpa_onnx.VadModelConfig(
        silero_vad=sherpa_onnx.SileroVadModelConfig(
            model=str(model_dir / "silero_vad.onnx"),
            threshold=0.5,
            min_silence_duration=min_silence,
            min_speech_duration=0.25,
            window_size=512,
            max_speech_duration=10.0,  # 限制单段长度，避免长句反复重识别拖慢实时预览
        ),
        sample_rate=SAMPLE_RATE,
        num_threads=2,
    )
    return sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=30)


class Engine:
    def __init__(self, model_dir: Path, provider: str = "cpu"):
        self.model_dir = model_dir
        self.provider = provider
        self.recognizers: dict[str, sherpa_onnx.OfflineRecognizer] = {}
        self.lock = asyncio.Lock()

    async def transcribe(self, language: str, samples: np.ndarray):
        async with self.lock:
            recognizer = await asyncio.to_thread(self.recognizer, language)
            return await asyncio.to_thread(recognize, recognizer, samples)

    def recognizer(self, language: str):
        if language not in self.recognizers:
            self.recognizers[language] = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=str(self.model_dir / "model.int8.onnx"),
                tokens=str(self.model_dir / "tokens.txt"),
                num_threads=THREADS,
                use_itn=USE_ITN,
                language=language,
                provider=self.provider,
            )
        return self.recognizers[language]


class Pipeline:
    """识别在后台流水线执行，音频接收不被推理阻塞。

    final 立即转写并推送，partial 识别完成后才安排下一次，
    所以推理慢时自动降低预览频率，接收端也不会积压。
    """

    def __init__(self, engine: Engine, language: str, ws: web.WebSocketResponse):
        self.engine = engine
        self.language = language
        self.ws = ws
        self.items: deque = deque()
        self.wakeup = asyncio.Event()
        self.partial_seq = 0
        self.partial_ready_at = 0.0

    @property
    def can_partial(self) -> bool:
        return time.monotonic() >= self.partial_ready_at

    def submit_partial(self, samples: np.ndarray) -> None:
        self.partial_seq += 1
        self.partial_ready_at = math.inf
        self.items.append(("partial", (self.partial_seq, samples)))
        self.wakeup.set()

    def submit_final(self, samples: np.ndarray) -> None:
        self.partial_seq += 1
        self.partial_ready_at = math.inf
        self.items.append(("final", samples))
        self.wakeup.set()

    def submit_done(self) -> None:
        self.items.append(("done", None))
        self.wakeup.set()

    async def run(self) -> None:
        try:
            while True:
                if not self.items:
                    self.wakeup.clear()
                    await self.wakeup.wait()
                    continue
                kind, payload = self.items.popleft()
                if kind == "done":
                    await self.ws.send_json({"type": "done"})
                    continue
                if kind == "partial":
                    seq, samples = payload
                    if seq != self.partial_seq:
                        continue
                    result = await self.engine.transcribe(self.language, samples)
                    if seq != self.partial_seq:
                        continue
                    text = result.text.strip() if result is not None else ""
                    if text:
                        await self.ws.send_json({"type": "partial", "text": text, "lang": clean_lang(result)})
                    self.partial_ready_at = time.monotonic() + PARTIAL_INTERVAL
                    continue
                result = await self.engine.transcribe(self.language, payload)
                text = result.text.strip() if result is not None else ""
                if text:
                    await self.ws.send_json({"type": "final", "text": text, "lang": clean_lang(result)})
                self.partial_ready_at = time.monotonic()
        except (ConnectionError, RuntimeError):
            pass  # 客户端在识别中途断开


def take_segments(vad) -> list[np.ndarray]:
    segments = []
    while not vad.empty():
        segments.append(np.asarray(vad.front.samples, dtype=np.float32))
        vad.pop()
    return segments


def is_flush(data: str | bytes) -> bool:
    try:
        return json.loads(data).get("type") == "flush"
    except (ValueError, AttributeError):
        return False


async def handle_ws(request: web.Request) -> web.WebSocketResponse:
    language = request.query.get("language", request.app[LANGUAGE_KEY])
    if language not in LANGUAGES:
        language = request.app[LANGUAGE_KEY]
    ws = web.WebSocketResponse(heartbeat=30)
    await ws.prepare(request)
    engine: Engine = request.app[ENGINE_KEY]
    model_dir: Path = request.app[MODEL_DIR_KEY]
    vad = build_vad(model_dir, VAD_MIN_SILENCE)
    pipeline = Pipeline(engine, language, ws)
    worker = asyncio.create_task(pipeline.run())

    try:
        async for msg in ws:
            if msg.type == WSMsgType.BINARY:
                vad.accept_waveform(np.frombuffer(msg.data, dtype=np.float32))
                for samples in take_segments(vad):
                    pipeline.submit_final(samples)
                if pipeline.can_partial:
                    current = np.asarray(vad.current_segment.samples, dtype=np.float32)
                    if current.size >= int(SAMPLE_RATE * MIN_PARTIAL_SECONDS):
                        pipeline.submit_partial(current)
            elif msg.type == WSMsgType.TEXT and is_flush(msg.data):
                vad.flush()
                for samples in take_segments(vad):
                    pipeline.submit_final(samples)
                pipeline.submit_done()
            elif msg.type == WSMsgType.ERROR:
                break
    except (ConnectionError, RuntimeError):
        pass
    finally:
        worker.cancel()
        try:
            await worker
        except asyncio.CancelledError:
            pass
    return ws


async def health(request: web.Request) -> web.Response:
    return web.json_response(
        {
            "ok": True,
            "modelDir": str(request.app[MODEL_DIR_KEY]),
            "languages": list(LANGUAGES),
        }
    )


ENGINE_KEY = web.AppKey("engine", Engine)
MODEL_DIR_KEY = web.AppKey("model_dir", Path)
LANGUAGE_KEY = web.AppKey("language", str)


async def amain(args) -> None:
    model_dir = args.model_dir
    for name in ("model.int8.onnx", "tokens.txt", "silero_vad.onnx"):
        if not (model_dir / name).is_file():
            raise SystemExit(f"missing model file: {model_dir / name}")

    engine = Engine(model_dir, args.provider)
    # 启动时预热默认语言模型，保证点击后的第一个请求不需要等权重加载。
    await asyncio.to_thread(engine.recognizer, args.language)

    app = web.Application()
    app[ENGINE_KEY] = engine
    app[MODEL_DIR_KEY] = model_dir
    app[LANGUAGE_KEY] = args.language
    app.router.add_get("/ws", handle_ws)
    app.router.add_get("/health", health)

    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, args.host, args.port)
    await site.start()
    print(f"READY http://{args.host}:{args.port}", flush=True)

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    try:
        loop.add_signal_handler(signal.SIGINT, stop.set)
        loop.add_signal_handler(signal.SIGTERM, stop.set)
    except NotImplementedError:
        signal.signal(signal.SIGINT, lambda *_: loop.call_soon_threadsafe(stop.set))
        signal.signal(signal.SIGTERM, lambda *_: loop.call_soon_threadsafe(stop.set))
    await stop.wait()
    await runner.cleanup()


def main() -> None:
    parser = argparse.ArgumentParser(description="SenseVoiceSmall 常驻转写服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--model-dir", type=Path, default=DEFAULT_MODEL_DIR)
    parser.add_argument("--provider", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--language", default="zh", choices=LANGUAGES)
    args = parser.parse_args()
    asyncio.run(amain(args))


if __name__ == "__main__":
    main()
