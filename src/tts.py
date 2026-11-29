#!/usr/bin/env python3
"""Lean, fast Kyutai PocketTTS voice server for NIX/FM (127.0.0.1:8881).
21 cached real-sounding human English voices (temp=0.72 + per-turn prosody dynamics)
with automatic Kokoro-82M ONNX fallback."""
import io
import json
import os
import re
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import numpy as np

PORT = int(os.environ.get("KOKORO_PORT", "8881"))
KOKORO_MODEL = os.environ.get("KOKORO_MODEL", "/opt/nixfm/models/kokoro-v1.0.onnx")
KOKORO_VOICES = os.environ.get("KOKORO_VOICES", "/opt/nixfm/models/voices-v1.0.bin")

POCKET_VOICES = [
    "alba", "anna", "azelma", "bill_boerst", "caro_davy", "charles",
    "cosette", "eponine", "eve", "fantine", "george", "jane",
    "javert", "jean", "marius", "mary", "michael", "paul",
    "peter_yearsley", "stuart_bell", "vera",
]
POCKET_VOICE_SET = set(POCKET_VOICES)
KOKORO_FALLBACK_MAP = {
    "marius": "am_onyx", "javert": "am_adam", "jean": "bm_george",
    "charles": "bm_daniel", "george": "bm_george", "michael": "am_michael",
    "paul": "am_echo", "bill_boerst": "am_fenrir", "peter_yearsley": "bm_lewis",
    "stuart_bell": "am_puck", "alba": "af_heart", "anna": "af_bella",
    "azelma": "af_nova", "caro_davy": "bf_emma", "cosette": "af_sarah",
    "eponine": "af_sky", "eve": "af_river", "fantine": "bf_alice",
    "jane": "af_jessica", "mary": "af_alloy", "vera": "bf_isabella",
}

lock = threading.Lock()
pocket_model = None
pocket_states = {}
kokoro_model = None

print("[tts] loading Kyutai PocketTTS...", flush=True)
t0 = time.time()
try:
    from pocket_tts import TTSModel
    pocket_model = TTSModel.load_model(temp=0.72)
    for v in POCKET_VOICES:
        try:
            pocket_states[v] = pocket_model.get_state_for_audio_prompt(v)
        except Exception as vexc:
            print(f"[tts] skipped voice {v}: {vexc!r}", flush=True)
    print(f"[tts] PocketTTS ready in {time.time() - t0:.2f}s (sr={pocket_model.sample_rate}, temp={pocket_model.temp}, cached={len(pocket_states)}/{len(POCKET_VOICES)})", flush=True)
except Exception as exc:
    print(f"[tts] PocketTTS load failed, falling back to Kokoro: {exc!r}", flush=True)

try:
    from kokoro_onnx import Kokoro
    kokoro_model = Kokoro(KOKORO_MODEL, KOKORO_VOICES)
    print("[tts] Kokoro fallback armed", flush=True)
except Exception as exc:
    print(f"[tts] Kokoro fallback unavailable: {exc!r}", flush=True)


def trim_and_polish(arr: np.ndarray, sr: int) -> np.ndarray:
    """Trim excess dead silence at turn edges (preserving natural breath/plosives),
    level per-turn RMS evenly across voices, and apply click-free micro-fades."""
    arr = np.asarray(arr, dtype=np.float32).reshape(-1)
    if arr.size < int(sr * 0.15):
        return arr

    # Remove DC offset
    arr = arr - float(np.mean(arr))

    # Trim dead silence below -44 dBFS (~0.0063) while keeping 35ms lead-in and 55ms natural tail
    abs_arr = np.abs(arr)
    active = np.flatnonzero(abs_arr > 0.0063)
    if active.size > 0:
        start = max(0, int(active[0]) - int(sr * 0.035))
        end = min(arr.size, int(active[-1]) + int(sr * 0.055))
        if end - start >= int(sr * 0.12):
            arr = arr[start:end].copy()

    # Smooth per-turn RMS leveling (-18.5 dBFS target ~ 0.119) so every voice sits evenly in the mix
    rms = float(np.sqrt(np.mean(arr * arr))) if arr.size else 0.0
    if rms > 0.008:
        gain = min(1.65, max(0.55, 0.119 / rms))
        arr = arr * gain

    # Soft ceiling at 0.92 before int16 quantization
    peak = float(np.max(np.abs(arr))) if arr.size else 0.0
    if peak > 0.92:
        arr = arr * (0.92 / peak)

    # Silky 10ms fade-in and 15ms fade-out so stitched speaker turns never click
    fin = min(int(sr * 0.010), arr.size // 4)
    fout = min(int(sr * 0.015), arr.size // 4)
    if fin > 1:
        arr[:fin] *= 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fin, dtype=np.float32)))
    if fout > 1:
        arr[-fout:] *= 0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, fout, dtype=np.float32)))
    return arr


def to_wav(arr: np.ndarray, sr: int) -> bytes:
    arr = trim_and_polish(arr, sr)
    pcm = np.clip(arr * 32767.0, -32768.0, 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sr))
        wf.writeframes(pcm.tobytes())
    return buf.getvalue()


def split_sentences_for_pocket(text: str) -> list[str]:
    """Split long multi-sentence turns (>135 chars) on sentence boundaries so PocketTTS
    never loses prosody energy or rushes/slurs near the end of long turns."""
    clean = re.sub(r"\s+", " ", text).strip()
    if len(clean) <= 135:
        return [clean]
    raw_parts = [p.strip() for p in re.split(r"(?<=[.!?])\s+", clean) if p.strip()]
    if len(raw_parts) <= 1:
        return [clean]
    merged: list[str] = []
    for part in raw_parts:
        if merged and (len(part) < 30 or len(merged[-1]) < 30) and (len(merged[-1]) + 1 + len(part) <= 160):
            merged[-1] = f"{merged[-1]} {part}"
        else:
            merged.append(part)
    return merged


def adaptive_sentence_temp(sentence: str, base_temp: float) -> float:
    """Tighter articulation on URLs/versions/acronyms, livelier intonation on punchlines."""
    t = float(base_temp)
    if re.search(r"\b(?:dot|slash|point|R C|G P U|C P U|A P I|S S H|Q M L|T T Y)\b|\d+", sentence):
        t = min(t, 0.60)
    elif sentence.endswith(("!", "?")):
        t = min(0.76, t + 0.04)
    return max(0.45, min(0.82, t))


def render_wav(text: str, voice: str = "am_eric", speed: float = 1.0, temp: float = 0.72) -> tuple[bytes, str]:
    with lock:
        is_explicit_kokoro = voice.startswith(("am_", "bm_", "af_", "bf_"))
        if not is_explicit_kokoro and pocket_model is not None and voice in POCKET_VOICE_SET:
            try:
                state = pocket_states.get(voice)
                if state is None:
                    state = pocket_model.get_state_for_audio_prompt(voice)
                    pocket_states[voice] = state
                sr = int(pocket_model.sample_rate)
                chunks = split_sentences_for_pocket(text)
                if len(chunks) == 1:
                    pocket_model.temp = adaptive_sentence_temp(chunks[0], temp)
                    audio = pocket_model.generate_audio(state, chunks[0])
                    if hasattr(audio, "detach"):
                        audio = audio.detach().cpu().numpy()
                    return to_wav(audio, sr), f"pocket:{voice}@t={pocket_model.temp:.2f}"

                pieces: list[np.ndarray] = []
                breath_gap = np.zeros(int(sr * 0.092), dtype=np.float32)
                for idx, chunk in enumerate(chunks):
                    pocket_model.temp = adaptive_sentence_temp(chunk, temp)
                    a = pocket_model.generate_audio(state, chunk)
                    if hasattr(a, "detach"):
                        a = a.detach().cpu().numpy()
                    pieces.append(trim_and_polish(a, sr))
                    if idx < len(chunks) - 1:
                        pieces.append(breath_gap)
                combined = np.concatenate(pieces) if pieces else np.zeros(int(sr * 0.2), dtype=np.float32)
                return to_wav(combined, sr), f"pocket:{voice}@chunks={len(chunks)}"
            except Exception as exc:
                print(f"[tts] PocketTTS error ({voice}), trying Kokoro fallback: {exc!r}", flush=True)

        if kokoro_model is not None:
            kv = voice if is_explicit_kokoro else KOKORO_FALLBACK_MAP.get(voice, "am_eric")
            lang = "en-gb" if kv.startswith(("bm_", "bf_")) else "en-us"
            samples, sr = kokoro_model.create(text, voice=kv, speed=float(speed), lang=lang)
            return to_wav(samples, sr), f"kokoro:{kv}@{speed:.2f}x"

    raise RuntimeError("No TTS engine available")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, code: int, body: bytes, ctype: str = "application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            engine = "pocket-tts" if pocket_model is not None else "kokoro"
            self._send(200, json.dumps({"ok": True, "engine": engine, "voices": sorted(pocket_states.keys())}).encode())
        else:
            self._send(404, b'{"error":"not found"}')

    def do_POST(self):
        if self.path != "/speak":
            return self._send(404, b'{"error":"not found"}')
        try:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length) or b"{}")
            text = str(body.get("text") or "").strip()
            # marius & javert are retired; Larry's voice is am_eric
            voice = str(body.get("voice") or "am_eric").strip()
            speed = float(body.get("speed") or 1.0)
            temp = float(body.get("temp") or 0.72)
            if not text:
                return self._send(400, b'{"error":"empty text"}')
            t = time.time()
            wav, used = render_wav(text[:2500], voice=voice, speed=speed, temp=temp)
            print(f"[tts] {used} chars={len(text)} bytes={len(wav)} took={time.time()-t:.2f}s", flush=True)
            self._send(200, wav, "audio/wav")
        except (BrokenPipeError, ConnectionResetError):
            # Client gave up (producer timeout, or it was restarted mid-render). Writing a 500 to the same
            # dead socket raised a second BrokenPipe and spammed tracebacks (24 in the 2026-11-28 journal).
            print("[tts] client disconnected before the audio was sent", flush=True)
        except Exception as exc:
            print(f"[tts] error: {exc!r}", flush=True)
            try:
                self._send(500, json.dumps({"error": str(exc)}).encode())
            except (BrokenPipeError, ConnectionResetError):
                pass


if __name__ == "__main__":
    print(f"[tts] listening on 127.0.0.1:{PORT}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
