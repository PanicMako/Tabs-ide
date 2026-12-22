"""Original score and sound design for "One typo.", synthesised from scratch and cut to picture.
   python3 score.py  ->  out/score.wav     120 BPM in F. A beat is 0.5 s, a bar 2 s, the grid film.js is cut on."""
import os, wave
import numpy as np
from scipy.signal import butter, sosfilt, fftconvolve
HOOK = int(os.environ.get("HOOK", 0)); HD = {0: 29.5, 1: 12, 2: 12, 3: 12, 4: 12, 5: 14}[HOOK]   # HOOK=1..5: another opening (hook_score.py), then the shared film from 29.5 s
SR, DUR = 48000, 47.5 + HD
N = int(SR * DUR); rng = np.random.default_rng(7)
dry = np.zeros((2, N)); wet = np.zeros((2, N)); mus = np.zeros((2, N)); musw = np.zeros((2, N))
hz = lambda m: 440.0 * 2 ** ((m - 69) / 12)
tt = lambda d: np.arange(int(d * SR)) / SR
lp = lambda x, f, o=2: sosfilt(butter(o, f, "low", fs=SR, output="sos"), x)
hp = lambda x, f, o=2: sosfilt(butter(o, f, "high", fs=SR, output="sos"), x)
bp = lambda x, a, b: sosfilt(butter(2, [a, b], "band", fs=SR, output="sos"), x)
CLK = "t"      # the same three clocks as film.js: t is the first cut, T adds Overmind and T3 Code, Z is film time with the tool tour
def warp(t):
    if CLK == "H": return t
    z = film(t); return z if not HOOK else z - 29.5 + HD if z > 29.3 else -99
def film(t):
    if CLK == "Z": return t
    if CLK == "t" and t >= 35.95: t += 12.5
    return t + 16 if t >= 29.15 else t
def _put(D, Wt, sig, t, gain, pan, send):
    t = warp(t)
    i = int(round(t * SR))
    if i < 0: sig = sig[-i:]; i = 0
    n = min(len(sig), N - i)
    if n <= 0: return
    for ch, g in ((0, np.cos((pan + 1) * np.pi / 4)), (1, np.sin((pan + 1) * np.pi / 4))):
        D[ch, i:i + n] += sig[:n] * gain * g; Wt[ch, i:i + n] += sig[:n] * gain * g * send
put = lambda sig, t, gain=1.0, pan=0.0, send=0.1: _put(dry, wet, sig, t, gain, pan, send)      # effects and drums
mput = lambda sig, t, gain=1.0, pan=0.0, send=0.3: _put(mus, musw, sig, t, gain, pan, send)    # music, ducked by the kick
# ── instruments ──
def mallet(m, dur=1.4, decay=0.35, bright=0.5):
    """soft felt mallet: sine body, a short FM knock on top"""
    t = tt(dur); f = hz(m)
    mod = np.sin(2 * np.pi * f * 3.01 * t) * np.exp(-t / 0.035) * bright * 2.2
    s = np.sin(2 * np.pi * f * t + mod) + 0.28 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t / (decay * 0.5))
    return s * np.exp(-t / decay) * np.minimum(t / 0.003, 1)

def keys(notes, dur=2.6, decay=1.1, bright=1.0):
    """warm electric-piano chord"""
    t = tt(dur); s = np.zeros_like(t)
    for m in notes:
        f = hz(m)
        tine = np.sin(2 * np.pi * f * t + bright * 1.4 * np.exp(-t / 0.25) * np.sin(2 * np.pi * f * 2 * t))
        bell = 0.12 * np.sin(2 * np.pi * f * 4.0 * t) * np.exp(-t / 0.09)
        s += (tine + bell) * (1 + 0.05 * np.sin(2 * np.pi * 4.6 * t))
    return s / max(len(notes), 1) * np.exp(-t / decay) * np.minimum(t / 0.006, 1)

def pad(notes, dur, attack=0.9, release=1.2, cut=1400):
    t = tt(dur); s = np.zeros_like(t)
    for m in notes:
        for det in (-0.09, 0.0, 0.08):
            f = hz(m + det); ph = rng.uniform(0, 6.28)
            for h in range(1, 9): s += np.sin(2 * np.pi * f * h * t + ph * h) / h
    s = lp(s, cut, 2)
    env = np.minimum(t / attack, 1) * np.minimum((dur - t) / release, 1)
    return s / (len(notes) * 3) * env

def bass(m, dur=0.5):
    t = tt(dur); f = hz(m)
    s = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t / 0.12) + 0.12 * np.sin(2 * np.pi * 3 * f * t) * np.exp(-t / 0.06)
    return s * np.minimum(t / 0.006, 1) * np.minimum((dur - t) / 0.06, 1) * np.exp(-t / (dur * 1.4))

def kick(deep=1.0):
    t = tt(0.45); f = 44 + 100 * np.exp(-t / 0.03)
    return (np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / (0.17 * deep)) + 0.25 * lp(rng.standard_normal(len(t)), 900) * np.exp(-t / 0.008)) * np.minimum(t / 0.0015, 1)

def rim():
    t = tt(0.16)
    return (np.sin(2 * np.pi * 1180 * t) * np.exp(-t / 0.018) + bp(rng.standard_normal(len(t)), 1500, 6000) * np.exp(-t / 0.03) * 0.7) * 0.6

def shaker(d=0.035):
    t = tt(0.14); return hp(rng.standard_normal(len(t)), 5500) * np.exp(-t / d) * np.minimum(t / 0.004, 1)

def tick(f=2300, d=0.008):
    t = tt(0.05); return (bp(rng.standard_normal(len(t)), 1800, 7000) * np.exp(-t / 0.003) * 0.7 + np.sin(2 * np.pi * f * t) * np.exp(-t / d) * 0.5)

def click():
    t = tt(0.07)
    return np.concatenate([tick(1700, 0.01)[: int(0.03 * SR)], np.zeros(int(0.012 * SR)), tick(2500, 0.006)[: int(0.028 * SR)] * 0.6])[: len(t)]

def thump(f0=62, d=0.22):
    t = tt(0.6); f = f0 + 70 * np.exp(-t / 0.04)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / d) * np.minimum(t / 0.002, 1) + lp(rng.standard_normal(len(t)), 500) * np.exp(-t / 0.02) * 0.5

def whoosh(dur, lo=300, hi=5000, peak=0.6, q=0.5):
    """filtered-noise pass-by: centre frequency rises to `peak` of the way through, then falls"""
    n = int(dur * SR); x = rng.standard_normal(n); t = np.arange(n) / n
    env = np.exp(-((t - peak) ** 2) / (2 * (0.22 * q + 0.08) ** 2))
    out = np.zeros(n); bands = np.geomspace(lo, hi, 7)
    centre = np.interp(t, [0, peak, 1], [0.0, 1.0, 0.25])
    for k, (a, b) in enumerate(zip(bands[:-1], bands[1:])):
        w = np.exp(-((centre * 5 - k) ** 2) / 1.6)
        out += bp(x, a, b) * w
    return out * env

def riser(dur, m=62):
    t = tt(dur); p = t / dur
    s = np.zeros_like(t)
    for det in (-0.1, 0, 0.1, 12.05):
        f = hz(m + det) * (1 + 0.012 * p); s += np.sin(2 * np.pi * np.cumsum(f) / SR + rng.uniform(0, 6))
    air = hp(rng.standard_normal(len(t)), 3000) * 0.5
    return (s * 0.25 + air * p ** 2) * p ** 2.2

def fall(dur=0.75):
    t = tt(dur); p = t / dur
    f = hz(86) * 2 ** (-2.2 * p ** 1.6)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * p ** 1.5 * 0.5 + bp(rng.standard_normal(len(t)), 800, 4000) * p ** 3 * 0.35

def chime(notes, gap=0.09, decay=0.5):
    out = np.zeros(int((gap * len(notes) + 1.6) * SR))
    for i, m in enumerate(notes):
        s = mallet(m, 1.5, decay, 0.9); j = int(i * gap * SR); out[j:j + len(s)] += s
    return out

def clap():
    t = tt(0.22); n = bp(rng.standard_normal(len(t)), 900, 5200); e = sum(np.where(t >= d, np.exp(-(t - d) / 0.006), 0) for d in (0, 0.011, 0.021)) * 0.6 + np.where(t >= 0.028, np.exp(-(t - 0.028) / 0.05), 0); return n * e
def hat(d=0.03): t = tt(0.12); return hp(rng.standard_normal(len(t)), 7500) * np.exp(-t / d)
def wood(m=76, d=0.05): t = tt(0.25); f = hz(m); return (np.sin(2 * np.pi * f * t) + 0.5 * np.sin(2 * np.pi * f * 2.76 * t) * np.exp(-t / 0.012)) * np.exp(-t / d) * np.minimum(t / 0.001, 1)
def pluck(m, d=0.22, dur=0.9, br=1.0):
    t = tt(dur); f = hz(m); s = sum(np.sin(2 * np.pi * f * h * t) / h * np.exp(-t * h * 3.2 / br) for h in range(1, 10)); return s * np.exp(-t / d) * np.minimum(t / 0.002, 1) * 0.6
def stone(f0=95):   # a heavy block meeting another
    t = tt(0.5); return np.sin(2 * np.pi * np.cumsum(f0 * (1 + 0.7 * np.exp(-t / 0.012))) / SR) * np.exp(-t / 0.075) + bp(rng.standard_normal(len(t)), 500, 3800) * np.exp(-t / 0.013) * 0.9 + lp(rng.standard_normal(len(t)), 300) * np.exp(-t / 0.05) * 0.8
def boing(m0, m1, d=0.3): t = tt(d); p = t / d; f = hz(m0 + (m1 - m0) * p ** 0.7); return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.sin(np.pi * p) ** 0.6
def slide(m0, m1, d): t = tt(d); p = t / d; f = hz(m0 + (m1 - m0) * p ** 1.3 + 0.25 * np.sin(2 * np.pi * 6 * t)); return (np.sin(2 * np.pi * np.cumsum(f) / SR) + 0.15 * np.sin(4 * np.pi * np.cumsum(f) / SR)) * np.minimum(t / 0.03, 1) * (1 - p) ** 0.7
def hopfx(land, air, m, pan=0.0, g=1.0):
    put(boing(m - 5, m + 4, air * 0.8), land - air, 0.055 * g, pan, 0.25); put(thump(70, 0.12), land, 0.42 * g, pan, 0.08); put(wood(m + 12, 0.06), land, 0.17 * g, pan, 0.3)

F7, Am7, Dm9, Bb7, C7 = [53, 60, 64, 69, 72], [57, 60, 64, 67, 72], [50, 57, 60, 65, 76], [46, 58, 62, 65, 69], [48, 58, 62, 64, 67]
kicks = []
def K(t, g=0.62): kicks.append((warp(t), g)); put(kick(0.95), t, g, 0, 0.02)
def groove(t0, ch, lvl=1.0, drums=1.0, arp=True, skipk=()):
    root = ch[0] - 12 if ch[0] > 47 else ch[0]
    mput(pad([ch[1], ch[2], ch[3]], 2.3, 0.15, 0.3, 1500), t0 - 0.03, 0.13 * lvl, 0, 0.5)
    for bt in (0.0, 0.75, 1.5): mput(keys(ch[1:], 0.7, 0.24, 1.2), t0 + bt, (0.30 if bt == 0 else 0.2) * lvl, -0.15 + bt * 0.2, 0.35)
    for bt, d, o in ((0, 0.3, 0), (0.375, 0.16, 0), (0.75, 0.24, 12), (1.0, 0.2, 0), (1.375, 0.16, 7), (1.625, 0.24, 12)): mput(lp(bass(root + o, d), 620), t0 + bt, 0.5 * lvl, 0, 0.0)
    if drums:
        for b in range(4):
            if b not in skipk: K(t0 + b * 0.5, 0.62 * drums)
            put(hat(0.028), t0 + b * 0.5 + 0.25, 0.085 * drums, 0.3, 0.05)
        for b in (0.5, 1.5): put(clap(), t0 + b, 0.2 * drums, -0.05, 0.22)
        for e in range(16): put(hat(0.011), t0 + e * 0.125 + (0.008 if e % 2 else 0), 0.024 * drums * (1.4 if e % 4 == 2 else 1), -0.35, 0.05)
    if arp:
        seq = [ch[2] + 12, ch[4] + 12, ch[3] + 12, ch[1] + 24, ch[4] + 12, ch[3] + 12, ch[2] + 24, ch[4] + 12]
        for e, m in enumerate(seq): mput(mallet(m, 0.8, 0.17, 0.6), t0 + e * 0.25, 0.085 * lvl, (-1) ** e * 0.5, 0.55)

# ── 0-3  one typo ──
mput(pluck(53, 0.3), 0.05, 0.42, 0, 0.3); mput(mallet(65, 1.6, 0.5, 0.6), 0.05, 0.22, 0, 0.5)
for k in range(9): put(tick(2300 + 90 * (k % 3)), 0.17 + k * 0.055, 0.09, -0.15 + k * 0.03, 0.12)   # the squiggle
put(boing(60, 72, 0.3), 0.58, 0.09, -0.1, 0.35); put(wood(84, 0.05), 0.95, 0.14, -0.1, 0.35)          # someone peeks
for t0, m in ((1.0, 60), (1.5, 57), (2.0, 58), (2.25, 60)): mput(pluck(m, 0.2), t0, 0.3, 0.05, 0.3)
for tb in (1.35,): put(tick(3200, 0.004), tb, 0.06, -0.1, 0.3)
put(whoosh(0.9, 250, 4500, 0.5, 0.7), 2.3, 0.15, 0, 0.3); put(boing(62, 74, 0.4), 2.6, 0.07, 0, 0.3); put(wood(79), 3.15, 0.2, 0, 0.3); put(thump(80, 0.08), 3.15, 0.2, 0, 0.1)
# ── 3-7  five windows ──
walk = [(3.0, 53), (3.25, 60), (3.5, 57), (3.75, 60), (4.0, 57), (4.25, 64), (4.5, 60), (4.75, 64), (5.0, 50), (5.25, 57), (5.5, 53), (5.75, 58), (6.0, 53), (6.25, 58), (6.5, 60), (6.75, 58)]
for t0, m in walk: mput(pluck(m, 0.16), t0, 0.3, -0.1, 0.25); mput(lp(bass(m - 12, 0.2), 500), t0, 0.2 if (t0 * 2) % 1 == 0 else 0, 0, 0)
for k in range(32): put(hat(0.012), 3.0 + k * 0.125, 0.02 + 0.0007 * k, 0.3, 0.05)
for t0 in (3.5, 4.5, 5.5): put(rim(), t0, 0.13, 0.15, 0.25)
for land, air, m, p in ((4.0, .62, 65, -0.3), (5.0, .55, 69, -0.1), (5.75, .5, 72, 0.1), (6.5, .5, 77, 0.3)): hopfx(land, air, m, p); mput(mallet(m, 1.2, 0.35, 0.8), land, 0.26, p, 0.5)
# ── 7-10  it falls; everything stops ──
put(slide(81, 45, 1.15), 6.92, 0.2, 0.25, 0.45); put(thump(44, 0.3), 8.12, 0.2, 0.3, 1.4)
for t0, m in ((8.12, 65), (8.72, 60)): mput(pluck(m, 0.35), t0, 0.22, 0, 0.7)
for t0 in (8.75, 9.15, 9.55): put(tick(3000, 0.005), t0, 0.075, 0, 0.35)
# ── 10-12  the gaps close ──
put(riser(1.95, 53), 10.05, 0.24, 0, 0.4); put(lp(rng.standard_normal(int(1.9 * SR)), 180) * np.linspace(0, 1, int(1.9 * SR)) ** 1.5, 10.05, 0.55, 0, 0.1)
for i, (t0, p) in enumerate(((10.75, -0.5), (11.0, -0.3), (11.25, 0.35), (11.5, 0.05), (11.75, 0.45))): put(stone(88 + i * 9), t0, 0.36 + 0.03 * i, p, 0.22); mput(mallet([60, 64, 65, 69, 72][i], 0.8, 0.2, 0.8), t0, 0.22, p, 0.4)
put(boing(60, 84, 0.5), 11.5, 0.09, 0.3, 0.4)
put(stone(62), 12.0, 0.62, -0.1, 0.35); put(thump(42, 0.5), 12.0, 0.55, 0, 0.25); put(whoosh(1.1, 200, 6000, 0.15, 1.0), 11.98, 0.2, 0, 0.5); put(wood(81), 12.5, 0.24, 0.35, 0.3); put(thump(84, 0.08), 12.5, 0.2, 0.35, 0.1)
# ── 12-28  one room: the groove ──
for i, ch in enumerate([F7, Am7, Dm9, Bb7]): groove(12 + 2 * i, ch, 0.95, 0.95, arp=i > 0)
groove(20, F7, 0.8, 0.0, arp=False); K(20.75, 0.8); put(clap(), 20.75, 0.24, 0, 0.35); put(hat(0.12), 20.75, 0.12, 0, 0.3)
for b in (21.0, 21.5): K(b)
put(clap(), 21.5, 0.2, 0, 0.2)
for i, ch in enumerate([Am7, Dm9, Bb7]): groove(22 + 2 * i, ch, 1.0, 1.0)
for l, a, m, p in ((13.5, .5, 69, .2), (14.25, .5, 65, -.3), (17.0, .62, 65, .2), (17.5, .62, 69, .4), (18.0, .62, 72, .5), (19.75, .6, 72, .1), (20.25, .4, 77, .1), (21.25, .45, 69, .3), (23.75, .36, 77, 0), (25.0, .46, 72, 0), (26.0, .38, 77, 0), (26.75, .4, 69, .2)): hopfx(l, a, m, p, 0.62)
for k in range(22): put(tick(2100 + rng.uniform(-250, 350)), 16.05 + k * 0.032, 0.07, 0.4, 0.08)            # the ask
put(wood(74), 16.0, 0.2, 0, 0.3)
put(boing(65, 84, 0.5), 20.25, 0.09, -0.1, 0.4); [mput(mallet(m, 1.0, 0.3, 0.9), 20.75 + k * 0.05, 0.22, -0.2 + k * 0.1, 0.5) for k, m in enumerate((65, 69, 72, 77, 81))]   # w and o trade places
for k, t0 in enumerate((22.5, 22.72, 22.95, 23.2)): put(mallet([77, 79, 81, 84][k], 0.7, 0.16, 0.8), t0, 0.15, -0.2 + k * .1, 0.4)
for t0 in (24.38, 27.0, 28.0): put(click(), t0, 0.42, 0, 0.1)
for t0 in (24.4, 27.0): put(whoosh(0.75, 200, 3500, 0.6, 0.6), t0, 0.16, 0, 0.3); put(stone(70), t0 + 0.68, 0.2, 0, 0.2)
put(whoosh(0.6, 500, 5000, 0.5, 0.5), 24.9, 0.1, -0.2, 0.3); put(wood(84), 25.5, 0.26, -0.3, 0.3); [put(mallet(m, 0.9, 0.25, 0.8), 25.5 + k * 0.06, 0.14, -0.3, 0.5) for k, m in enumerate((77, 81, 84))]
put(wood(76), 27.5, 0.2, 0.3, 0.3); [put(mallet(m, 1.0, 0.3, 0.7), 28.02 + k * 0.06, 0.16, -0.1 + k * 0.08, 0.6) for k, m in enumerate((72, 77, 81, 84, 89))]
# ── 28-31.5  launch, pull back ──
put(whoosh(1.6, 180, 7500, 0.3, 1.2), 28.2, 0.32, 0.1, 0.5); put(boing(60, 100, 0.8), 28.3, 0.07, 0.2, 0.5); K(28.0); put(thump(40, 0.6), 28.3, 0.4, 0, 0.3)
mput(pad([46, 58, 62, 65, 69], 2.4, 0.4, 0.6, 2000), 28.2, 0.3, 0, 0.7); mput(pad([48, 60, 64, 67, 72], 1.6, 0.4, 0.4, 2300), 30.1, 0.3, 0, 0.7)
for e, m in enumerate([70, 74, 77, 81, 74, 77, 81, 86, 72, 76, 79, 84, 88]): mput(mallet(m, 1.0, 0.25, 0.6), 28.5 + e * 0.25, 0.1, (-1) ** e * 0.5, 0.6)
for k, t0 in enumerate((30.0, 30.5, 31.0)): put(click(), t0, 0.42, -0.2 + 0.15 * k, 0.1); put(wood(77 + 4 * k, 0.05), t0 + 0.04, 0.22, -0.2 + 0.15 * k, 0.35); mput(mallet(77 + [0, 4, 7][k], 1.0, 0.3, 0.8), t0 + 0.04, 0.2, -0.2 + 0.15 * k, 0.5)   # new tabs
put(whoosh(0.9, 250, 4000, 0.5, 0.7), 28.75, 0.12, 0, 0.3)
put(riser(1.3, 60), 30.25, 0.16, 0, 0.5)
# ── 31.5-36  every project ──
for i, (t0, ch) in enumerate(((31.5, Dm9), (33.0, Bb7), (34.5, C7))):
    put(click(), t0, 0.35, 0, 0.1); put(whoosh(1.0, 150, 6500, 0.45, 0.8), t0 - 0.02, 0.26, -0.3 + 0.3 * i, 0.35); put(thump(46, 0.35), t0, 0.42, 0, 0.2); put(stone(64), t0 + 0.5, 0.24, 0, 0.2)
    mput(keys(ch, 1.6, 0.8, 1.2), t0, 0.42, 0, 0.5); mput(pad(ch[1:4], 1.7, 0.1, 0.3, 1900), t0, 0.16, 0, 0.5); r = ch[0] - 12 if ch[0] > 47 else ch[0]
    for bt, d, o in ((0, .3, 0), (.375, .16, 0), (.75, .24, 12), (1.125, .2, 7)): mput(lp(bass(r + o, d), 620), t0 + bt, 0.5, 0, 0)
    for b in (0, 0.5, 1.0): K(t0 + b, 0.6); put(hat(0.028), t0 + b + 0.25, 0.085, 0.3, 0.05)
    put(clap(), t0 + 0.5, 0.2, 0, 0.2)
    for e in range(6): mput(mallet([ch[2] + 12, ch[4] + 12, ch[3] + 12, ch[1] + 24, ch[4] + 12, ch[2] + 24][e], 0.8, 0.17, 0.6), t0 + e * 0.25, 0.09, (-1) ** e * 0.5, 0.55)
# ── 36-42  it all lines up ──
put(click(), 36.0, 0.42, -0.3, 0.1)
put(riser(1.8, 58), 36.1, 0.26, 0, 0.5); put(whoosh(1.9, 130, 5000, 0.72, 1.1), 36.1, 0.3, 0, 0.4); mput(pad([46, 58, 62, 65], 2.0, 0.5, 0.3, 1700), 36.0, 0.24, 0, 0.6)
for k in range(4): put(stone(90 - 7 * k), 37.25 + 0.2 * k, 0.2 + 0.05 * k, 0.4 - 0.25 * k, 0.2)
put(thump(44, 0.5), 38.0, 0.5, 0, 0.3); put(wood(79), 37.75, 0.2, 0.4, 0.3)
groove(38, F7, 0.85, 0.85); groove(40, Bb7, 0.85, 0.85, skipk=(3,))
for t0 in (38.75, 39.75, 40.75): put(click(), t0, 0.45, -0.3, 0.1); put(whoosh(0.6, 300, 4000, 0.3, 0.6), t0, 0.1, -0.2, 0.3)
# ── 41.6-48.5  the button, fixed ──
put(slide(72, 41, 0.75), 41.62, 0.13, 0, 0.4); put(thump(52, 0.3), 42.5, 0.6, -0.35, 0.25); put(wood(72), 42.5, 0.25, -0.35, 0.3)
mput(pad([48, 58, 62, 64, 67], 3.4, 0.6, 0.6, 1500), 42.4, 0.26, 0, 0.7)
for k, m in enumerate((60, 64, 67, 72)): put(stone(80 + k * 6), 42.75 + 0.25 * k, 0.4, -0.15 + 0.17 * k, 0.25); mput(mallet(m, 1.4, 0.4, 0.8), 42.75 + 0.25 * k, 0.3, -0.15 + 0.17 * k, 0.5)
put(slide(96, 67, 0.62), 43.63, 0.09, 0, 0.4); put(thump(60, 0.22), 44.25, 0.6, 0, 0.2); put(wood(79), 44.25, 0.3, 0, 0.3); mput(mallet(77, 1.4, 0.4, 0.8), 44.25, 0.24, 0, 0.5)
put(riser(1.1, 60), 44.45, 0.1, 0, 0.5)
put(click(), 45.55, 0.6, 0, 0.15); K(45.55, 0.7); mput(keys([41, 53, 57, 60, 64, 67, 72], 3.0, 1.7, 1.2), 45.57, 0.62, 0, 0.6); mput(pad([53, 57, 60, 64], 2.9, 0.1, 1.7, 2000), 45.57, 0.24, 0, 0.7); mput(lp(bass(29, 2.6), 320), 45.57, 0.5, 0, 0)
for k, m in enumerate((77, 81, 84, 88, 93)): mput(mallet(m, 1.5, 0.45, 0.7), 45.85 + k * 0.09, 0.15, -0.3 + k * 0.15, 0.7)
hopfx(46.25, 0.5, 72, -0.35, 0.8); mput(mallet(89, 1.8, 0.7, 0.5), 46.75, 0.09, 0.2, 0.8)

# ── 34.5-48.5 on film time: Overmind, then T3 Code ──
CLK = "T"
for k in range(28): put(tick(2100 + rng.uniform(-250, 350)), 34.97 + k * 0.031, 0.07, -0.1, 0.08)
hopfx(35.9, 0.42, 60, 0, 0.9); put(riser(0.9, 58), 35.95, 0.08, 0, 0.4)
groove(36, Dm9, 0.95, 0.9, arp=False); groove(38, Bb7, 1.0, 1.0, arp=False)
for i in range(6): put(boing(60 + 2 * i, 72 + 2 * i, 0.3), 36.45 + i * 0.1, 0.05, -0.5 + 0.2 * i, 0.3); put(wood(72 + [0, 2, 5, 7, 9, 12][i]), 36.95 + i * 0.1, 0.2, -0.5 + 0.2 * i, 0.3)
for j in range(3):
    for i in range(6): t0 = 37.79 + j * 0.55 + i * 0.0833; mput(mallet([62, 65, 69, 72, 74, 77][i] + [0, 5, 12][j], 0.8, 0.18, 0.7), t0, 0.15, -0.5 + 0.2 * i, 0.4); put(wood(70 + 2 * i + 3 * j, 0.035), t0, 0.1, -0.5 + 0.2 * i, 0.15)
mput(pad([48, 60, 64, 67], 1.3, 0.3, 0.15, 2200), 39.9, 0.24, 0, 0.6); put(riser(1.4, 60), 39.6, 0.22, 0, 0.4); hopfx(39.35, 0.5, 65, 0.2, 0.6)
for k in range(18): t0 = 40.1 + 0.05 * k; put(wood(76 + k, 0.03), t0, 0.13, -0.4 + 0.045 * k, 0.15); mput(mallet([60, 64, 67, 72, 76, 79][k % 6] + 12 * (k // 9), 0.6, 0.12, 0.7), t0, 0.12, -0.4 + 0.045 * k, 0.3)
for b in (40.0, 40.25, 40.5, 40.625, 40.75, 40.875): put(clap(), b, 0.06 + 0.12 * (b - 40), 0, 0.15)
K(41.0, 0.8); put(stone(66), 41.0, 0.6, 0, 0.35); put(thump(43, 0.5), 41.0, 0.5, 0, 0.25); mput(keys([41, 53, 57, 60, 64, 67, 72], 1.7, 0.9, 1.2), 41.0, 0.6, 0, 0.6); mput(lp(bass(41, 0.9), 420), 41.0, 0.5, 0, 0)
for k, m in enumerate((77, 81, 84, 88, 93)): mput(mallet(m, 1.2, 0.35, 0.8), 41.0 + k * 0.06, 0.17, -0.3 + 0.15 * k, 0.6)
hopfx(41.55, 0.42, 69, -0.5, 0.8); K(41.75); K(42.0); put(clap(), 42.0, 0.2, 0, 0.2); put(whoosh(0.5, 300, 5000, 0.8, 0.6), 42.05, 0.12, 0, 0.3)
put(click(), 42.5, 0.32, 0, 0.1); put(whoosh(1.3, 150, 6000, 0.45, 1.0), 42.45, 0.26, 0.3, 0.4)
for t0, ch in ((42.5, Am7), (44.5, Dm9), (46.5, Bb7)): groove(t0, ch, 0.95, 0.9)
put(stone(72), 43.5, 0.3, 0.5, 0.25); put(stone(82), 43.75, 0.26, 0.6, 0.25)
for k, t0 in enumerate((44.0, 44.25, 44.5)): put(stone(96 + 8 * k), t0, 0.28, 0.2 + 0.12 * k, 0.2); mput(mallet(72 + [0, 5, 9][k], 1.0, 0.3, 0.9), t0, 0.24, 0.2 + 0.12 * k, 0.5)
[mput(mallet(m, 1.2, 0.35, 0.7), 44.62 + k * 0.07, 0.16, -0.4 + 0.1 * k, 0.6) for k, m in enumerate((77, 81, 84, 89))]
hopfx(45.0, 0.42, 65, 0.4, 0.6); hopfx(45.5, 0.42, 69, 0.2, 0.7)
for k, t0 in enumerate((46.0, 46.25)): put(stone(100 + 10 * k), t0, 0.28, 0.3 + 0.15 * k, 0.2); mput(mallet(74 + 7 * k, 1.0, 0.3, 0.9), t0, 0.24, 0.3, 0.5)
hopfx(46.5, 0.44, 70, 0.4, 0.6); hopfx(47.0, 0.44, 74, 0.6, 0.7); [mput(mallet(m, 1.2, 0.35, 0.7), 47.05 + k * 0.07, 0.16, 0.3, 0.6) for k, m in enumerate((82, 86, 89))]
put(whoosh(1.0, 200, 3500, 0.4, 0.8), 47.65, 0.18, 0.4, 0.3)

# ── 29-45 on film time: the tool tour, then your own tools ──
CLK = "Z"
put(whoosh(1.3, 180, 5000, 0.6, 0.9), 28.95, 0.24, 0, 0.4); HOOK or hopfx(30.0, 0.9, 72, 0.35, 0.8)
for i, ch in enumerate([F7, Am7, Dm9, Bb7, F7, Am7, Dm9, C7]): groove(29.5 + 2 * i, ch, 0.9 if i else 0.75, 0.95 if i else 0.7, arp=i > 0, skipk=() if i < 7 else (3,))
def drop(t0, m, p):   # a tool: click, the blind falls, slaps the window, and says hello
    put(click(), t0, 0.45, -0.3, 0.1); put(whoosh(0.5, 300, 5200, 0.75, 0.5), t0 + 0.05, 0.15, 0, 0.25); put(stone(104), t0 + 0.4, 0.3, 0, 0.2); put(wood(m), t0 + 0.4, 0.2, p, 0.3)
    for k, d in enumerate((0, 4, 7)): mput(mallet(m - 12 + d, 0.9, 0.26, 0.8), t0 + 0.42 + 0.07 * k, 0.18, p + 0.15 * k, 0.5)
for t0, m, p in ((31.5, 81, -0.3), (33.5, 77, -0.15), (35.5, 82, 0), (37.5, 84, 0.1), (41.0, 86, 0.2), (43.5, 79, 0.25), (45.0, 77, -0.3)): drop(t0, m, p)
def keysfx(a, b, n, p=0.0, f=2100):
    for k in range(n): put(tick(f + rng.uniform(-250, 350)), a + (b - a) * k / n, 0.075, p, 0.08)
keysfx(32.25, 33.05, 24); put(boing(70, 82, 0.2), 33.06, 0.06, 0.1, 0.3)
for k in range(9): put(wood(72 + [0, 3, 5, 7, 10][k % 5], 0.02), 34.0 + k * 0.135, 0.09, -0.2 if k % 2 else 0.3, 0.12)
put(click(), 36.75, 0.42, 0.3, 0.1); [mput(mallet(m, 1.1, 0.32, 0.8), 36.78 + k * 0.06, 0.19, 0.2, 0.6) for k, m in enumerate((74, 77, 81, 86))]
put(click(), 38.5, 0.42, 0.35, 0.1); put(boing(60, 79, 0.3), 38.5, 0.09, 0, 0.3); put(stone(120), 38.8, 0.18, 0, 0.2)
for t0, a, b, na, nb, save, land, m in ((39.35, (39.7, 39.95), (40.0, 40.4), 5, 20, 40.5, 40.9, 84), (42.0, (42.35, 42.6), (42.66, 42.86), 6, 6, 43.0, 43.36, 86)):
    put(whoosh(0.5, 200, 2800, 0.6, 0.5), t0, 0.15, 0, 0.25); put(wood(69), t0 + 0.3, 0.16, 0, 0.25); keysfx(*a, na, 0, 2300); keysfx(*b, nb, 0, 2000); put(click(), save, 0.45, 0.15, 0.1)
    put(whoosh(0.4, 400, 7000, 0.85, 0.4), save + 0.03, 0.17, 0, 0.3); put(boing(m - 24, m - 5, 0.32), save + 0.05, 0.07, -0.1, 0.3); put(stone(130), land, 0.26, -0.25, 0.2); put(wood(m), land, 0.26, -0.25, 0.35); [mput(mallet(m + d, 1.2, 0.35, 0.9), land + k * 0.045, 0.2, -0.25 + 0.1 * k, 0.6) for k, d in enumerate((0, 3, 7))]
keysfx(43.75, 44.0, 9); [put(wood(74 + 2 * k, 0.02), 44.15 + 0.17 * k, 0.09, 0, 0.12) for k in range(5)]; [mput(mallet(m, 1.0, 0.3, 0.8), 44.82 + k * 0.05, 0.15, 0.1, 0.5) for k, m in enumerate((79, 84))]
for t0 in (31.9, 33.9, 35.9, 37.9, 41.4, 43.9): put(thump(84, 0.07), t0, 0.12, 0.4, 0.1)
put(whoosh(0.9, 200, 5000, 0.4, 0.8), 45.0, 0.22, 0, 0.35); hopfx(45.9, 0.6, 69, 0.1, 0.4)

if HOOK: CLK = "H"; exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "hook_score.py")).read())

# ── mix: kick ducks the music, one small room for everything ──
duck = np.ones(N)
for t0, g in kicks:
    if t0 < 0: continue
    i = int(t0 * SR); n = min(int(0.26 * SR), N - i); duck[i:i + n] = np.minimum(duck[i:i + n], 1 - 0.5 * np.exp(-np.arange(n) / SR / 0.075))
# the fall is a real stop: nothing musical rings through it
n_ir = int(1.8 * SR); t_ir = np.arange(n_ir) / SR; verb = np.zeros((2, N)); send = wet + musw * duck
for ch in range(2):
    ir = rng.standard_normal(n_ir) * np.exp(-t_ir / 0.42) * np.minimum(t_ir / 0.01, 1); verb[ch] = fftconvolve(send[ch], hp(lp(ir, 6000), 240))[:N] * 0.022
mixd = np.stack([hp(x, 28) for x in dry + mus * duck + verb])
fade = int(1.2 * SR); mixd[:, -fade:] *= np.linspace(1, 0, fade) ** 1.4
mixd = np.tanh(mixd * 1.35) / np.tanh(1.35); mixd *= 0.89 / np.max(np.abs(mixd))
here = os.path.dirname(os.path.abspath(__file__)); os.makedirs(os.path.join(here, "out"), exist_ok=True)
with wave.open(os.path.join(here, "out", f"score-{HOOK}.wav" if HOOK else "score.wav"), "wb") as w: w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((mixd.T * 32767).astype("<i2").tobytes())
for a, b in (((0, 12), (12, 20), (20, 29), (29, 31.5), (31.5, 39.5), (39.5, 45), (45, 47.5), (47.5, 52), (52, 57), (57, 64.5), (64.5, 66.5), (66.5, 74), (74, 77)) if not HOOK else ((0, 4), (4, 8), (8, HD - 1), (HD - 1, HD + 1), (HD + 1, HD + 5), (HD + 5, DUR))): x = mixd[:, int(a * SR):int(b * SR)]; print(f"{a:5}-{b:<5} rms {20*np.log10(np.sqrt(np.mean(x**2))+1e-9):6.1f}  peak {20*np.log10(np.abs(x).max()+1e-9):5.1f}")
