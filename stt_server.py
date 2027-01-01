"""Local STT server - official TinyASR, English-only for now (Indic code kept behind flag)."""

import logging
import os
import re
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
    import tinyasr
    import tinyasr._audio as _tiny_audio
    import tinyasr._models as _tiny_models
    from tinyasr import Model
except ImportError as e:
    raise SystemExit("tinyasr not installed. Run tools\\setup.ps1 (Python 3.12+; installs tinyasr==0.3.0).") from e

from pathlib import Path

MODEL_DIR = Path(_HERE) / "tools" / "models" / "tinyasr"
# tinyasr 0.3.0 keeps verified .gz assets in platformdirs' cache; redirect it to the project folder.
_tiny_models.user_cache_path = lambda _app: MODEL_DIR


def _pcm_chunks(path, samples: int = 4096):
    """Feed the recognizer >=2048-sample blocks. Upstream _audio.chunks yields
    1024-sample frames on WAVs, which makes transcribe() return '' on live
    captures starting ~1s in (tinyasr 0.3.0); 4096 decodes the same audio fine."""
    audio, _sr = sf.read(str(path), dtype="float32", always_2d=False)
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    pcm = np.ascontiguousarray(audio, dtype=np.float32)
    for i in range(0, len(pcm), samples):
        yield pcm[i:i + samples].tobytes()


_tiny_audio.chunks = _pcm_chunks

INDIC_PACK = "ta-te-kn-ml"
ENGLISH_PACK = "en-es-it-pt"
REQUIRED_ASSETS = ("en-es-it-pt", "ta-te-kn-ml", "silero_vad", "tinylid")
INDIC_LANGUAGES = ("ta", "te", "kn", "ml")
ENGLISH_LANGUAGES = ("en", "es", "it", "pt")
MODEL_LABEL = f"tinyasr/{INDIC_PACK}+{ENGLISH_PACK}"
LANGUAGE = os.environ.get("TINYASR_LANG", "auto").strip().lower() or "auto"
# shortcut: English-only STT while Indic output is noisy on short English answers;
# set ROOKI_STT_ENGLISH_ONLY=0 to re-enable Indic auto detection.
ENGLISH_ONLY = os.environ.get("ROOKI_STT_ENGLISH_ONLY", "1").strip() != "0"
THREADS = max(1, min(4, os.cpu_count() or 1))
INDIC_CHAR_RE = re.compile(r"[\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F]")

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

# Global models + boot-stage tracking (surfaced via /health so the UI can
# show REAL server progress instead of guessing)
indic_model = None
english_model = None
STAGE = "starting"          # starting -> loading_weights -> warming_inference -> ready
READY = False
_infer_lock = threading.Lock()


def _set_stage(s: str):
    global STAGE
    STAGE = s
    logger.info(f"[stage] {s}")


def ensure_models(download: bool = False) -> dict[str, Path]:
    """Verify the pinned TinyASR assets in tools/models/tinyasr; optionally download missing/corrupt ones."""
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    paths = {}
    for name in REQUIRED_ASSETS:
        paths[name] = _tiny_models._cached(name, offline=not download)
    return paths


@app.on_event("startup")
async def startup_event():
    global indic_model, english_model
    try:
        _set_stage("loading_weights")
        try:
            ensure_models(download=False)
        except Exception as e:
            raise RuntimeError(
                f"TinyASR assets missing or corrupt in {MODEL_DIR} (run tools\\setup.ps1): {e}"
            ) from e

        logger.info(f"Loading TinyASR packs {INDIC_PACK} + {ENGLISH_PACK} (threads={THREADS}) ...")
        indic_model = Model(INDIC_PACK, offline=True, threads=THREADS)
        english_model = Model(ENGLISH_PACK, offline=True, threads=THREADS)
        logger.info(
            f"Models loaded: indic={indic_model.languages}, english={english_model.languages}"
        )

        # warmup: run real inference so READY means "inference actually works",
        # not just "weights in RAM". The Indic call also loads the language detector.
        def _warmup():
            global READY
            tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
            tmp.close()
            try:
                _set_stage("warming_inference")
                sf.write(tmp.name, np.zeros(16000, dtype=np.float32), 16000, subtype="PCM_16")
                indic_model.transcribe(tmp.name, language=list(INDIC_LANGUAGES))
                english_model.transcribe(tmp.name, language="en")
                _set_stage("ready")
                READY = True
                logger.info("[stage] ready — warmup transcription OK")
            except Exception as e:
                logger.error(f"Warmup failed: {e}")
                logger.error(traceback.format_exc())
                _set_stage("warmup_failed")
            finally:
                try:
                    os.unlink(tmp.name)
                except OSError:
                    pass

        threading.Thread(target=_warmup, daemon=True).start()
    except Exception as e:
        logger.error(f"Failed to load TinyASR models: {e}")
        logger.error(traceback.format_exc())
        _set_stage("load_failed")


@app.get("/health")
async def health():
    loading = indic_model is None or english_model is None
    ok = not loading and READY
    status = "ok" if ok else ("failed" if STAGE in ("load_failed", "warmup_failed") else "loading")
    body = {
        "status": status,
        "ready": ok,
        "stage": STAGE,
        "model": MODEL_LABEL,
        "mode": "en" if ENGLISH_ONLY else LANGUAGE,
        "languages": ["en"] if ENGLISH_ONLY else list(INDIC_LANGUAGES) + list(ENGLISH_LANGUAGES),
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
        # Use the bundled ffmpeg.exe with explicit mono conversion
        cmd = [FFMPEG, "-y", "-i", ip, "-ar", "16000", "-ac", "1", "-f", "wav", op]
        subprocess.run(cmd, check=True, capture_output=True, timeout=30)
        logger.info(f"FFmpeg conversion successful: {len(webm)} bytes -> WAV")
        audio, sr = sf.read(op, dtype="float32")
        logger.info(f"Audio after ffmpeg: shape={audio.shape}, sr={sr}")

        # Ensure mono - if stereo, convert to mono by averaging channels
        if audio.ndim == 2 and audio.shape[1] == 2:
            logger.warning("Audio is stereo after ffmpeg, converting to mono")
            audio = audio.mean(axis=1)
            logger.info(f"Converted to mono: shape={audio.shape}")
        elif audio.ndim == 2 and audio.shape[1] > 1:
            logger.warning(f"Audio has {audio.shape[1]} channels, converting to mono")
            audio = audio.mean(axis=1)
            logger.info(f"Converted to mono: shape={audio.shape}")

        # Ensure 16kHz sample rate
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


def _run_model(model, wav_path: str, language, fallback_lang: str) -> tuple[str, str]:
    result = model.transcribe(wav_path, language=language)
    text = (result.text or "").strip()
    detected = next((p.language.lower() for p in result.pieces if p.language), "")
    return text, detected or fallback_lang


def transcribe_auto(wav_path: str) -> tuple[str, str]:
    if ENGLISH_ONLY:
        english_text, english_lang = _run_model(english_model, wav_path, "en", "en")
        return english_text, (english_lang or "en") if english_text else ""

    indic_text, indic_lang = _run_model(indic_model, wav_path, list(INDIC_LANGUAGES), "")
    if len(INDIC_CHAR_RE.findall(indic_text)) >= 2:
        return indic_text, indic_lang or "ta"

    english_text, english_lang = _run_model(english_model, wav_path, "en", "")
    if english_text:
        return english_text, english_lang or "en"
    if indic_text:
        return indic_text, ("en" if not INDIC_CHAR_RE.search(indic_text) else (indic_lang or "ta"))
    return "", ""


def transcribe_one(wav_path: str, language: str) -> tuple[str, str]:
    if language in INDIC_LANGUAGES:
        return _run_model(indic_model, wav_path, language, language)
    if language in ENGLISH_LANGUAGES:
        return _run_model(english_model, wav_path, language, language)
    supported = ", ".join(("auto",) + INDIC_LANGUAGES + ENGLISH_LANGUAGES)
    raise ValueError(f"unsupported language {language!r}; supported: {supported}")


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

        if indic_model is None or english_model is None:
            return JSONResponse(
                {"text": "", "language": "", "error": "STT model not loaded"},
                status_code=503,
            )

        lang_req = (language or ("en" if ENGLISH_ONLY else LANGUAGE) or "auto").strip().lower() or "auto"
        allowed = ("en",) if ENGLISH_ONLY else tuple(INDIC_LANGUAGES) + tuple(ENGLISH_LANGUAGES)
        if lang_req != "auto" and lang_req not in allowed:
            supported = ", ".join(("auto",) + allowed)
            return JSONResponse(
                {"text": "", "language": "", "error": f"Unsupported language {lang_req!r}; supported: {supported}"},
                status_code=400,
            )

        # Convert webm to PCM
        try:
            audio_data = convert_webm_to_pcm16k(data)
        except Exception as e:
            logger.error(f"Audio conversion failed: {e}")
            return JSONResponse({"text": "", "language": "", "error": f"Audio conversion failed: {e}"}, status_code=500)

        if audio_data.size == 0:
            logger.warning("Empty audio data after conversion")
            return JSONResponse({"text": "", "language": "", "error": "No audio data after conversion"}, status_code=400)

        audio_energy = float(np.sqrt(np.mean(audio_data ** 2)))
        logger.info(
            f"Audio converted: shape={audio_data.shape}, duration={len(audio_data)/16000:.2f}s, energy={audio_energy:.4f}"
        )

        # Check if audio has enough energy (not silence)
        if audio_energy < 0.01:
            logger.warning(f"Audio energy too low ({audio_energy:.4f}), likely silence")
            return JSONResponse(
                {"text": "", "language": "", "error": "Audio too quiet — speak louder or check microphone"},
                status_code=200,
            )

        # TinyASR decodes local files; write the cleaned 16k mono PCM as WAV.
        tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        tmp.close()
        try:
            sf.write(tmp.name, audio_data, 16000, subtype="PCM_16")
            with _infer_lock:
                if lang_req == "auto":
                    text, detected = transcribe_auto(tmp.name)
                else:
                    text, detected = transcribe_one(tmp.name, lang_req)
        except Exception as e:
            logger.error(f"Transcription failed: {e}")
            logger.error(traceback.format_exc())
            return JSONResponse({"text": "", "language": "", "error": f"Transcription failed: {e}"}, status_code=500)
        finally:
            try:
                os.unlink(tmp.name)
            except OSError:
                pass

        logger.info(f"Transcription result: language={detected!r} text={text[:160]!r} energy={audio_energy:.4f}")
        return {"text": text, "language": detected, "confidence": 0.0}
    except Exception as e:
        logger.error(f"Unexpected error in transcription: {e}")
        logger.error(traceback.format_exc())
        return JSONResponse({"text": "", "language": "", "error": f"Internal server error: {e}"}, status_code=500)


if __name__ == "__main__":
    if "--download-models" in sys.argv[1:]:
        paths = ensure_models(download=True)
        for name, path in paths.items():
            print(f"{name}: {path}")
        print(f"TinyASR models verified in {MODEL_DIR}")
        sys.exit(0)

    # ponytail: a healthy instance may already own :8765 (stale run, or this script
    # launched twice). Binding a second one crashes on the port and `concurrently -k`
    # then kills the whole dev session — so if a server already answers /health even
    # mid-warmup (503), reuse it and let the frontend poll /health to ready.
    import urllib.request
    try:
        with urllib.request.urlopen("http://127.0.0.1:8765/health", timeout=2):
            print("[stt] server already answering on :8765 — reusing it, exiting cleanly")
            sys.exit(0)
    except Exception:
        pass
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")
