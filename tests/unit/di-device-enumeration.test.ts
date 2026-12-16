import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DryDiInputManager,
  choosePreferredAudioInputDevice,
  isExternalAudioInterfaceLabel,
  type AudioInputDeviceOption,
} from "@/lib/audio/di-input";

describe("Dry DI USB Audio Interface Detection (Focusrite Scarlett Solo & hot-plug)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("identifies external USB audio interfaces like Focusrite Scarlett Solo vs built-in microphones", () => {
    expect(isExternalAudioInterfaceLabel("Scarlett Solo USB")).toBe(true);
    expect(isExternalAudioInterfaceLabel("Focusrite Scarlett Solo (4th Gen)")).toBe(true);
    expect(isExternalAudioInterfaceLabel("Focusrite Scarlett 2i2 USB (1235:8210)")).toBe(true);
    expect(isExternalAudioInterfaceLabel("Universal Audio Volt 2")).toBe(true);
    expect(isExternalAudioInterfaceLabel("MacBook Pro Microphone (Built-in)")).toBe(false);
    expect(isExternalAudioInterfaceLabel("Continuity Camera Microphone")).toBe(false);
    expect(isExternalAudioInterfaceLabel("")).toBe(false);
  });

  it("prefers dedicated external USB interface over built-in or default alias on scan", () => {
    const devices: AudioInputDeviceOption[] = [
      {
        deviceId: "default",
        label: "Default - MacBook Pro Microphone (Built-in)",
        groupId: "g-builtin",
        hasLabel: true,
        isExternalInterface: false,
      },
      {
        deviceId: "builtin-1",
        label: "MacBook Pro Microphone (Built-in)",
        groupId: "g-builtin",
        hasLabel: true,
        isExternalInterface: false,
      },
      {
        deviceId: "scarlett-usb-id",
        label: "Scarlett Solo USB",
        groupId: "g-focusrite",
        hasLabel: true,
        isExternalInterface: true,
      },
    ];

    const preferred = choosePreferredAudioInputDevice(devices, {
      currentDeviceId: "default",
      savedProfileName: "USB Audio Interface (Dry DI)",
      preferExternalOnFreshScan: true,
    });
    expect(preferred?.deviceId).toBe("scarlett-usb-id");
    expect(preferred?.label).toBe("Scarlett Solo USB");

    // Keeps user's explicit non-default hardware selection if still connected
    const kept = choosePreferredAudioInputDevice(devices, {
      currentDeviceId: "builtin-1",
      savedProfileName: "Scarlett Solo USB",
      preferExternalOnFreshScan: false,
    });
    expect(kept?.deviceId).toBe("builtin-1");
  });

  it("enumerates devices while probe MediaStream is active before stopping tracks so Scarlett Solo is exposed", async () => {
    let streamActive = false;
    let streamWasActiveDuringEnumerate = false;
    let trackStopped = false;

    const fakeTrack = {
      stop: () => {
        trackStopped = true;
        streamActive = false;
      },
    };

    const getUserMedia = vi.fn(async () => {
      streamActive = true;
      return {
        getTracks: () => [fakeTrack],
      };
    });

    const enumerateDevices = vi.fn(async () => {
      if (streamActive) {
        streamWasActiveDuringEnumerate = true;
        return [
          {
            kind: "audioinput",
            deviceId: "default",
            label: "Default - MacBook Pro Microphone",
            groupId: "g1",
          },
          {
            kind: "audioinput",
            deviceId: "focusrite-solo-hw",
            label: "Scarlett Solo USB",
            groupId: "g2",
          },
          {
            kind: "audiooutput",
            deviceId: "out-1",
            label: "Scarlett Solo USB",
            groupId: "g2",
          },
        ];
      }
      // Pre-permission redacted placeholder
      return [
        {
          kind: "audioinput",
          deviceId: "",
          label: "",
          groupId: "",
        },
      ];
    });

    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia,
        enumerateDevices,
      },
    });

    const manager = new DryDiInputManager();

    // Before permission grant: labels are hidden
    const preScan = await manager.scanInputDevices(false);
    expect(preScan.labelsHidden).toBe(true);
    expect(preScan.error).toBeNull();

    // Explicit permission scan: opens minimal { audio: true }, enumerates while live, then stops track
    const postScan = await manager.scanInputDevices(true);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
    expect(streamWasActiveDuringEnumerate).toBe(true);
    expect(trackStopped).toBe(true);
    expect(postScan.labelsHidden).toBe(false);
    expect(postScan.error).toBeNull();
    expect(postScan.devices.map((d) => d.label)).toEqual([
      "Default - MacBook Pro Microphone",
      "Scarlett Solo USB",
    ]);
    expect(postScan.devices[1]?.isExternalInterface).toBe(true);
  });

  it("surfaces actionable permission guidance when microphone access is denied", async () => {
    const deniedErr = new DOMException("Permission denied", "NotAllowedError");
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          throw deniedErr;
        }),
        enumerateDevices: vi.fn(async () => [
          { kind: "audioinput", deviceId: "", label: "", groupId: "" },
        ]),
      },
    });

    const manager = new DryDiInputManager();
    const result = await manager.scanInputDevices(true);
    expect(result.permissionState).toBe("denied");
    expect(result.labelsHidden).toBe(true);
    expect(result.error).toContain("Microphone access was denied");
  });
});
