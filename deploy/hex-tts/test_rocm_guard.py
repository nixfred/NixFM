"""Unit tests for ROCm/HIP fail-fast guard in deploy/hex-tts/server.py."""

from __future__ import annotations

import importlib.util
import io
import json
from pathlib import Path
import sys
import types
import unittest


def _load_server_module():
    """Import deploy/hex-tts/server.py with lightweight stubs for GPU/audio libraries."""
    server_path = Path(__file__).resolve().parent / "server.py"

    class FakeAcceleratorError(RuntimeError):
        pass

    class FakeOutOfMemoryError(RuntimeError):
        pass

    fake_torch = types.ModuleType("torch")
    fake_torch.AcceleratorError = FakeAcceleratorError
    fake_torch.OutOfMemoryError = FakeOutOfMemoryError
    fake_cuda = types.SimpleNamespace(
        OutOfMemoryError=FakeOutOfMemoryError,
        is_available=lambda: True,
        memory_allocated=lambda: 0,
        get_device_name=lambda _idx=0: "Fake GPU",
        empty_cache=lambda: None,
    )
    fake_torch.cuda = fake_cuda

    class _NoopCtx:
        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return False

    fake_torch.inference_mode = lambda: _NoopCtx()

    fake_np = types.ModuleType("numpy")
    fake_sf = types.ModuleType("soundfile")
    fake_scipy = types.ModuleType("scipy")
    fake_scipy_signal = types.ModuleType("scipy.signal")
    fake_scipy_signal.butter = lambda *_a, **_kw: ([1.0], [1.0])
    fake_scipy_signal.filtfilt = lambda _b, _a, x: x
    fake_scipy.signal = fake_scipy_signal
    fake_qwen = types.ModuleType("qwen_tts")
    fake_qwen.Qwen3TTSModel = object

    saved: dict[str, types.ModuleType | None] = {}
    stubs = {
        "torch": fake_torch,
        "numpy": fake_np,
        "soundfile": fake_sf,
        "scipy": fake_scipy,
        "scipy.signal": fake_scipy_signal,
        "qwen_tts": fake_qwen,
    }
    for name, mod in stubs.items():
        saved[name] = sys.modules.get(name)
        sys.modules[name] = mod

    try:
        spec = importlib.util.spec_from_file_location("hex_tts_server_under_test", server_path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        sys.modules["hex_tts_server_under_test"] = mod
        spec.loader.exec_module(mod)
        return mod, FakeAcceleratorError, FakeOutOfMemoryError
    finally:
        for name, orig in saved.items():
            if orig is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = orig


SRV, FakeAcceleratorError, FakeOutOfMemoryError = _load_server_module()


class _FakeHandler(SRV.HexTtsHandler):
    """Minimal harness invoking HexTtsHandler methods without sockets."""

    def __init__(self, path: str, body: dict | None = None):
        self.path = path
        raw = json.dumps(body).encode("utf-8") if body is not None else b""
        self.headers = {"Content-Length": str(len(raw))}
        self.rfile = io.BytesIO(raw)
        self.wfile = io.BytesIO()
        self.responses: list[tuple[int, dict]] = []

    def _send_json(self, code: int, payload: dict) -> None:
        self.responses.append((code, payload))


class TestHexTtsRocmGuard(unittest.TestCase):
    def setUp(self):
        self._orig_ready = SRV.READY
        self._orig_synth = SRV.synthesize_items
        self._orig_alias = dict(SRV.ALIAS_MAP)
        self._orig_abort = SRV.abort_on_unrecoverable_rocm_error
        SRV.READY = True
        SRV.ALIAS_MAP["larry"] = "larry"

    def tearDown(self):
        SRV.READY = self._orig_ready
        SRV.synthesize_items = self._orig_synth
        SRV.ALIAS_MAP.clear()
        SRV.ALIAS_MAP.update(self._orig_alias)
        SRV.abort_on_unrecoverable_rocm_error = self._orig_abort

    def test_detects_rocm_poisoning_errors(self):
        self.assertTrue(SRV.is_unrecoverable_rocm_error(FakeAcceleratorError("CUDA error: unspecified launch failure")))
        self.assertTrue(
            SRV.is_unrecoverable_rocm_error(
                RuntimeError("CUDA error: unspecified launch failure\nSearch for `hipErrorLaunchFailure'")
            )
        )
        self.assertTrue(SRV.is_unrecoverable_rocm_error(RuntimeError("ROCm error: device-side assert triggered")))
        # Chained __cause__
        outer = RuntimeError("wrapper")
        outer.__cause__ = FakeAcceleratorError("hipErrorIllegalAddress")
        self.assertTrue(SRV.is_unrecoverable_rocm_error(outer))

    def test_ignores_oom_and_ordinary_errors(self):
        self.assertFalse(SRV.is_unrecoverable_rocm_error(FakeOutOfMemoryError("HIP out of memory")))
        self.assertFalse(SRV.is_unrecoverable_rocm_error(ValueError("Empty text")))
        self.assertFalse(SRV.is_unrecoverable_rocm_error(RuntimeError("hex-tts batch mismatch")))

    def test_abort_helper_exits_only_on_rocm_errors(self):
        codes: list[int] = []
        self.assertFalse(
            SRV.abort_on_unrecoverable_rocm_error(FakeOutOfMemoryError("oom"), "test", exit_fn=codes.append)
        )
        self.assertEqual(codes, [])
        self.assertTrue(
            SRV.abort_on_unrecoverable_rocm_error(
                RuntimeError("CUDA error: unspecified launch failure"), "test", exit_fn=codes.append
            )
        )
        self.assertEqual(codes, [1])

    def test_speak_batch_sends_500_then_aborts_on_rocm_failure(self):
        exits: list[tuple[str, int]] = []

        def _boom(_items):
            raise RuntimeError("CUDA error: unspecified launch failure\nhipErrorLaunchFailure")

        SRV.synthesize_items = _boom
        SRV.abort_on_unrecoverable_rocm_error = lambda exc, context="gpu": SRV._orig_abort_test(
            exc, context, exits
        ) if hasattr(SRV, "_orig_abort_test") else self._orig_abort(
            exc, context, exit_fn=lambda code: exits.append((context, code))
        )

        h = _FakeHandler("/speak-batch", {"items": [{"voice": "larry", "text": "hello"}]})
        h.do_POST()
        self.assertEqual(len(h.responses), 1)
        self.assertEqual(h.responses[0][0], 500)
        self.assertEqual(exits, [("/speak-batch", 1)])

    def test_speak_does_not_abort_on_ordinary_runtime_error(self):
        exits: list[tuple[str, int]] = []

        def _non_fatal(_items):
            raise RuntimeError("transient tokenizer hiccup")

        SRV.synthesize_items = _non_fatal
        SRV.abort_on_unrecoverable_rocm_error = lambda exc, context="gpu": self._orig_abort(
            exc, context, exit_fn=lambda code: exits.append((context, code))
        )

        h = _FakeHandler("/speak", {"voice": "larry", "text": "hello"})
        h.do_POST()
        self.assertEqual(len(h.responses), 1)
        self.assertEqual(h.responses[0][0], 500)
        self.assertEqual(exits, [])

    def test_health_aborts_if_cuda_probe_throws_rocm_error(self):
        exits: list[tuple[str, int]] = []
        orig_alloc = SRV.torch.cuda.memory_allocated

        def _poisoned_alloc():
            raise FakeAcceleratorError("CUDA error: unspecified launch failure")

        SRV.torch.cuda.memory_allocated = _poisoned_alloc
        SRV.abort_on_unrecoverable_rocm_error = lambda exc, context="gpu": self._orig_abort(
            exc, context, exit_fn=lambda code: exits.append((context, code))
        )
        try:
            h = _FakeHandler("/health")
            h.do_GET()
            self.assertEqual(len(h.responses), 1)
            self.assertEqual(h.responses[0][0], 503)
            self.assertEqual(exits, [("/health", 1)])
        finally:
            SRV.torch.cuda.memory_allocated = orig_alloc


if __name__ == "__main__":
    unittest.main()
