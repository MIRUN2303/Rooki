/* STT Client - posts audio to local TinyASR server (English + Tamil/Indic auto) */

const STT_URL = "http://127.0.0.1:8765/v1/audio/transcriptions";

export interface TranscribeResult {
  text: string;
  language: string;
}

export async function transcribe(blob: Blob): Promise<TranscribeResult> {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 20000);
  try {
    const form = new FormData();
    form.append("file", blob, "audio.webm");
    form.append("model", "tinyasr/ta-te-kn-ml+en-es-it-pt");
    const res = await fetch(STT_URL, {
      method: "POST",
      body: form,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      if (res.status >= 500) return { text: "", language: "" };
      throw new Error(`stt ${res.status}`);
    }
    const json = await res.json();
    return {
      text: String(json.text ?? "").trim(),
      language: String(json.language ?? "").trim().toLowerCase(),
    };
  } catch (e) {
    console.error("STT error:", e);
    return { text: "", language: "" };
  } finally {
    clearTimeout(timeout);
  }
}
