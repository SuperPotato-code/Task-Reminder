"""Writes the app's two built-in tones (chime, beep) as WAV files, for Android notifications.
The same notes as playChime and playBeep in src/index.html. Usage: make_sounds.py <folder>"""
import math, struct, sys, wave

RATE = 22050

def tone(samples, freq, start, dur, peak):
    for i in range(int((dur + 0.05) * RATE)):
        t = i / RATE
        if t < 0.015:
            gain = 0.0001 * (peak / 0.0001) ** (t / 0.015)
        elif t < dur:
            gain = peak * (0.0001 / peak) ** ((t - 0.015) / (dur - 0.015))
        else:
            gain = 0.0001
        n = int(start * RATE) + i
        if n < len(samples):
            samples[n] += gain * math.sin(2 * math.pi * freq * t)

def write(path, samples):
    top = max(abs(s) for s in samples) or 1
    with wave.open(path, 'wb') as f:
        f.setnchannels(1); f.setsampwidth(2); f.setframerate(RATE)
        f.writeframes(b''.join(struct.pack('<h', int(s / top * 0.85 * 32767)) for s in samples))

folder = sys.argv[1]
chime = [0.0] * int(3.6 * RATE)
for f, at in ((784, 0), (988, 0.55), (1175, 1.1), (1568, 1.75)):
    for mult, amp in ((1, 0.34), (2.01, 0.12), (3.02, 0.05)):
        tone(chime, f * mult, at, 1.8, amp)
write(f'{folder}/chime.wav', chime)
beep = [0.0] * int(0.5 * RATE)
for at in (0, 0.22):
    tone(beep, 880, at, 0.18, 0.3)
write(f'{folder}/beep.wav', beep)
