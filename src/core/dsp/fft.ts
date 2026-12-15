/**
 * Pure TypeScript allocation-free radix-2 Cooley-Tukey FFT.
 * Runs identically in AudioWorkletProcessor, Web Workers, and headless Node/Vitest.
 * Zero React, Next.js, DOM, or Node dependencies.
 */

export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

export function createHannWindow(size: number): Float32Array {
  const win = new Float32Array(size);
  if (size <= 1) {
    if (size === 1) win[0] = 1;
    return win;
  }
  const factor = (2 * Math.PI) / (size - 1);
  for (let i = 0; i < size; i += 1) {
    win[i] = 0.5 * (1 - Math.cos(factor * i));
  }
  return win;
}

export class Radix2Fft {
  public readonly size: number;
  private readonly bitRev: Uint32Array;
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size)) {
      throw new RangeError(`Radix2Fft size must be a power of 2, received ${size}`);
    }
    this.size = size;
    this.bitRev = new Uint32Array(size);
    const half = size >> 1;
    this.cosTable = new Float32Array(half);
    this.sinTable = new Float32Array(half);

    const bits = Math.round(Math.log2(size));
    for (let i = 0; i < size; i += 1) {
      let x = i;
      let rev = 0;
      for (let b = 0; b < bits; b += 1) {
        rev = (rev << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = rev;
    }

    const twoPiOverN = (2 * Math.PI) / size;
    for (let k = 0; k < half; k += 1) {
      const angle = twoPiOverN * k;
      this.cosTable[k] = Math.cos(angle);
      this.sinTable[k] = Math.sin(angle);
    }
  }

  /**
   * In-place forward DFT (real/imag arrays of length `this.size`).
   */
  public forward(real: Float32Array, imag: Float32Array): void {
    this.transform(real, imag, false);
  }

  /**
   * In-place inverse DFT scaled by `1 / this.size`.
   */
  public inverse(real: Float32Array, imag: Float32Array): void {
    this.transform(real, imag, true);
    const invN = 1 / this.size;
    for (let i = 0; i < this.size; i += 1) {
      real[i] = (real[i] ?? 0) * invN;
      imag[i] = (imag[i] ?? 0) * invN;
    }
  }

  /**
   * Computes single-sided magnitude spectrum (length `size / 2 + 1`) from a real frame.
   */
  public computeMagnitudeSpectrum(
    samples: Float32Array,
    window: Float32Array | null,
    scratchReal: Float32Array,
    scratchImag: Float32Array,
    outMagnitudes: Float32Array,
  ): void {
    const n = this.size;
    const copyLen = Math.min(n, samples.length);
    for (let i = 0; i < copyLen; i += 1) {
      const s = samples[i] ?? 0;
      scratchReal[i] = window ? s * (window[i] ?? 1) : s;
      scratchImag[i] = 0;
    }
    for (let i = copyLen; i < n; i += 1) {
      scratchReal[i] = 0;
      scratchImag[i] = 0;
    }

    this.forward(scratchReal, scratchImag);

    const bins = (n >> 1) + 1;
    const maxOut = Math.min(bins, outMagnitudes.length);
    for (let k = 0; k < maxOut; k += 1) {
      const re = scratchReal[k] ?? 0;
      const im = scratchImag[k] ?? 0;
      outMagnitudes[k] = Math.hypot(re, im);
    }
  }

  private transform(real: Float32Array, imag: Float32Array, inverse: boolean): void {
    const n = this.size;
    const bitRev = this.bitRev;

    // Bit-reversal permutation
    for (let i = 0; i < n; i += 1) {
      const j = bitRev[i] ?? i;
      if (j > i) {
        const tr = real[i] ?? 0;
        real[i] = real[j] ?? 0;
        real[j] = tr;

        const ti = imag[i] ?? 0;
        imag[i] = imag[j] ?? 0;
        imag[j] = ti;
      }
    }

    const cosTable = this.cosTable;
    const sinTable = this.sinTable;
    const sinSign = inverse ? 1 : -1;

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const tableStep = n / len;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < halfLen; j += 1) {
          const tableIdx = j * tableStep;
          const wr = cosTable[tableIdx] ?? 1;
          const wi = sinSign * (sinTable[tableIdx] ?? 0);

          const uIdx = i + j;
          const vIdx = uIdx + halfLen;

          const ur = real[uIdx] ?? 0;
          const ui = imag[uIdx] ?? 0;
          const vr = real[vIdx] ?? 0;
          const vi = imag[vIdx] ?? 0;

          const tr = vr * wr - vi * wi;
          const ti = vr * wi + vi * wr;

          real[uIdx] = ur + tr;
          imag[uIdx] = ui + ti;
          real[vIdx] = ur - tr;
          imag[vIdx] = ui - ti;
        }
      }
    }
  }
}
