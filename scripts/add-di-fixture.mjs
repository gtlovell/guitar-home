#!/usr/bin/env node
/**
 * Helper CLI for registering a real recorded dry-DI guitar WAV fixture under
 * `tests/fixtures/audio/di/` with a ground-truth JSON sidecar picked up automatically
 * by the Vitest DI detection accuracy suite (`tests/unit/di-detection-fixtures.test.ts`).
 *
 * Usage:
 *   node scripts/add-di-fixture.mjs <path-to-dry-di.wav> <scenario> [slug]
 *
 * Scenarios: sustained_notes | bends | vibrato | legato | rhythm_onsets
 */

import fs from "node:fs";
import path from "node:path";

const [, , wavArg, scenarioArg, slugArg] = process.argv;
const VALID_SCENARIOS = [
  "sustained_notes",
  "bends",
  "vibrato",
  "legato",
  "rhythm_onsets",
];

if (!wavArg || !scenarioArg || !VALID_SCENARIOS.includes(scenarioArg)) {
  console.error(
    `Usage: node scripts/add-di-fixture.mjs <path-to-dry-di.wav> <${VALID_SCENARIOS.join("|")}> [slug]`,
  );
  process.exit(1);
}

const srcPath = path.resolve(process.cwd(), wavArg);
if (!fs.existsSync(srcPath)) {
  console.error(`Source WAV file not found: ${srcPath}`);
  process.exit(1);
}

const rawBytes = fs.readFileSync(srcPath);
if (
  rawBytes.byteLength < 44 ||
  rawBytes.toString("ascii", 0, 4) !== "RIFF" ||
  rawBytes.toString("ascii", 8, 4) !== "WAVE"
) {
  console.error("Input file is not a valid RIFF/WAVE PCM file.");
  process.exit(1);
}

const sampleRate = rawBytes.readUInt32LE(24);
const channels = rawBytes.readUInt16LE(22);
const bitsPerSample = rawBytes.readUInt16LE(34);

const slug = (slugArg || path.basename(srcPath, path.extname(srcPath)))
  .toLowerCase()
  .replace(/[^a-z0-9-]+/g, "-")
  .replace(/^-|-$/g, "");

const targetDir = path.join(process.cwd(), "tests/fixtures/audio/di");
fs.mkdirSync(targetDir, { recursive: true });

const dstWav = path.join(targetDir, `${slug}.wav`);
const dstJson = path.join(targetDir, `${slug}.json`);
fs.copyFileSync(srcPath, dstWav);

const starterTemplate = {
  id: slug,
  scenario: scenarioArg,
  source: "real_di",
  sampleRate,
  channels,
  bitsPerSample,
  recordedNotes: "Fill in ground-truth timestamps/pitches below, then run `npm run test`.",
  ...(scenarioArg === "sustained_notes"
    ? {
        toleranceCents: 5,
        toleranceOnsetMs: 10,
        notes: [
          {
            startSec: 0.1,
            durationSec: 0.5,
            midi: 64,
            noteName: "E4",
            steadyWindowStartSec: 0.16,
            steadyWindowEndSec: 0.55,
          },
        ],
      }
    : {}),
  ...(scenarioArg === "bends"
    ? {
        peakCentsTolerance: 12,
        bends: [
          {
            label: "whole-step",
            startSec: 0.1,
            startMidi: 62,
            targetSemitones: 2,
            expectedRelease: true,
          },
        ],
      }
    : {}),
  ...(scenarioArg === "vibrato"
    ? {
        rateToleranceHz: 0.5,
        widthToleranceCents: 18,
        minEvenness: 65,
        passages: [
          {
            startSec: 0.1,
            durationSec: 1.5,
            midi: 69,
            rateHz: 5.5,
            widthCents: 65,
          },
        ],
      }
    : {}),
  ...(scenarioArg === "legato"
    ? {
        expectedPickedCount: 1,
        expectedHammerOnCount: 2,
        expectedPullOffCount: 2,
        expectedMeanIoiMs: 150,
        ioiToleranceMs: 15,
        minOverallEvenness: 65,
        midiNotes: [62, 64, 66, 64, 62],
      }
    : {}),
  ...(scenarioArg === "rhythm_onsets"
    ? {
        toleranceOnsetMs: 10,
        onsetsSec: [0.1, 0.25, 0.4, 0.55],
      }
    : {}),
};

fs.writeFileSync(dstJson, `${JSON.stringify(starterTemplate, null, 2)}\n`, "utf8");

console.log(`Added real DI fixture:`);
console.log(`  WAV : ${path.relative(process.cwd(), dstWav)} (${sampleRate} Hz, ${channels}ch, ${bitsPerSample}-bit)`);
console.log(`  JSON: ${path.relative(process.cwd(), dstJson)}`);
console.log(`Edit the ground-truth annotations in ${path.basename(dstJson)} and run: npm run test`);
