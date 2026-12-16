import { describe, expect, it } from "vitest";
import {
  CHORDS_ONLY_HEATMAP_VISIBILITY,
  PRESET_PROGRESSIONS,
  analyzeDiTake,
  buildCallResponseBackingArrangement,
  buildCallResponseHeatmap,
  buildCallResponsePlan,
  buildChordFretboardHeatmap,
  buildTrainingSpeedStages,
  createTrainingModeState,
  evaluateCallAndResponseTake,
  evaluateEarTrainingTake,
  evaluateTrainingModeTake,
  generateImprovPhrase,
  getCallResponsePhaseAtTime,
  resolveEarTrainingVisibility,
  synthesizeCallResponseDiTake,
  synthesizePhraseDiTake,
} from "@/core";

const JAZZ_PROGRESSION = PRESET_PROGRESSIONS.find(
  (p) => p.id === "preset-jazz-ii-v-i",
)!;

const FUNK_PROGRESSION = PRESET_PROGRESSIONS.find(
  (p) => p.id === "preset-2-chord-funk-jam",
)!;

describe("Milestone 10: Advanced Improv Training Modes", () => {
  describe("LOV-280: Improv Training Mode (Auto Tempo Ramp & Progressive Visual Fade)", () => {
    it("strictly gates tempo ramp advancement by M6 pitch/timing accuracy and auto-advances tempo + visual fade on consecutive clean takes", () => {
      const phrase = generateImprovPhrase({
        progression: FUNK_PROGRESSION,
        style: "tight_funk",
        difficulty: 2,
        tempoBpm: 100,
        allowedStrings: [1, 2, 3, 4],
        fretBlock: { minFret: 5, maxFret: 9, label: "Frets 5–9" },
        seed: 10280,
      });

      const stages = buildTrainingSpeedStages({
        startSpeedPercent: 60,
        stepSpeedPercent: 20,
        targetSpeedPercent: 100,
        accuracyThreshold: 80,
        requiredPassesPerStage: 2,
        autoFadePolicy: "coupled",
        maxTimingOffsetMs: 25,
      });
      expect(stages).toEqual([60, 80, 100]);

      let state = createTrainingModeState(phrase, {
        startSpeedPercent: 60,
        stepSpeedPercent: 20,
        targetSpeedPercent: 100,
        accuracyThreshold: 80,
        requiredPassesPerStage: 2,
        autoFadePolicy: "coupled",
        maxTimingOffsetMs: 25,
      });

      expect(state.currentSpeedPercent).toBe(60);
      expect(state.visualFadeStage).toBe("full_guide");

      // 1. Sloppy take must NOT advance tempo or visual fade, and keeps streak at 0
      const sloppySynth = synthesizePhraseDiTake(phrase, {
        speedPercent: 60,
        quality: "sloppy",
      });
      const sloppyAnalysis = analyzeDiTake(sloppySynth.samples, {
        sampleRate: sloppySynth.sampleRate,
        noiseGateDb: -55,
      });
      const sloppyEval = evaluateTrainingModeTake({
        attemptId: "tr-sloppy-1",
        phrase,
        state,
        analysis: sloppyAnalysis,
      });

      expect(sloppyEval.takeRecord.passedStage).toBe(false);
      expect(sloppyEval.advancedTempo).toBe(false);
      expect(sloppyEval.nextState.currentSpeedPercent).toBe(60);
      expect(sloppyEval.nextState.visualFadeStage).toBe("full_guide");
      expect(sloppyEval.nextState.consecutiveCleanPasses).toBe(0);
      state = sloppyEval.nextState;

      // 2. First clean pass at 60% increments streak to 1/2 and logs clean ceiling
      const clean60Synth = synthesizePhraseDiTake(phrase, {
        speedPercent: 60,
        quality: "clean",
      });
      const clean60Analysis = analyzeDiTake(clean60Synth.samples, {
        sampleRate: clean60Synth.sampleRate,
        noiseGateDb: -55,
      });
      const pass1 = evaluateTrainingModeTake({
        attemptId: "tr-clean-1",
        phrase,
        state,
        analysis: clean60Analysis,
      });

      expect(pass1.takeRecord.passedStage).toBe(true);
      expect(pass1.takeRecord.passedPitch).toBe(true);
      expect(pass1.takeRecord.passedTiming).toBe(true);
      expect(pass1.nextState.consecutiveCleanPasses).toBe(1);
      expect(pass1.nextState.currentSpeedPercent).toBe(60);
      expect(pass1.nextState.highestCleanBpm).toBe(60);
      state = pass1.nextState;

      // 3. Second consecutive clean pass at 60% auto-ramps to 80% AND fades Full Guide -> Chords Only
      const pass2 = evaluateTrainingModeTake({
        attemptId: "tr-clean-2",
        phrase,
        state,
        analysis: clean60Analysis,
      });

      expect(pass2.takeRecord.passedStage).toBe(true);
      expect(pass2.advancedTempo).toBe(true);
      expect(pass2.advancedFade).toBe(true);
      expect(pass2.nextSpeedPercent).toBe(80);
      expect(pass2.nextFadeStage).toBe("chords_only");
      expect(pass2.nextState.consecutiveCleanPasses).toBe(0);
      state = pass2.nextState;

      // 4. Two consecutive clean passes at 80% auto-ramp to 100% AND fade Chords Only -> Hidden
      const clean80Synth = synthesizePhraseDiTake(phrase, {
        speedPercent: 80,
        quality: "clean",
      });
      const clean80Analysis = analyzeDiTake(clean80Synth.samples, {
        sampleRate: clean80Synth.sampleRate,
        noiseGateDb: -55,
      });
      const pass3 = evaluateTrainingModeTake({
        attemptId: "tr-clean-3",
        phrase,
        state,
        analysis: clean80Analysis,
      });
      expect(pass3.takeRecord.passedStage).toBe(true);
      // 3 total clean passes now -> 3-clean-pass ceiling unlocked!
      expect(pass3.nextState.threePassCleanCeilingBpm).toBe(60);
      state = pass3.nextState;

      const pass4 = evaluateTrainingModeTake({
        attemptId: "tr-clean-4",
        phrase,
        state,
        analysis: clean80Analysis,
      });
      expect(pass4.advancedTempo).toBe(true);
      expect(pass4.advancedFade).toBe(true);
      expect(pass4.nextSpeedPercent).toBe(100);
      expect(pass4.nextFadeStage).toBe("hidden");
      expect(pass4.nextState.highestCleanBpm).toBe(80);
    });

    it("restricts Chords-Only heatmap preset to roots, chord tones, and extensions without pentatonic/blue/bend clutter", () => {
      const chord = JAZZ_PROGRESSION.bars_json[0]!.chords[0]!.symbol;
      const hm = buildChordFretboardHeatmap({
        chord: buildCallResponsePlan({
          progression: JAZZ_PROGRESSION,
          phrase: generateImprovPhrase({
            progression: JAZZ_PROGRESSION,
            style: "smooth_jazz",
            difficulty: 3,
            tempoBpm: 112,
            allowedStrings: [1, 2, 3, 4],
            fretBlock: { minFret: 5, maxFret: 9 },
            seed: 551,
          }),
          style: "smooth_jazz",
          tempoBpm: 112,
        }).firstResponseChord.parsed,
        style: "smooth_jazz",
        fretBlock: { minFret: 5, maxFret: 9 },
        visibility: CHORDS_ONLY_HEATMAP_VISIBILITY,
      });

      expect(chord.length).toBeGreaterThan(0);
      expect(hm.cells.length).toBeGreaterThan(0);
      for (const cell of hm.cells) {
        expect(["root", "chord_tone", "tension"]).toContain(cell.role);
      }
    });
  });

  describe("LOV-281: Call-and-Response Improvisation Mode", () => {
    const phrase = generateImprovPhrase({
      progression: JAZZ_PROGRESSION,
      style: "fusion_legato",
      difficulty: 3,
      tempoBpm: 112,
      allowedStrings: [1, 2, 3, 4],
      fretBlock: { minFret: 7, maxFret: 12 },
      seed: 2810,
    });

    const plan = buildCallResponsePlan({
      progression: JAZZ_PROGRESSION,
      phrase,
      style: "fusion_legato",
      tempoBpm: 112,
    });

    it("splits loop cleanly into Call and Response halves and mutes lead guitar during Response bars", () => {
      const expectedHalfBars = Math.floor(JAZZ_PROGRESSION.bars_json.length / 2);
      expect(plan.callBars).toBe(expectedHalfBars);
      expect(plan.responseBars).toBe(JAZZ_PROGRESSION.bars_json.length - expectedHalfBars);
      expect(plan.callEndBeat).toBe(expectedHalfBars * 4);
      expect(plan.responseStartBeat).toBe(expectedHalfBars * 4);
      expect(plan.responseEndBeat).toBe(JAZZ_PROGRESSION.bars_json.length * 4);

      const arrangement = buildCallResponseBackingArrangement(plan);
      const guitarEvents = arrangement.events.filter((e) => e.channel === "guitar");
      const rhythmEventsInResponse = arrangement.events.filter(
        (e) => e.channel !== "guitar" && e.startBeat >= plan.responseStartBeat,
      );

      expect(guitarEvents.length).toBeGreaterThan(0);
      // Every guitar lead note must occur strictly in the Call half!
      for (const ev of guitarEvents) {
        expect(ev.startBeat).toBeLessThan(plan.responseStartBeat);
      }
      // Backing drums/bass/keys must continue uninterrupted through the Response half!
      expect(rhythmEventsInResponse.length).toBeGreaterThan(10);

      // Phase resolver flips accurately across the midpoint
      const callSnap = getCallResponsePhaseAtTime(plan, plan.callDurationSec * 0.5);
      const respSnap = getCallResponsePhaseAtTime(
        plan,
        plan.callDurationSec + plan.responseDurationSec * 0.25,
      );
      expect(callSnap.phase).toBe("call");
      expect(respSnap.phase).toBe("response");
    });

    it("highlights a blue IN entry note and green landing targets on the response fretboard heatmap", () => {
      const overlay = buildCallResponseHeatmap({
        chord: plan.firstResponseChord.parsed,
        style: "fusion_legato",
        fretBlock: plan.fretBlock,
        allowedStrings: plan.allowedStrings,
        referenceMidiPitch: 65,
      });

      expect(overlay.entryCell).not.toBeNull();
      expect(overlay.entryCell?.role).toBe("entry_note");
      expect(overlay.entryCell?.label).toBe("IN");
      expect(overlay.landingCells.length).toBeGreaterThan(3);
      expect(
        overlay.cells.some((c) => c.role === "entry_note" && c.label === "IN"),
      ).toBe(true);
      expect(overlay.cells.some((c) => c.role === "landing_target")).toBe(true);
    });

    it("rewards intentional guide tones (3rds/7ths) and fusion tensions (9/#11/13) higher than roots-only and outside/off-grid takes", () => {
      const guideSynth = synthesizeCallResponseDiTake(plan, {
        profile: "guide_tones",
      });
      const guideEval = evaluateCallAndResponseTake({
        attemptId: "cr-guide-1",
        plan,
        analysis: analyzeDiTake(guideSynth.samples, {
          sampleRate: guideSynth.sampleRate,
          noiseGateDb: -55,
        }),
      });

      const rootsSynth = synthesizeCallResponseDiTake(plan, {
        profile: "roots_only",
      });
      const rootsEval = evaluateCallAndResponseTake({
        attemptId: "cr-roots-1",
        plan,
        analysis: analyzeDiTake(rootsSynth.samples, {
          sampleRate: rootsSynth.sampleRate,
          noiseGateDb: -55,
        }),
      });

      const outsideSynth = synthesizeCallResponseDiTake(plan, {
        profile: "off_grid_outside",
      });
      const outsideEval = evaluateCallAndResponseTake({
        attemptId: "cr-outside-1",
        plan,
        analysis: analyzeDiTake(outsideSynth.samples, {
          sampleRate: outsideSynth.sampleRate,
          noiseGateDb: -55,
        }),
      });

      expect(guideEval.breakdown.guideToneHits + guideEval.breakdown.tensionHits).toBeGreaterThan(0);
      expect(guideEval.chordToneTargeting).toBeGreaterThan(
        rootsEval.chordToneTargeting,
      );
      expect(rootsEval.chordToneTargeting).toBeGreaterThan(
        outsideEval.chordToneTargeting,
      );
      expect(guideEval.score.chord_tone_targeting).toBe(
        guideEval.chordToneTargeting,
      );
      expect(guideEval.timingOffsetMs).not.toBeNull();
      expect(guideEval.timingSdMs).not.toBeNull();
      expect(guideEval.breakdown.resolvedOnTarget).toBe(true);
      expect(guideEval.phraseResolutionScore).toBeGreaterThanOrEqual(85);
      expect(guideEval.timingBiasLabel).toBe("in_pocket");
    });
  });

  describe("LOV-282: Ear-Training Transcription Mode", () => {
    const phrase = generateImprovPhrase({
      progression: FUNK_PROGRESSION,
      style: "smooth_jazz",
      difficulty: 2,
      tempoBpm: 100,
      allowedStrings: [1, 2, 3, 4],
      fretBlock: { minFret: 5, maxFret: 9 },
      seed: 2820,
    });

    it("strictly hides staff, tab, heatmap, and coaching tips until hold-to-peek or reveal, with optional starting-note-only hint", () => {
      const blind = resolveEarTrainingVisibility({
        startingNoteOnly: false,
        isPeeking: false,
        isRevealed: false,
      });
      expect(blind.isBlind).toBe(true);
      expect(blind.showStaffAndTab).toBe(false);
      expect(blind.showHeatmap).toBe(false);
      expect(blind.showFullPhraseNotes).toBe(false);
      expect(blind.showStartingNoteOnly).toBe(false);
      expect(blind.showCoachingTips).toBe(false);

      const startOnly = resolveEarTrainingVisibility({
        startingNoteOnly: true,
        isPeeking: false,
        isRevealed: false,
      });
      expect(startOnly.isBlind).toBe(true);
      expect(startOnly.showStaffAndTab).toBe(false);
      expect(startOnly.showHeatmap).toBe(false);
      expect(startOnly.showStartingNoteOnly).toBe(true);

      const peeking = resolveEarTrainingVisibility({
        startingNoteOnly: true,
        isPeeking: true,
        isRevealed: false,
      });
      expect(peeking.isBlind).toBe(false);
      expect(peeking.showStaffAndTab).toBe(true);
      expect(peeking.showHeatmap).toBe(true);
      expect(peeking.showFullPhraseNotes).toBe(true);

      const revealed = resolveEarTrainingVisibility({
        startingNoteOnly: false,
        isPeeking: false,
        isRevealed: true,
      });
      expect(revealed.isBlind).toBe(false);
      expect(revealed.showStaffAndTab).toBe(true);
      expect(revealed.showHeatmap).toBe(true);
      expect(revealed.showCoachingTips).toBe(true);
    });

    it("scores DI playback at 50/75/100% speeds accurately and feeds ReviewItem spaced repetition", () => {
      const clean75Synth = synthesizePhraseDiTake(phrase, {
        speedPercent: 75,
        quality: "clean",
      });
      const cleanEval = evaluateEarTrainingTake({
        attemptId: "ear-clean-75",
        phrase,
        speedPercent: 75,
        analysis: analyzeDiTake(clean75Synth.samples, {
          sampleRate: clean75Synth.sampleRate,
          noiseGateDb: -55,
        }),
        peeksUsed: 0,
        revealedBeforeAttempt: false,
        startingNoteHintUsed: false,
        reviewedAtIso: "2026-12-16T18:00:00.000Z",
      });

      expect(cleanEval.noteMatchPercent).toBeGreaterThanOrEqual(85);
      expect(cleanEval.blindSolve).toBe(true);
      expect(cleanEval.reviewProjection.band).toBe("mastery");
      expect(cleanEval.reviewProjection.nextIntervalDays).toBeGreaterThanOrEqual(3);

      const partial50Synth = synthesizePhraseDiTake(phrase, {
        speedPercent: 50,
        quality: "partial",
      });
      const partialEval = evaluateEarTrainingTake({
        attemptId: "ear-partial-50",
        phrase,
        speedPercent: 50,
        analysis: analyzeDiTake(partial50Synth.samples, {
          sampleRate: partial50Synth.sampleRate,
          noiseGateDb: -55,
        }),
        peeksUsed: 2,
        revealedBeforeAttempt: false,
        startingNoteHintUsed: true,
        existingReviewItem: cleanEval.reviewProjection.item,
        reviewedAtIso: "2026-12-16T18:05:00.000Z",
      });

      expect(partialEval.noteMatchPercent).toBeLessThan(cleanEval.noteMatchPercent);
      expect(partialEval.blindSolve).toBe(false);
      expect(partialEval.reviewProjection.nextIntervalDays).toBeLessThan(
        cleanEval.reviewProjection.nextIntervalDays,
      );
    });
  });
});
