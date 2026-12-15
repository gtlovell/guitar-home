"use client";

import { useEffect, useRef } from "react";
import { useTransportStore } from "./transport-store";

/**
 * Synchronizes the global transport store with a high-resolution monotonic clock.
 * In M1+, an AudioContext clock source plugs directly into this driver so
 * playback, stems, metronome, and notation share one continuous clock across routes.
 */
export function useTransportClock(): void {
  const isPlaying = useTransportStore((s) => s.isPlaying);
  const advanceTime = useTransportStore((s) => s.advanceTime);
  const lastTimestampRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isPlaying) {
      lastTimestampRef.current = null;
      return;
    }

    let frameId = 0;

    const tick = (now: number) => {
      if (lastTimestampRef.current !== null) {
        const deltaSeconds = Math.min(0.25, (now - lastTimestampRef.current) / 1000);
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
  }, [isPlaying, advanceTime]);
}
