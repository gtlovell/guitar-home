"use client";

import { useEffect, useRef } from "react";
import { getStudioPlaybackEngine } from "@/lib/audio/playback-engine";
import { getDryDiInputManager } from "@/lib/audio/di-input";
import { useTransportStore } from "./transport-store";

/**
 * Bridges the global Zustand transport store with the authoritative Web Audio
 * playback clock (`StudioPlaybackEngine` + Signalsmith Stretch AudioWorklet)
 * and live dry-DI input metering (`DryDiInputManager`).
 *
 * When a real song audio buffer is loaded, playback, speed (25%-100%), seeking,
 * and A/B loops are driven directly by the Web Audio thread clock compensated
 * for `AudioContext.outputLatency` and `baseLatency`. When no audio file is
 * loaded yet, falls back to a smooth monotonic clock so transport controls
 * remain responsive everywhere.
 */
export function useTransportClock(): void {
  const isPlaying = useTransportStore((s) => s.isPlaying);
  const speed = useTransportStore((s) => s.speed);
  const loopEnabled = useTransportStore((s) => s.loopEnabled);
  const loopStart = useTransportStore((s) => s.loopStart);
  const loopEnd = useTransportStore((s) => s.loopEnd);
  const seekNonce = useTransportStore((s) => s.seekNonce);
  const hasLoadedAudio = useTransportStore((s) => s.hasLoadedAudio);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);
  const noiseGateDb = useTransportStore((s) => s.noiseGateDb);

  const advanceTime = useTransportStore((s) => s.advanceTime);
  const syncAudioTime = useTransportStore((s) => s.syncAudioTime);
  const setPlaying = useTransportStore((s) => s.setPlaying);
  const setInputLevelDb = useTransportStore((s) => s.setInputLevelDb);
  const setInputClipping = useTransportStore((s) => s.setInputClipping);
  const updateLiveTelemetry = useTransportStore((s) => s.updateLiveTelemetry);

  const lastTimestampRef = useRef<number | null>(null);
  const lastSeekNonceRef = useRef<number>(seekNonce);

  // Subscribe live dry-DI input meter & pitch/onset telemetry -> TransportBar & LiveTuner
  useEffect(() => {
    const di = getDryDiInputManager();
    const unsubMeter = di.subscribeMeter((reading) => {
      setInputLevelDb(reading.rmsDb);
      setInputClipping(reading.clipping);
    });
    const unsubTelemetry = di.subscribeTelemetry((frame) => {
      updateLiveTelemetry({
        noteName: frame.noteName,
        frequencyHz: frame.frequencyHz,
        midiFloat: frame.midiFloat,
        centsDeviation: frame.centsDeviation,
        confidence: frame.confidence,
        gated: frame.gated,
        isOnset: frame.isOnset,
      });
    });
    return () => {
      unsubMeter();
      unsubTelemetry();
    };
  }, [setInputLevelDb, setInputClipping, updateLiveTelemetry]);

  // Sync calibrated noise gate threshold -> DryDiInputManager & AudioWorklet
  useEffect(() => {
    getDryDiInputManager().setNoiseGateDb(noiseGateDb);
  }, [noiseGateDb]);

  // Keep engine & DI detector informed of calibrated device latency & end-of-track callback
  useEffect(() => {
    const engine = getStudioPlaybackEngine();
    engine.setCalibratedOutputLatencyMs(
      activeDeviceProfile?.outputLatencyMs ?? 0,
    );
    getDryDiInputManager().setLatencyCompensationMs(
      activeDeviceProfile?.inputLatencyMs ?? 0,
    );
    engine.setOnEnded(() => {
      setPlaying(false);
    });
  }, [activeDeviceProfile, setPlaying]);

  // Mirror speed changes into Web Audio playback engine
  useEffect(() => {
    const engine = getStudioPlaybackEngine();
    if (hasLoadedAudio && engine.isLoaded()) {
      engine.setSpeedPercent(speed);
    }
  }, [speed, hasLoadedAudio]);

  // Mirror A/B loop bounds & toggle into Web Audio playback engine
  useEffect(() => {
    const engine = getStudioPlaybackEngine();
    if (hasLoadedAudio && engine.isLoaded()) {
      engine.setLoop({
        enabled: loopEnabled,
        startSeconds: loopStart,
        endSeconds: loopEnd,
      });
    }
  }, [loopEnabled, loopStart, loopEnd, hasLoadedAudio]);

  // Mirror explicit seeks into Web Audio playback engine
  useEffect(() => {
    if (seekNonce === lastSeekNonceRef.current) return;
    lastSeekNonceRef.current = seekNonce;
    const engine = getStudioPlaybackEngine();
    if (hasLoadedAudio && engine.isLoaded()) {
      engine.seek(useTransportStore.getState().currentTime);
    }
  }, [seekNonce, hasLoadedAudio]);

  // Mirror play/pause transitions into Web Audio playback engine
  useEffect(() => {
    const engine = getStudioPlaybackEngine();
    if (!hasLoadedAudio || !engine.isLoaded()) return;

    if (isPlaying) {
      const current = useTransportStore.getState().currentTime;
      void engine.play(current);
    } else {
      engine.pause();
    }
  }, [isPlaying, hasLoadedAudio]);

  // Drive UI playhead cursor from authoritative Web Audio clock (or monotonic fallback)
  useEffect(() => {
    if (!isPlaying) {
      lastTimestampRef.current = null;
      return;
    }

    let frameId = 0;

    const tick = (now: number) => {
      const engine = getStudioPlaybackEngine();
      if (hasLoadedAudio && engine.isLoaded()) {
        syncAudioTime(engine.getPlaybackTimeSeconds());
      } else if (lastTimestampRef.current !== null) {
        const deltaSeconds = Math.min(
          0.25,
          (now - lastTimestampRef.current) / 1000,
        );
        advanceTime(deltaSeconds);
      }
      lastTimestampRef.current = now;
      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(frameId);
      lastTimestampRef.current = null;
    };
  }, [isPlaying, hasLoadedAudio, advanceTime, syncAudioTime]);
}
