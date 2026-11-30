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
larry_styles = {}

print("[tts] loading Kyutai PocketTTS...", flush=True)
t0 = time.time()
try:
    from pocket_tts import TTSModel
    pocket_model = TTSModel.load_model(temp=0.80)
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
    # Build expressive blended voice style vectors for Larry (keeps am_eric's signature timbre
    # while blending am_puck's conversational pitch dynamics + am_michael's warm studio body!)
    try:
        v_eric = kokoro_model.get_voice_style("am_eric")
        v_puck = kokoro_model.get_voice_style("am_puck")
        v_mich = kokoro_model.get_voice_style("am_michael")
        larry_styles["base"] = (v_eric * 0.68 + v_puck * 0.18 + v_mich * 0.14).astype(np.float32)
        larry_styles["lively"] = (v_eric * 0.60 + v_puck * 0.30 + v_mich * 0.10).astype(np.float32)
        larry_styles["warm"] = (v_eric * 0.68 + v_puck * 0.10 + v_mich * 0.22).astype(np.float32)
        print("[tts] Kokoro armed + Larry expressive voice blends ready", flush=True)
    except Exception as bexc:
        print(f"[tts] Kokoro armed (default am_eric; blend skipped: {bexc!r})", flush=True)
except Exception as exc:
    print(f"[tts] Kokoro fallback unavailable: {exc!r}", flush=True)


def make_room_breath_gap(sr: int, sec: float) -> np.ndarray:
    """Ultra-quiet warm studio room-tone (-58 dBFS low-passed) so inter-sentence breaths
    never drop to harsh digital zero (eliminates gated/choppy feel between sentences)."""
    n = max(1, int(sr * sec))
    rng = np.random.default_rng(n + sr)
    white = rng.standard_normal(n).astype(np.float32)
    # 1-pole gentle warm low-pass (~600 Hz roll-off) scaled to ~-58 dBFS (0.0012)
    kernel = np.array([0.15, 0.22, 0.26, 0.22, 0.15], dtype=np.float32)
    warm = np.convolve(white, kernel, mode="same") * 0.0011
    return warm.astype(np.float32)


def trim_and_polish(arr: np.ndarray, sr: int) -> np.ndarray:
    """Trim excess dead silence at turn edges (preserving soft breaths & consonant releases),
    level per-turn RMS evenly across voices, and apply silky raised-cosine micro-fades."""
    arr = np.asarray(arr, dtype=np.float32).reshape(-1)
    if arr.size < int(sr * 0.15):
        return arr

    # Remove DC offset
    arr = arr - float(np.mean(arr))

    # Gentle -50 dBFS threshold (~0.0031) with 45ms lead-in and 80ms natural tail so soft endings never clip
    abs_arr = np.abs(arr)
    active = np.flatnonzero(abs_arr > 0.0031)
    if active.size > 0:
        start = max(0, int(active[0]) - int(sr * 0.045))
        end = min(arr.size, int(active[-1]) + int(sr * 0.080))
        if end - start >= int(sr * 0.12):
            arr = arr[start:end].copy()

    # Smooth per-turn RMS leveling (-18.5 dBFS target ~ 0.119) while preserving natural vocal dynamics
    rms = float(np.sqrt(np.mean(arr * arr))) if arr.size else 0.0
    if rms > 0.008:
        gain = min(1.50, max(0.65, 0.119 / rms))
        arr = arr * gain

    # Soft ceiling at 0.90 before int16 quantization
    peak = float(np.max(np.abs(arr))) if arr.size else 0.0
    if peak > 0.90:
        arr = arr * (0.90 / peak)

    # Silky 18ms raised-cosine fade-in and 24ms fade-out so stitched sentences & speaker turns flow smoothly
    fin = min(int(sr * 0.018), arr.size // 4)
    fout = min(int(sr * 0.024), arr.size // 4)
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


def split_sentences_for_prosody(text: str, max_single: int = 125) -> list[str]:
    """Split multi-sentence turns on sentence boundaries so both PocketTTS and Larry (Kokoro)
    preserve expressive inflection, dynamic pacing, and natural human breathing."""
    clean = re.sub(r"\s+", " ", text).strip()
    if len(clean) <= max_single and not re.search(r"[.!?]\s+\S", clean):
        return [clean]
    raw_parts = [p.strip() for p in re.split(r"(?<=[.!?])\s+", clean) if p.strip()]
    if len(raw_parts) <= 1:
        return [clean]
    merged: list[str] = []
    for part in raw_parts:
        # Keep exclamations, questions, and expressive beats separate so each gets its own prosody contour!
        prev_expressive = bool(merged and merged[-1].endswith(("?", "!", "...")))
        if (
            merged
            and not prev_expressive
            and (len(part) < 22 or len(merged[-1]) < 22)
            and (len(merged[-1]) + 1 + len(part) <= 145)
        ):
            merged[-1] = f"{merged[-1]} {part}"
        else:
            merged.append(part)
    return merged


def breath_gap_sec(sentence: str) -> float:
    """Natural human inter-sentence breath timing driven by punctuation."""
    s = sentence.strip()
    if s.endswith("...") or s.endswith("?"):
        return 0.19
    if s.endswith("!"):
        return 0.13
    return 0.155


EXPRESSIVE_RE = re.compile(
    r"\b(?:haha|whoa|wait|hold on|honestly|seriously|come on|oh man|man|wild|crazy|insane|love|actually|look|listen|yep|nope|exactly|right|wildest)\b",
    re.IGNORECASE,
)


def adaptive_sentence_temp(sentence: str, base_temp: float) -> float:
    """Lively conversational inflection on questions, punchlines & emotional beats;
    clean articulation on literal URLs/acronyms."""
    t = float(base_temp)
    if re.search(r"\b(?:dot|slash|point|R C|G P U|C P U|A P I|S S H|Q M L|T T Y)\b", sentence):
        t = min(t, 0.66)
    elif sentence.endswith("!") or EXPRESSIVE_RE.search(sentence):
        t = min(0.88, t + 0.07)
    elif sentence.endswith("?") or "..." in sentence:
        t = min(0.85, t + 0.04)
    return max(0.55, min(0.90, t))


def render_kokoro_expressive(text: str, kv: str, base_speed: float, lang: str) -> tuple[bytes, str]:
    """Render Kokoro voice (especially Larry am_eric) with sentence-level expressive cadence,
    dynamic voice-vector blending, and natural human breathing instead of flat single-speed readout."""
    use_larry_blend = kv == "am_eric" and bool(larry_styles)
    chunks = split_sentences_for_prosody(text, max_single=140)
    pieces: list[np.ndarray] = []
    sr_out = 24000

    for idx, chunk in enumerate(chunks):
        s_clean = chunk.strip()
        is_excl = s_clean.endswith("!")
        is_q = s_clean.endswith("?")
        is_refl = "..." in s_clean or len(s_clean) > 125
        is_expr = bool(EXPRESSIVE_RE.search(s_clean))

        # Choose dynamic style blend & conversational speed per sentence
        if use_larry_blend:
            if is_excl or (is_q and len(s_clean) < 85) or is_expr:
                style = larry_styles["lively"]
            elif is_refl:
                style = larry_styles["warm"]
            else:
                style = larry_styles["base"]
        else:
            style = kv

        # Natural cadence variation: slightly deliberate on thoughtful/question lines, slightly brighter on punchlines
        if is_refl:
            spd = max(0.84, min(0.98, base_speed * 0.96))
        elif is_q:
            spd = max(0.85, min(0.98, base_speed * 0.98))
        elif is_excl or (len(s_clean) < 42 and is_expr):
            spd = max(0.88, min(1.00, base_speed * 1.03))
        else:
            spd = max(0.85, min(0.99, base_speed))

        samples, sr = kokoro_model.create(
            s_clean,
            voice=style,
            speed=float(spd),
            lang=lang,
            sentence_pause=0.26,
            clause_pause=0.14,
        )
        sr_out = int(sr)
        chunk_arr = trim_and_polish(samples, sr_out)
        # Subtle +0.7 dB lift on exclamations / punchlines for genuine vocal dynamics
        if is_excl or (len(s_clean) < 45 and is_expr):
            chunk_arr = np.clip(chunk_arr * 1.08, -0.94, 0.94)
        pieces.append(chunk_arr)
        if idx < len(chunks) - 1:
            pieces.append(make_room_breath_gap(sr_out, breath_gap_sec(s_clean)))

    combined = np.concatenate(pieces) if pieces else np.zeros(int(sr_out * 0.2), dtype=np.float32)
    tag = f"kokoro:{kv}{'+blend' if use_larry_blend else ''}@{base_speed:.2f}x(chunks={len(chunks)})"
    return to_wav(combined, sr_out), tag


def render_wav(text: str, voice: str = "am_eric", speed: float = 0.92, temp: float = 0.80) -> tuple[bytes, str]:
    with lock:
        is_explicit_kokoro = voice.startswith(("am_", "bm_", "af_", "bf_"))
        if not is_explicit_kokoro and pocket_model is not None and voice in POCKET_VOICE_SET:
            try:
                state = pocket_states.get(voice)
                if state is None:
                    state = pocket_model.get_state_for_audio_prompt(voice)
                    pocket_states[voice] = state
                sr = int(pocket_model.sample_rate)
                chunks = split_sentences_for_prosody(text, max_single=165)
                if len(chunks) == 1:
                    pocket_model.temp = adaptive_sentence_temp(chunks[0], temp)
                    audio = pocket_model.generate_audio(state, chunks[0])
                    if hasattr(audio, "detach"):
                        audio = audio.detach().cpu().numpy()
                    return to_wav(audio, sr), f"pocket:{voice}@t={pocket_model.temp:.2f}"

                pieces: list[np.ndarray] = []
                for idx, chunk in enumerate(chunks):
                    pocket_model.temp = adaptive_sentence_temp(chunk, temp)
                    a = pocket_model.generate_audio(state, chunk)
                    if hasattr(a, "detach"):
                        a = a.detach().cpu().numpy()
                    pieces.append(trim_and_polish(a, sr))
                    if idx < len(chunks) - 1:
                        pieces.append(make_room_breath_gap(sr, breath_gap_sec(chunk)))
                combined = np.concatenate(pieces) if pieces else np.zeros(int(sr * 0.2), dtype=np.float32)
                return to_wav(combined, sr), f"pocket:{voice}@chunks={len(chunks)}"
            except Exception as exc:
                print(f"[tts] PocketTTS error ({voice}), trying Kokoro fallback: {exc!r}", flush=True)

        if kokoro_model is not None:
            kv = voice if is_explicit_kokoro else KOKORO_FALLBACK_MAP.get(voice, "am_eric")
            lang = "en-gb" if kv.startswith(("bm_", "bf_")) else "en-us"
            return render_kokoro_expressive(text, kv=kv, base_speed=float(speed), lang=lang)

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
            speed = float(body.get("speed") or (0.92 if voice == "am_eric" else 1.0))
            temp = float(body.get("temp") or 0.80)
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
