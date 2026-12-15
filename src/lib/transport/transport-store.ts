import { create } from "zustand";

export interface ActiveDeviceProfileSummary {
  id: string;
  inputDevice: string;
  channel: number;
  inputLatencyMs: number;
  outputLatencyMs: number;
}

export type MlWorkerConnectionState = "checking" | "connected" | "offline";

export interface TransportState {
  activeSongId: string | null;
  activeTrackTitle: string;
  activeTrackMeta: string;
  isPlaying: boolean;
  currentTime: number;
  seekNonce: number;
  duration: number;
  speed: number; // 25..100 integer percent
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  metronomeEnabled: boolean;
  bpm: number;
  currentBeat: number; // 1..4
  inputLevelDb: number; // -60..0
  inputClipping: boolean;
  noiseGateDb: number; // -75..-18 dBFS
  livePitchNoteName: string | null;
  livePitchHz: number | null;
  liveMidiFloat: number | null;
  liveCentsDeviation: number | null;
  livePitchConfidence: number;
  liveGated: boolean;
  liveOnsetCount: number;
  lastOnsetPulseAt: number;
  hasLoadedAudio: boolean;
  timeStretchReady: boolean;
  isRecordingTake: boolean;
  activeDeviceProfile: ActiveDeviceProfileSummary | null;
  mlWorkerStatus: MlWorkerConnectionState;
  mlWorkerUrl: string;

  // Actions
  togglePlay: () => void;
  setPlaying: (playing: boolean) => void;
  seek: (seconds: number) => void;
  scrubBy: (deltaSeconds: number) => void;
  advanceTime: (deltaRealSeconds: number) => void;
  syncAudioTime: (seconds: number) => void;
  setSpeed: (percent: number) => void;
  toggleLoop: () => void;
  setLoopEnabled: (enabled: boolean) => void;
  setLoopStartAtPlayhead: () => void;
  setLoopEndAtPlayhead: () => void;
  setLoopBounds: (start: number, end: number) => void;
  toggleMetronome: () => void;
  setBpm: (bpm: number) => void;
  setInputLevelDb: (db: number) => void;
  setInputClipping: (clipping: boolean) => void;
  setNoiseGateDb: (db: number) => void;
  updateLiveTelemetry: (telemetry: {
    noteName: string | null;
    frequencyHz: number | null;
    midiFloat: number | null;
    centsDeviation: number | null;
    confidence: number;
    gated: boolean;
    isOnset: boolean;
  }) => void;
  setAudioEngineStatus: (status: {
    hasLoadedAudio: boolean;
    timeStretchReady?: boolean;
  }) => void;
  setRecordingTake: (recording: boolean) => void;
  setActiveDeviceProfile: (profile: ActiveDeviceProfileSummary | null) => void;
  setMlWorkerState: (status: MlWorkerConnectionState, url?: string) => void;
  loadTrack: (track: {
    songId?: string | null;
    title: string;
    meta: string;
    duration: number;
    bpm: number;
    hasLoadedAudio?: boolean;
  }) => void;
  resetTransport: () => void;
}

const DEFAULT_DURATION = 180;
const MIN_LOOP_SPAN_SECONDS = 0.25;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

const INITIAL_STATE = {
  activeSongId: null as string | null,
  activeTrackTitle: "D Dorian Legato & Singing Bend Study",
  activeTrackMeta: "108 BPM · 4/4 · D Dorian",
  isPlaying: false,
  currentTime: 0,
  seekNonce: 0,
  duration: DEFAULT_DURATION,
  speed: 100,
  loopEnabled: false,
  loopStart: 0,
  loopEnd: 16,
  metronomeEnabled: false,
  bpm: 108,
  currentBeat: 1,
  inputLevelDb: -60,
  inputClipping: false,
  noiseGateDb: -50,
  livePitchNoteName: null as string | null,
  livePitchHz: null as number | null,
  liveMidiFloat: null as number | null,
  liveCentsDeviation: null as number | null,
  livePitchConfidence: 0,
  liveGated: true,
  liveOnsetCount: 0,
  lastOnsetPulseAt: 0,
  hasLoadedAudio: false,
  timeStretchReady: false,
  isRecordingTake: false,
  activeDeviceProfile: {
    id: "dev-default-usb",
    inputDevice: "USB DI (Uncalibrated)",
    channel: 1,
    inputLatencyMs: 0,
    outputLatencyMs: 0,
  } as ActiveDeviceProfileSummary | null,
  mlWorkerStatus: "checking" as MlWorkerConnectionState,
  mlWorkerUrl:
    process.env.NEXT_PUBLIC_ML_WORKER_URL || "http://127.0.0.1:8765",
};

export const useTransportStore = create<TransportState>((set) => ({
  ...INITIAL_STATE,

  togglePlay: () =>
    set((state) => ({
      isPlaying: !state.isPlaying,
    })),

  setPlaying: (playing) => set({ isPlaying: playing }),

  seek: (seconds) =>
    set((state) => {
      const nextTime = clamp(seconds, 0, state.duration);
      const beatsPerSecond = (state.bpm * (state.speed / 100)) / 60;
      const beatIndex = Math.floor(nextTime * beatsPerSecond) % 4;
      return {
        currentTime: nextTime,
        seekNonce: state.seekNonce + 1,
        currentBeat: beatIndex + 1,
      };
    }),

  scrubBy: (deltaSeconds) =>
    set((state) => {
      const nextTime = clamp(state.currentTime + deltaSeconds, 0, state.duration);
      const beatsPerSecond = (state.bpm * (state.speed / 100)) / 60;
      const beatIndex = Math.floor(nextTime * beatsPerSecond) % 4;
      return {
        currentTime: nextTime,
        seekNonce: state.seekNonce + 1,
        currentBeat: beatIndex + 1,
      };
    }),

  advanceTime: (deltaRealSeconds) =>
    set((state) => {
      if (!state.isPlaying || deltaRealSeconds <= 0) return state;
      const scaledDelta = deltaRealSeconds * (state.speed / 100);
      let nextTime = state.currentTime + scaledDelta;

      if (state.loopEnabled && state.loopEnd > state.loopStart) {
        if (nextTime >= state.loopEnd || nextTime < state.loopStart) {
          const span = state.loopEnd - state.loopStart;
          const overshoot = Math.max(0, nextTime - state.loopEnd);
          nextTime = state.loopStart + (overshoot % span);
        }
      } else if (nextTime >= state.duration) {
        nextTime = state.duration;
        return {
          currentTime: nextTime,
          isPlaying: false,
        };
      }

      const beatsPerSecond = state.bpm / 60;
      const beatIndex = Math.floor(nextTime * beatsPerSecond) % 4;
      return {
        currentTime: nextTime,
        currentBeat: beatIndex + 1,
      };
    }),

  syncAudioTime: (seconds) =>
    set((state) => {
      const nextTime = clamp(seconds, 0, state.duration);
      const beatsPerSecond = state.bpm / 60;
      const beatIndex = Math.floor(nextTime * beatsPerSecond) % 4;
      return {
        currentTime: nextTime,
        currentBeat: beatIndex + 1,
      };
    }),

  setSpeed: (percent) =>
    set({
      speed: Math.round(clamp(percent, 25, 100)),
    }),

  toggleLoop: () =>
    set((state) => ({
      loopEnabled: !state.loopEnabled,
    })),

  setLoopEnabled: (enabled) => set({ loopEnabled: enabled }),

  setLoopStartAtPlayhead: () =>
    set((state) => {
      const nextStart = clamp(
        state.currentTime,
        0,
        Math.max(0, state.duration - MIN_LOOP_SPAN_SECONDS),
      );
      const nextEnd =
        state.loopEnd <= nextStart + MIN_LOOP_SPAN_SECONDS
          ? clamp(nextStart + 8, MIN_LOOP_SPAN_SECONDS, state.duration)
          : state.loopEnd;
      return {
        loopStart: Number(nextStart.toFixed(2)),
        loopEnd: Number(nextEnd.toFixed(2)),
      };
    }),

  setLoopEndAtPlayhead: () =>
    set((state) => {
      const minEnd = Math.min(state.duration, state.loopStart + MIN_LOOP_SPAN_SECONDS);
      const nextEnd = clamp(state.currentTime, minEnd, state.duration);
      return {
        loopEnd: Number(nextEnd.toFixed(2)),
      };
    }),

  setLoopBounds: (start, end) =>
    set((state) => {
      const clampedStart = clamp(
        start,
        0,
        Math.max(0, state.duration - MIN_LOOP_SPAN_SECONDS),
      );
      const clampedEnd = clamp(
        end,
        Math.min(state.duration, clampedStart + MIN_LOOP_SPAN_SECONDS),
        state.duration,
      );
      return {
        loopStart: Number(clampedStart.toFixed(2)),
        loopEnd: Number(clampedEnd.toFixed(2)),
      };
    }),

  toggleMetronome: () =>
    set((state) => ({
      metronomeEnabled: !state.metronomeEnabled,
    })),

  setBpm: (bpm) =>
    set({
      bpm: Math.round(clamp(bpm, 30, 300)),
    }),

  setInputLevelDb: (db) =>
    set({
      inputLevelDb: clamp(db, -60, 0),
    }),

  setInputClipping: (clipping) => set({ inputClipping: clipping }),

  setNoiseGateDb: (db) =>
    set({
      noiseGateDb: Math.round(clamp(db, -75, -18) * 10) / 10,
    }),

  updateLiveTelemetry: (telemetry) =>
    set((state) => ({
      livePitchNoteName: telemetry.noteName,
      livePitchHz: telemetry.frequencyHz,
      liveMidiFloat: telemetry.midiFloat,
      liveCentsDeviation: telemetry.centsDeviation,
      livePitchConfidence: telemetry.confidence,
      liveGated: telemetry.gated,
      liveOnsetCount: telemetry.isOnset
        ? state.liveOnsetCount + 1
        : state.liveOnsetCount,
      lastOnsetPulseAt: telemetry.isOnset ? Date.now() : state.lastOnsetPulseAt,
    })),

  setAudioEngineStatus: (status) =>
    set((state) => ({
      hasLoadedAudio: status.hasLoadedAudio,
      timeStretchReady:
        status.timeStretchReady !== undefined
          ? status.timeStretchReady
          : state.timeStretchReady,
    })),

  setRecordingTake: (recording) => set({ isRecordingTake: recording }),

  setActiveDeviceProfile: (profile) => set({ activeDeviceProfile: profile }),

  setMlWorkerState: (status, url) =>
    set((state) => ({
      mlWorkerStatus: status,
      mlWorkerUrl: url ?? state.mlWorkerUrl,
    })),

  loadTrack: (track) =>
    set((state) => {
      const safeDuration = Math.max(0.5, track.duration);
      return {
        activeSongId: track.songId ?? null,
        activeTrackTitle: track.title,
        activeTrackMeta: track.meta,
        duration: safeDuration,
        bpm: Math.round(clamp(track.bpm, 30, 300)),
        currentTime: 0,
        seekNonce: state.seekNonce + 1,
        loopStart: 0,
        loopEnd: Number(Math.min(16, safeDuration).toFixed(2)),
        isPlaying: false,
        currentBeat: 1,
        hasLoadedAudio: track.hasLoadedAudio ?? false,
      };
    }),

  resetTransport: () => set({ ...INITIAL_STATE }),
}));

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatPreciseTimecode(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${mins}:${secs.toString().padStart(2, "0")}.${tenths}`;
}
