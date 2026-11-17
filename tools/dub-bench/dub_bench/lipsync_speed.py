"""Lip-sync cost on this Mac: MuseTalk 1.5 faces per second at 256x256.

    python lipsync_speed.py    (in an env with torch, diffusers, transformers)

One face = VAE encode of the masked and reference crops, one single-step UNet pass
(latent 32x32, Whisper-tiny features as context), VAE decode; real weights, MPS.
Face detection, tracking and paste-back are not counted, so real throughput is lower.
"""

import json
import resource
import time

import torch
from diffusers import UNet2DConditionModel, AutoencoderKL
from huggingface_hub import hf_hub_download
dev = torch.device("mps")
cfg = hf_hub_download("TMElyralab/MuseTalk", "musetalkV15/musetalk.json")
unet = UNet2DConditionModel(**{k: v for k, v in json.load(open(cfg)).items() if not k.startswith("_")})
unet.load_state_dict(torch.load(hf_hub_download("TMElyralab/MuseTalk", "musetalkV15/unet.pth"), map_location="cpu"))
vae = AutoencoderKL.from_pretrained("stabilityai/sd-vae-ft-mse")
def bench(dtype, batch, iters=6):
    u, v = unet.to(dev, dtype).eval(), vae.to(dev, dtype).eval()
    img = torch.randn(batch, 3, 256, 256, device=dev, dtype=dtype)
    audio = torch.randn(batch, 50, 384, device=dev, dtype=dtype)
    t = torch.zeros(batch, device=dev, dtype=dtype)
    with torch.no_grad():
        for i in range(iters + 2):
            if i == 2: torch.mps.synchronize(); s = time.perf_counter()
            lat = torch.cat([v.encode(img).latent_dist.mode(), v.encode(img).latent_dist.mode()], 1) * 0.18215
            out = u(lat, t, encoder_hidden_states=audio).sample
            v.decode(out / 0.18215).sample
        torch.mps.synchronize()
    return iters * batch / (time.perf_counter() - s)
for dtype in (torch.float16, torch.float32):
    for b in (1, 4, 8):
        print(f"{str(dtype):14} batch {b}: {bench(dtype, b):5.1f} faces/s  mps alloc {torch.mps.driver_allocated_memory()/1e9:.1f} GB", flush=True)
print("peak rss GB", resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e9)
