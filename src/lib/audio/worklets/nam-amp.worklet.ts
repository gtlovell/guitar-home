/**
 * Optional, lazy-loaded Neural Amp Modeler (NAM) AudioWorkletProcessor.
 *
 * Bundled via `scripts/build-worklets.mjs` into `public/worklets/nam-amp-processor.js`.
 * Never loaded unless the user explicitly enables the optional NAM Rig (zero overhead
 * when monitoring through a hardware amp/modeler).
 */

import {
  BUILTIN_NAM_PRESETS,
  NamAmpProcessor,
  type NamModelFile,
} from "../../../core/audio/nam-rig";

export const NAM_AMP_PROCESSOR_NAME = "guitar-home-nam-amp";

type NamWorkletMessage =
  | { type: "load-model"; model: NamModelFile }
  | { type: "set-bypass"; bypass: boolean }
  | {
      type: "set-params";
      inputGainDb?: number;
      bass?: number;
      mid?: number;
      treble?: number;
      outputGainDb?: number;
    }
  | { type: "reset" };

class GuitarHomeNamAmpProcessor extends AudioWorkletProcessor {
  private readonly amp: NamAmpProcessor;

  constructor(options?: AudioWorkletNodeOptions) {
    super();
    const opts = (options?.processorOptions ?? {}) as {
      model?: NamModelFile;
      bypass?: boolean;
      inputGainDb?: number;
      bass?: number;
      mid?: number;
      treble?: number;
      outputGainDb?: number;
    };

    this.amp = new NamAmpProcessor({
      sampleRate:
        typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48000,
      model: opts.model ?? BUILTIN_NAM_PRESETS[0]!.model,
      bypass: Boolean(opts.bypass),
      inputGainDb: opts.inputGainDb ?? 0,
      bass: opts.bass ?? 5,
      mid: opts.mid ?? 5,
      treble: opts.treble ?? 5,
      outputGainDb: opts.outputGainDb ?? 0,
    });

    this.port.onmessage = (event: MessageEvent<NamWorkletMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "load-model" && msg.model) {
        try {
          this.amp.loadModel(msg.model);
          this.port.postMessage({ type: "model-loaded", ok: true });
        } catch (err) {
          this.port.postMessage({
            type: "model-loaded",
            ok: false,
            error: err instanceof Error ? err.message : "Invalid NAM model",
          });
        }
      } else if (msg.type === "set-bypass") {
        this.amp.setBypass(Boolean(msg.bypass));
      } else if (msg.type === "set-params") {
        if (typeof msg.inputGainDb === "number") {
          this.amp.setInputGainDb(msg.inputGainDb);
        }
        if (
          typeof msg.bass === "number" ||
          typeof msg.mid === "number" ||
          typeof msg.treble === "number"
        ) {
          this.amp.setToneStack(
            msg.bass ?? 5,
            msg.mid ?? 5,
            msg.treble ?? 5,
          );
        }
        if (typeof msg.outputGainDb === "number") {
          this.amp.setOutputGainDb(msg.outputGainDb);
        }
      } else if (msg.type === "reset") {
        this.amp.reset();
      }
    };
  }

  public process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
  ): boolean {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || input.length === 0 || output.length === 0) {
      return true;
    }

    const inCh = input[0];
    const outCh0 = output[0];
    if (!inCh || !outCh0) return true;

    this.amp.processBlock(inCh, outCh0);

    // Mirror processed mono guitar signal to stereo right channel if present
    for (let ch = 1; ch < output.length; ch += 1) {
      const target = output[ch];
      if (target) {
        target.set(outCh0);
      }
    }
    return true;
  }
}

registerProcessor(NAM_AMP_PROCESSOR_NAME, GuitarHomeNamAmpProcessor);
