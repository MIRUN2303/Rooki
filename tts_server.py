"""Local TTS server - Piper ONNX (en_US-hfc_female-medium), CPU, no PyTorch."""

import io
import logging
import os
import sys
import threading
import time
import traceback
import urllib.request
import wave
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

try:
    from fastapi import FastAPI, Response
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import JSONResponse
    from pydantic import BaseModel
    from piper_tts import PiperVoice
    from piper_tts.config import SynthesisConfig
except ImportError as e:
    raise SystemExit("piper-tts not installed. Run tools\\setup.ps1 (installs piper-tts + voice).") from e

_HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = Path(_HERE) / "tools" / "models" / "piper"
VOICE_NAME = os.environ.get("ROOKI_TTS_VOICE", "en_US-hfc_female-medium").strip() or "en_US-hfc_female-medium"
HF_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main/"
VOICE_PATHS = {
    "en_US-hfc_female-medium": "en/en_US/hfc_female/medium/",
}
MAX_CHARS = 1200

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

voice = None
sample_rate = 22050
READY = False
STAGE = "starting"
_lock = threading.Lock()


def _set_stage(stage: str):
    global STAGE
    STAGE = stage
    logger.info(f"[stage] {stage}")


def voice_files(name: str) -> tuple[Path, Path]:
    return MODEL_DIR / f"{name}.onnx", MODEL_DIR / f"{name}.onnx.json"


def ensure_voice(name: str, download: bool = False) -> tuple[Path, Path]:
    if name not in VOICE_PATHS:
        raise ValueError(f"unknown voice {name!r}; supported: {', '.join(VOICE_PATHS)}")
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    onnx_path, json_path = voice_files(name)
    base = HF_BASE + VOICE_PATHS[name]
    for path, remote, min_size in (
        (onnx_path, f"{base}{name}.onnx", 10_000_000),
        (json_path, f"{base}{name}.onnx.json", 500),
    ):
        if path.is_file() and path.stat().st_size >= min_size:
            continue
        if not download:
            raise FileNotFoundError(f"{path.name} missing in {MODEL_DIR} (run tools\\setup.ps1)")
        tmp = path.with_suffix(path.suffix + ".part")
        logger.info(f"Downloading {remote} -> {path}")
        req = urllib.request.Request(remote, headers={"User-Agent": "rooki-tts"})
        with urllib.request.urlopen(req, timeout=60) as resp, open(tmp, "wb") as f:
            while chunk := resp.read(1024 * 1024):
                f.write(chunk)
        if tmp.stat().st_size < min_size:
            tmp.unlink(missing_ok=True)
            raise OSError(f"downloaded {path.name} is too small")
        tmp.replace(path)
    return onnx_path, json_path


def load_voice():
    global voice, sample_rate, READY
    try:
        _set_stage("loading_weights")
        onnx_path, json_path = ensure_voice(VOICE_NAME, download=False)
        v = PiperVoice.load(str(onnx_path), config_path=str(json_path))
        sample_rate = int(v.config.sample_rate)
        _set_stage("warming_inference")
        chunks = list(v.synthesize("Ready.", SynthesisConfig()))
        if not chunks or not any(len(c.audio_int16_array) for c in chunks):
            raise RuntimeError("warmup produced no audio")
        voice = v
        _set_stage("ready")
        READY = True
        logger.info(f"[stage] ready - {VOICE_NAME} @ {sample_rate} Hz")
    except Exception as e:
        logger.error(f"TTS load failed: {e}")
        logger.error(traceback.format_exc())
        _set_stage("load_failed")


@app.on_event("startup")
async def startup_event():
    threading.Thread(target=load_voice, daemon=True).start()


@app.get("/health")
async def health():
    loading = voice is None
    ok = not loading and READY
    status = "ok" if ok else ("failed" if STAGE == "load_failed" else "loading")
    return JSONResponse(
        {"status": status, "ready": ok, "stage": STAGE, "engine": "piper-onnx", "voice": VOICE_NAME, "sample_rate": sample_rate},
        status_code=200 if ok else 503,
    )


class SpeakRequest(BaseModel):
    input: str
    voice: str | None = None
    speed: float = 1.0


def synthesize_wav(text: str, speed: float) -> bytes:
    text = " ".join(text.split()).strip()
    if not text:
        raise ValueError("empty input")
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS]
    speed = max(0.6, min(1.5, float(speed or 1.0)))
    cfg = SynthesisConfig(length_scale=1.0 / speed)
    chunks = list(voice.synthesize(text, cfg))
    pcm = b"".join(c.audio_int16_bytes for c in chunks)
    if not pcm:
        raise RuntimeError("no audio produced")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(pcm)
    return buf.getvalue()


@app.post("/v1/audio/speech")
async def speech(req: SpeakRequest):
    if voice is None or not READY:
        return JSONResponse({"error": "TTS model not loaded"}, status_code=503)
    if not req.input or not req.input.strip():
        return JSONResponse({"error": "input is required"}, status_code=400)
    t0 = time.time()
    try:
        with _lock:
            wav = synthesize_wav(req.input, req.speed)
    except ValueError as e:
        return JSONResponse({"error": str(e)}, status_code=400)
    except Exception as e:
        logger.error(f"TTS failed: {e}")
        logger.error(traceback.format_exc())
        return JSONResponse({"error": f"TTS failed: {e}"}, status_code=500)
    logger.info(f"TTS {len(req.input)} chars -> {len(wav)} bytes in {time.time() - t0:.2f}s")
    return Response(content=wav, media_type="audio/wav", headers={"Cache-Control": "no-store"})


if __name__ == "__main__":
    if "--download-models" in sys.argv[1:]:
        onnx_path, json_path = ensure_voice(VOICE_NAME, download=True)
        print(f"voice: {VOICE_NAME}\n{onnx_path}\n{json_path}")
        print(f"Piper voice verified in {MODEL_DIR}")
        sys.exit(0)
    import urllib.request as _ur
    try:
        with _ur.urlopen("http://127.0.0.1:8767/health", timeout=2):
            print("[tts] server already answering on :8767 - reusing it, exiting cleanly")
            sys.exit(0)
    except Exception:
        pass
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8767, log_level="info")
