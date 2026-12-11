"""Build the denoising model for Darkroom (runs once, at image build time).

  python export_onnx.py scunet_color_real_psnr.pth scunet_real_256.onnx

The weights (SCUNet, real-noise sRGB model, Apache-2.0) come from the KAIR
release: https://github.com/cszn/KAIR/releases/download/v1.0/scunet_color_real_psnr.pth
They are loaded with weights_only=True (plain tensors, no pickled code).
The ONNX model takes fixed 256x256 tiles (batch is free): N x 3 x 256 x 256,
sRGB-encoded RGB in 0..1, and returns the denoised tiles.
"""
import sys
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from network_scunet import SCUNet  # noqa: E402

TILE = 256


def main(src: str, dst: str):
    model = SCUNet(in_nc=3, config=(4, 4, 4, 4, 4, 4, 4), dim=64, input_resolution=TILE)
    state = torch.load(src, map_location="cpu", weights_only=True)
    model.load_state_dict(state, strict=True)
    model.eval()
    x = torch.rand(1, 3, TILE, TILE)
    with torch.no_grad():
        ref = model(x)
    torch.onnx.export(model, x, dst, input_names=["input"], output_names=["output"], opset_version=17,
                      dynamic_axes={"input": {0: "batch"}, "output": {0: "batch"}}, dynamo=False)
    # check the export against torch
    import numpy as np
    import onnxruntime as ort

    sess = ort.InferenceSession(dst, providers=["CPUExecutionProvider"])
    out = sess.run(None, {"input": x.numpy()})[0]
    err = float(np.abs(out - ref.numpy()).max())
    print(f"exported {dst}, max diff vs torch {err:.2e}")
    if err > 1e-3:
        raise SystemExit("ONNX export does not match")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
