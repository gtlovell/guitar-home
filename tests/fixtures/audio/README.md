# Dry-DI Guitar Audio Fixture Suite (`tests/fixtures/audio/`)

This directory holds curated dry-DI guitar WAV clips and ground-truth JSON annotations that enforce Guitar Home's M2 accuracy gates in CI (`npm run test`):

- **Pitch accuracy gate:** `±5 cents` on sustained single notes across frets 0–22 (standard & drop tunings)
- **Onset accuracy gate:** `±10 ms` on clean electric-guitar pick attacks (16th-note funk & shuffle grooves) with minimal/zero false triggers on string decay
- **Technique contour gates:** Half-step (+1 st), whole-step (+2 st), and 1½-step (+3 st) bends with hold & release; sustained vibrato (4–7 Hz rate, width cents, evenness); and hammer-on / pull-off legato runs (IOI & amplitude variance).

## Checked-In Synthetic Fixtures

Regenerate deterministic harmonic-rich dry-DI fixtures at any time via:

```bash
npx vite-node scripts/generate-audio-fixtures.ts
```

| Fixture | Scenario | Enforced Gate |
| --- | --- | --- |
| `sustained-frets-0-22.wav` | 10 sustained notes from Drop D2 (73.4 Hz) through Fret 22 D6 (1174.7 Hz) | `±5 cents` (streaming + offline) |
| `bends-half-whole-1p5.wav` | Half-step, whole-step, and 1½-step bends with hold & release | Target interval match, peak error `≤ ±10 cents`, release detected |
| `vibrato-passages.wav` | 5.0 Hz (65¢) and 6.2 Hz (90¢) sustained vibrato | Rate `±0.45 Hz`, width `±15¢`, evenness `≥ 75/100` |
| `legato-run.wav` | Picked start + 3 hammer-ons + 3 pull-offs (150 ms IOI) | Pick/HO/PO classification, IOI `±12 ms`, evenness `≥ 70/100` |
| `funk-16th-rhythm.wav` | Syncopated 16th-note funk groove @ 108 BPM | `±10 ms` onset accuracy, 0 decay false triggers |
| `shuffle-rhythm.wav` | Triplet shuffle groove @ 112 BPM | `±10 ms` onset accuracy, 0 decay false triggers |

## Recording & Adding Real Dry-DI Fixtures (`tests/fixtures/audio/di/`)

Any `<slug>.wav` + `<slug>.json` pair placed in `tests/fixtures/audio/di/` is **automatically discovered and verified** by `tests/unit/di-detection-fixtures.test.ts` on every `npm run test` run.

### Recording Checklist

1. **Tune precisely** to A4 = 440 Hz with a strobe/chromatic tuner before recording.
2. **Signal chain:** Plug guitar directly into your USB audio interface Hi-Z / Instrument input (**dry DI only** — bypass amp sims, overdrive, compression, chorus, delay, and reverb).
3. **Gain staging:** Set interface preamp so hard pick attacks peak around `-12 dBFS` to `-6 dBFS` (no `CLIP` indicator).
4. **Format:** Export mono `44.1 kHz` or `48 kHz`, `16-bit` or `24-bit` uncompressed PCM `.wav`.
5. **Recommended takes (5–10 seconds each):**
   - Clean single notes across open strings + frets 5, 12, 17, 22 (let each note ring ~0.5 s with a brief mute between notes).
   - Half-step, whole-step, and 1½-step bends on G/B strings with a ~0.5 s hold and controlled release.
   - Sustained vibrato passage (4–7 Hz) on G or B string for ~2 seconds.
   - Single-pick 3-note-per-string hammer-on / pull-off run against a click.
   - Clean 16th-note muted/unmuted funk rhythm and triplet shuffle groove against a click.

### Register a New Real DI Fixture

```bash
node scripts/add-di-fixture.mjs ~/Desktop/garrett-bends-di.wav bends garrett-bends-di
```

Then open `tests/fixtures/audio/di/garrett-bends-di.json`, enter the ground-truth note/onset timestamps (from your DAW or the Offline Take Analyzer in `/drills`), and run:

```bash
npm run test
```
