#!/usr/bin/env python3
"""
NIX/FM Local GPU Broadcast TTS Server (Qwen3-TTS on AMD Radeon 8060S / ROCm)
Listens on 0.0.0.0:8885 inside ai (CT 300) for nixfm (VM 130) LAN requests.

Hardened for 24/7 broadcast reliability:
- Length-sorted GPU batches (MAX_BATCH=4) so short turns never pad behind long turns.
- Strict per-chunk max_new_tokens derived from 12Hz codec rate (prevents runaway EOS loops!).
- Fast 503 fail-fast if GPU_LOCK is busy > 5s so callers never pile up behind a slow batch.
- Broadcast-clean -19 dBFS RMS mastering + 70Hz highpass + 95ms trailing breath.
"""
from __future__ import annotations

import base64
import io
import json
import os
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
TARGET_RMS_DBFS = float(os.environ.get("HEX_TTS_TARGET_RMS_DBFS", "-19.0"))
SAMPLE_RATE = 24000
CODEC_HZ = 12  # Qwen3-TTS-12Hz emits 12 codec tokens per second of speech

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
    "totalAudioSec": 0.0,
    "totalGenSec": 0.0,
    "lastCallAt": None,
}

_HP_B, _HP_A = butter(2, 70.0 / (SAMPLE_RATE * 0.5), btype="highpass")


def compute_safe_max_new_tokens(texts: list[str]) -> int:
    """Hard ceiling on 12Hz audio tokens so a missed EOS can NEVER spin for minutes."""
    longest_chars = max((len(t) for t in texts), default=40)
    # Normal English speech is ~13-16 chars/s; allow generous ~7 chars/s + 4s margin, capped at 26s (312 tokens)
    max_sec = min(26.0, max(6.5, (longest_chars / 7.0) + 4.0))
    return int(round(max_sec * CODEC_HZ))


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
        thresh = 10.0 ** (-46.0 / 20.0)
        active = np.where(rms_frames > thresh)[0]
        if active.size > 0:
            s_idx = max(0, (int(active[0]) - 2) * frame)
            e_idx = min(y.size, (int(active[-1]) + 4) * frame)
            if e_idx > s_idx + int(sr * 0.15):
                y = y[s_idx:e_idx]

    abs_y = np.abs(y)
    loud_mask = abs_y > (10.0 ** (-42.0 / 20.0))
    ref = y[loud_mask] if np.count_nonzero(loud_mask) > int(sr * 0.1) else y
    rms = float(np.sqrt(np.mean(ref ** 2) + 1e-12))
    target_rms = 10.0 ** (TARGET_RMS_DBFS / 20.0)
    gain = min(6.0, max(0.2, target_rms / rms))
    y = y * gain

    ceiling = 0.841
    peak = float(np.max(np.abs(y)))
    if peak > ceiling:
        y = np.tanh(y / ceiling) * ceiling

    lead = np.zeros(int(sr * 0.035), dtype=np.float32)
    tail = np.zeros(int(sr * 0.095), dtype=np.float32)
    y = np.concatenate([lead, y, tail])

    buf = io.BytesIO()
    sf.write(buf, y, sr, format="WAV", subtype="PCM_16")
    return buf.getvalue(), float(len(y) / sr)


def resolve_voice(raw_voice: str) -> str | None:
    key = str(raw_voice or "").strip().lower()
    return ALIAS_MAP.get(key)


class BusyError(RuntimeError):
    pass


def synthesize_items(items: list[dict[str, str]]) -> list[tuple[bytes, float]]:
    resolved: list[tuple[int, str, str, str]] = []
    for idx, it in enumerate(items):
        cid = resolve_voice(it.get("voice", ""))
        if not cid:
            raise KeyError(f"Unsupported voice for hex-tts: {it.get('voice')}")
        txt = str(it.get("text", "")).strip()
        if not txt:
            raise ValueError("Empty text")
        model_key = VOICE_PROMPTS[cid]["model"]
        resolved.append((idx, cid, model_key, txt))

    if not GPU_LOCK.acquire(timeout=5.0):
        raise BusyError("hex-tts GPU busy with another request")

    out: list[tuple[bytes, float] | None] = [None] * len(items)
    t0 = time.time()
    tot_audio = 0.0
    try:
        for model_key in ("1.7B", "0.6B"):
            # Sort by text length so short turns batch with short turns and long turns batch with long turns!
            group = sorted([r for r in resolved if r[2] == model_key], key=lambda x: len(x[3]))
            if not group:
                continue
            model = MODELS[model_key]
            for start in range(0, len(group), MAX_BATCH):
                chunk = group[start : start + MAX_BATCH]
                texts = [c[3] for c in chunk]
                prompts = [VOICE_PROMPTS[c[1]]["prompt"] for c in chunk]
                max_tok = compute_safe_max_new_tokens(texts)
                with torch.inference_mode():
                    wavs, sr = model.generate_voice_clone(
                        text=texts if len(chunk) > 1 else texts[0],
                        language=["English"] * len(chunk) if len(chunk) > 1 else "English",
                        voice_clone_prompt=prompts,
                        max_new_tokens=max_tok,
                        repetition_penalty=1.08,
                    )
                for (orig_idx, _cid, _mk, _txt), w in zip(chunk, wavs):
                    wav_bytes, dur = master_broadcast_wav(w, sr)
                    out[orig_idx] = (wav_bytes, dur)
                    tot_audio += dur
        torch.cuda.empty_cache()
    finally:
        GPU_LOCK.release()

    dt = time.time() - t0
    STATS["turns"] += len(items)
    STATS["totalAudioSec"] = round(STATS["totalAudioSec"] + tot_audio, 2)
    STATS["totalGenSec"] = round(STATS["totalGenSec"] + dt, 2)
    STATS["lastCallAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    if len(items) > 1:
        STATS["batchCalls"] += 1
        print(
            f"[hex-tts] batch={len(items)} audio={tot_audio:.1f}s gen={dt:.1f}s rtf={dt/max(0.1,tot_audio):.2f}",
            flush=True,
        )
    else:
        STATS["calls"] += 1
        print(
            f"[hex-tts] speak voice={resolved[0][1]} ({resolved[0][2]}) audio={tot_audio:.1f}s gen={dt:.1f}s",
            flush=True,
        )
    return [x for x in out if x is not None]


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
            vram_gb = round(torch.cuda.memory_allocated() / (1024 ** 3), 2) if torch.cuda.is_available() else 0.0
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
                    "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu",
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
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0 or length > 2_000_000:
            self._send_json(400, {"ok": False, "error": "Invalid body length"})
            return
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self._send_json(400, {"ok": False, "error": "Invalid JSON"})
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
                wav_bytes, _dur = synthesize_items([{"voice": voice, "text": text}])[0]
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(wav_bytes)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(wav_bytes)
            except BusyError as e:
                self._send_json(503, {"ok": False, "error": str(e)})
            except Exception as e:
                print(f"[hex-tts] /speak error: {e}", file=sys.stderr, flush=True)
                self._send_json(500, {"ok": False, "error": str(e)})
            return

        if route == "/speak-batch":
            items = body.get("items")
            if not isinstance(items, list) or not items or len(items) > 32:
                self._send_json(400, {"ok": False, "error": "items must be a non-empty array (<= 32)"})
                return
            try:
                pairs = synthesize_items(items)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "results": [
                            {
                                "index": i,
                                "wavBase64": base64.b64encode(wb).decode("ascii"),
                                "durationSec": round(dur, 3),
                            }
                            for i, (wb, dur) in enumerate(pairs)
                        ],
                    },
                )
            except BusyError as e:
                self._send_json(503, {"ok": False, "error": str(e)})
            except KeyError as e:
                self._send_json(404, {"ok": False, "error": str(e)})
            except Exception as e:
                print(f"[hex-tts] /speak-batch error: {e}", file=sys.stderr, flush=True)
                self._send_json(500, {"ok": False, "error": str(e)})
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


def main() -> None:
    httpd = ThreadingHTTPServer((HOST, PORT), HexTtsHandler)
    httpd.daemon_threads = True

    def _stop(_sig: int, _frame: Any) -> None:
        print("[hex-tts] Shutting down cleanly...", flush=True)
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    t_load = threading.Thread(target=load_models_and_cast, daemon=True)
    t_load.start()
    print(f"[hex-tts] HTTP listener bound on {HOST}:{PORT}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
