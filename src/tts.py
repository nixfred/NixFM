#!/usr/bin/env python3
"""Lean, fast Kyutai PocketTTS voice server for NIX/FM (127.0.0.1:8881).
21 cached real-sounding human English voices (temp=0.72 + per-turn prosody dynamics)
with automatic Kokoro-82M ONNX fallback."""
import io
import json
import os
import re
import subprocess
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import numpy as np

PORT = int(os.environ.get("KOKORO_PORT", "8881"))
KOKORO_MODEL = os.environ.get("KOKORO_MODEL", "/opt/nixfm/models/kokoro-v1.0.onnx")
KOKORO_VOICES = os.environ.get("KOKORO_VOICES", "/opt/nixfm/models/voices-v1.0.bin")
LARRY_CLONE_WAV = os.environ.get("LARRY_CLONE_WAV", "/opt/nixfm/models/larry_ref.wav")
LARRY_CLONE_STATE = os.environ.get("LARRY_CLONE_STATE", "/opt/nixfm/models/larry_pocket_state.safetensors")
LARRY_CLONE_ENABLED = os.environ.get("LARRY_POCKET_CLONE", "1").lower() not in ("0", "false", "no")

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

# Strictly reserved for the 9 studio hosts (NEVER handed to Street ATL passersby!)
STUDIO_HOST_VOICES = frozenset({
    "am_eric", "larry", "larry_cloned", "stuart_bell", "fantine",
    "cosette", "vera", "paul", "anna", "jean", "eponine",
})

# 16 brand-new dedicated Atlanta Street Guest voice blends built from Kokoro's unused voice tensors
# (0 overlap with studio hosts, diverse American/ATL + expat timbres, < 50 KB total RAM!).
STREET_VOICE_SPECS = {
    "atl_tasha":   {"blend": [("af_heart", 0.72), ("af_bella", 0.28)],    "lively": [("af_bella", 0.55), ("af_heart", 0.45)],   "speed": 0.96, "lang": "en-us"},
    "atl_darius":  {"blend": [("am_onyx", 0.65), ("am_michael", 0.35)],   "lively": [("am_michael", 0.60), ("am_onyx", 0.40)],  "speed": 0.93, "lang": "en-us"},
    "atl_chloe":   {"blend": [("af_nova", 0.70), ("af_sky", 0.30)],       "lively": [("af_sky", 0.55), ("af_nova", 0.45)],      "speed": 0.99, "lang": "en-us"},
    "atl_andre":   {"blend": [("am_liam", 0.65), ("am_puck", 0.35)],      "lively": [("am_puck", 0.55), ("am_liam", 0.45)],     "speed": 0.97, "lang": "en-us"},
    "atl_priya":   {"blend": [("af_aoede", 0.65), ("af_sarah", 0.35)],    "lively": [("af_sarah", 0.55), ("af_aoede", 0.45)],   "speed": 0.96, "lang": "en-us"},
    "atl_cole":    {"blend": [("am_fenrir", 0.72), ("am_adam", 0.28)],    "lively": [("am_adam", 0.50), ("am_fenrir", 0.50)],   "speed": 0.92, "lang": "en-us"},
    "atl_simone":  {"blend": [("af_river", 0.70), ("af_nicole", 0.30)],   "lively": [("af_heart", 0.45), ("af_river", 0.55)],   "speed": 0.94, "lang": "en-us"},
    "atl_mateo":   {"blend": [("am_puck", 0.72), ("am_echo", 0.28)],      "lively": [("am_puck", 0.85), ("am_liam", 0.15)],     "speed": 1.00, "lang": "en-us"},
    "atl_keisha":  {"blend": [("af_jessica", 0.68), ("af_kore", 0.32)],   "lively": [("af_kore", 0.55), ("af_jessica", 0.45)],  "speed": 0.96, "lang": "en-us"},
    "atl_jordan":  {"blend": [("am_echo", 0.70), ("am_michael", 0.30)],   "lively": [("am_echo", 0.55), ("am_puck", 0.45)],     "speed": 0.94, "lang": "en-us"},
    "atl_hana":    {"blend": [("af_sky", 0.70), ("af_bella", 0.30)],      "lively": [("af_bella", 0.55), ("af_sky", 0.45)],     "speed": 0.98, "lang": "en-us"},
    "atl_trevor":  {"blend": [("bm_daniel", 0.70), ("bm_lewis", 0.30)],   "lively": [("bm_lewis", 0.55), ("bm_daniel", 0.45)],  "speed": 0.95, "lang": "en-gb"},
    "atl_bianca":  {"blend": [("af_alloy", 0.65), ("af_nova", 0.35)],     "lively": [("af_nova", 0.60), ("af_alloy", 0.40)],    "speed": 0.98, "lang": "en-us"},
    "atl_devante": {"blend": [("am_adam", 0.65), ("am_onyx", 0.35)],      "lively": [("am_adam", 0.75), ("am_michael", 0.25)],  "speed": 0.92, "lang": "en-us"},
    "atl_gemma":   {"blend": [("bf_emma", 0.72), ("bf_lily", 0.28)],      "lively": [("bf_lily", 0.55), ("bf_emma", 0.45)],     "speed": 0.96, "lang": "en-gb"},
    "atl_omar":    {"blend": [("bm_fable", 0.65), ("am_michael", 0.35)],  "lively": [("bm_fable", 0.80), ("am_puck", 0.20)],    "speed": 0.95, "lang": "en-us"},
    # 20 dedicated Omarchy World Cruise international-accent locals & ship characters
    # Smoothed studio-grade blends: 62%-70% silky native English Kokoro carrier + 30%-38%
    # warm regional accent flavor at calm conversational speed (0.93-0.96x) — eliminates
    # metallic vocoder buzz from heavy non-English tensor weighting while keeping authentic accents!
    "cruise_miami_f":     {"blend": [("af_bella", 0.64), ("ef_dora", 0.36)],     "lively": [("af_heart", 0.62), ("ef_dora", 0.38)],     "speed": 0.95, "lang": "en-us"},
    "cruise_nassau_m":    {"blend": [("bm_fable", 0.64), ("am_michael", 0.36)],  "lively": [("bm_fable", 0.66), ("am_echo", 0.34)],     "speed": 0.94, "lang": "en-gb"},
    "cruise_cozumel_m":   {"blend": [("am_michael", 0.64), ("em_alex", 0.36)],   "lively": [("am_echo", 0.62), ("em_alex", 0.38)],      "speed": 0.94, "lang": "en-us"},
    "cruise_cartagena_f": {"blend": [("af_heart", 0.64), ("ef_dora", 0.36)],     "lively": [("af_bella", 0.62), ("ef_dora", 0.38)],     "speed": 0.95, "lang": "en-us"},
    "cruise_rio_m":       {"blend": [("am_michael", 0.64), ("pm_alex", 0.36)],   "lively": [("am_echo", 0.62), ("pm_alex", 0.38)],      "speed": 0.95, "lang": "en-us"},
    "cruise_rio_f":       {"blend": [("af_bella", 0.64), ("pf_dora", 0.36)],     "lively": [("af_heart", 0.62), ("pf_dora", 0.38)],     "speed": 0.95, "lang": "en-us"},
    "cruise_capetown_m":  {"blend": [("bm_daniel", 0.60), ("bm_lewis", 0.40)],   "lively": [("bm_lewis", 0.58), ("bm_fable", 0.42)],    "speed": 0.94, "lang": "en-gb"},
    "cruise_lisbon_f":    {"blend": [("bf_emma", 0.64), ("pf_dora", 0.36)],      "lively": [("bf_isabella", 0.62), ("pf_dora", 0.38)],  "speed": 0.94, "lang": "en-gb"},
    "cruise_barcelona_m": {"blend": [("bm_fable", 0.64), ("em_alex", 0.36)],     "lively": [("bm_lewis", 0.62), ("em_alex", 0.38)],     "speed": 0.95, "lang": "en-gb"},
    "cruise_italy_m":     {"blend": [("bm_daniel", 0.64), ("im_nicola", 0.36)],  "lively": [("bm_fable", 0.62), ("im_nicola", 0.38)],   "speed": 0.94, "lang": "en-gb"},
    "cruise_italy_f":     {"blend": [("bf_isabella", 0.64), ("if_sara", 0.36)],  "lively": [("bf_emma", 0.62), ("if_sara", 0.38)],      "speed": 0.95, "lang": "en-gb"},
    "cruise_greece_m":    {"blend": [("bm_fable", 0.64), ("im_nicola", 0.36)],   "lively": [("bm_daniel", 0.62), ("im_nicola", 0.38)],  "speed": 0.94, "lang": "en-gb"},
    "cruise_iceland_f":   {"blend": [("bf_emma", 0.66), ("ff_siwis", 0.34)],     "lively": [("bf_lily", 0.64), ("ff_siwis", 0.36)],     "speed": 0.94, "lang": "en-gb"},
    "cruise_paris_f":     {"blend": [("bf_emma", 0.62), ("ff_siwis", 0.38)],     "lively": [("bf_isabella", 0.60), ("ff_siwis", 0.40)], "speed": 0.94, "lang": "en-gb"},
    "cruise_singapore_f": {"blend": [("bf_emma", 0.66), ("zf_xiaoxiao", 0.34)],  "lively": [("bf_lily", 0.64), ("zf_xiaoxiao", 0.36)],  "speed": 0.95, "lang": "en-gb"},
    "cruise_india_m":     {"blend": [("bm_daniel", 0.64), ("hm_omega", 0.36)],   "lively": [("bm_fable", 0.62), ("hm_omega", 0.38)],    "speed": 0.94, "lang": "en-gb"},
    "cruise_tokyo_m":     {"blend": [("am_echo", 0.66), ("jm_kumo", 0.34)],      "lively": [("am_michael", 0.64), ("jm_kumo", 0.36)],   "speed": 0.93, "lang": "en-us"},
    "cruise_tokyo_f":     {"blend": [("af_sarah", 0.66), ("jf_alpha", 0.34)],    "lively": [("af_bella", 0.64), ("jf_alpha", 0.36)],    "speed": 0.94, "lang": "en-us"},
    "cruise_sydney_m":    {"blend": [("bm_lewis", 0.66), ("am_michael", 0.34)],  "lively": [("bm_lewis", 0.62), ("am_echo", 0.38)],     "speed": 0.95, "lang": "en-gb"},
    "cruise_dj_hype":     {"blend": [("am_michael", 0.58), ("bm_fable", 0.42)],  "lively": [("am_echo", 0.55), ("am_puck", 0.45)],      "speed": 0.96, "lang": "en-us"},
}

lock = threading.Lock()
pocket_model = None
pocket_states = {}
kokoro_model = None
larry_styles = {}
street_styles = {}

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

    # Path 1: Clone Larry's signature voice straight into Kyutai PocketTTS (zero staccato, 100% local!)
    has_vc = bool(getattr(pocket_model, "has_voice_cloning", False))
    if LARRY_CLONE_ENABLED:
        if os.path.isfile(LARRY_CLONE_STATE):
            try:
                pocket_states["larry_cloned"] = pocket_model.get_state_for_audio_prompt(Path(LARRY_CLONE_STATE))
                print(f"[tts] Larry PocketTTS cloned voice loaded from {LARRY_CLONE_STATE}", flush=True)
            except Exception as lexc:
                print(f"[tts] Larry safetensors state load skipped: {lexc!r}", flush=True)
        if "larry_cloned" not in pocket_states and os.path.isfile(LARRY_CLONE_WAV):
            if has_vc:
                try:
                    t_clone = time.time()
                    pocket_states["larry_cloned"] = pocket_model.get_state_for_audio_prompt(
                        Path(LARRY_CLONE_WAV), truncate=True
                    )
                    print(
                        f"[tts] Larry voice CLONED into PocketTTS from {LARRY_CLONE_WAV} in {time.time() - t_clone:.2f}s!",
                        flush=True,
                    )
                except Exception as lexc:
                    print(f"[tts] Larry WAV clone failed (using Kokoro fallback): {lexc!r}", flush=True)
            else:
                print(
                    f"[tts] Larry reference WAV staged at {LARRY_CLONE_WAV}; awaiting HF_TOKEN for kyutai/pocket-tts to unlock voice cloning (Kokoro fallback active)",
                    flush=True,
                )

    print(
        f"[tts] PocketTTS ready in {time.time() - t0:.2f}s (sr={pocket_model.sample_rate}, temp={pocket_model.temp}, has_voice_cloning={has_vc}, larry_cloned={'larry_cloned' in pocket_states}, cached={len(pocket_states)}/{len(POCKET_VOICES)})",
        flush=True,
    )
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

    # Pre-blend 16 distinct non-host Atlanta street guest voice personas (pure 2 KB style tensors)
    def _blend_style(pairs):
        acc = None
        for vname, weight in pairs:
            vec = kokoro_model.get_voice_style(vname) * float(weight)
            acc = vec if acc is None else (acc + vec)
        return acc.astype(np.float32)

    for sid, spec in STREET_VOICE_SPECS.items():
        try:
            base_vec = _blend_style(spec["blend"])
            lively_vec = _blend_style(spec["lively"])
            street_styles[sid] = {
                "base": base_vec,
                "lively": lively_vec,
                "warm": (base_vec * 0.85 + lively_vec * 0.15).astype(np.float32),
                "speed": float(spec["speed"]),
                "lang": str(spec["lang"]),
            }
        except Exception as sexc:
            print(f"[tts] skipped street voice {sid}: {sexc!r}", flush=True)
    print(f"[tts] Street ATL blended voices ready: {len(street_styles)}/{len(STREET_VOICE_SPECS)}", flush=True)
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


TARGET_ACTIVE_RMS = 0.132  # Calibrated to Devon (paul) at ~-19.0 LUFS pre-master -> -16.0 LUFS broadcast master
SOFT_LIMIT_KNEE = 0.72     # Linear below 0.72 (-2.85 dBFS), smooth tanh soft-ceiling to 0.90 (-0.9 dBFS)
SOFT_LIMIT_CEIL = 0.90


def active_speech_rms(arr: np.ndarray, sr: int) -> float:
    """Compute ITU-style active-speech gated RMS over 20ms frames so pauses and breath
    gaps never skew loudness between fast and slow speakers."""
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
    # Gate out silence/breaths more than 22 dB below peak frame power (and below -52 dBFS)
    gate = max(peak_pow * 0.0063, 6.3e-6)
    active = frame_pow[frame_pow >= gate]
    if active.size == 0:
        active = frame_pow
    return float(np.sqrt(np.mean(active)))


def soft_limit(arr: np.ndarray, knee: float = SOFT_LIMIT_KNEE, ceil: float = SOFT_LIMIT_CEIL) -> np.ndarray:
    """Transparent tanh soft-knee peak limiter: preserves natural vocal dynamics below
    `knee` while smoothly taming consonant spikes up to `ceil` without pulling down RMS."""
    headroom = max(0.01, ceil - knee)
    mag = np.abs(arr)
    over = mag > knee
    if not np.any(over):
        return arr
    out = arr.copy()
    excess = (mag[over] - knee) / headroom
    out[over] = np.sign(arr[over]) * (knee + headroom * np.tanh(excess))
    return out


def trim_and_polish(arr: np.ndarray, sr: int) -> np.ndarray:
    """Trim excess dead silence at turn edges (preserving soft breaths & consonant releases),
    level EVERY host voice cleanly to Devon's exact active-speech loudness (-19.0 LUFS),
    tame transient spikes with a smooth soft-knee limiter, and apply raised-cosine fades."""
    arr = np.asarray(arr, dtype=np.float32).reshape(-1)
    if arr.size < int(sr * 0.15):
        return arr

    # Remove DC offset
    arr = arr - float(np.mean(arr))

    # Gentle adaptive silence trim (-36 dB relative to clip peak, floor -52 dBFS) so quiet raw voices
    # like stuart_bell never lose soft consonants before makeup gain is applied.
    abs_arr = np.abs(arr)
    raw_peak = float(np.max(abs_arr)) if arr.size else 0.0
    trim_thresh = max(0.0015, min(0.0035, raw_peak * 0.018))
    active = np.flatnonzero(abs_arr > trim_thresh)
    if active.size > 0:
        start = max(0, int(active[0]) - int(sr * 0.045))
        end = min(arr.size, int(active[-1]) + int(sr * 0.080))
        if end - start >= int(sr * 0.12):
            arr = arr[start:end].copy()

    # Pass 1: Active-speech RMS leveling across all 22 PocketTTS/Kokoro voices (up to +16.5 dB safe makeup
    # so quiet voices like stuart_bell & cosette land dead-even with Devon, never stranded -11 dB low!)
    rms = active_speech_rms(arr, sr)
    if rms > 0.002:
        gain = min(6.8, max(0.32, TARGET_ACTIVE_RMS / rms))
        arr = arr * gain

    # Smooth soft-knee peak limiting (tames peaks cleanly instead of linearly crushing whole turn down)
    arr = soft_limit(arr)

    # Pass 2: Fine trim if heavy transient limiting pulled active RMS slightly under target
    rms2 = active_speech_rms(arr, sr)
    if rms2 > 0.004 and abs(rms2 - TARGET_ACTIVE_RMS) / TARGET_ACTIVE_RMS > 0.06:
        trim_gain = min(1.35, max(0.75, TARGET_ACTIVE_RMS / rms2))
        arr = soft_limit(arr * trim_gain)

    # Silky 18ms raised-cosine fade-in and 24ms fade-out so stitched sentences & speaker turns flow smoothly
    fin = min(int(sr * 0.018), arr.size // 4)
    fout = min(int(sr * 0.024), arr.size // 4)
    if fin > 1:
        arr[:fin] *= 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fin, dtype=np.float32)))
    if fout > 1:
        arr[-fout:] *= 0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, fout, dtype=np.float32)))
    return arr


def compress_dead_pauses(arr: np.ndarray, sr: int, max_pause_sec: float = 0.36, target_pause_sec: float = 0.17) -> np.ndarray:
    """Detect unnatural mid-sentence dead-air holes (>360ms) that neural TTS occasionally
    hallucinates and smoothly compress them to a crisp 170ms human breath with cosine crossfades."""
    if arr.size < int(sr * 0.6):
        return arr
    win = max(1, int(sr * 0.020))
    n_frames = arr.size // win
    if n_frames < 20:
        return arr
    frames = arr[: n_frames * win].reshape(n_frames, win)
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    peak_rms = float(np.max(rms)) if rms.size else 0.0
    if peak_rms <= 1e-4:
        return arr
    sil_thresh = max(0.0025, peak_rms * 0.065)
    is_sil = rms < sil_thresh

    max_sil_frames = int(round(max_pause_sec / 0.020))
    keep_half_frames = max(2, int(round((target_pause_sec / 2.0) / 0.020)))
    xfade = min(int(sr * 0.012), win)

    # Identify internal silence runs (ignore leading/trailing silence which trim_and_polish handles)
    out_segments: list[np.ndarray] = []
    i = 0
    seg_start_sample = 0
    modified = False
    while i < n_frames:
        if not is_sil[i]:
            i += 1
            continue
        run_start = i
        while i < n_frames and is_sil[i]:
            i += 1
        run_len = i - run_start
        # Only compress strictly internal stalls (voiced audio exists both before and after)
        if run_start > 2 and i < n_frames - 2 and run_len > max_sil_frames:
            cut_left = (run_start + keep_half_frames) * win
            cut_right = (i - keep_half_frames) * win
            if cut_right > cut_left + xfade * 2:
                out_segments.append(arr[seg_start_sample:cut_left])
                seg_start_sample = cut_right
                modified = True
    if not modified:
        return arr
    out_segments.append(arr[seg_start_sample:])

    # Crossfade splice boundaries to guarantee zero clicks
    result = out_segments[0]
    for nxt in out_segments[1:]:
        if result.size > xfade and nxt.size > xfade:
            fade_out = 0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, xfade, dtype=np.float32)))
            fade_in = 1.0 - fade_out
            blend = result[-xfade:] * fade_out + nxt[:xfade] * fade_in
            result = np.concatenate([result[:-xfade], blend, nxt[xfade:]])
        else:
            result = np.concatenate([result, nxt])
    return result


def measure_spoken_wps(arr: np.ndarray, sr: int, text: str) -> tuple[float, float, int]:
    """Measure spoken words-per-second (WPS) over trimmed speech span.
    Healthy natural FM radio anchor cadence is ~2.2 to 3.3 WPS (132 to 198 WPM)."""
    words = len(re.findall(r"[A-Za-z0-9]+(?:'[A-Za-z]+)?", text))
    if words < 1 or arr.size < int(sr * 0.15):
        return 0.0, 0.0, words
    abs_arr = np.abs(arr)
    peak = float(np.max(abs_arr)) if arr.size else 0.0
    if peak <= 1e-4:
        return 0.0, 0.0, words
    active = np.flatnonzero(abs_arr > max(0.002, peak * 0.025))
    if active.size < 10:
        return 0.0, 0.0, words
    dur_sec = float(active[-1] - active[0]) / float(sr)
    if dur_sec <= 0.15:
        return 0.0, dur_sec, words
    return float(words) / dur_sec, dur_sec, words


def nudge_tempo_pitch_safe(arr: np.ndarray, sr: int, factor: float) -> np.ndarray:
    """Apply a gentle pitch-preserving tempo nudge (strictly clamped to [0.90, 1.10])
    via FFmpeg atempo so slightly rushed or dragging TTS clips lock cleanly into FM anchor cadence."""
    factor = max(0.90, min(1.10, float(factor)))
    if abs(factor - 1.0) < 0.025 or arr.size < int(sr * 0.35):
        return arr
    pcm_in = np.clip(arr * 32767.0, -32768.0, 32767.0).astype(np.int16).tobytes()
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error",
                "-f", "s16le", "-ar", str(int(sr)), "-ac", "1", "-i", "pipe:0",
                "-af", f"atempo={factor:.4f}",
                "-f", "s16le", "-ar", str(int(sr)), "-ac", "1", "pipe:1",
            ],
            input=pcm_in,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=8,
            check=True,
        )
        if proc.stdout and len(proc.stdout) >= 400:
            return (np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32) / 32767.0)
    except Exception:
        pass
    return arr


IDEAL_FM_WPS = 2.95       # Pure trimmed-speech target (~2.75 WPS end-to-end with natural breaths)
RETRY_MIN_WPS = 1.90      # Only pay for a 2nd neural pass on genuinely dragging outliers (<1.90 WPS)
RETRY_MAX_WPS = 3.78      # Only pay for a 2nd neural pass on genuinely rushed outliers (>3.78 WPS)
POLISH_MIN_WPS = 2.02     # Fast (~25ms) pitch-preserving atempo polish band for mildly slow clips
POLISH_MAX_WPS = 3.55     # Fast (~25ms) pitch-preserving atempo polish band for mildly brisk clips


def generate_pocket_chunk_stabilized(state, chunk_text: str, base_temp: float, sr: int) -> tuple[np.ndarray, float, str]:
    """Generate one PocketTTS chunk with closed-loop cadence stabilization:
    1. Smooth natural temperature (clamped to [0.66, 0.79] so flow-matching duration stays rock-steady)
    2. Compress unnatural >360ms internal dead-air stalls
    3. If >=6 words fall outside [1.90, 3.78] pure-speech WPS, retry ONCE at temp=0.69 and pick best take
    4. Apply subtle pitch-preserving +/-10% atempo polish if still mildly outside [2.02, 3.55] WPS."""
    t_eff = adaptive_sentence_temp(chunk_text, base_temp)
    pocket_model.temp = t_eff
    a1 = pocket_model.generate_audio(state, chunk_text)
    if hasattr(a1, "detach"):
        a1 = a1.detach().cpu().numpy()
    a1 = compress_dead_pauses(np.asarray(a1, dtype=np.float32).reshape(-1), sr)
    wps1, _, wc = measure_spoken_wps(a1, sr, chunk_text)
    best = a1
    best_wps = wps1
    retried = False
    nudged = False

    if wc >= 6 and wps1 > 0 and (wps1 < RETRY_MIN_WPS or wps1 > RETRY_MAX_WPS):
        retried = True
        pocket_model.temp = 0.69
        a2 = pocket_model.generate_audio(state, chunk_text)
        if hasattr(a2, "detach"):
            a2 = a2.detach().cpu().numpy()
        a2 = compress_dead_pauses(np.asarray(a2, dtype=np.float32).reshape(-1), sr)
        wps2, _, _ = measure_spoken_wps(a2, sr, chunk_text)
        if wps2 > 0 and abs(wps2 - IDEAL_FM_WPS) < abs(wps1 - IDEAL_FM_WPS):
            best = a2
            best_wps = wps2

    # Gentle pitch-safe tempo polish if still slightly outside ideal broadcast range (~25ms, zero neural cost)
    if wc >= 6 and best_wps > POLISH_MAX_WPS:
        # Mildly brisk -> slow down gently (atempo < 1.0)
        factor = max(0.90, min(0.97, 3.30 / best_wps))
        best = nudge_tempo_pitch_safe(best, sr, factor)
        nudged = True
    elif wc >= 6 and 0 < best_wps < POLISH_MIN_WPS:
        # Mildly sluggish -> tighten gently (atempo > 1.0)
        factor = min(1.10, max(1.03, 2.30 / best_wps))
        best = nudge_tempo_pitch_safe(best, sr, factor)
        nudged = True

    cad_tag = ("+retry" if retried else "") + ("+nudge" if nudged else "")
    return trim_and_polish(best, sr), t_eff, cad_tag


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


def _estimate_tokens(s: str) -> int:
    """Conservative BPE token estimate for PocketTTS's 50-token chunk limit
    (accounts for punctuation, contractions, hyphenated tech words, and numbers)."""
    words = re.findall(r"[A-Za-z0-9]+|[^\sA-Za-z0-9]", s)
    return int(len(words) * 1.38)


def _split_long_clause(sentence: str, max_tokens: int = 34, max_chars: int = 138) -> list[tuple[str, bool]]:
    """Recursively split a long sentence at natural human clause boundaries so PocketTTS
    NEVER hits its 50-token ceiling (where it warns 'generation may skip words').
    Returns [(chunk_text, is_internal_clause_split), ...]."""
    s = re.sub(r"\s+", " ", sentence).strip()
    if not s:
        return []
    if _estimate_tokens(s) <= max_tokens and len(s) <= max_chars:
        return [(s, False)]

    mid = len(s) // 2
    # Try progressively softer natural break points closest to the middle of the sentence
    split_patterns = [
        r"(?<=[;:…])\s+",
        r"\s+(?:--|—|–|-)\s+",
        r"(?<=,)\s+",
        r"\s+(?=(?:and|but|so|because|while|which|though|although|yet|or|when|where|if|unless|while)\b)",
    ]
    for pat in split_patterns:
        matches = list(re.finditer(pat, s))
        candidates = [m for m in matches if m.start() >= 22 and (len(s) - m.end()) >= 18]
        if candidates:
            best = min(candidates, key=lambda m: abs(m.start() - mid))
            left = s[: best.start()].strip()
            right = s[best.end() :].strip()
            if left and right:
                left_parts = _split_long_clause(left, max_tokens=max_tokens, max_chars=max_chars)
                right_parts = _split_long_clause(right, max_tokens=max_tokens, max_chars=max_chars)
                # Mark the boundary between left and right as a short internal clause breath
                if left_parts:
                    txt, _ = left_parts[-1]
                    left_parts[-1] = (txt, True)
                return left_parts + right_parts

    # Last-resort word-boundary split for totally unpunctuated run-on sentences
    words = s.split(" ")
    if len(words) > 6:
        cut = len(words) // 2
        left = " ".join(words[:cut]).strip()
        right = " ".join(words[cut:]).strip()
        left_parts = _split_long_clause(left, max_tokens=max_tokens, max_chars=max_chars)
        right_parts = _split_long_clause(right, max_tokens=max_tokens, max_chars=max_chars)
        if left_parts:
            txt, _ = left_parts[-1]
            left_parts[-1] = (txt, True)
        return left_parts + right_parts
    return [(s, False)]


def split_sentences_for_prosody(text: str, max_single: int = 132, max_tokens: int = 34) -> list[tuple[str, bool]]:
    """Split multi-sentence turns on sentence boundaries (including Unicode ellipsis …)
    AND split overly long clauses so both PocketTTS and Kokoro preserve expressive inflection,
    natural human breathing, and ZERO >50-token skipped-word warnings.
    Returns list of (chunk_text, is_clause_pause_after)."""
    clean = re.sub(r"\s+", " ", text).strip()
    if not clean:
        return []
    # Split on full sentence stops including Unicode ellipsis … (prevents 70-token PocketTTS runs)
    raw_parts = [p.strip() for p in re.split(r"(?<=[.!?…])\s+", clean) if p.strip()]
    if not raw_parts:
        raw_parts = [clean]

    merged: list[str] = []
    for part in raw_parts:
        # Pack consecutive short sentences into a single coherent <=32-token prosody span so
        # PocketTTS carries ONE consistent human speaking rate & breath contour across the thought
        # instead of resetting tempo randomly every 5 words!
        cand = f"{merged[-1]} {part}" if merged else part
        if (
            merged
            and len(cand) <= max_single
            and _estimate_tokens(cand) <= max_tokens
            and not merged[-1].endswith(("...", "…"))
        ):
            merged[-1] = cand
        else:
            merged.append(part)

    final_chunks: list[tuple[str, bool]] = []
    for sentence in merged:
        final_chunks.extend(_split_long_clause(sentence, max_tokens=max_tokens, max_chars=max_single + 20))
    return final_chunks


def breath_gap_sec(sentence: str, is_clause_split: bool = False) -> float:
    """Natural human inter-sentence and inter-clause breath timing driven by punctuation."""
    s = sentence.strip()
    if is_clause_split:
        return 0.075 if s.endswith((",", ";", ":")) else 0.065
    if s.endswith(("...", "…")):
        return 0.20
    if s.endswith("?"):
        return 0.18
    if s.endswith("!"):
        return 0.125
    if len(s) > 110:
        return 0.165
    return 0.145


EXPRESSIVE_RE = re.compile(
    r"\b(?:haha|heh|whoa|wait|hold on|hang on|honestly|seriously|come on|no way|oh man|dude|bro|brother|love|actually|look|listen|yep|nope|exactly|alright|damn|hell|oof|unreal|plot twist|fair enough|trust me|brilliant|genius|yikes)\b",
    re.IGNORECASE,
)


def adaptive_sentence_temp(sentence: str, base_temp: float) -> float:
    """Keep PocketTTS strictly in its sweet-spot natural cadence band [0.66, 0.79]:
    above 0.82 PocketTTS's flow-matching duration predictor becomes erratic (rushed sprints or odd pauses).
    Still gives lively expressive inflection on questions & punchlines and crisp articulation on dense tech."""
    t = min(0.77, max(0.68, float(base_temp)))
    if re.search(r"\b(?:dot|slash|point|R C|G P U|C P U|A P I|S S H|Q M L|T T Y)\b", sentence):
        t = min(t, 0.67)
    elif sentence.endswith("!") or EXPRESSIVE_RE.search(sentence):
        t = min(0.79, t + 0.03)
    elif sentence.endswith("?") or "..." in sentence:
        t = min(0.78, t + 0.02)
    return max(0.66, min(0.79, t))


def render_kokoro_expressive(text: str, kv: str, base_speed: float, lang: str) -> tuple[bytes, str]:
    """Render Kokoro voice (Larry am_eric OR dedicated atl_* Street Guest blends) with
    sentence-level expressive cadence, dynamic voice-vector blending, and natural breathing."""
    street_pack = street_styles.get(kv)
    use_larry_blend = kv == "am_eric" and bool(larry_styles)
    eff_speed = float(street_pack["speed"]) if street_pack else float(base_speed)
    eff_lang = str(street_pack["lang"]) if street_pack else lang
    chunks = split_sentences_for_prosody(text, max_single=132, max_tokens=34)
    pieces: list[np.ndarray] = []
    sr_out = 24000

    for idx, (chunk, is_clause) in enumerate(chunks):
        s_clean = chunk.strip()
        is_excl = s_clean.endswith("!")
        is_q = s_clean.endswith("?")
        is_refl = "..." in s_clean or len(s_clean) > 125
        is_expr = bool(EXPRESSIVE_RE.search(s_clean))

        # Choose dynamic style blend & conversational speed per sentence
        if street_pack:
            if is_excl or (is_q and len(s_clean) < 85) or is_expr:
                style = street_pack["lively"]
            elif is_refl:
                style = street_pack["warm"]
            else:
                style = street_pack["base"]
        elif use_larry_blend:
            if is_excl or (is_q and len(s_clean) < 85) or is_expr:
                style = larry_styles["lively"]
            elif is_refl:
                style = larry_styles["warm"]
            else:
                style = larry_styles["base"]
        else:
            style = kv

        # Natural cadence variation: slightly deliberate on thoughtful/question lines, brighter on punchlines
        if is_refl:
            spd = max(0.84, min(1.00, eff_speed * 0.96))
        elif is_q:
            spd = max(0.85, min(1.01, eff_speed * 0.98))
        elif is_excl or (len(s_clean) < 42 and is_expr):
            spd = max(0.88, min(1.04, eff_speed * 1.03))
        else:
            spd = max(0.85, min(1.02, eff_speed))

        samples, sr = kokoro_model.create(
            s_clean,
            voice=style,
            speed=float(spd),
            lang=eff_lang,
            sentence_pause=0.25,
            clause_pause=0.135,
        )
        sr_out = int(sr)
        samples_arr = np.asarray(samples, dtype=np.float32).reshape(-1)
        # Gentle 3-tap acoustic de-buzz smoothing for Kokoro cruise_*/atl_* blends (melts 8-12 kHz vocoder fizz)
        if street_pack and samples_arr.size >= 5:
            smooth_k = np.array([0.11, 0.78, 0.11], dtype=np.float32)
            samples_arr = np.convolve(samples_arr, smooth_k, mode="same").astype(np.float32)
        chunk_arr = trim_and_polish(samples_arr, sr_out)
        # Subtle warm lift on exclamations / punchlines using soft_limit (never harsh hard-clip!)
        if is_excl or (len(s_clean) < 45 and is_expr):
            chunk_arr = soft_limit(chunk_arr * 1.05)
        pieces.append(chunk_arr)
        if idx < len(chunks) - 1:
            pieces.append(make_room_breath_gap(sr_out, breath_gap_sec(s_clean, is_clause)))

    combined = np.concatenate(pieces) if pieces else np.zeros(int(sr_out * 0.2), dtype=np.float32)
    tag = f"kokoro:{kv}{'+blend' if (use_larry_blend or street_pack) else ''}@{eff_speed:.2f}x(chunks={len(chunks)})"
    return to_wav(combined, sr_out), tag


def render_wav(text: str, voice: str = "am_eric", speed: float = 0.92, temp: float = 0.80) -> tuple[bytes, str]:
    with lock:
        # Dedicated atl_* Street ATL blended voices always route through Kokoro expressive blends
        # (guaranteed distinct American/eclectic timbres, 0% overlap with the 9 PocketTTS studio hosts!)
        if voice in street_styles and kokoro_model is not None:
            return render_kokoro_expressive(text, kv=voice, base_speed=float(speed), lang=street_styles[voice]["lang"])

        # If Larry's cloned PocketTTS voice state is armed, route am_eric straight through PocketTTS
        # for fluid autoregressive speech (identical smoothness to George & all other PocketTTS hosts!)
        use_larry_pocket = (
            voice in ("am_eric", "larry", "larry_cloned")
            and pocket_model is not None
            and "larry_cloned" in pocket_states
        )
        is_explicit_kokoro = voice.startswith(("am_", "bm_", "af_", "bf_")) and not use_larry_pocket
        pocket_key = "larry_cloned" if use_larry_pocket else voice
        if (use_larry_pocket or (not is_explicit_kokoro and voice in POCKET_VOICE_SET)) and pocket_model is not None:
            try:
                state = pocket_states.get(pocket_key)
                if state is None:
                    state = pocket_model.get_state_for_audio_prompt(pocket_key)
                    pocket_states[pocket_key] = state
                sr = int(pocket_model.sample_rate)
                chunks = split_sentences_for_prosody(text, max_single=132, max_tokens=34)
                if len(chunks) == 1:
                    chunk_text = chunks[0][0]
                    audio, t_eff, cad_tag = generate_pocket_chunk_stabilized(state, chunk_text, temp, sr)
                    return to_wav(audio, sr), f"pocket:{pocket_key}@t={t_eff:.2f}{cad_tag}"

                pieces: list[np.ndarray] = []
                any_retried = False
                any_nudged = False
                for idx, (chunk, is_clause) in enumerate(chunks):
                    audio, _, cad_tag = generate_pocket_chunk_stabilized(state, chunk, temp, sr)
                    if "+retry" in cad_tag:
                        any_retried = True
                    if "+nudge" in cad_tag:
                        any_nudged = True
                    pieces.append(audio)
                    if idx < len(chunks) - 1:
                        pieces.append(make_room_breath_gap(sr, breath_gap_sec(chunk, is_clause)))
                combined = np.concatenate(pieces) if pieces else np.zeros(int(sr * 0.2), dtype=np.float32)
                summary_tag = ("+retry" if any_retried else "") + ("+nudge" if any_nudged else "")
                return to_wav(combined, sr), f"pocket:{pocket_key}@chunks={len(chunks)}{summary_tag}"
            except Exception as exc:
                print(f"[tts] PocketTTS error ({pocket_key}), trying Kokoro fallback: {exc!r}", flush=True)

        if kokoro_model is not None:
            kv = voice if voice.startswith(("am_", "bm_", "af_", "bf_")) else KOKORO_FALLBACK_MAP.get(voice, "am_eric")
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
            self._send(
                200,
                json.dumps(
                    {
                        "ok": True,
                        "engine": engine,
                        "voice_cloning": bool(getattr(pocket_model, "has_voice_cloning", False)),
                        "larry_engine": "pocket-tts-cloned" if "larry_cloned" in pocket_states else "kokoro-fallback",
                        "larry_ref_staged": os.path.isfile(LARRY_CLONE_WAV),
                        "voices": sorted(pocket_states.keys()),
                        "street_voices": sorted(k for k in street_styles.keys() if k.startswith("atl_")),
                        "cruise_voices": sorted(k for k in street_styles.keys() if k.startswith("cruise_")),
                    }
                ).encode(),
            )
        else:
            self._send(404, b'{"error":"not found"}')

    def do_POST(self):
        if self.path != "/speak":
            return self._send(404, b'{"error":"not found"}')
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 0 or length > 32768:
                return self._send(413, b'{"error":"payload too large"}')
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
