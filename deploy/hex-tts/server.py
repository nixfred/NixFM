#!/usr/bin/env python3
"""
NIX/FM Local GPU Broadcast TTS Server (Qwen3-TTS on AMD Radeon 8060S / ROCm)
Listens on 0.0.0.0:8885 inside ai (CT 300) for nixfm (VM 130) LAN requests.

Hardened for 24/7 broadcast reliability:
- Length-sorted GPU batches (MAX_BATCH=4) so short turns never pad behind long turns.
- Strict per-chunk max_new_tokens derived from 12Hz codec rate (prevents runaway EOS loops!).
- Fast 503 fail-fast if GPU_LOCK is busy > 5s so callers never pile up behind a slow batch.
- Broadcast-clean -19 dBFS RMS mastering + 70Hz highpass + 160ms trailing breath.
- ROCm fail-fast exit (os._exit(1)) on unrecoverable HIP/KFD context poisoning so systemd
  restarts with a fresh GPU context instead of serving 500s forever after an amdgpu reset.
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import numpy as np
import soundfile as sf
import torch
from scipy.signal import butter, filtfilt
from qwen_tts import Qwen3TTSModel

HOST = os.environ.get("HEX_TTS_HOST", "0.0.0.0")
PORT = int(os.environ.get("HEX_TTS_PORT", "8885"))
CAST_CONFIG = os.environ.get("HEX_TTS_CONFIG", "/opt/hex-tts/cast-seeds/cast-voices.json")
MAX_BATCH = max(1, min(6, int(os.environ.get("HEX_TTS_MAX_BATCH", "4"))))
TARGET_ACTIVE_RMS = float(os.environ.get("HEX_TTS_TARGET_ACTIVE_RMS", "0.132"))
SOFT_LIMIT_KNEE = 0.72
SOFT_LIMIT_CEIL = 0.90
SAMPLE_RATE = 24000
CODEC_HZ = 12  # Qwen3-TTS-12Hz emits 12 codec tokens per second of speech
MAX_CHUNK_CHARS = max(140, min(320, int(os.environ.get("HEX_TTS_MAX_CHUNK_CHARS", "240"))))

# Unrecoverable ROCm/HIP context-poisoning error markers. After an amdgpu MODE2 GPU reset,
# any existing ROCm/PyTorch process holds a permanently poisoned /dev/kfd context and fails
# every subsequent GPU call with hipErrorLaunchFailure until process exit.
_UNRECOVERABLE_ROCM_PATTERNS = (
    "hiperrorlaunchfailure",
    "unspecified launch failure",
    "device-side assert",
    "illegal memory access",
    "hip error",
    "hiperrorillegaladdress",
    "hiperrorinvaliddevice",
    "hiperrormemoryaccess",
    "hiperrorhardware",
    "hiperrorunknown",
    "rocm error",
)


def _is_oom_exception(exc: BaseException) -> bool:
    """Return True for recoverable GPU out-of-memory errors (never treated as KFD corruption)."""
    oom_classes = tuple(
        cls
        for cls in (
            getattr(torch, "OutOfMemoryError", None),
            getattr(getattr(torch, "cuda", None), "OutOfMemoryError", None),
        )
        if isinstance(cls, type)
    )
    if oom_classes and isinstance(exc, oom_classes):
        return True
    return type(exc).__name__ == "OutOfMemoryError"


def is_unrecoverable_rocm_error(exc: BaseException) -> bool:
    """Return True when exc (or its __cause__/__context__ chain) indicates a poisoned ROCm/HIP context."""
    accel_cls = getattr(torch, "AcceleratorError", None)
    seen: set[int] = set()
    stack: list[BaseException] = [exc]
    while stack:
        cur = stack.pop()
        if id(cur) in seen:
            continue
        seen.add(id(cur))
        if not _is_oom_exception(cur):
            if (isinstance(accel_cls, type) and isinstance(cur, accel_cls)) or type(cur).__name__ == "AcceleratorError":
                return True
            msg = f"{type(cur).__name__}: {cur}".lower()
            if any(pat in msg for pat in _UNRECOVERABLE_ROCM_PATTERNS):
                return True
        if cur.__cause__ is not None:
            stack.append(cur.__cause__)
        if cur.__context__ is not None:
            stack.append(cur.__context__)
    return False


def abort_on_unrecoverable_rocm_error(
    exc: BaseException,
    context: str = "gpu",
    *,
    exit_fn=None,
) -> bool:
    """Fail-fast exit via os._exit(1) on unrecoverable ROCm/HIP errors so systemd clears /dev/kfd.

    Uses os._exit(1) (never sys.exit) to bypass atexit/PyTorch HIP teardown hooks that can hang
    or spew hipModuleUnload errors on a poisoned /dev/kfd queue.
    """
    if not is_unrecoverable_rocm_error(exc):
        return False
    msg = (
        f"[hex-tts] FATAL unrecoverable ROCm/HIP context error in {context} "
        f"({type(exc).__name__}: {exc}) -- forcing immediate exit so systemd clears /dev/kfd"
    )
    try:
        sys.stderr.write(msg + "\n")
        sys.stderr.flush()
    except Exception:
        pass
    try:
        sys.stdout.flush()
    except Exception:
        pass
    (os._exit if exit_fn is None else exit_fn)(1)
    return True


GPU_LOCK = threading.Lock()
MODELS: dict[str, Qwen3TTSModel] = {}
VOICE_PROMPTS: dict[str, dict[str, Any]] = {}
ALIAS_MAP: dict[str, str] = {}
READY = False
BOOT_STARTED_AT = time.time()
READY_AT = 0.0

STATS: dict[str, Any] = {
    "calls": 0,
    "batchCalls": 0,
    "turns": 0,
    "chunkedTurns": 0,
    "totalAudioSec": 0.0,
    "totalGenSec": 0.0,
    "lastCallAt": None,
}

_HP_B, _HP_A = butter(2, 70.0 / (SAMPLE_RATE * 0.5), btype="highpass")


def compute_safe_max_new_tokens(texts: list[str]) -> int:
    """Hard ceiling on 12Hz audio tokens so a missed EOS can NEVER spin for minutes
    while leaving generous headroom so speech NEVER cuts off mid-sentence."""
    longest_chars = max((len(t) for t in texts), default=40)
    # Normal English speech is ~13-16 chars/s; allow generous ~5.5 chars/s + 6s margin, capped at 42s (504 tokens)
    max_sec = min(42.0, max(7.0, (longest_chars / 5.5) + 6.0))
    return int(round(max_sec * CODEC_HZ))


_SENT_SPLIT_RE = re.compile(r"(?<=[.!?…])\s+|(?<=[.!?…][\"\')\]])\s+")
_CLAUSE_SPLIT_RES = (
    re.compile(r"(?<=[;:])\s+"),
    re.compile(r"\s+(?:—|–|-)\s+"),
    re.compile(r"(?<=,)\s+"),
)


def _split_long_sentence(sentence: str, max_chars: int) -> list[str]:
    s = sentence.strip()
    if len(s) <= max_chars:
        return [s] if s else []
    for pat in _CLAUSE_SPLIT_RES:
        parts = [pt.strip() for pt in pat.split(s) if pt.strip()]
        if len(parts) > 1:
            packed: list[str] = []
            cur = ""
            for pt in parts:
                cand = f"{cur} {pt}".strip() if cur else pt
                if len(cand) <= max_chars:
                    cur = cand
                else:
                    if cur:
                        packed.append(cur)
                    if len(pt) > max_chars:
                        packed.extend(_split_long_sentence(pt, max_chars))
                        cur = ""
                    else:
                        cur = pt
            if cur:
                packed.append(cur)
            if len(packed) > 1:
                return packed
    words = s.split()
    out: list[str] = []
    cur = ""
    for w in words:
        cand = f"{cur} {w}".strip() if cur else w
        if len(cand) <= max_chars or not cur:
            cur = cand
        else:
            out.append(cur)
            cur = w
    if cur:
        out.append(cur)
    return out


def split_into_speech_chunks(text: str, max_chars: int = MAX_CHUNK_CHARS) -> list[str]:
    """Split EVERY multi-sentence turn cleanly on sentence boundaries so Qwen3-TTS can NEVER
    emit early EOS after sentence 1 and silently drop the host's ending sentence!
    Tiny leading interjections (< 16 chars like 'Wait!' or 'Boom!') attach forward to the
    following sentence, never trailing behind a full period."""
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if not clean:
        return []
    raw_sents = [s.strip() for s in _SENT_SPLIT_RE.split(clean) if s.strip()]
    if not raw_sents:
        return [clean]
    merged: list[str] = []
    i = 0
    while i < len(raw_sents):
        s = raw_sents[i]
        if len(s) < 16 and i + 1 < len(raw_sents) and len(s) + 1 + len(raw_sents[i + 1]) <= max_chars:
            merged.append(f"{s} {raw_sents[i + 1]}")
            i += 2
        else:
            merged.append(s)
            i += 1
    chunks: list[str] = []
    for s in merged:
        if len(s) <= max_chars:
            chunks.append(s)
        else:
            chunks.extend(_split_long_sentence(s, max_chars))
    return chunks


def trim_subchunk_wav(wav: np.ndarray, sr: int = SAMPLE_RATE) -> np.ndarray:
    y = np.asarray(wav, dtype=np.float32).reshape(-1)
    if y.size == 0:
        return y
    y = y - float(np.mean(y))
    frame = max(1, int(sr * 0.015))
    n_frames = y.size // frame
    if n_frames > 4:
        rms_frames = np.sqrt(np.mean(y[: n_frames * frame].reshape(n_frames, frame) ** 2, axis=1) + 1e-12)
        peak_rms = float(np.max(rms_frames)) if rms_frames.size else 0.0
        thresh = max(10.0 ** (-56.0 / 20.0), min(10.0 ** (-48.0 / 20.0), peak_rms * 0.025))
        active = np.where(rms_frames > thresh)[0]
        if active.size > 0:
            s_idx = max(0, (int(active[0]) - 2) * frame)
            e_idx = min(y.size, (int(active[-1]) + 6) * frame)
            if e_idx > s_idx + int(sr * 0.10):
                y = y[s_idx:e_idx]
    fade = min(int(sr * 0.008), y.size // 4)
    if fade > 1:
        y = y.copy()
        y[:fade] *= 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fade, dtype=np.float32)))
        y[-fade:] *= 0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, fade, dtype=np.float32)))
    return y


def stitch_subchunks(parts: list[np.ndarray], sr: int = SAMPLE_RATE, gap_sec: float = 0.14) -> np.ndarray:
    if len(parts) == 1:
        return np.asarray(parts[0], dtype=np.float32).reshape(-1)
    gap = np.zeros(int(sr * gap_sec), dtype=np.float32)
    assembled: list[np.ndarray] = []
    for part in parts:
        trimmed = trim_subchunk_wav(part, sr)
        if trimmed.size == 0:
            continue
        if assembled:
            assembled.append(gap)
        assembled.append(trimmed)
    if not assembled:
        return np.asarray(parts[0], dtype=np.float32).reshape(-1)
    return np.concatenate(assembled)


def active_speech_rms(arr: np.ndarray, sr: int) -> float:
    """ITU-style 20ms active-speech gated RMS matching src/tts.py (Kokoro/PocketTTS)."""
    if arr.size == 0:
        return 0.0
    win = max(1, int(sr * 0.020))
    n_frames = arr.size // win
    if n_frames <= 0:
        return float(np.sqrt(np.mean(arr * arr)))
    frames = arr[: n_frames * win].reshape(n_frames, win)
    frame_pow = np.mean(frames * frames, axis=1)
    peak_pow = float(np.max(frame_pow))
    if peak_pow <= 1e-10:
        return 0.0
    gate = max(peak_pow * 0.0063, 6.3e-6)
    active = frame_pow[frame_pow >= gate]
    if active.size == 0:
        active = frame_pow
    return float(np.sqrt(np.mean(active)))


def soft_limit(arr: np.ndarray, knee: float = SOFT_LIMIT_KNEE, ceil: float = SOFT_LIMIT_CEIL) -> np.ndarray:
    headroom = max(0.01, ceil - knee)
    mag = np.abs(arr)
    over = mag > knee
    if not np.any(over):
        return arr
    out = arr.copy()
    excess = (mag[over] - knee) / headroom
    out[over] = np.sign(arr[over]) * (knee + headroom * np.tanh(excess))
    return out


def master_broadcast_wav(wav: np.ndarray, sr: int = SAMPLE_RATE) -> tuple[bytes, float]:
    y = np.asarray(wav, dtype=np.float32).reshape(-1)
    if y.size == 0:
        raise ValueError("Empty audio buffer")
    y = y - float(np.mean(y))
    if y.size > 64:
        try:
            y = filtfilt(_HP_B, _HP_A, y).astype(np.float32)
        except Exception:
            pass

    frame = max(1, int(sr * 0.015))
    n_frames = y.size // frame
    if n_frames > 4:
        rms_frames = np.sqrt(np.mean(y[: n_frames * frame].reshape(n_frames, frame) ** 2, axis=1) + 1e-12)
        peak_rms = float(np.max(rms_frames)) if rms_frames.size else 0.0
        thresh = max(10.0 ** (-56.0 / 20.0), min(10.0 ** (-48.0 / 20.0), peak_rms * 0.025))
        active = np.where(rms_frames > thresh)[0]
        if active.size > 0:
            s_idx = max(0, (int(active[0]) - 2) * frame)
            e_idx = min(y.size, (int(active[-1]) + 7) * frame)
            if e_idx > s_idx + int(sr * 0.15):
                y = y[s_idx:e_idx]

    # Exact 2-pass ITU active-speech leveling matching src/tts.py so hex-tts and Kokoro land dead-even
    rms = active_speech_rms(y, sr)
    if rms > 0.002:
        gain = min(6.8, max(0.32, TARGET_ACTIVE_RMS / rms))
        y = y * gain
    y = soft_limit(y)
    rms2 = active_speech_rms(y, sr)
    if rms2 > 0.004 and abs(rms2 - TARGET_ACTIVE_RMS) / TARGET_ACTIVE_RMS > 0.06:
        trim_gain = min(1.35, max(0.75, TARGET_ACTIVE_RMS / rms2))
        y = soft_limit(y * trim_gain)

    fin = min(int(sr * 0.018), y.size // 4)
    fout = min(int(sr * 0.024), y.size // 4)
    if fin > 1:
        y[:fin] *= 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fin, dtype=np.float32)))
    if fout > 1:
        y[-fout:] *= 0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, fout, dtype=np.float32)))

    lead = np.zeros(int(sr * 0.035), dtype=np.float32)
    tail = np.zeros(int(sr * 0.160), dtype=np.float32)
    y = np.concatenate([lead, y, tail])

    buf = io.BytesIO()
    sf.write(buf, y, sr, format="WAV", subtype="PCM_16")
    return buf.getvalue(), float(len(y) / sr)


def resolve_voice(raw_voice: str) -> str | None:
    key = str(raw_voice or "").strip().lower()
    return ALIAS_MAP.get(key)


class BusyError(RuntimeError):
    pass


def synthesize_items(items: list[dict[str, str]]) -> list[tuple[int, bytes, float]]:
    resolved: list[tuple[int, str, str, str]] = []
    for idx, it in enumerate(items):
        if not isinstance(it, dict):
            raise ValueError(f"Item {idx} must be an object")
        cid = resolve_voice(it.get("voice", ""))
        if not cid:
            raise KeyError(f"Unsupported voice for hex-tts: {it.get('voice')}")
        txt = str(it.get("text", "")).strip()
        if not txt:
            raise ValueError(f"Empty text at item {idx}")
        model_key = VOICE_PROMPTS[cid]["model"]
        resolved.append((idx, cid, model_key, txt))

    if not GPU_LOCK.acquire(timeout=5.0):
        raise BusyError("hex-tts GPU busy with another request")

    expanded: list[tuple[int, int, str, str, str]] = []
    chunked_turns = 0
    for orig_idx, cid, model_key, txt in resolved:
        sub_texts = split_into_speech_chunks(txt, MAX_CHUNK_CHARS)
        if len(sub_texts) > 1:
            chunked_turns += 1
        for sub_idx, stxt in enumerate(sub_texts):
            expanded.append((orig_idx, sub_idx, cid, model_key, stxt))

    raw_parts: dict[int, dict[int, np.ndarray]] = {}
    part_sr: dict[int, int] = {}
    out: dict[int, tuple[bytes, float]] = {}
    t0 = time.time()
    tot_audio = 0.0
    had_exc = False
    empty_cache_rocm_exc: BaseException | None = None
    try:
        for model_key in ("1.7B", "0.6B"):
            # Sort by text length so short chunks batch with short chunks and long chunks batch together!
            group = sorted([r for r in expanded if r[3] == model_key], key=lambda x: len(x[4]))
            if not group:
                continue
            model = MODELS[model_key]
            for start in range(0, len(group), MAX_BATCH):
                chunk = group[start : start + MAX_BATCH]
                texts = [c[4] for c in chunk]
                prompts = [VOICE_PROMPTS[c[2]]["prompt"] for c in chunk]
                max_tok = compute_safe_max_new_tokens(texts)
                with torch.inference_mode():
                    wavs, sr = model.generate_voice_clone(
                        text=texts if len(chunk) > 1 else texts[0],
                        language=["English"] * len(chunk) if len(chunk) > 1 else "English",
                        voice_clone_prompt=prompts,
                        max_new_tokens=max_tok,
                        repetition_penalty=1.08,
                    )
                if len(wavs) != len(chunk):
                    raise RuntimeError(f"hex-tts batch mismatch: expected {len(chunk)} wavs, got {len(wavs)}")
                for (orig_idx, sub_idx, cid, _mk, stxt), w in zip(chunk, wavs):
                    # Early-EOS truncation guard: >28 chars/sec is physically impossible English speech!
                    # Retry once if Qwen3-TTS dropped the tail of a sentence.
                    trimmed_chk = trim_subchunk_wav(w, sr)
                    dur_chk = trimmed_chk.size / float(sr) if sr else 0.0
                    min_expected = max(0.45, len(stxt) / 28.0)
                    if len(stxt) >= 24 and dur_chk < min_expected:
                        print(f"[hex-tts] early-EOS retry for {cid} ({dur_chk:.2f}s < {min_expected:.2f}s for {len(stxt)} chars)", flush=True)
                        with torch.inference_mode():
                            rw, rsr = model.generate_voice_clone(
                                text=stxt,
                                language="English",
                                voice_clone_prompt=[VOICE_PROMPTS[cid]["prompt"]],
                                max_new_tokens=compute_safe_max_new_tokens([stxt]),
                                repetition_penalty=1.03,
                            )
                        if rw and len(rw[0]) > len(w):
                            w = rw[0]
                            sr = rsr
                    raw_parts.setdefault(orig_idx, {})[sub_idx] = w
                    part_sr[orig_idx] = sr
        for orig_idx, _cid, _mk, _txt in resolved:
            pmap = raw_parts.get(orig_idx) or {}
            ordered = [pmap[k] for k in sorted(pmap.keys())]
            stitched = stitch_subchunks(ordered, part_sr.get(orig_idx, SAMPLE_RATE))
            wav_bytes, dur = master_broadcast_wav(stitched, part_sr.get(orig_idx, SAMPLE_RATE))
            out[orig_idx] = (wav_bytes, dur)
            tot_audio += dur
    except Exception:
        had_exc = True
        raise
    finally:
        try:
            torch.cuda.empty_cache()
        except Exception as cache_exc:
            if not had_exc and is_unrecoverable_rocm_error(cache_exc):
                empty_cache_rocm_exc = cache_exc
        GPU_LOCK.release()
    if empty_cache_rocm_exc is not None:
        raise empty_cache_rocm_exc

    dt = time.time() - t0
    STATS["turns"] += len(out)
    STATS["chunkedTurns"] += chunked_turns
    STATS["totalAudioSec"] = round(STATS["totalAudioSec"] + tot_audio, 2)
    STATS["totalGenSec"] = round(STATS["totalGenSec"] + dt, 2)
    STATS["lastCallAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    if len(items) > 1:
        STATS["batchCalls"] += 1
        print(
            f"[hex-tts] batch={len(out)}/{len(items)} chunks={len(expanded)} audio={tot_audio:.1f}s gen={dt:.1f}s rtf={dt/max(0.1,tot_audio):.2f}",
            flush=True,
        )
    else:
        STATS["calls"] += 1
        print(
            f"[hex-tts] speak voice={resolved[0][1]} ({resolved[0][2]}) chunks={len(expanded)} audio={tot_audio:.1f}s gen={dt:.1f}s",
            flush=True,
        )
    return [(i, out[i][0], out[i][1]) for i in sorted(out.keys())]


class HexTtsHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        return

    def _send_json(self, code: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path.split("?")[0] == "/health":
            try:
                vram_gb = round(torch.cuda.memory_allocated() / (1024 ** 3), 2) if torch.cuda.is_available() else 0.0
                gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu"
            except Exception as e:
                print(f"[hex-tts] /health GPU probe error: {e}", file=sys.stderr, flush=True)
                try:
                    self._send_json(503, {"ok": False, "ready": False, "error": str(e)})
                except Exception:
                    pass
                abort_on_unrecoverable_rocm_error(e, context="/health")
                return
            avg_rtf = (
                round(STATS["totalGenSec"] / STATS["totalAudioSec"], 3)
                if STATS["totalAudioSec"] > 0.1
                else None
            )
            self._send_json(
                200 if READY else 503,
                {
                    "ok": READY,
                    "ready": READY,
                    "busy": GPU_LOCK.locked(),
                    "gpu": gpu_name,
                    "vramGb": vram_gb,
                    "models": sorted(MODELS.keys()),
                    "voices": {
                        cid: {
                            "model": v["model"],
                            "pick": v["pick"],
                            "desc": v["desc"],
                            "aliases": v["aliases"],
                        }
                        for cid, v in VOICE_PROMPTS.items()
                    },
                    "uptimeSec": round(time.time() - BOOT_STARTED_AT, 1),
                    "stats": {**STATS, "avgRtf": avg_rtf},
                },
            )
            return
        self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self) -> None:
        if not READY:
            self._send_json(503, {"ok": False, "error": "hex-tts warming up"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            self._send_json(400, {"ok": False, "error": "Invalid Content-Length"})
            return
        if length <= 0 or length > 2_000_000:
            self._send_json(400, {"ok": False, "error": "Invalid body length"})
            return
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self._send_json(400, {"ok": False, "error": "Invalid JSON"})
            return
        if not isinstance(body, dict):
            self._send_json(400, {"ok": False, "error": "JSON body must be an object"})
            return

        route = self.path.split("?")[0]
        if route == "/speak":
            voice = str(body.get("voice", "")).strip()
            text = str(body.get("text", "")).strip()
            if not resolve_voice(voice):
                self._send_json(404, {"ok": False, "error": f"Voice not hosted on hex-tts: {voice}"})
                return
            if not text:
                self._send_json(400, {"ok": False, "error": "Empty text"})
                return
            try:
                _idx, wav_bytes, _dur = synthesize_items([{"voice": voice, "text": text}])[0]
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(wav_bytes)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(wav_bytes)
            except BusyError as e:
                self._send_json(503, {"ok": False, "error": str(e)})
            except ValueError as e:
                self._send_json(400, {"ok": False, "error": str(e)})
            except Exception as e:
                print(f"[hex-tts] /speak error: {e}", file=sys.stderr, flush=True)
                try:
                    self._send_json(500, {"ok": False, "error": str(e)})
                except Exception:
                    pass
                abort_on_unrecoverable_rocm_error(e, context="/speak")
            return

        if route == "/speak-batch":
            items = body.get("items")
            if not isinstance(items, list) or not items or len(items) > 32:
                self._send_json(400, {"ok": False, "error": "items must be a non-empty array (<= 32)"})
                return
            try:
                triples = synthesize_items(items)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "results": [
                            {
                                "index": orig_idx,
                                "wavBase64": base64.b64encode(wb).decode("ascii"),
                                "durationSec": round(dur, 3),
                            }
                            for orig_idx, wb, dur in triples
                        ],
                    },
                )
            except BusyError as e:
                self._send_json(503, {"ok": False, "error": str(e)})
            except KeyError as e:
                self._send_json(404, {"ok": False, "error": str(e)})
            except ValueError as e:
                self._send_json(400, {"ok": False, "error": str(e)})
            except Exception as e:
                print(f"[hex-tts] /speak-batch error: {e}", file=sys.stderr, flush=True)
                try:
                    self._send_json(500, {"ok": False, "error": str(e)})
                except Exception:
                    pass
                abort_on_unrecoverable_rocm_error(e, context="/speak-batch")
            return

        self._send_json(404, {"ok": False, "error": "Not found"})


def load_models_and_cast() -> None:
    global READY, READY_AT
    cfg = json.load(open(CAST_CONFIG, "r", encoding="utf-8"))
    print(f"[hex-tts] Loading Qwen3-TTS models on {torch.cuda.get_device_name(0)}...", flush=True)
    t0 = time.time()
    MODELS["1.7B"] = Qwen3TTSModel.from_pretrained(
        "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
        device_map="cuda:0",
        dtype=torch.bfloat16,
        attn_implementation="sdpa",
        local_files_only=True,
    )
    print(f"[hex-tts] 1.7B-Base loaded ({torch.cuda.memory_allocated()/1024**3:.2f} GB VRAM)", flush=True)
    MODELS["0.6B"] = Qwen3TTSModel.from_pretrained(
        "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
        device_map="cuda:0",
        dtype=torch.bfloat16,
        attn_implementation="sdpa",
        local_files_only=True,
    )
    print(f"[hex-tts] 0.6B-Base loaded (total {torch.cuda.memory_allocated()/1024**3:.2f} GB VRAM)", flush=True)

    for v in cfg:
        cid = v["id"]
        mkey = v["model"]
        prompt = MODELS[mkey].create_voice_clone_prompt(ref_audio=v["wav"], ref_text=v["text"])[0]
        VOICE_PROMPTS[cid] = {
            "model": mkey,
            "prompt": prompt,
            "pick": v["pick"],
            "desc": v["desc"],
            "aliases": v["aliases"],
        }
        ALIAS_MAP[cid.lower()] = cid
        for a in v["aliases"]:
            ALIAS_MAP[a.lower()] = cid
        print(f"[hex-tts] Cached prompt: {cid:7s} ({v['pick']}, {mkey}) aliases={v['aliases']}", flush=True)

    with torch.inference_mode():
        _ = MODELS["1.7B"].generate_voice_clone(
            text="Mic check.", language="English", voice_clone_prompt=[VOICE_PROMPTS["larry"]["prompt"]], max_new_tokens=48
        )
        _ = MODELS["0.6B"].generate_voice_clone(
            text="Mic check.", language="English", voice_clone_prompt=[VOICE_PROMPTS["fred"]["prompt"]], max_new_tokens=48
        )
    torch.cuda.empty_cache()

    READY = True
    READY_AT = time.time()
    print(
        f"[hex-tts] READY on http://{HOST}:{PORT} in {READY_AT - t0:.1f}s "
        f"(VRAM={torch.cuda.memory_allocated()/1024**3:.2f} GB, voices={len(VOICE_PROMPTS)}, maxBatch={MAX_BATCH})",
        flush=True,
    )


def load_models_and_cast_safe() -> None:
    try:
        load_models_and_cast()
    except Exception as e:
        print(f"[hex-tts] FATAL model load failed: {e}", file=sys.stderr, flush=True)
        os._exit(1)


def main() -> None:
    httpd = ThreadingHTTPServer((HOST, PORT), HexTtsHandler)
    httpd.daemon_threads = True

    def _stop(_sig: int, _frame: Any) -> None:
        print("[hex-tts] Shutting down cleanly...", flush=True)
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    t_load = threading.Thread(target=load_models_and_cast_safe, daemon=True)
    t_load.start()
    print(f"[hex-tts] HTTP listener bound on {HOST}:{PORT}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
