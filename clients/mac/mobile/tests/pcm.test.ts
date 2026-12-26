import { loudness, Meter, toBytes, toFloats } from "../src/remote/pcm";

describe("sound samples", () => {
  it("converts both ways without drifting", () => {
    const bytes = toBytes(new Float32Array([0, 0.5, -0.5, 2, -2]));
    expect([...new Int16Array(bytes.buffer)]).toEqual([0, 16383, -16383, 32767, -32767]);
    const floats = toFloats(bytes);
    expect(floats[1]).toBeCloseTo(0.5, 3);
    expect(floats[4]).toBeCloseTo(-1, 3);
  });
  it("reads a chunk that starts at an odd byte", () => {
    const message = new Uint8Array([9, 0, 64, 0, 192, 7]);
    expect([...toFloats(message.subarray(1, 5))]).toEqual([0.5, -0.5]);
    // Half a sample can't be played.
    expect(toFloats(message.subarray(1, 4))).toHaveLength(1);
    expect(toFloats(new Uint8Array())).toHaveLength(0);
  });
  it("measures loudness the way people hear it", () => {
    expect(loudness(new Float32Array(100))).toBe(0);
    expect(loudness(new Float32Array())).toBe(0);
    const quiet = loudness(new Float32Array(100).fill(0.01));
    const loud = loudness(new Float32Array(100).fill(0.2));
    expect(quiet).toBeGreaterThan(0);
    expect(loud).toBeGreaterThan(quiet);
    expect(loudness(new Float32Array(100).fill(1))).toBe(1);
  });
  it("knows how loud the queued speech is at any moment", () => {
    const meter = new Meter();
    meter.add(new Float32Array(2400).fill(0.5), 24_000, 10);
    meter.add(new Float32Array(2400), 24_000, 10);
    expect(meter.at(10.05)).toBeGreaterThan(0.9);
    expect(meter.at(10.15)).toBe(0);
    expect(meter.at(11)).toBe(0);
    // A gap in the stream starts again from now, not from the past.
    meter.add(new Float32Array(2400).fill(0.5), 24_000, 20);
    expect(meter.at(20.05)).toBeGreaterThan(0.9);
    meter.clear();
    expect(meter.at(20.05)).toBe(0);
  });
});
