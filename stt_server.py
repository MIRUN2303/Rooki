"""Minimal STT server - NVIDIA Parakeet via NeMo"""

import os
import subprocess
import tempfile
import shutil
import logging
import traceback

logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

_HERE = os.path.dirname(os.path.abspath(__file__))
os.environ.setdefault("NEMO_CACHE_DIR", os.path.join(os.path.dirname(_HERE), "tools", "models"))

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
from fastapi import FastAPI, File, UploadFile, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

try:
    import nemo.collections.asr as nemo_asr
except ImportError as e:
    raise SystemExit("NeMo not installed. pip install nemo_toolkit[asr] fastapi uvicorn soundfile") from e

MODEL = "nvidia/parakeet-tdt-0.6b-v2"

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")

# Global model + boot-stage tracking (surfaced via /health so the UI can
# show REAL server progress instead of guessing)
asr_model = None
STAGE = "starting"          # starting -> nemo_ready -> weights_loaded -> warming -> ready
READY = False

def _set_stage(s: str):
    global STAGE
    STAGE = s
    logger.info(f"[stage] {s}")

@app.on_event("startup")
async def startup_event():
    global asr_model, READY
    try:
        import threading
        import nemo.collections.asr as nemo_asr

        _set_stage("importing_nemo")
        import time as _t
        # nemo import already happened above; give the frontend a beat to see it
        _t.sleep(0.2)

        _set_stage("loading_weights")
        os.makedirs(os.environ["NEMO_CACHE_DIR"], exist_ok=True)
        last_err = None
        for attempt in range(1, 4):
            try:
                logger.info(f"Loading Parakeet model (attempt {attempt}/3)…")
                asr_model = nemo_asr.models.ASRModel.from_pretrained(
                    "nvidia/parakeet-tdt-0.6b-v2"
                )
                break
            except Exception as e:
                last_err = e
                logger.warning(f"Model load attempt {attempt} failed: {e}")
                _t.sleep(2)
        if asr_model is None:
            raise last_err or RuntimeError("Model load failed")
        logger.info("Model loaded successfully")

        # warmup: run one real inference so READY means "inference actually works",
        # not just "weights in RAM". First call is slow (graph build); do it now.
        def _warmup():
            global READY
            try:
                _set_stage("warming_inference")
                silence = np.zeros(16000, dtype=np.float32)  # 1s of silence
                asr_model.transcribe([silence], batch_size=1)
                _set_stage("ready")
                READY = True
                logger.info("[stage] ready — warmup transcription OK")
            except Exception as e:
                logger.error(f"Warmup failed: {e}")
                logger.error(traceback.format_exc())
                _set_stage("warmup_failed")
        threading.Thread(target=_warmup, daemon=True).start()
    except Exception as e:
        logger.error(f"Failed to load Parakeet model: {e}")
        logger.error(traceback.format_exc())
        _set_stage("load_failed")
        raise

@app.get("/health")
async def health():
    if asr_model is None:
        return JSONResponse(
            {"status": "loading", "ready": False, "stage": STAGE,
             "model": "nvidia/parakeet-tdt-0.6b-v2"},
            status_code=503,
        )
    return JSONResponse(
        {"status": "ok", "ready": READY, "stage": STAGE,
         "model": "nvidia/parakeet-tdt-0.6b-v2"}
    )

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
        result = subprocess.run(cmd, check=True, capture_output=True, timeout=30)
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
        stderr = e.stderr.decode() if e.stderr else 'unknown'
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
async def transcribe(file: UploadFile = File(...), model: str = Form("nvidia/parakeet-tdt-0.6b-v2"), vad_model: str = Form(None)):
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
            return JSONResponse({"text": "", "error": "Empty audio file"}, status_code=400)
        
        # Convert webm to PCM
        try:
            audio_data = convert_webm_to_pcm16k(data)
        except Exception as e:
            logger.error(f"Audio conversion failed: {e}")
            return JSONResponse({"text": "", "error": f"Audio conversion failed: {e}"}, status_code=500)
        
        if audio_data.size == 0:
            logger.warning("Empty audio data after conversion")
            return JSONResponse({"text": "", "error": "No audio data after conversion"}, status_code=400)
        
        logger.info(f"Audio converted: shape={audio_data.shape}, duration={len(audio_data)/16000:.2f}s, energy={np.sqrt(np.mean(audio_data**2)):.4f}")
        
        # Check if audio has enough energy (not silence)
        audio_energy = np.sqrt(np.mean(audio_data**2))
        if audio_energy < 0.01:
            logger.warning(f"Audio energy too low ({audio_energy:.4f}), likely silence")
            return JSONResponse({"text": "", "error": "Audio too quiet — speak louder or check microphone"}, status_code=200)
        
        # Transcribe with Parakeet
        try:
            result = asr_model.transcribe([audio_data], batch_size=1)
            logger.info(f"Parakeet raw result: {type(result)}, len={len(result) if isinstance(result, list) else 'N/A'}")
            
            # Extract text from result (Hypothesis object or list)
            text = ""
            confidence = 0.0
            if isinstance(result, list) and len(result) > 0:
                hypothesis = result[0]
                # Extract text from Hypothesis object
                if hasattr(hypothesis, 'text'):
                    text = hypothesis.text
                elif hasattr(hypothesis, 'hypothesis'):
                    text = hypothesis.hypothesis
                elif isinstance(hypothesis, str):
                    text = hypothesis
                else:
                    text = str(hypothesis)
                # Extract confidence if available
                if hasattr(hypothesis, 'score'):
                    confidence = hypothesis.score
                elif hasattr(hypothesis, 'confidence'):
                    confidence = hypothesis.confidence
            elif isinstance(result, str):
                text = result
            
            text = text.strip() if text else ""
            logger.info(f"Transcription result: text='{text[:100]}' confidence={confidence:.2f} energy={audio_energy:.4f}")
            return {"text": text, "confidence": confidence}
        except Exception as e:
            logger.error(f"Transcription failed: {e}")
            logger.error(traceback.format_exc())
            return JSONResponse({"text": "", "error": f"Transcription failed: {e}"}, status_code=500)
            
    except Exception as e:
        logger.error(f"Unexpected error in transcription: {e}")
        logger.error(traceback.format_exc())
        return JSONResponse({"text": "", "error": f"Internal server error: {e}"}, status_code=500)


if __name__ == "__main__":
    # ponytail: a healthy instance may already own :8765 (stale run, or this script
    # launched twice). Binding a second one crashes on the port and `concurrently -k`
    # then kills the whole dev session — so if a server already answers /health even
    # mid-warmup (503), reuse it and let the frontend poll /health to ready.
    import sys
    import urllib.request
    try:
        with urllib.request.urlopen("http://127.0.0.1:8765/health", timeout=2):
            print("[stt] server already answering on :8765 — reusing it, exiting cleanly")
            sys.exit(0)
    except Exception:
        pass
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")