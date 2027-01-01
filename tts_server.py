"""Local TTS server - Piper ONNX voices (English), CPU, no PyTorch."""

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
    raise SystemExit("piper-tts not installed. Run tools\\setup.ps1 (installs piper-tts + voices).") from e

_HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = Path(_HERE) / "tools" / "models" / "piper"
VOICE_PREF = MODEL_DIR / ".default_voice"
DEFAULT_VOICE = "en_US-hfc_female-medium"
VOICE_NAME = os.environ.get("ROOKI_TTS_VOICE", DEFAULT_VOICE).strip() or DEFAULT_VOICE
HF_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main/"
# id -> (remote path, label, description)
VOICES = {
    "en_US-hfc_female-medium": ("en/en_US/hfc_female/medium/", "HFC Female", "US female · warm and natural"),
    "en_US-amy-medium": ("en/en_US/amy/medium/", "Amy", "US female · bright and upbeat"),
    "en_US-lessac-medium": ("en/en_US/lessac/medium/", "Lessac", "US female · clear narrator"),
    "en_GB-alba-medium": ("en/en_GB/alba/medium/", "Alba", "Scottish female · soft accent"),
    "en_US-ryan-high": ("en/en_US/ryan/high/", "Ryan", "US male · deep, high quality"),
    "en_US-hfc_male-medium": ("en/en_US/hfc_male/medium/", "HFC Male", "US male · warm and natural"),
    "en_US-joe-medium": ("en/en_US/joe/medium/", "Joe", "US male · casual"),
    "en_GB-alan-medium": ("en/en_GB/alan/medium/", "Alan", "UK male · calm British"),
}
MAX_CHARS = 1200

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

loaded: dict[str, PiperVoice] = {}
sample_rates: dict[str, int] = {}


def saved_default_voice() -> str | None:
    try:
        name = VOICE_PREF.read_text(encoding="utf-8").strip()
        return name if name in VOICES else None
    except OSError:
        return None


def remember_default_voice(name: str) -> None:
    try:
        MODEL_DIR.mkdir(parents=True, exist_ok=True)
        VOICE_PREF.write_text(name, encoding="utf-8")
    except OSError as e:
        logger.warning(f"could not persist default voice: {e}")


default_voice = saved_default_voice() or (VOICE_NAME if VOICE_NAME in VOICES else DEFAULT_VOICE)
READY = False
STAGE = "starting"
_lock = threading.Lock()


def _set_stage(stage: str):
    global STAGE
    STAGE = stage
    logger.info(f"[stage] {stage}")


def voice_files(name: str) -> tuple[Path, Path]:
    return MODEL_DIR / f"{name}.onnx", MODEL_DIR / f"{name}.onnx.json"


def voice_installed(name: str) -> bool:
    if name not in VOICES:
        return False
    onnx_path, json_path = voice_files(name)
    return onnx_path.is_file() and onnx_path.stat().st_size >= 10_000_000 and json_path.is_file() and json_path.stat().st_size >= 500


def ensure_voice(name: str, download: bool = False) -> tuple[Path, Path]:
    if name not in VOICES:
        raise ValueError(f"unknown voice {name!r}; supported: {', '.join(VOICES)}")
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    onnx_path, json_path = voice_files(name)
    base = HF_BASE + VOICES[name][0]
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
        with urllib.request.urlopen(req, timeout=180) as resp, open(tmp, "wb") as f:
            while chunk := resp.read(1024 * 1024):
                f.write(chunk)
        if tmp.stat().st_size < min_size:
            tmp.unlink(missing_ok=True)
            raise OSError(f"downloaded {path.name} is too small")
        tmp.replace(path)
    return onnx_path, json_path


def get_voice(name: str) -> tuple[PiperVoice, int]:
    if name not in VOICES:
        raise ValueError(f"unknown voice {name!r}")
    v = loaded.get(name)
    if v is not None:
        return v, sample_rates[name]
    onnx_path, json_path = ensure_voice(name, download=False)
    v = PiperVoice.load(str(onnx_path), config_path=str(json_path))
    sr = int(v.config.sample_rate)
    loaded[name] = v
    sample_rates[name] = sr
    return v, sr


def load_default_voice():
    global READY, default_voice
    try:
        _set_stage("loading_weights")
        if not voice_installed(default_voice):
            installed = [n for n in VOICES if voice_installed(n)]
            if not installed:
                raise FileNotFoundError(f"no Piper voice installed in {MODEL_DIR} (run tools\\setup.ps1)")
            default_voice = installed[0]
        v, sr = get_voice(default_voice)
        _set_stage("warming_inference")
        chunks = list(v.synthesize("Ready.", SynthesisConfig()))
        if not chunks or not any(len(c.audio_int16_array) for c in chunks):
            raise RuntimeError("warmup produced no audio")
        _set_stage("ready")
        READY = True
        logger.info(f"[stage] ready - {default_voice} @ {sr} Hz")
    except Exception as e:
        logger.error(f"TTS load failed: {e}")
        logger.error(traceback.format_exc())
        _set_stage("load_failed")


@app.on_event("startup")
async def startup_event():
    threading.Thread(target=load_default_voice, daemon=True).start()


@app.get("/health")
async def health():
    loading = not READY
    ok = READY and bool(loaded)
    status = "ok" if ok else ("failed" if STAGE == "load_failed" else "loading")
    return JSONResponse(
        {
            "status": status,
            "ready": ok,
            "stage": STAGE,
            "engine": "piper-onnx",
            "voice": default_voice,
            "sample_rate": sample_rates.get(default_voice, 22050),
            "installed": [n for n in VOICES if voice_installed(n)],
        },
        status_code=200 if ok else 503,
    )


@app.get("/v1/voices")
async def list_voices():
    return {
        "default": default_voice,
        "voices": [
            {"id": name, "label": meta[1], "description": meta[2], "installed": voice_installed(name)}
            for name, meta in VOICES.items()
        ],
    }


class DefaultVoiceRequest(BaseModel):
    voice: str


@app.post("/v1/default-voice")
async def set_default_voice(req: DefaultVoiceRequest):
    global default_voice
    name = req.voice.strip()
    if name not in VOICES:
        return JSONResponse({"error": f"unknown voice {name!r}"}, status_code=400)
    if not voice_installed(name):
        return JSONResponse({"error": f"voice {name!r} is not installed"}, status_code=404)
    default_voice = name
    remember_default_voice(name)
    return {"ok": True, "default": name}


class SpeakRequest(BaseModel):
    input: str
    voice: str | None = None
    speed: float = 1.0


def synthesize_wav(voice_name: str, text: str, speed: float) -> bytes:
    text = " ".join(text.split()).strip()
    if not text:
        raise ValueError("empty input")
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS]
    speed = max(0.6, min(1.5, float(speed or 1.0)))
    v, sr = get_voice(voice_name)
    cfg = SynthesisConfig(length_scale=1.0 / speed)
    chunks = list(v.synthesize(text, cfg))
    pcm = b"".join(c.audio_int16_bytes for c in chunks)
    if not pcm:
        raise RuntimeError("no audio produced")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm)
    return buf.getvalue()


@app.post("/v1/audio/speech")
async def speech(req: SpeakRequest):
    if not READY:
        return JSONResponse({"error": "TTS model not loaded"}, status_code=503)
    if not req.input or not req.input.strip():
        return JSONResponse({"error": "input is required"}, status_code=400)
    voice_name = (req.voice or default_voice).strip() or default_voice
    if voice_name not in VOICES:
        return JSONResponse({"error": f"unknown voice {voice_name!r}"}, status_code=400)
    if not voice_installed(voice_name):
        return JSONResponse({"error": f"voice {voice_name!r} is not installed"}, status_code=404)
    t0 = time.time()
    try:
        with _lock:
            wav = synthesize_wav(voice_name, req.input, req.speed)
    except ValueError as e:
        return JSONResponse({"error": str(e)}, status_code=400)
    except Exception as e:
        logger.error(f"TTS failed: {e}")
        logger.error(traceback.format_exc())
        return JSONResponse({"error": f"TTS failed: {e}"}, status_code=500)
    logger.info(f"TTS [{voice_name}] {len(req.input)} chars -> {len(wav)} bytes in {time.time() - t0:.2f}s")
    return Response(content=wav, media_type="audio/wav", headers={"Cache-Control": "no-store"})


if __name__ == "__main__":
    if "--download-models" in sys.argv[1:]:
        for name in VOICES:
            onnx_path, json_path = ensure_voice(name, download=True)
            print(f"voice: {name}\n{onnx_path}\n{json_path}")
        print(f"Piper voices verified in {MODEL_DIR}")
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
