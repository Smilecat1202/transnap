#!/usr/bin/env python3
"""Synthesize a compact two-stage camera shutter sound (PCM WAV).

The sound is fully synthesized (no third-party audio, no licensing issue):
a short bright "click" (mirror up), a brief gap, then a slightly longer,
lower "clack" with a resonant thunk (shutter curtain / mirror down).
"""
import math
import os
import random
import struct
import wave

SR = 22050  # Hz, mono, 16-bit PCM
DUR = 0.20
N = int(SR * DUR)

random.seed(7)
white = [random.uniform(-1.0, 1.0) for _ in range(N)]


def one_pole_lowpass(x, alpha):
    out = [0.0] * len(x)
    acc = 0.0
    for i, v in enumerate(x):
        acc += alpha * (v - acc)
        out[i] = acc
    return out


dull = one_pole_lowpass(white, 0.25)          # low-frequency body
bright = [white[i] - dull[i] for i in range(N)]  # high-frequency click


def burst(i, start, length, attack, decay, src, gain=1.0):
    t = (i - start) / SR
    if t < 0.0 or t > length:
        return 0.0
    a = attack
    g = (t / a) if t < a else math.exp(-(t - a) * decay)
    return src[i] * g * gain


def thunk(i, start, length, freq, decay):
    t = (i - start) / SR
    if t < 0.0 or t > length:
        return 0.0
    # cosine starts at its peak so the low body lands instantly on the attack.
    return math.cos(2.0 * math.pi * freq * t) * math.exp(-t * decay)


out = [0.0] * N
for i in range(N):
    # Stage 1: mirror-up click, very short and bright; decays fast so a clear
    # gap separates the two stages.
    c1 = burst(i, 0.000, 0.028, 0.0008, 60.0, bright, 0.95)
    # Stage 2: curtain/mirror-down clack after a short gap. A strong, instant
    # re-attack makes the two stages read as a clear "click-clack".
    c2 = burst(i, 0.048, 0.140, 0.0008, 14.0, bright, 0.9)
    body = burst(i, 0.048, 0.140, 0.0008, 12.0, dull, 0.75)
    low = thunk(i, 0.048, 0.140, 140.0, 20.0) * 0.7
    out[i] = c1 + c2 + body + low

def rms(seg):
    if not seg:
        return 0.0
    return math.sqrt(sum(v * v for v in seg) / len(seg))


# Balance the two stages by perceived loudness (RMS), not by a single sample:
# white noise has a high crest factor, so a global peak normalization would
# leave the second stage sounding quiet. Bring stage 2 to ~92% of stage 1 RMS.
i1_end = int(0.030 * SR)
i2_start = int(0.048 * SR)
i2_end = int(0.188 * SR)
r1 = rms(out[:i1_end])
r2 = rms(out[i2_start:i2_end])
if r2 > 0.0:
    balance = (r1 * 0.92) / r2
    for i in range(i2_start, i2_end):
        out[i] *= balance

# Normalize by RMS to a level whose noise crest stays under full scale, then
# apply a hard clip guard so a stray noise peak cannot distort.
target_rms = 0.20
overall = rms(out)
scale = target_rms / overall if overall > 0 else 1.0
peak = max(abs(v * scale) for v in out)
if peak > 0.95:
    scale *= 0.95 / peak

frames = bytearray()
for v in out:
    sample = int(max(-1.0, min(1.0, v * scale)) * 32767)
    frames += struct.pack("<h", sample)

target = os.path.join(os.path.dirname(__file__), "shutter.wav")
with wave.open(target, "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(bytes(frames))

print("wrote", target, os.path.getsize(target), "bytes")
