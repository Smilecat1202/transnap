#!/usr/bin/env python3
"""Synthesize a light, crisp camera shutter sound (PCM WAV).

Fully synthesized (no third-party audio, no licensing issue). White noise is
shaped in the frequency domain to match the native shutter spectrum: a peak in
the ~2-5 kHz band with almost no low-frequency body (a low thunk is what made
the earlier version sound like a broken gong). Three short time-domain clicks
then mirror the native shutter timing, and the level stays low.
"""
import os
import wave

import numpy as np

SR = 22050  # Hz, mono, 16-bit PCM
DUR = 0.34
N = int(SR * DUR)

rng = np.random.default_rng(11)
white = rng.standard_normal(N)

# --- Frequency-domain shaping -------------------------------------------------
spec = np.fft.rfft(white)
freqs = np.fft.rfftfreq(N, 1 / SR)

# Target magnitude curve, interpolated from anchor points (Hz -> linear gain).
anchors = np.array(
    [
        (0, 0.0),
        (300, 0.05),
        (1000, 0.7),
        (2000, 0.9),
        (3000, 1.0),
        (5000, 0.95),
        (7000, 0.55),
        (9000, 0.3),
        (11025, 0.2),
    ]
)
gain = np.interp(freqs, anchors[:, 0], anchors[:, 1])
bp = np.fft.irfft(spec * gain, n=N)


def click(start, length, decay, gain_):
    t = np.arange(N) / SR - start
    window = np.where((t >= 0) & (t <= length), np.exp(-t * decay), 0.0)
    return bp * window * gain_


# Three short transients timed like the native shutter: a tiny click, the main
# mirror/curtain click, and a faint late echo.
out = (
    click(0.004, 0.014, 150.0, 0.8)
    + click(0.082, 0.020, 110.0, 1.0)
    + click(0.285, 0.016, 130.0, 0.6)
)

# Keep it quiet and clean: normalize to a modest peak (the real sound peaks
# around 0.24) with a hard clip guard.
TARGET_PEAK = 0.3
out *= TARGET_PEAK / (np.abs(out).max() or 1.0)
out = np.clip(out, -1.0, 1.0)

target = os.path.join(os.path.dirname(__file__), "shutter.wav")
with wave.open(target, "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((out * 32767).astype("<i2").tobytes())

print("wrote", target, os.path.getsize(target), "bytes")
