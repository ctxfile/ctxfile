// What both ways of drawing the map share: its colors, and the official icons.
import chatgpt from "../assets/marks/chatgpt.png";
import claude from "../assets/marks/claude.png";
import gemini from "../assets/marks/gemini.png";
import grok from "../assets/marks/grok.png";
import muse from "../assets/marks/muse.png";
import type { MapAgent, MapPoint } from "../lib/types";
import type { Camera, V3 } from "./camera";
import type { MapStage } from "./stage";

/** Draws the map onto one canvas. */
export interface Painter {
  /** The most pixels it can draw in either direction. */
  limit: number;
  resize(width: number, height: number): void;
  /** Density is how many pixels there are to a point. */
  paint(stage: MapStage, camera: Camera, density: number): void;
  close(): void;
}

export const cast: readonly MapAgent[] = ["chatgpt", "claude", "gemini", "grok", "muse"];
/** The light around each agent, taken from its icon's main color, in linear RGB. */
const glows: Record<MapAgent, V3> = {
  chatgpt: [0.2, 0.85, 0.6],
  claude: [1, 0.24, 0.08],
  gemini: [0.06, 0.38, 1],
  grok: [0.62, 0.74, 0.95],
  muse: [0.05, 0.2, 1],
};
export const tints: Record<MapPoint["kind"], V3> = {
  core: [1, 0.42, 0.14],
  project: [1, 0.44, 0.12],
  thread: [1, 0.72, 0.46],
  decision: [0.28, 0.62, 1],
  fact: [1, 0.86, 0.58],
  task: [0.86, 0.9, 1],
  agent: [0.44, 0.56, 0.72],
};
export const tint = ({ kind, agent }: MapPoint): V3 => (agent && agent in glows ? glows[agent] : tints[kind]);

/** Each picture has two halves: the icon itself, and how far every spot is from its outline. */
export const ICON = 256;
const pictures: Record<MapAgent, string> = { chatgpt, claude, gemini, grok, muse };

export function loadMarks(): Promise<ImageBitmap[]> {
  return Promise.all(
    cast.map(async (agent) => {
      const response = await fetch(pictures[agent]);
      if (!response.ok) throw new Error(`No picture for ${agent}`);
      // The second half holds numbers, which color management would change.
      return createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    }),
  );
}
