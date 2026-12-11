# syntax=docker/dockerfile:1.7
# VARIANT=cpu (default) or cuda (AI denoise on an NVIDIA GPU, run with --runtime=nvidia)
ARG VARIANT=cpu

# ---------------------------------------------------------------- denoise model (build only)
# SCUNet real-noise weights (Apache-2.0, KAIR release) -> ONNX.  If this step
# fails the image is still built, just without AI denoise.
FROM python:3.13-slim AS model
RUN pip install --no-cache-dir torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir einops==0.8.1 onnx==1.19.0 onnxruntime==1.23.2 numpy
ADD --checksum=sha256:fa78899ba2caec9d235a900e91d96c689da71c42029230c2028b00f09f809c2e \
    https://github.com/cszn/KAIR/releases/download/v1.0/scunet_color_real_psnr.pth /build/scunet_color_real_psnr.pth
COPY tools/denoise_model /build/tools
RUN mkdir -p /out \
 && (python /build/tools/export_onnx.py /build/scunet_color_real_psnr.pth /out/scunet_real_256.onnx \
     || (echo "WARNING: denoise model export failed - image without AI denoise" && rm -f /out/*.onnx)) \
 && cp /build/tools/LICENSE-SCUNet /out/

# ---------------------------------------------------------------- app
FROM python:3.13-slim
ARG VARIANT

RUN apt-get update \
 && apt-get install -y --no-install-recommends libimage-exiftool-perl libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
 && if [ "$VARIANT" = "cuda" ]; then \
      # CUDA 12 build: the last line that still supports Pascal cards (GTX 10xx)
      pip install --no-cache-dir "onnxruntime-gpu[cuda,cudnn]==1.26.0" "nvidia-cudnn-cu12==9.8.0.87"; \
    else \
      pip install --no-cache-dir onnxruntime==1.32.0; \
    fi

COPY --from=model /out/ /app/models/
COPY app ./app
COPY static ./static

ENV DATA_DIR=/data \
    PROXY_SIZE=2048 \
    CACHE_MB=2000 \
    MEM_IMAGES=2 \
    DENOISE_MODEL=/app/models/scunet_real_256.onnx \
    DARKROOM_VARIANT=${VARIANT} \
    PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8080

HEALTHCHECK --interval=60s --timeout=5s CMD python -c "import urllib.request,sys; urllib.request.urlopen('http://127.0.0.1:8080/healthz')" || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers"]
