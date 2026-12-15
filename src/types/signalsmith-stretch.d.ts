declare module "signalsmith-stretch" {
  export interface SignalsmithScheduleOptions {
    output?: number;
    active?: boolean;
    input?: number;
    rate?: number;
    semitones?: number;
    tonalityHz?: number;
    formantSemitones?: number;
    formantCompensation?: boolean;
    formantBaseHz?: number;
    loopStart?: number;
    loopEnd?: number;
  }

  export interface SignalsmithConfigureOptions {
    blockMs?: number | null;
    intervalMs?: number;
    splitComputation?: boolean;
    preset?: "default" | "cheaper";
  }

  export interface SignalsmithStretchNode extends AudioWorkletNode {
    inputTime: number;
    setUpdateInterval(
      seconds: number,
      callback?: (inputTime: number) => void,
    ): Promise<void>;
    schedule(options: SignalsmithScheduleOptions): Promise<void>;
    start(
      when?: number,
      offset?: number,
      duration?: number,
      rate?: number,
      semitones?: number,
    ): Promise<void>;
    stop(when?: number): Promise<void>;
    addBuffers(channels: Float32Array[]): Promise<number>;
    dropBuffers(toSeconds?: number): Promise<{ start: number; end: number } | void>;
    latency(): Promise<number>;
    configure(options: SignalsmithConfigureOptions): Promise<void>;
  }

  export interface SignalsmithStretchFactory {
    (
      audioContext: BaseAudioContext,
      channelOptions?: AudioWorkletNodeOptions,
    ): Promise<SignalsmithStretchNode>;
    moduleUrl?: string;
  }

  const SignalsmithStretch: SignalsmithStretchFactory;
  export default SignalsmithStretch;
}
