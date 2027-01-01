"""Local STT server - old TinyASR ONNX (onnx-asr, en-ru-uk int4), English-only."""

import logging
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import traceback

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

_HERE = os.path.dirname(os.path.abspath(__file__))
os.environ.setdefault("HF_HOME", os.path.join(_HERE, "tools", "models", "hf"))

FFMPEG = os.path.join(_HERE, "tools", "sona", "ffmpeg.exe")
logger.info(f"_HERE: {_HERE}")
logger.info(f"Bundled FFmpeg: {FFMPEG}")
logger.info(f"FFmpeg exists: {os.path.isfile(FFMPEG)}")
if not os.path.isfile(FFMPEG):
    FFMPEG = shutil.which("ffmpeg") or "ffmpeg"
    logger.warning(f"Bundled ffmpeg not found, using system ffmpeg: {FFMPEG}")
FFMPEG = os.path.abspath(FFMPEG)
logger.info(f"Using FFMPEG at: {FFMPEG}")

import numpy as np
import soundfile as sf
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

try:
    import onnx_asr
except ImportError as e:
    raise SystemExit('onnx-asr not installed. Run tools\\setup.ps1 (installs onnx-asr[cpu,hub]).') from e

MODEL_REPO = "istupakov/tinyasr-onnx"
MODEL_SUBFOLDER = "en-ru-uk"
MODEL_QUANT = "int4"
MODEL_LABEL = f"tinyasr-onnx/{MODEL_SUBFOLDER}-{MODEL_QUANT}"
LANGUAGE = os.environ.get("TINYASR_LANG", "en").strip().lower() or "en"
if LANGUAGE not in ("en", "ru", "uk"):
    LANGUAGE = "en"
# English-only for now; the old model also knows ru/uk behind ROOKI_STT_ENGLISH_ONLY=0.
ENGLISH_ONLY = os.environ.get("ROOKI_STT_ENGLISH_ONLY", "1").strip() != "0"
ALLOWED_LANGS = ("en",) if ENGLISH_ONLY else ("en", "ru", "uk")
THREADS = max(1, min(4, os.cpu_count() or 1))

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

asr_model = None
STAGE = "starting"          # starting -> loading_weights -> warming_inference -> ready
READY = False
_infer_lock = threading.Lock()


def _set_stage(s: str):
    global STAGE
    STAGE = s
    logger.info(f"[stage] {s}")


def load_model():
    os.makedirs(os.environ["HF_HOME"], exist_ok=True)
    return onnx_asr.load_model(MODEL_REPO, subfolder=MODEL_SUBFOLDER, quantization=MODEL_QUANT)


@app.on_event("startup")
async def startup_event():
    global asr_model
    try:
        _set_stage("loading_weights")
        last_err = None
        for attempt in range(1, 4):
            try:
                logger.info(f"Loading TinyASR model (attempt {attempt}/3) ...")
                asr_model = load_model()
                break
            except Exception as e:
                last_err = e
                logger.warning(f"Model load attempt {attempt} failed: {e}")
                import time as _t
                _t.sleep(2)
        if asr_model is None:
            raise last_err or RuntimeError("Model load failed")
        logger.info("Model loaded successfully")

        def _warmup():
            global READY
            try:
                _set_stage("warming_inference")
                silence = np.zeros(16000, dtype=np.float32)
                asr_model.recognize(silence, language=LANGUAGE)
                _set_stage("ready")
                READY = True
                logger.info("[stage] ready - warmup transcription OK")
            except Exception as e:
                logger.error(f"Warmup failed: {e}")
                logger.error(traceback.format_exc())
                _set_stage("warmup_failed")

        threading.Thread(target=_warmup, daemon=True).start()
    except Exception as e:
        logger.error(f"Failed to load TinyASR model: {e}")
        logger.error(traceback.format_exc())
        _set_stage("load_failed")


@app.get("/health")
async def health():
    loading = asr_model is None
    ok = not loading and READY
    status = "ok" if ok else ("failed" if STAGE in ("load_failed", "warmup_failed") else "loading")
    body = {
        "status": status,
        "ready": ok,
        "stage": STAGE,
        "model": MODEL_LABEL,
        "mode": LANGUAGE if ENGLISH_ONLY else "auto",
        "languages": list(ALLOWED_LANGS),
        "threads": THREADS,
    }
    return JSONResponse(body, status_code=200 if ok else 503)


def convert_webm_to_pcm16k(webm: bytes) -> np.ndarray:
    """Convert webm audio to 16kHz mono float32 PCM using ffmpeg."""
    if not webm:
        raise ValueError("empty audio data")

    with tempfile.NamedTemporaryFile(suffix=".webm", delete=False) as f:
        f.write(webm)
        ip = f.name

    op = ip.replace(".webm", ".wav")
    try:
        cmd = [FFMPEG, "-y", "-i", ip, "-ar", "16000", "-ac", "1", "-f", "wav", op]
        subprocess.run(cmd, check=True, capture_output=True, timeout=30)
        logger.info(f"FFmpeg conversion successful: {len(webm)} bytes -> WAV")
        audio, sr = sf.read(op, dtype="float32")
        logger.info(f"Audio after ffmpeg: shape={audio.shape}, sr={sr}")

        if audio.ndim == 2 and audio.shape[1] == 2:
            logger.warning("Audio is stereo after ffmpeg, converting to mono")
            audio = audio.mean(axis=1)
            logger.info(f"Converted to mono: shape={audio.shape}")
        elif audio.ndim == 2 and audio.shape[1] > 1:
            logger.warning(f"Audio has {audio.shape[1]} channels, converting to mono")
            audio = audio.mean(axis=1)
            logger.info(f"Converted to mono: shape={audio.shape}")

        if sr != 16000:
            logger.warning(f"Sample rate is {sr}, expected 16000")

        return audio
    except subprocess.TimeoutExpired:
        logger.error("FFmpeg conversion timeout")
        raise ValueError("Audio conversion timeout")
    except subprocess.CalledProcessError as e:
        stderr = e.stderr.decode(errors="replace") if e.stderr else "unknown"
        logger.error(f"FFmpeg error: {stderr}")
        raise ValueError(f"Audio conversion failed: {stderr}")
    finally:
        for p in (ip, op):
            try:
                if os.path.exists(p):
                    os.unlink(p)
            except OSError:
                pass


@app.post("/v1/audio/transcriptions")
async def transcribe(
    file: UploadFile = File(...),
    model: str = Form(MODEL_LABEL),
    language: str | None = Form(None),
):
    try:
        data = await file.read()
        logger.info(f"Received audio file: {file.filename}, size: {len(data)} bytes")

        # keep the LAST utterance on disk for capture-side diagnosis
        try:
            dump = os.path.join(_HERE, "tools", "last_utterance.webm")
            with open(dump, "wb") as f:
                f.write(data)
        except OSError:
            pass

        if not data:
            return JSONResponse({"text": "", "language": "", "error": "Empty audio file"}, status_code=400)

        if asr_model is None:
            return JSONResponse(
                {"text": "", "language": "", "error": "STT model not loaded"},
                status_code=503,
            )

        lang_req = (language or LANGUAGE).strip().lower() or LANGUAGE
        if lang_req not in ALLOWED_LANGS:
            return JSONResponse(
                {
                    "text": "",
                    "language": "",
                    "error": f"Unsupported language {lang_req!r}; supported: {', '.join(ALLOWED_LANGS)}",
                },
                status_code=400,
            )

        try:
            audio_data = convert_webm_to_pcm16k(data)
        except Exception as e:
            logger.error(f"Audio conversion failed: {e}")
            return JSONResponse(
                {"text": "", "language": "", "error": f"Audio conversion failed: {e}"},
                status_code=500,
            )

        if audio_data.size == 0:
            logger.warning("Empty audio data after conversion")
            return JSONResponse({"text": "", "language": "", "error": "No audio data after conversion"}, status_code=400)

        audio_energy = float(np.sqrt(np.mean(audio_data ** 2)))
        logger.info(
            f"Audio converted: shape={audio_data.shape}, duration={len(audio_data)/16000:.2f}s, energy={audio_energy:.4f}"
        )

        if audio_energy < 0.01:
            logger.warning(f"Audio energy too low ({audio_energy:.4f}), likely silence")
            return JSONResponse(
                {"text": "", "language": "", "error": "Audio too quiet - speak louder or check microphone"},
                status_code=200,
            )

        try:
            with _infer_lock:
                result = asr_model.recognize(audio_data, language=lang_req)
            if isinstance(result, str):
                text = result
            elif hasattr(result, "text"):
                text = result.text
            else:
                text = str(result)
            text = (text or "").strip()
            detected = lang_req if text else ""
        except Exception as e:
            logger.error(f"Transcription failed: {e}")
            logger.error(traceback.format_exc())
            return JSONResponse({"text": "", "language": "", "error": f"Transcription failed: {e}"}, status_code=500)

        logger.info(f"Transcription result: language={detected!r} text={text[:160]!r} energy={audio_energy:.4f}")
        return {"text": text, "language": detected, "confidence": 0.0}
    except Exception as e:
        logger.error(f"Unexpected error in transcription: {e}")
        logger.error(traceback.format_exc())
        return JSONResponse({"text": "", "language": "", "error": f"Internal server error: {e}"}, status_code=500)


if __name__ == "__main__":
    if "--download-models" in sys.argv[1:]:
        model = load_model()
        print(f"model: {MODEL_LABEL}\ncache: {os.environ['HF_HOME']}")
        print(f"TinyASR {MODEL_LABEL} verified ({type(model).__name__})")
        sys.exit(0)

    # ponytail: a healthy instance may already own :8765 (stale run, or this script
    # launched twice). Binding a second one crashes on the port and `concurrently -k`
    # then kills the whole dev session - so if a server already answers /health even
    # mid-warmup (503), reuse it and let the frontend poll /health to ready.
    import urllib.request
    try:
        with urllib.request.urlopen("http://127.0.0.1:8765/health", timeout=2):
            print("[stt] server already answering on :8765 - reusing it, exiting cleanly")
            sys.exit(0)
    except Exception:
        pass
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")
