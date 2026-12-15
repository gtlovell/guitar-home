import { beforeEach, describe, expect, it } from "vitest";
import {
  formatTimecode,
  useTransportStore,
} from "@/lib/transport/transport-store";

beforeEach(() => {
  useTransportStore.getState().resetTransport();
});

describe("Studio transport store", () => {
  it("clamps playback speed strictly to 25%-100%", () => {
    const store = useTransportStore.getState();
    store.setSpeed(10);
    expect(useTransportStore.getState().speed).toBe(25);

    store.setSpeed(140);
    expect(useTransportStore.getState().speed).toBe(100);

    store.setSpeed(72.6);
    expect(useTransportStore.getState().speed).toBe(73);
  });

  it("scrubs and sets A/B loop bounds cleanly", () => {
    const store = useTransportStore.getState();
    store.scrubBy(15);
    expect(useTransportStore.getState().currentTime).toBe(15);
    store.setLoopStartAtPlayhead();

    store.scrubBy(12);
    expect(useTransportStore.getState().currentTime).toBe(27);
    store.setLoopEndAtPlayhead();

    const state = useTransportStore.getState();
    expect(state.loopStart).toBe(15);
    expect(state.loopEnd).toBe(27);
  });

  it("wraps playhead cleanly inside loop bounds at scaled speed", () => {
    const store = useTransportStore.getState();
    store.setLoopBounds(10, 14);
    store.seek(13.5);
    store.setSpeed(50);
    store.toggleLoop();
    store.togglePlay();

    // 2 real seconds at 50% speed = 1.0 track seconds -> 13.5 + 1.0 = 14.5 -> wraps to 10.5
    store.advanceTime(2.0);
    expect(useTransportStore.getState().currentTime).toBeCloseTo(10.5, 4);
  });

  it("formats timecodes accurately", () => {
    expect(formatTimecode(0)).toBe("0:00");
    expect(formatTimecode(65)).toBe("1:05");
    expect(formatTimecode(184.9)).toBe("3:04");
  });
});
