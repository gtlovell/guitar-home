export interface DecodedWavAudio {
  sampleRate: number;
  channels: Float32Array[];
  durationSeconds: number;
  bitsPerSample: number;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

/**
 * Encodes one or more Float32Array channels (-1..1) into a standard 16-bit PCM WAV byte buffer.
 * Pure TypeScript — zero Node or browser DOM dependencies.
 */
export function encodeWavPcm16(
  channels: readonly Float32Array[],
  sampleRate: number,
): Uint8Array {
  if (channels.length === 0) {
    throw new Error("encodeWavPcm16 requires at least one audio channel");
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error(`Invalid sampleRate: ${sampleRate}`);
  }

  const firstChannel = channels[0];
  if (!firstChannel) {
    throw new Error("encodeWavPcm16 requires at least one audio channel");
  }
  const numChannels = channels.length;
  const frameCount = firstChannel.length;
  for (let ch = 1; ch < numChannels; ch += 1) {
    if ((channels[ch]?.length ?? -1) !== frameCount) {
      throw new Error("All audio channels must have the same frame count");
    }
  }

  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = Math.round(sampleRate) * blockAlign;
  const dataSize = frameCount * blockAlign;
  const totalSize = 44 + dataSize;

  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");

  // fmt sub-chunk
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, numChannels, true);
  view.setUint32(24, Math.round(sampleRate), true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data sub-chunk
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let writeOffset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const sample = Math.max(-1, Math.min(1, channels[ch]?.[frame] ?? 0));
      const int16 = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
      view.setInt16(writeOffset, Math.max(-32768, Math.min(32767, int16)), true);
      writeOffset += 2;
    }
  }

  return new Uint8Array(buffer);
}

export function encodeMonoWavPcm16(
  samples: Float32Array,
  sampleRate: number,
): Uint8Array {
  return encodeWavPcm16([samples], sampleRate);
}

/**
 * Decodes PCM16, PCM24, or IEEE Float32 WAV files in pure TypeScript.
 */
export function decodeWavPcm(bytes: Uint8Array): DecodedWavAudio {
  if (bytes.byteLength < 44) {
    throw new Error("WAV buffer is too short");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(view, 0, 4) !== "RIFF" || readAscii(view, 8, 4) !== "WAVE") {
    throw new Error("Invalid RIFF/WAVE header");
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkDataStart = offset + 8;

    if (chunkId === "fmt ") {
      audioFormat = view.getUint16(chunkDataStart, true);
      numChannels = view.getUint16(chunkDataStart + 2, true);
      sampleRate = view.getUint32(chunkDataStart + 4, true);
      bitsPerSample = view.getUint16(chunkDataStart + 14, true);
    } else if (chunkId === "data") {
      dataOffset = chunkDataStart;
      dataSize = Math.min(chunkSize, bytes.byteLength - chunkDataStart);
      break;
    }

    // Chunks are word-aligned (padded to even byte boundary)
    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || numChannels <= 0 || sampleRate <= 0) {
    throw new Error("WAV file is missing required fmt or data chunks");
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(`Unsupported WAV audio format: ${audioFormat}`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  if (blockAlign <= 0) {
    throw new Error(`Invalid WAV bitsPerSample: ${bitsPerSample}`);
  }

  const frameCount = Math.floor(dataSize / blockAlign);
  const channels = Array.from({ length: numChannels }, () => new Float32Array(frameCount));

  let readOffset = dataOffset;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      let value = 0;
      if (audioFormat === 1 && bitsPerSample === 16) {
        value = view.getInt16(readOffset, true) / 32768;
      } else if (audioFormat === 1 && bitsPerSample === 8) {
        value = (view.getUint8(readOffset) - 128) / 128;
      } else if (audioFormat === 1 && bitsPerSample === 24) {
        const b0 = view.getUint8(readOffset);
        const b1 = view.getUint8(readOffset + 1);
        const b2 = view.getUint8(readOffset + 2);
        let signed = b0 | (b1 << 8) | (b2 << 16);
        if (signed & 0x800000) signed |= ~0xffffff;
        value = signed / 8388608;
      } else if (audioFormat === 3 && bitsPerSample === 32) {
        value = view.getFloat32(readOffset, true);
      } else {
        throw new Error(
          `Unsupported WAV format=${audioFormat} bitsPerSample=${bitsPerSample}`,
        );
      }
      const chBuf = channels[ch];
      if (chBuf) {
        chBuf[frame] = Math.max(-1, Math.min(1, value));
      }
      readOffset += bytesPerSample;
    }
  }

  return {
    sampleRate,
    channels,
    durationSeconds: frameCount / sampleRate,
    bitsPerSample,
  };
}
