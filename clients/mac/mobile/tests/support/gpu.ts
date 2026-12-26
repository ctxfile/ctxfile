import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { create, globals } from "webgpu";
import { cast } from "../../src/scene/stage";
import { createTools, pictureTexture, type Tools } from "../../src/scene/tools";

export type Color = [number, number, number];
export const brightness = (color: Color | undefined) => Math.max(...(color ?? [0]));
/** How much a color takes away from white. By day, that is what makes something visible. */
export const pigment = (color: Color | undefined) => 255 - Math.min(...(color ?? [255]));

// Without a graphics card, one picture can take seconds.
jest.setTimeout(60_000);

// Everything stops working once this is garbage collected. CTXFILE_TEST_GPU names one, as for the software one in CI.
const wanted = process.env.CTXFILE_TEST_GPU;
const gpu = create(wanted ? ["adapter=" + wanted] : []);

/** The real shaders on a real GPU, with the pictures the app ships. */
export async function openGPU(): Promise<{ tools: Tools; problems: string[] }> {
  Object.assign(globalThis, globals);
  const problems: string[] = [];
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error("These tests need a GPU");
  const device = await adapter.requestDevice();
  device.addEventListener("uncapturederror", (event) => problems.push(event.error.message));
  const pictures = pictureTexture(device);
  cast.forEach((id, layer) => {
    const { data, width, height } = PNG.sync.read(readFileSync(join(__dirname, "../../assets/marks", id + ".png")));
    expect([width, height]).toEqual([512, 256]);
    device.queue.writeTexture({ texture: pictures, origin: [0, 0, layer] }, new Uint8Array(data), { bytesPerRow: width * 4 }, [width, height, 1]);
  });
  return { tools: createTools(device, pictures, "rgba8unorm"), problems };
}

/** Draws one picture and reads it back. With PHONE_STILLS set to a folder, it is also kept there to look at. */
export async function takePicture(device: GPUDevice, width: number, height: number, draw: (target: GPUTextureView) => void, { name, day = false }: { name?: string; day?: boolean } = {}) {
  const texture = device.createTexture({ size: [width, height], format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  draw(texture.createView());
  const row = Math.ceil((width * 4) / 256) * 256;
  const copy = device.createBuffer({ size: row * height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture }, { buffer: copy, bytesPerRow: row }, [width, height]);
  device.queue.submit([encoder.finish()]);
  await copy.mapAsync(GPUMapMode.READ);
  const bytes = new Uint8Array(copy.getMappedRange().slice(0));
  copy.destroy();
  texture.destroy();
  const folder = process.env.PHONE_STILLS;
  if (folder && name) {
    const image = new PNG({ width, height });
    for (let line = 0; line < height; line++) image.data.set(bytes.subarray(line * row, line * row + width * 4), line * width * 4);
    writeFileSync(join(folder, name + ".png"), PNG.sync.write(image));
  }
  /** The most colorful light within a few pixels of a place, or by day the strongest pigment. */
  return (x: number, y: number, reach: number): Color => {
    const sum: Color = [0, 0, 0];
    let weight = 0;
    for (let down = -reach; down <= reach; down++) {
      for (let across = -reach; across <= reach; across++) {
        const at = Math.round(y + down) * row + Math.round(x + across) * 4;
        const color = [bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0];
        const share = (day ? 255 - Math.min(...color) : Math.max(...color)) ** 4;
        weight += share;
        color.forEach((value, index) => (sum[index as 0 | 1 | 2] += value * share));
      }
    }
    return sum.map((value) => value / (weight || 1)) as Color;
  };
}
