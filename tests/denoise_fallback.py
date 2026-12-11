"""CPU fallback: a GPU session that fails mid-run (like CUDA out of memory)
must not abort the denoise; the rest runs on the CPU, the result is the same."""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app import denoise as DN  # noqa: E402


class FakeGpu:
    def __init__(self, real, fail_at):
        self.real, self.n, self.fail_at = real, 0, fail_at

    def get_providers(self):
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]

    def get_inputs(self):
        return self.real.get_inputs()

    def run(self, *a, **k):
        self.n += 1
        if self.n == self.fail_at:
            raise RuntimeError("CUDA failure 2: out of memory (simulated)")
        return self.real.run(*a, **k)


ok = True
rng = np.random.default_rng(1)
x = rng.random((600, 700, 3), dtype=np.float32)
cpu = DN.session()
ref = DN.run_tiles(x, cpu, batch=1)
DN._sess = None
fake = FakeGpu(cpu, fail_at=3)
DN._sess = fake
out = DN.run_tiles(x, fake)
d = float(np.abs(out - ref).max())
print("max diff", d)
ok &= d < 1e-5
ok &= DN.info()["device"] == "cpu" and DN.info().get("fellBack") is True
ok &= DN._sess is not fake and "CUDAExecutionProvider" not in DN._sess.get_providers()
print("device", DN.info()["device"], "gpuError", DN.info().get("gpuError"))
# a CPU session that fails is a real error
class Bad(FakeGpu):
    def get_providers(self):
        return ["CPUExecutionProvider"]
try:
    DN.run_tiles(x, Bad(cpu, 1))
    ok = False
except RuntimeError:
    pass
print("PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
