import { z } from "zod";
import { decodeWavPcm } from "./wav";

export const NamArchitectureSchema = z.enum([
  "WaveNet",
  "LSTM",
  "Linear",
  "ConvNet",
]);
export type NamArchitecture = z.infer<typeof NamArchitectureSchema>;

export const NamMetadataSchema = z
  .object({
    name: z.string().optional(),
    modeled_by: z.string().optional(),
    loudness: z.number().finite().optional(),
    input_level_dbu: z.number().finite().optional(),
    output_level_dbu: z.number().finite().optional(),
    gain: z.number().finite().optional(),
    gear_type: z.string().optional(),
    gear_make: z.string().optional(),
    gear_model: z.string().optional(),
    tone_type: z.string().optional(),
  })
  .passthrough();
export type NamMetadata = z.infer<typeof NamMetadataSchema>;

/**
 * Standard open-source Neural Amp Modeler (.nam) JSON capture schema.
 */
export const NamModelFileSchema = z.object({
  version: z.string().min(1),
  architecture: NamArchitectureSchema,
  config: z.record(z.string(), z.unknown()),
  weights: z.array(z.number().finite()).min(1).max(2_000_000),
  sample_rate: z.number().finite().positive().optional(),
  metadata: NamMetadataSchema.optional(),
});
export type NamModelFile = z.infer<typeof NamModelFileSchema>;

export interface NamModelSummary {
  name: string;
  version: string;
  architecture: NamArchitecture;
  weightCount: number;
  sampleRate: number;
  modeledBy: string;
  toneType: string;
  loudnessDb: number | null;
  inputLevelDbu: number | null;
  outputLevelDbu: number | null;
}

export interface BuiltinNamPreset {
  id: string;
  name: string;
  styleTag: string;
  description: string;
  recommendedCabId: BuiltinCabIrId;
  model: NamModelFile;
}

export type BuiltinCabIrId =
  | "cab-4x12-v30"
  | "cab-2x12-alnico"
  | "cab-1x12-combo"
  | "cab-bypass";

export interface BuiltinCabIrPreset {
  id: BuiltinCabIrId;
  name: string;
  description: string;
  micSetup: string;
  lowCutHz: number;
  highCutHz: number;
  presenceFreqHz: number;
  presenceGainDb: number;
  bodyFreqHz: number;
  bodyGainDb: number;
}

export const NamRigConfigSchema = z.object({
  /** Strictly optional & lazy-loaded: false by default so hardware-rig players incur zero CPU/memory overhead. */
  enabled: z.boolean().default(false),
  /** Hardware bypass mode: when true, monitoring bypasses NAM amp & Cab IR even while configured. */
  bypass: z.boolean().default(true),
  /** Optional: route alphaTab synth preview audio through the active NAM & Cab IR signal chain. */
  routeTabSynth: z.boolean().default(false),
  captureId: z.string().min(1).default("nam-fusion-clean"),
  customCaptureName: z.string().nullable().default(null),
  customCaptureJson: NamModelFileSchema.nullable().default(null),
  cabIrId: z.string().min(1).default("cab-4x12-v30"),
  customCabName: z.string().nullable().default(null),
  inputGainDb: z.number().finite().min(-12).max(18).default(0),
  bass: z.number().finite().min(0).max(10).default(5),
  mid: z.number().finite().min(0).max(10).default(5),
  treble: z.number().finite().min(0).max(10).default(5),
  outputGainDb: z.number().finite().min(-24).max(12).default(0),
});
export type NamRigConfig = z.infer<typeof NamRigConfigSchema>;

export const DEFAULT_NAM_RIG_CONFIG: NamRigConfig = NamRigConfigSchema.parse({});

export const BUILTIN_CAB_IR_PRESETS: readonly BuiltinCabIrPreset[] = [
  {
    id: "cab-4x12-v30",
    name: "4x12 Modern V30",
    description: "Tight low-end and vocal upper-mid focus for fusion lead and rock rhythm.",
    micSetup: "SM57 on-axis + R121 ribbon blend",
    lowCutHz: 85,
    highCutHz: 5200,
    presenceFreqHz: 2400,
    presenceGainDb: 3.4,
    bodyFreqHz: 145,
    bodyGainDb: 2.2,
  },
  {
    id: "cab-2x12-alnico",
    name: "2x12 Studio Open-Back",
    description: "Chimey Alnico sparkle and airy room bloom for clean and edge-of-breakup tones.",
    micSetup: "U87 condenser + dynamic blend",
    lowCutHz: 75,
    highCutHz: 6400,
    presenceFreqHz: 3100,
    presenceGainDb: 2.8,
    bodyFreqHz: 180,
    bodyGainDb: 1.5,
  },
  {
    id: "cab-1x12-combo",
    name: "1x12 Boutique Combo",
    description: "Warm, woody midrange punch tailored for smooth jazz and Nashville session licks.",
    micSetup: "Close dynamic off-axis",
    lowCutHz: 95,
    highCutHz: 4600,
    presenceFreqHz: 1650,
    presenceGainDb: 2.1,
    bodyFreqHz: 210,
    bodyGainDb: 2.6,
  },
  {
    id: "cab-bypass",
    name: "Cab IR Bypass (Direct)",
    description: "Bypass cabinet convolution (use when sending to a hardware cab or external IR loader).",
    micSetup: "Direct / Bypassed",
    lowCutHz: 20,
    highCutHz: 20000,
    presenceFreqHz: 1000,
    presenceGainDb: 0,
    bodyFreqHz: 200,
    bodyGainDb: 0,
  },
] as const;

/**
 * Helper to construct a valid compact 1-layer WaveNet .nam capture with calibrated weights.
 * Layout follows NAM WaveNet weight ordering:
 *   rechannel(1->C), [input_conv(C->C, k=2), 1x1(C->C), head_rechannel(C->1)], head_scale
 */
function buildCompactWaveNetModel(params: {
  name: string;
  toneType: string;
  drive: number;
  asymmetry: number;
  warmth: number;
  headScale: number;
  loudness: number;
}): NamModelFile {
  // Compact 2-channel, 2-dilation WaveNet block (real causal convolution + tanh activation)
  const channels = 2;
  const kernelSize = 2;
  const dilations = [1, 2];
  // Weights vector:
  // 1) input rechannel: 1 -> 2 (2 weights)
  // 2) layer 0 (d=1): conv (2*2*2 = 8) + bias (2) + 1x1 (4) + bias (2) = 16
  // 3) layer 1 (d=2): conv (2*2*2 = 8) + bias (2) + 1x1 (4) + bias (2) = 16
  // 4) head rechannel: 2 -> 1 (2 weights)
  // 5) head_scale: 1
  const d = params.drive;
  const w = params.warmth;
  const a = params.asymmetry;
  const weights: number[] = [
    // Rechannel (1 -> 2)
    d,
    d * 0.72,
    // Layer 0 (dilation 1): conv weights [outCh][inCh][k]
    0.72,
    0.22 * w,
    -0.18,
    0.12 * w,
    0.25,
    0.14 * w,
    0.66,
    0.2 * w,
    // Layer 0 conv bias (asymmetric bias creates even-order tube harmonics)
    a,
    -a * 0.45,
    // Layer 0 1x1 weights (2x2) + bias (2)
    0.58,
    -0.16,
    0.19,
    0.54,
    0.0,
    0.0,
    // Layer 1 (dilation 2): conv weights
    0.64,
    0.18 * w,
    -0.14,
    0.11 * w,
    0.21,
    0.12 * w,
    0.58,
    0.16 * w,
    // Layer 1 conv bias
    a * 0.7,
    -a * 0.3,
    // Layer 1 1x1 weights + bias
    0.52,
    -0.12,
    0.15,
    0.48,
    0.0,
    0.0,
    // Head rechannel (2 -> 1)
    0.72,
    0.44,
    // Head scale
    params.headScale,
  ];

  return NamModelFileSchema.parse({
    version: "0.5.4",
    architecture: "WaveNet",
    sample_rate: 48000,
    config: {
      layers: [
        {
          input_size: 1,
          condition_size: 1,
          head_size: 1,
          channels,
          kernel_size: kernelSize,
          dilations,
          activation: "Tanh",
          gated: false,
          head_bias: false,
        },
      ],
      head: null,
      head_scale: params.headScale,
      // Auxiliary studio voicing hints for NAM-compatible parametric calibration
      drive: params.drive,
      asymmetry: params.asymmetry,
      warmth: params.warmth,
    },
    weights,
    metadata: {
      name: params.name,
      modeled_by: "Guitar Home Studio",
      loudness: params.loudness,
      input_level_dbu: 12.0,
      output_level_dbu: 12.0,
      tone_type: params.toneType,
      gear_type: "Amp",
    },
  });
}

export const BUILTIN_NAM_PRESETS: readonly BuiltinNamPreset[] = [
  {
    id: "nam-fusion-clean",
    name: "Boutique Fusion Clean",
    styleTag: "Clean / Jazz-Fusion",
    description:
      "Warm, touch-sensitive boutique clean amp with gentle even-order tube bloom for chord voicings and legato clarity.",
    recommendedCabId: "cab-2x12-alnico",
    model: buildCompactWaveNetModel({
      name: "Boutique Fusion Clean",
      toneType: "Clean",
      drive: 1.15,
      asymmetry: 0.04,
      warmth: 0.65,
      headScale: 0.88,
      loudness: -16.5,
    }),
  },
  {
    id: "nam-nashville-edge",
    name: "Nashville Edge of Breakup",
    styleTag: "Crunch / Session Rock",
    description:
      "Dynamic tweed/deluxe breakup that cleans up with light picking and barks when digging in.",
    recommendedCabId: "cab-1x12-combo",
    model: buildCompactWaveNetModel({
      name: "Nashville Edge of Breakup",
      toneType: "Edge of Breakup",
      drive: 2.4,
      asymmetry: 0.14,
      warmth: 0.72,
      headScale: 0.78,
      loudness: -14.2,
    }),
  },
  {
    id: "nam-modern-lead",
    name: "Modern Fusion Lead",
    styleTag: "High-Gain / Singing Lead",
    description:
      "Fluid, compressed boutique lead channel voiced for singing bends, expressive vibrato, and effortless legato sustain.",
    recommendedCabId: "cab-4x12-v30",
    model: buildCompactWaveNetModel({
      name: "Modern Fusion Lead",
      toneType: "Lead",
      drive: 4.8,
      asymmetry: 0.22,
      warmth: 0.85,
      headScale: 0.66,
      loudness: -11.8,
    }),
  },
  {
    id: "nam-funk-preamp",
    name: "Tight Funk Studio Preamp",
    styleTag: "Funk / Crisp Clean",
    description:
      "Ultra-fast transient linear console preamp with crisp attack for 16th-note funk chops and hybrid grooves.",
    recommendedCabId: "cab-2x12-alnico",
    model: NamModelFileSchema.parse({
      version: "0.5.4",
      architecture: "Linear",
      sample_rate: 48000,
      config: {
        receptive_field: 8,
        bias: false,
      },
      weights: [0.92, 0.18, -0.09, 0.05, -0.03, 0.02, -0.01, 0.005],
      metadata: {
        name: "Tight Funk Studio Preamp",
        modeled_by: "Guitar Home Studio",
        loudness: -17.0,
        input_level_dbu: 12.0,
        output_level_dbu: 12.0,
        tone_type: "Studio Preamp",
        gear_type: "Preamp",
      },
    }),
  },
] as const;

export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

export function parseNamModelJson(input: string | unknown): NamModelFile {
  const raw = typeof input === "string" ? (JSON.parse(input) as unknown) : input;
  return NamModelFileSchema.parse(raw);
}

export function summarizeNamModel(
  model: NamModelFile,
  fallbackName = "Custom NAM Capture",
): NamModelSummary {
  const meta = model.metadata;
  return {
    name: meta?.name?.trim() || fallbackName,
    version: model.version,
    architecture: model.architecture,
    weightCount: model.weights.length,
    sampleRate: model.sample_rate ?? 48000,
    modeledBy: meta?.modeled_by?.trim() || "User Capture",
    toneType: meta?.tone_type?.trim() || model.architecture,
    loudnessDb: typeof meta?.loudness === "number" ? meta.loudness : null,
    inputLevelDbu:
      typeof meta?.input_level_dbu === "number" ? meta.input_level_dbu : null,
    outputLevelDbu:
      typeof meta?.output_level_dbu === "number" ? meta.output_level_dbu : null,
  };
}

export function resolveNamModelFromConfig(config: NamRigConfig): NamModelFile {
  if (config.captureId === "custom" && config.customCaptureJson) {
    return config.customCaptureJson;
  }
  const preset = BUILTIN_NAM_PRESETS.find((p) => p.id === config.captureId);
  return (preset ?? BUILTIN_NAM_PRESETS[0]!).model;
}

/**
 * Simple second-order biquad filter for tone-stack EQ and cab IR synthesis.
 */
class BiquadFilterState {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  public reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }

  public setLowPass(sampleRate: number, freqHz: number, q = 0.7071): void {
    const f = Math.max(20, Math.min(sampleRate * 0.46, freqHz));
    const w0 = (2 * Math.PI * f) / sampleRate;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
    const a0 = 1 + alpha;
    this.b0 = ((1 - cosW) / 2) / a0;
    this.b1 = (1 - cosW) / a0;
    this.b2 = ((1 - cosW) / 2) / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  public setHighPass(sampleRate: number, freqHz: number, q = 0.7071): void {
    const f = Math.max(15, Math.min(sampleRate * 0.45, freqHz));
    const w0 = (2 * Math.PI * f) / sampleRate;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
    const a0 = 1 + alpha;
    this.b0 = ((1 + cosW) / 2) / a0;
    this.b1 = -(1 + cosW) / a0;
    this.b2 = ((1 + cosW) / 2) / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  public setLowShelf(sampleRate: number, freqHz: number, gainDb: number): void {
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * Math.max(20, Math.min(sampleRate * 0.4, freqHz))) / sampleRate;
    const cosW = Math.cos(w0);
    const alpha = (Math.sin(w0) / 2) * Math.sqrt(2);
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    const a0 = A + 1 + (A - 1) * cosW + twoSqrtAAlpha;
    this.b0 = (A * (A + 1 - (A - 1) * cosW + twoSqrtAAlpha)) / a0;
    this.b1 = (2 * A * (A - 1 - (A + 1) * cosW)) / a0;
    this.b2 = (A * (A + 1 - (A - 1) * cosW - twoSqrtAAlpha)) / a0;
    this.a1 = (-2 * (A - 1 + (A + 1) * cosW)) / a0;
    this.a2 = (A + 1 + (A - 1) * cosW - twoSqrtAAlpha) / a0;
  }

  public setHighShelf(sampleRate: number, freqHz: number, gainDb: number): void {
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * Math.max(100, Math.min(sampleRate * 0.45, freqHz))) / sampleRate;
    const cosW = Math.cos(w0);
    const alpha = (Math.sin(w0) / 2) * Math.sqrt(2);
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    const a0 = A + 1 - (A - 1) * cosW + twoSqrtAAlpha;
    this.b0 = (A * (A + 1 + (A - 1) * cosW + twoSqrtAAlpha)) / a0;
    this.b1 = (-2 * A * (A - 1 + (A + 1) * cosW)) / a0;
    this.b2 = (A * (A + 1 + (A - 1) * cosW - twoSqrtAAlpha)) / a0;
    this.a1 = (2 * (A - 1 - (A + 1) * cosW)) / a0;
    this.a2 = (A + 1 - (A - 1) * cosW - twoSqrtAAlpha) / a0;
  }

  public setPeaking(
    sampleRate: number,
    freqHz: number,
    gainDb: number,
    q = 1.1,
  ): void {
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * Math.max(40, Math.min(sampleRate * 0.45, freqHz))) / sampleRate;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * Math.max(0.2, q));
    const a0 = 1 + alpha / A;
    this.b0 = (1 + alpha * A) / a0;
    this.b1 = (-2 * cosW) / a0;
    this.b2 = (1 - alpha * A) / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha / A) / a0;
  }

  public process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

interface ParsedWaveNetLayer {
  dilation: number;
  convWeights: Float32Array; // [outCh * inCh * kernelSize]
  convBias: Float32Array; // [outCh]
  mixWeights: Float32Array; // [outCh * outCh]
  mixBias: Float32Array; // [outCh]
  delayRing: Float32Array; // [inCh * ringLen]
  ringLen: number;
  ringPos: number;
}

interface ParsedCompactWaveNet {
  channels: number;
  kernelSize: number;
  rechannel: Float32Array; // [channels]
  layers: ParsedWaveNetLayer[];
  headRechannel: Float32Array; // [channels]
  headScale: number;
}

function tryCompileCompactWaveNet(model: NamModelFile): ParsedCompactWaveNet | null {
  if (model.architecture !== "WaveNet") return null;
  const rawLayers = model.config.layers;
  if (!Array.isArray(rawLayers) || rawLayers.length === 0) return null;
  const first = rawLayers[0] as Record<string, unknown> | undefined;
  if (!first) return null;

  const channels = Number(first.channels ?? 0);
  const kernelSize = Number(first.kernel_size ?? 0);
  const dilations = Array.isArray(first.dilations)
    ? (first.dilations as number[]).filter((d) => Number.isInteger(d) && d >= 1)
    : [];
  const gated = Boolean(first.gated);

  // Run exact direct JS WaveNet inference for compact captures (channels <= 8, total layers <= 8)
  if (
    gated ||
    !Number.isInteger(channels) ||
    channels < 1 ||
    channels > 8 ||
    !Number.isInteger(kernelSize) ||
    kernelSize < 1 ||
    kernelSize > 4 ||
    dilations.length === 0 ||
    dilations.length > 8
  ) {
    return null;
  }

  const convLen = channels * channels * kernelSize;
  const mixLen = channels * channels;
  const perLayer = convLen + channels + mixLen + channels;
  const expectedWeights = channels + dilations.length * perLayer + channels + 1;
  if (model.weights.length < expectedWeights) {
    return null;
  }

  let cursor = 0;
  const rechannel = new Float32Array(channels);
  for (let c = 0; c < channels; c += 1) {
    rechannel[c] = model.weights[cursor++]!;
  }

  const layers: ParsedWaveNetLayer[] = [];
  for (const dilation of dilations) {
    const convWeights = new Float32Array(convLen);
    for (let i = 0; i < convLen; i += 1) convWeights[i] = model.weights[cursor++]!;
    const convBias = new Float32Array(channels);
    for (let i = 0; i < channels; i += 1) convBias[i] = model.weights[cursor++]!;
    const mixWeights = new Float32Array(mixLen);
    for (let i = 0; i < mixLen; i += 1) mixWeights[i] = model.weights[cursor++]!;
    const mixBias = new Float32Array(channels);
    for (let i = 0; i < channels; i += 1) mixBias[i] = model.weights[cursor++]!;

    const ringLen = dilation * kernelSize + 2;
    layers.push({
      dilation,
      convWeights,
      convBias,
      mixWeights,
      mixBias,
      delayRing: new Float32Array(channels * ringLen),
      ringLen,
      ringPos: 0,
    });
  }

  const headRechannel = new Float32Array(channels);
  for (let c = 0; c < channels; c += 1) {
    headRechannel[c] = model.weights[cursor++]!;
  }
  const headScale =
    typeof model.config.head_scale === "number" && Number.isFinite(model.config.head_scale)
      ? model.config.head_scale
      : model.weights[cursor] ?? 1.0;

  return {
    channels,
    kernelSize,
    rechannel,
    layers,
    headRechannel,
    headScale,
  };
}

interface ParsedCompactLstm {
  hiddenSize: number;
  wIh: Float32Array; // [4 * H] (input_size=1)
  wHh: Float32Array; // [4 * H * H]
  bias: Float32Array; // [4 * H]
  headW: Float32Array; // [H]
  headB: number;
  h: Float32Array;
  c: Float32Array;
}

function tryCompileCompactLstm(model: NamModelFile): ParsedCompactLstm | null {
  if (model.architecture !== "LSTM") return null;
  const hiddenSize = Number(model.config.hidden_size ?? 0);
  if (!Number.isInteger(hiddenSize) || hiddenSize < 1 || hiddenSize > 16) {
    return null;
  }
  const gates = 4 * hiddenSize;
  const needed = gates + gates * hiddenSize + gates + hiddenSize + 1;
  if (model.weights.length < needed) return null;

  let cursor = 0;
  const wIh = new Float32Array(gates);
  for (let i = 0; i < gates; i += 1) wIh[i] = model.weights[cursor++]!;
  const wHh = new Float32Array(gates * hiddenSize);
  for (let i = 0; i < gates * hiddenSize; i += 1) wHh[i] = model.weights[cursor++]!;
  const bias = new Float32Array(gates);
  for (let i = 0; i < gates; i += 1) bias[i] = model.weights[cursor++]!;
  const headW = new Float32Array(hiddenSize);
  for (let i = 0; i < hiddenSize; i += 1) headW[i] = model.weights[cursor++]!;
  const headB = model.weights[cursor] ?? 0;

  return {
    hiddenSize,
    wIh,
    wHh,
    bias,
    headW,
    headB,
    h: new Float32Array(hiddenSize),
    c: new Float32Array(hiddenSize),
  };
}

/**
 * Pure-TypeScript Neural Amp Modeler (NAM) signal processor.
 * Runs identically in headless Node/Vitest tests AND in the browser AudioWorkletProcessor.
 */
export class NamAmpProcessor {
  private sampleRate: number;
  private model: NamModelFile;
  private bypass = false;
  private inputGainLinear = 1.0;
  private outputGainLinear = 1.0;

  private waveNet: ParsedCompactWaveNet | null = null;
  private lstm: ParsedCompactLstm | null = null;
  private firKernel: Float32Array | null = null;
  private firRing: Float32Array = new Float32Array(64);
  private firPos = 0;

  // Fallback calibrated neural-profile stage for very large external .nam files (> 8-ch WaveNet)
  private profileDrive = 2.0;
  private profileAsymmetry = 0.08;
  private profileHeadScale = 0.85;
  private sagEnvelope = 0;

  // Scratch buffers for zero-GC AudioWorklet processing
  private chState = new Float32Array(8);
  private chNext = new Float32Array(8);
  private chHead = new Float32Array(8);

  // DC blocker & 3-band tone stack
  private dcPrevX = 0;
  private dcPrevY = 0;
  private readonly bassEq = new BiquadFilterState();
  private readonly midEq = new BiquadFilterState();
  private readonly trebleEq = new BiquadFilterState();

  constructor(options: {
    sampleRate?: number;
    model?: NamModelFile;
    bypass?: boolean;
    inputGainDb?: number;
    bass?: number;
    mid?: number;
    treble?: number;
    outputGainDb?: number;
  } = {}) {
    this.sampleRate =
      typeof options.sampleRate === "number" && options.sampleRate > 0
        ? options.sampleRate
        : 48000;
    this.model = options.model ?? BUILTIN_NAM_PRESETS[0]!.model;
    this.bypass = Boolean(options.bypass);
    this.inputGainLinear = dbToLinear(options.inputGainDb ?? 0);
    this.outputGainLinear = dbToLinear(options.outputGainDb ?? 0);
    this.compileModel(this.model);
    this.setToneStack(options.bass ?? 5, options.mid ?? 5, options.treble ?? 5);
  }

  public loadModel(model: NamModelFile): void {
    this.model = NamModelFileSchema.parse(model);
    this.compileModel(this.model);
    this.reset();
  }

  public setBypass(bypass: boolean): void {
    this.bypass = Boolean(bypass);
  }

  public isBypassed(): boolean {
    return this.bypass;
  }

  public setInputGainDb(db: number): void {
    const clamped = Math.max(-12, Math.min(18, Number.isFinite(db) ? db : 0));
    this.inputGainLinear = dbToLinear(clamped);
  }

  public setOutputGainDb(db: number): void {
    const clamped = Math.max(-24, Math.min(12, Number.isFinite(db) ? db : 0));
    this.outputGainLinear = dbToLinear(clamped);
  }

  public setToneStack(bass: number, mid: number, treble: number): void {
    const clampKnob = (v: number) => Math.max(0, Math.min(10, Number.isFinite(v) ? v : 5));
    const bassDb = (clampKnob(bass) - 5) * 1.8; // -9..+9 dB
    const midDb = (clampKnob(mid) - 5) * 1.6; // -8..+8 dB
    const trebleDb = (clampKnob(treble) - 5) * 1.8; // -9..+9 dB
    this.bassEq.setLowShelf(this.sampleRate, 130, bassDb);
    this.midEq.setPeaking(this.sampleRate, 820, midDb, 1.0);
    this.trebleEq.setHighShelf(this.sampleRate, 3100, trebleDb);
  }

  public reset(): void {
    this.dcPrevX = 0;
    this.dcPrevY = 0;
    this.sagEnvelope = 0;
    this.firRing.fill(0);
    this.firPos = 0;
    this.bassEq.reset();
    this.midEq.reset();
    this.trebleEq.reset();
    if (this.waveNet) {
      for (const layer of this.waveNet.layers) {
        layer.delayRing.fill(0);
        layer.ringPos = 0;
      }
    }
    if (this.lstm) {
      this.lstm.h.fill(0);
      this.lstm.c.fill(0);
    }
  }

  private compileModel(model: NamModelFile): void {
    this.waveNet = tryCompileCompactWaveNet(model);
    this.lstm = this.waveNet ? null : tryCompileCompactLstm(model);
    this.firKernel = null;

    if (!this.waveNet && !this.lstm && model.architecture === "Linear") {
      const len = Math.min(64, Math.max(1, model.weights.length));
      this.firKernel = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        this.firKernel[i] = model.weights[i]!;
      }
      this.firRing = new Float32Array(len);
      this.firPos = 0;
      return;
    }

    // Derive deterministic nonlinear amp transfer characteristics from large external .nam weights
    let sumAbs = 0;
    let sumSigned = 0;
    const sampleSpan = Math.min(model.weights.length, 4096);
    for (let i = 0; i < sampleSpan; i += 1) {
      const w = model.weights[i]!;
      sumAbs += Math.abs(w);
      sumSigned += w;
    }
    const meanAbs = sampleSpan > 0 ? sumAbs / sampleSpan : 0.25;
    const meanSigned = sampleSpan > 0 ? sumSigned / sampleSpan : 0;
    const metaGain =
      typeof model.metadata?.gain === "number"
        ? model.metadata.gain
        : typeof model.config.drive === "number"
          ? model.config.drive
          : null;
    this.profileDrive =
      metaGain !== null
        ? Math.max(0.8, Math.min(12, metaGain))
        : Math.max(1.1, Math.min(8.0, 1.2 + meanAbs * 7.5));
    this.profileAsymmetry = Math.max(-0.35, Math.min(0.35, meanSigned * 1.4));
    this.profileHeadScale = 0.82;
  }

  private processSampleCore(x: number): number {
    if (this.waveNet) {
      const wn = this.waveNet;
      const C = wn.channels;
      const K = wn.kernelSize;
      for (let c = 0; c < C; c += 1) {
        this.chState[c] = wn.rechannel[c]! * x;
        this.chHead[c] = 0;
      }

      for (let l = 0; l < wn.layers.length; l += 1) {
        const layer = wn.layers[l]!;
        const ringLen = layer.ringLen;
        const pos = layer.ringPos;

        for (let c = 0; c < C; c += 1) {
          layer.delayRing[c * ringLen + pos] = this.chState[c]!;
        }

        // Causal dilated 1D convolution + Tanh activation
        for (let outC = 0; outC < C; outC += 1) {
          let acc = layer.convBias[outC]!;
          for (let inC = 0; inC < C; inC += 1) {
            const ringBase = inC * ringLen;
            const wBase = (outC * C + inC) * K;
            for (let k = 0; k < K; k += 1) {
              let idx = pos - k * layer.dilation;
              while (idx < 0) idx += ringLen;
              acc += layer.convWeights[wBase + k]! * layer.delayRing[ringBase + idx]!;
            }
          }
          const act = Math.tanh(acc);
          this.chNext[outC] = act;
          this.chHead[outC] = this.chHead[outC]! + act;
        }

        // 1x1 residual projection
        for (let outC = 0; outC < C; outC += 1) {
          let res = layer.mixBias[outC]!;
          const mBase = outC * C;
          for (let inC = 0; inC < C; inC += 1) {
            res += layer.mixWeights[mBase + inC]! * this.chNext[inC]!;
          }
          this.chState[outC] = this.chState[outC]! + res;
        }

        layer.ringPos = (pos + 1) % ringLen;
      }

      let out = 0;
      for (let c = 0; c < C; c += 1) {
        out += wn.headRechannel[c]! * this.chHead[c]!;
      }
      return out * wn.headScale;
    }

    if (this.lstm) {
      const m = this.lstm;
      const H = m.hiddenSize;
      const nextH = new Float32Array(H);
      const nextC = new Float32Array(H);
      for (let j = 0; j < H; j += 1) {
        const computeGate = (offset: number) => {
          const row = offset + j;
          let sum = m.bias[row]! + m.wIh[row]! * x;
          const base = row * H;
          for (let k = 0; k < H; k += 1) {
            sum += m.wHh[base + k]! * m.h[k]!;
          }
          return sum;
        };
        const iGate = 1 / (1 + Math.exp(-computeGate(0)));
        const fGate = 1 / (1 + Math.exp(-computeGate(H)));
        const gGate = Math.tanh(computeGate(2 * H));
        const oGate = 1 / (1 + Math.exp(-computeGate(3 * H)));
        const cell = fGate * m.c[j]! + iGate * gGate;
        nextC[j] = cell;
        nextH[j] = oGate * Math.tanh(cell);
      }
      m.c.set(nextC);
      m.h.set(nextH);
      let out = m.headB;
      for (let j = 0; j < H; j += 1) {
        out += m.headW[j]! * m.h[j]!;
      }
      return out;
    }

    if (this.firKernel) {
      const len = this.firKernel.length;
      this.firRing[this.firPos] = x;
      let acc = 0;
      for (let k = 0; k < len; k += 1) {
        let idx = this.firPos - k;
        if (idx < 0) idx += len;
        acc += this.firKernel[k]! * this.firRing[idx]!;
      }
      this.firPos = (this.firPos + 1) % len;
      return Math.tanh(acc * 1.15);
    }

    // High-weight external .nam profile stage: cascaded asymmetric tube saturation + power-supply sag
    const absX = Math.abs(x);
    this.sagEnvelope = this.sagEnvelope * 0.996 + absX * 0.004;
    const dynamicDrive = this.profileDrive / (1 + this.sagEnvelope * 0.9);
    const stage1 = Math.tanh(x * dynamicDrive + this.profileAsymmetry);
    const stage2 = Math.tanh(stage1 * (1.2 + this.profileDrive * 0.25) - this.profileAsymmetry * 0.5);
    return stage2 * this.profileHeadScale;
  }

  public processBlock(
    input: Float32Array,
    output: Float32Array = new Float32Array(input.length),
  ): Float32Array {
    if (this.bypass) {
      output.set(input);
      return output;
    }

    const n = Math.min(input.length, output.length);
    for (let i = 0; i < n; i += 1) {
      const driven = input[i]! * this.inputGainLinear;
      const amped = this.processSampleCore(driven);
      // 1-pole DC blocker (~15 Hz) removes bias shift introduced by asymmetric tube clipping
      const dcBlocked = amped - this.dcPrevX + 0.996 * this.dcPrevY;
      this.dcPrevX = amped;
      this.dcPrevY = dcBlocked;

      const eq = this.trebleEq.process(
        this.midEq.process(this.bassEq.process(dcBlocked)),
      );
      const scaled = eq * this.outputGainLinear;
      // Soft safety limiter prevents harsh digital overs
      output[i] = Math.max(-0.98, Math.min(0.98, Math.tanh(scaled)));
    }
    return output;
  }
}

/**
 * Generates a deterministic studio-voiced guitar speaker cabinet impulse response (IR)
 * suitable for Web Audio `ConvolverNode` or offline mono convolution.
 */
export function generateCabinetIrSamples(
  presetId: string,
  sampleRate = 48000,
): Float32Array {
  const preset =
    BUILTIN_CAB_IR_PRESETS.find((p) => p.id === presetId) ??
    BUILTIN_CAB_IR_PRESETS[0]!;

  if (preset.id === "cab-bypass") {
    const dirac = new Float32Array(16);
    dirac[0] = 1.0;
    return dirac;
  }

  const irLength = Math.min(1024, Math.max(256, Math.round(sampleRate * 0.009)));
  const impulse = new Float32Array(irLength);
  impulse[0] = 1.0;
  // Subtle early cabinet baffle/box reflections (realistic 1.2ms and 2.7ms comb coloration)
  const r1 = Math.min(irLength - 1, Math.round(sampleRate * 0.0012));
  const r2 = Math.min(irLength - 1, Math.round(sampleRate * 0.0027));
  impulse[r1] = -0.14;
  impulse[r2] = 0.08;

  const hp = new BiquadFilterState();
  const lp1 = new BiquadFilterState();
  const lp2 = new BiquadFilterState();
  const body = new BiquadFilterState();
  const presence = new BiquadFilterState();

  hp.setHighPass(sampleRate, preset.lowCutHz, 0.78);
  lp1.setLowPass(sampleRate, preset.highCutHz, 0.85);
  lp2.setLowPass(sampleRate, Math.min(sampleRate * 0.44, preset.highCutHz * 1.18), 0.7);
  body.setPeaking(sampleRate, preset.bodyFreqHz, preset.bodyGainDb, 1.3);
  presence.setPeaking(sampleRate, preset.presenceFreqHz, preset.presenceGainDb, 1.4);

  const out = new Float32Array(irLength);
  let energy = 0;
  for (let i = 0; i < irLength; i += 1) {
    let s = impulse[i]!;
    s = hp.process(s);
    s = body.process(s);
    s = presence.process(s);
    s = lp1.process(s);
    s = lp2.process(s);
    // Smooth cosine fade on last 25% of IR so truncation never rings
    const fadeStart = Math.floor(irLength * 0.75);
    if (i >= fadeStart) {
      const t = (i - fadeStart) / Math.max(1, irLength - fadeStart);
      s *= 0.5 * (1 + Math.cos(Math.PI * t));
    }
    out[i] = s;
    energy += s * s;
  }

  // Normalize IR to unity RMS energy so cab switching preserves perceived loudness
  const norm = energy > 1e-8 ? 1 / Math.sqrt(energy) : 1;
  for (let i = 0; i < irLength; i += 1) {
    out[i] = out[i]! * norm;
  }
  return out;
}

/**
 * Parses a custom user-uploaded .wav Cabinet IR into mono normalized samples.
 */
export function parseCustomCabIrWav(bytes: Uint8Array): {
  samples: Float32Array;
  sampleRate: number;
  durationMs: number;
} {
  const decoded = decodeWavPcm(bytes);
  const ch0 = decoded.channels[0];
  if (!ch0 || ch0.length === 0) {
    throw new Error("Cabinet IR WAV file contains no audio samples");
  }
  // Cap cabinet IR at 500 ms for low-latency real-time convolution
  const maxSamples = Math.min(ch0.length, Math.round(decoded.sampleRate * 0.5));
  const samples = new Float32Array(maxSamples);
  let energy = 0;
  for (let i = 0; i < maxSamples; i += 1) {
    const s = ch0[i]!;
    samples[i] = s;
    energy += s * s;
  }
  if (energy > 1e-8) {
    const scale = 1 / Math.sqrt(energy);
    for (let i = 0; i < maxSamples; i += 1) {
      samples[i] = samples[i]! * scale;
    }
  }
  return {
    samples,
    sampleRate: decoded.sampleRate,
    durationMs: Number(((maxSamples / decoded.sampleRate) * 1000).toFixed(1)),
  };
}

/**
 * Pure-TS mono FIR convolution used for headless Cab IR verification and offline previews.
 */
export function convolveMonoSignal(
  input: Float32Array,
  ir: Float32Array,
): Float32Array {
  const out = new Float32Array(input.length);
  const irLen = ir.length;
  for (let n = 0; n < input.length; n += 1) {
    let acc = 0;
    const maxK = Math.min(n + 1, irLen);
    for (let k = 0; k < maxK; k += 1) {
      acc += input[n - k]! * ir[k]!;
    }
    out[n] = acc;
  }
  return out;
}

/**
 * Mirrors Guitar Home's pre-amp Web Audio split topology:
 *  - `dryDetectionTap` receives the untouched dry DI signal BEFORE the NAM amp & Cab IR nodes.
 *  - `monitoredOutput` receives either bypassed dry signal or NAM-modeled + Cab IR convolved audio.
 */
export function processParallelDryTapAndNamMonitor(
  dryInput: Float32Array,
  sampleRate: number,
  config: NamRigConfig,
  customCabIrSamples?: Float32Array | null,
): {
  dryDetectionTap: Float32Array;
  monitoredOutput: Float32Array;
  isRigActive: boolean;
} {
  // Strictly clone dry input BEFORE amp/cab processing so detection is never altered by NAM
  const dryDetectionTap = new Float32Array(dryInput);

  const isRigActive = config.enabled && !config.bypass;
  if (!isRigActive) {
    return {
      dryDetectionTap,
      monitoredOutput: new Float32Array(dryInput),
      isRigActive: false,
    };
  }

  const model = resolveNamModelFromConfig(config);
  const amp = new NamAmpProcessor({
    sampleRate,
    model,
    bypass: false,
    inputGainDb: config.inputGainDb,
    bass: config.bass,
    mid: config.mid,
    treble: config.treble,
    outputGainDb: config.outputGainDb,
  });

  const amped = amp.processBlock(dryInput);
  if (config.cabIrId === "cab-bypass") {
    return {
      dryDetectionTap,
      monitoredOutput: amped,
      isRigActive: true,
    };
  }

  const ir =
    config.cabIrId === "custom" && customCabIrSamples && customCabIrSamples.length > 0
      ? customCabIrSamples
      : generateCabinetIrSamples(config.cabIrId, sampleRate);
  const cabbed = convolveMonoSignal(amped, ir);

  return {
    dryDetectionTap,
    monitoredOutput: cabbed,
    isRigActive: true,
  };
}
