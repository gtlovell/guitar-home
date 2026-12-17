"use client";

import {
  DEFAULT_NAM_RIG_CONFIG,
  NamRigConfigSchema,
  generateCabinetIrSamples,
  parseCustomCabIrWav,
  parseNamModelJson,
  resolveNamModelFromConfig,
  synthesizeGuitarDiClip,
  type NamModelFile,
  type NamRigConfig,
} from "@/core";
import {
  ensureStudioAudioContextRunning,
  getStudioAudioContext,
} from "./audio-context";

const NAM_AMP_WORKLET_URL = "/worklets/nam-amp-processor.js";
const NAM_AMP_PROCESSOR_NAME = "guitar-home-nam-amp";

export interface NamRigRuntimeStatus {
  workletLoaded: boolean;
  convolverReady: boolean;
  isProcessing: boolean;
  activeCaptureName: string;
  activeCabName: string;
  sampleRate: number;
  lastError: string | null;
}

/**
 * Strictly optional, lazy-loaded Neural Amp Modeler (NAM) & Cabinet IR (`ConvolverNode`)
 * Web Audio signal chain.
 *
 * Zero AudioWorklet modules, zero ConvolverNode buffers, and zero audio-thread CPU are
 * allocated unless `config.enabled && !config.bypass` is explicitly turned on.
 *
 * Topology:
 *   - Dry-DI monitor branch:   inputNode (tapped AFTER dry detection split) -> namWorklet -> cabConvolver -> outputGain -> monitorSink
 *   - alphaTab preview branch: tabSynthNode -> tabBus -> (same NAM + Cab chain) -> ctx.destination
 */
export class NamRigAudioEngine {
  private config: NamRigConfig = { ...DEFAULT_NAM_RIG_CONFIG };
  private customCabIrSamples: Float32Array | null = null;
  private customCabIrSampleRate = 48000;

  // Lazy Web Audio graph nodes (null until explicitly enabled & un-bypassed)
  private registeredContexts = new WeakSet<AudioContext>();
  private inputBus: GainNode | null = null;
  private namWorkletNode: AudioWorkletNode | null = null;
  private cabConvolverNode: ConvolverNode | null = null;
  private cabDryBypassGain: GainNode | null = null;
  private cabWetGain: GainNode | null = null;
  private rigOutGain: GainNode | null = null;
  private tabSynthMonitorGain: GainNode | null = null;

  private workletLoaded = false;
  private lastError: string | null = null;
  private listeners = new Set<(config: NamRigConfig, status: NamRigRuntimeStatus) => void>();

  public getConfig(): NamRigConfig {
    return this.config;
  }

  public isActiveForMonitoring(): boolean {
    return this.config.enabled && !this.config.bypass;
  }

  public isActiveForTabSynth(): boolean {
    return this.config.enabled && !this.config.bypass && this.config.routeTabSynth;
  }

  public getStatus(): NamRigRuntimeStatus {
    const model = resolveNamModelFromConfig(this.config);
    const ctx = getStudioAudioContext();
    return {
      workletLoaded: this.workletLoaded,
      convolverReady: Boolean(this.cabConvolverNode?.buffer),
      isProcessing: this.isActiveForMonitoring() && this.workletLoaded,
      activeCaptureName:
        this.config.captureId === "custom"
          ? this.config.customCaptureName || model.metadata?.name || "Custom .nam"
          : model.metadata?.name || this.config.captureId,
      activeCabName:
        this.config.cabIrId === "custom"
          ? this.config.customCabName || "Custom Cab IR"
          : this.config.cabIrId,
      sampleRate: ctx?.sampleRate ?? 48000,
      lastError: this.lastError,
    };
  }

  public subscribe(
    listener: (config: NamRigConfig, status: NamRigRuntimeStatus) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const status = this.getStatus();
    for (const listener of this.listeners) {
      listener(this.config, status);
    }
  }

  /**
   * Apply updated rig configuration. Only lazy-loads the AudioWorklet and ConvolverNode
   * when `enabled === true && bypass === false`. Tears down nodes when disabled so
   * hardware-amp users incur zero CPU or memory overhead.
   */
  public async applyConfig(partial: Partial<NamRigConfig>): Promise<NamRigConfig> {
    const merged = NamRigConfigSchema.parse({
      ...this.config,
      ...partial,
    });
    const prevCaptureKey = `${this.config.captureId}:${this.config.customCaptureName ?? ""}`;
    const prevCabKey = `${this.config.cabIrId}:${this.config.customCabName ?? ""}`;
    this.config = merged;
    this.lastError = null;

    if (!merged.enabled) {
      this.teardownGraph();
      this.emit();
      return this.config;
    }

    if (merged.bypass) {
      if (this.namWorkletNode) {
        this.namWorkletNode.port.postMessage({ type: "set-bypass", bypass: true });
      }
      this.updateTabSynthOutputGain();
      this.emit();
      return this.config;
    }

    // Rig is enabled and active: lazily initialize AudioWorklet + ConvolverNode
    await this.ensureGraphReady();

    if (this.namWorkletNode) {
      const nextCaptureKey = `${merged.captureId}:${merged.customCaptureName ?? ""}`;
      if (nextCaptureKey !== prevCaptureKey) {
        this.namWorkletNode.port.postMessage({
          type: "load-model",
          model: resolveNamModelFromConfig(merged),
        });
      }
      this.namWorkletNode.port.postMessage({ type: "set-bypass", bypass: false });
      this.namWorkletNode.port.postMessage({
        type: "set-params",
        inputGainDb: merged.inputGainDb,
        bass: merged.bass,
        mid: merged.mid,
        treble: merged.treble,
        outputGainDb: merged.outputGainDb,
      });
    }

    const nextCabKey = `${merged.cabIrId}:${merged.customCabName ?? ""}`;
    if (nextCabKey !== prevCabKey || !this.cabConvolverNode?.buffer) {
      this.loadCabinetImpulseIntoConvolver();
    }
    this.updateCabRouting();
    this.updateTabSynthOutputGain();
    this.emit();
    return this.config;
  }

  /**
   * Parses and loads a user-selected `.nam` JSON file into the rig config.
   */
  public async loadCustomNamFile(
    fileName: string,
    rawJsonText: string,
  ): Promise<NamModelFile> {
    const parsed = parseNamModelJson(rawJsonText);
    const displayName =
      parsed.metadata?.name?.trim() || fileName.replace(/\.nam$/i, "");
    await this.applyConfig({
      enabled: true,
      bypass: false,
      captureId: "custom",
      customCaptureName: displayName,
      customCaptureJson: parsed,
    });
    return parsed;
  }

  /**
   * Parses and loads a custom `.wav` Cabinet Impulse Response into the `ConvolverNode`.
   */
  public async loadCustomCabIrFile(
    fileName: string,
    wavBytes: Uint8Array,
  ): Promise<{ sampleRate: number; durationMs: number }> {
    const parsed = parseCustomCabIrWav(wavBytes);
    this.customCabIrSamples = parsed.samples;
    this.customCabIrSampleRate = parsed.sampleRate;
    await this.applyConfig({
      enabled: true,
      bypass: false,
      cabIrId: "custom",
      customCabName: fileName.replace(/\.wav$/i, ""),
    });
    this.loadCabinetImpulseIntoConvolver();
    this.emit();
    return { sampleRate: parsed.sampleRate, durationMs: parsed.durationMs };
  }

  /**
   * Lazily ensures the AudioWorklet & ConvolverNode graph is instantiated on the shared AudioContext.
   */
  public async ensureGraphReady(): Promise<boolean> {
    if (!this.isActiveForMonitoring()) return false;
    if (this.inputBus && this.namWorkletNode && this.rigOutGain) {
      return true;
    }

    const ctx = await ensureStudioAudioContextRunning();
    if (!ctx) return false;

    try {
      const inputBus = ctx.createGain();
      inputBus.gain.value = 1;

      const rigOutGain = ctx.createGain();
      rigOutGain.gain.value = 1;

      const cabConvolver = ctx.createConvolver();
      cabConvolver.normalize = true;

      const cabWetGain = ctx.createGain();
      const cabDryBypassGain = ctx.createGain();

      let ampOutputNode: AudioNode = inputBus;

      if (typeof AudioWorkletNode !== "undefined" && ctx.audioWorklet) {
        if (!this.registeredContexts.has(ctx)) {
          await ctx.audioWorklet.addModule(NAM_AMP_WORKLET_URL);
          this.registeredContexts.add(ctx);
        }
        const namNode = new AudioWorkletNode(ctx, NAM_AMP_PROCESSOR_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          processorOptions: {
            model: resolveNamModelFromConfig(this.config),
            bypass: this.config.bypass,
            inputGainDb: this.config.inputGainDb,
            bass: this.config.bass,
            mid: this.config.mid,
            treble: this.config.treble,
            outputGainDb: this.config.outputGainDb,
          },
        });
        inputBus.connect(namNode);
        this.namWorkletNode = namNode;
        this.workletLoaded = true;
        ampOutputNode = namNode;
      }

      // Parallel Cab IR ConvolverNode vs Cab Bypass path
      ampOutputNode.connect(cabConvolver);
      cabConvolver.connect(cabWetGain);
      cabWetGain.connect(rigOutGain);

      ampOutputNode.connect(cabDryBypassGain);
      cabDryBypassGain.connect(rigOutGain);

      // Optional Tab Synth destination branch (only enabled when routeTabSynth is true)
      const tabSynthMonitorGain = ctx.createGain();
      tabSynthMonitorGain.gain.value = this.config.routeTabSynth ? 1 : 0;
      rigOutGain.connect(tabSynthMonitorGain);
      tabSynthMonitorGain.connect(ctx.destination);

      this.inputBus = inputBus;
      this.cabConvolverNode = cabConvolver;
      this.cabWetGain = cabWetGain;
      this.cabDryBypassGain = cabDryBypassGain;
      this.rigOutGain = rigOutGain;
      this.tabSynthMonitorGain = tabSynthMonitorGain;

      this.loadCabinetImpulseIntoConvolver();
      this.updateCabRouting();
      this.updateTabSynthOutputGain();
      return true;
    } catch (err) {
      this.lastError =
        err instanceof Error ? err.message : "Failed to initialize NAM AudioWorklet";
      this.emit();
      return false;
    }
  }

  private loadCabinetImpulseIntoConvolver(): void {
    const ctx = getStudioAudioContext();
    if (!ctx || !this.cabConvolverNode) return;
    if (this.config.cabIrId === "cab-bypass") return;

    const samples =
      this.config.cabIrId === "custom" && this.customCabIrSamples
        ? this.customCabIrSamples
        : generateCabinetIrSamples(this.config.cabIrId, ctx.sampleRate);
    const rate =
      this.config.cabIrId === "custom" && this.customCabIrSamples
        ? this.customCabIrSampleRate
        : ctx.sampleRate;

    const buffer = ctx.createBuffer(1, Math.max(1, samples.length), rate);
    buffer.copyToChannel(new Float32Array(samples), 0);
    this.cabConvolverNode.buffer = buffer;
  }

  private updateCabRouting(): void {
    if (!this.cabWetGain || !this.cabDryBypassGain) return;
    const bypassCab = this.config.cabIrId === "cab-bypass";
    this.cabWetGain.gain.value = bypassCab ? 0 : 1;
    this.cabDryBypassGain.gain.value = bypassCab ? 1 : 0;
  }

  private updateTabSynthOutputGain(): void {
    if (!this.tabSynthMonitorGain) return;
    this.tabSynthMonitorGain.gain.value = this.isActiveForTabSynth() ? 0.85 : 0;
  }

  /**
   * Returns the NAM + Cab IR input/output Web Audio nodes for wiring into `DryDiInputManager`'s
   * monitor branch (strictly downstream of the pre-amp dry DI detection tap).
   */
  public getDiMonitorNodes(): {
    inputNode: AudioNode;
    outputNode: AudioNode;
  } | null {
    if (!this.isActiveForMonitoring() || !this.inputBus || !this.rigOutGain) {
      return null;
    }
    return {
      inputNode: this.inputBus,
      outputNode: this.rigOutGain,
    };
  }

  /**
   * Returns the destination AudioNode for `alphaTab` preview playback.
   * When NAM rig + `routeTabSynth` are active, routes preview notes through the NAM Worklet + Cab IR;
   * otherwise returns `ctx.destination` directly with zero overhead.
   */
  public getTabSynthDestination(ctx: AudioContext): AudioNode {
    if (this.isActiveForTabSynth() && this.inputBus) {
      return this.inputBus;
    }
    return ctx.destination;
  }

  /**
   * Auditions a short synthesized dry-DI fusion riff through the active NAM + Cab IR rig
   * (or dry if bypassed) so guitarists can verify amp/cab tone in-browser without hardware.
   */
  public async auditionTestRiff(): Promise<{ routedThroughNam: boolean }> {
    const ctx = await ensureStudioAudioContextRunning();
    if (!ctx) {
      throw new Error("Web Audio API is unavailable");
    }

    const useNam = this.isActiveForMonitoring();
    if (useNam) {
      await this.ensureGraphReady();
    }

    const sampleRate = ctx.sampleRate;
    const samples = synthesizeGuitarDiClip(
      { sampleRate, durationSec: 1.25, noiseFloorAmplitude: 0.0002, seed: 42 },
      [
        { startSec: 0.04, durationSec: 0.24, midi: 62, gain: 0.55, picked: true },
        { startSec: 0.28, durationSec: 0.24, midi: 65, gain: 0.55, picked: true },
        { startSec: 0.52, durationSec: 0.24, midi: 67, gain: 0.55, picked: true },
        {
          startSec: 0.76,
          durationSec: 0.45,
          midi: 69,
          gain: 0.6,
          picked: true,
          bend: {
            semitones: 2,
            riseStartOffsetSec: 0.06,
            riseDurationSec: 0.14,
            holdDurationSec: 0.22,
          },
        },
      ],
    );

    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(new Float32Array(samples), 0);

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    if (useNam && this.inputBus && this.rigOutGain) {
      // Ensure audible audition output even if routeTabSynth is false
      const auditionGain = ctx.createGain();
      auditionGain.gain.value = this.config.routeTabSynth ? 0.001 : 0.8;
      this.rigOutGain.connect(auditionGain);
      auditionGain.connect(ctx.destination);
      src.connect(this.inputBus);
      src.onended = () => {
        try {
          this.rigOutGain?.disconnect(auditionGain);
          auditionGain.disconnect();
        } catch {
          // Ignore cleanup errors
        }
      };
    } else {
      const dryGain = ctx.createGain();
      dryGain.gain.value = 0.55;
      src.connect(dryGain);
      dryGain.connect(ctx.destination);
    }

    src.start();
    return { routedThroughNam: Boolean(useNam && this.inputBus) };
  }

  public teardownGraph(): void {
    const nodes: Array<AudioNode | null> = [
      this.inputBus,
      this.namWorkletNode,
      this.cabConvolverNode,
      this.cabWetGain,
      this.cabDryBypassGain,
      this.rigOutGain,
      this.tabSynthMonitorGain,
    ];
    for (const node of nodes) {
      if (node) {
        try {
          node.disconnect();
        } catch {
          // Ignore already disconnected
        }
      }
    }
    this.inputBus = null;
    this.namWorkletNode = null;
    this.cabConvolverNode = null;
    this.cabWetGain = null;
    this.cabDryBypassGain = null;
    this.rigOutGain = null;
    this.tabSynthMonitorGain = null;
    this.workletLoaded = false;
  }
}

let namRigSingleton: NamRigAudioEngine | null = null;

export function getNamRigAudioEngine(): NamRigAudioEngine {
  if (!namRigSingleton) {
    namRigSingleton = new NamRigAudioEngine();
  }
  return namRigSingleton;
}
