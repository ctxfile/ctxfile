// The station sends and expects 16-bit little-endian mono at 24 kHz. The phone's audio library uses floats.

/** Copies first: a chunk can start at any byte of a larger message, and samples must be aligned. */
export function toFloats(chunk: Uint8Array): Float32Array<ArrayBuffer> {
  const samples = Math.floor(chunk.byteLength / 2);
  const view = new DataView(chunk.buffer, chunk.byteOffset, samples * 2);
  const floats = new Float32Array(samples);
  for (let index = 0; index < samples; index++) floats[index] = view.getInt16(index * 2, true) / 32768;
  return floats;
}

export function toBytes(floats: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(floats.length * 2);
  const view = new DataView(bytes.buffer);
  floats.forEach((value, index) => view.setInt16(index * 2, Math.max(-1, Math.min(1, value)) * 32767, true));
  return bytes;
}

/** 0 for silence to 1 for loud speech, on the logarithmic scale people hear. Matches the Mac. */
export function loudness(floats: Float32Array): number {
  let sum = 0;
  for (const value of floats) sum += value * value;
  const decibels = 10 * Math.log10(Math.max(sum / Math.max(floats.length, 1), 1e-10));
  return Math.min(Math.max((decibels + 52) / 40, 0), 1);
}

/** Remembers how loud each stretch of queued speech is, so the scene moves with what is audible now. */
export class Meter {
  private parts: { until: number; level: number }[] = [];

  /** Adds speech that plays after everything already queued. */
  add(floats: Float32Array, rate: number, now: number) {
    const size = Math.round(rate / 20);
    let at = Math.max(now, this.parts.at(-1)?.until ?? 0);
    for (let start = 0; start < floats.length; start += size) {
      const part = floats.subarray(start, start + size);
      at += part.length / rate;
      this.parts.push({ until: at, level: loudness(part) });
    }
  }
  clear() {
    this.parts = [];
  }
  at(now: number): number {
    while (this.parts[0] && this.parts[0].until <= now) this.parts.shift();
    return this.parts[0]?.level ?? 0;
  }
}
