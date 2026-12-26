import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import { useEffect, useState } from "react";
import type { AgentID } from "../../../shared/voice";
import { createStudio, type Studio } from "./renderer";
import { cast } from "./stage";
import { createTools, pictureTexture } from "./tools";

const pictures: Record<AgentID, number> = {
  chatgpt: require("../../assets/marks/chatgpt.png"),
  claude: require("../../assets/marks/claude.png"),
  gemini: require("../../assets/marks/gemini.png"),
  grok: require("../../assets/marks/grok.png"),
  muse: require("../../assets/marks/muse.png"),
};

async function openStudio(gpu: GPU): Promise<Studio> {
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error("No graphics adapter");
  const device = await adapter.requestDevice();
  const texture = pictureTexture(device);
  const layers = cast.map(async (id, layer) => {
    const asset = await Asset.fromModule(pictures[id]).downloadAsync();
    const image = await createImageBitmap(await new File(asset.localUri ?? asset.uri).bytes());
    device.queue.copyExternalImageToTexture({ source: image }, { texture, origin: [0, 0, layer] }, [image.width, image.height]);
  });
  await Promise.all(layers);
  return createStudio(createTools(device, texture, gpu.getPreferredCanvasFormat()));
}

const opened = new WeakMap<GPU, Promise<Studio>>();

/** The graphics device and everything made with it. Every 3D view shares one. */
export function useStudio(): Studio | undefined {
  const [studio, setStudio] = useState<Studio>();
  useEffect(() => {
    let current = true;
    const follow = () => {
      const { gpu } = navigator;
      const opening = opened.get(gpu) ?? openStudio(gpu);
      const forget = () => opened.get(gpu) === opening && opened.delete(gpu);
      opened.set(gpu, opening);
      opening
        .then((next) => {
          if (!current) return;
          setStudio(next);
          // The system can take the graphics device away, for example after a long time in the background.
          void next.device.lost.then(({ reason }) => {
            forget();
            if (current && reason !== "destroyed") follow();
          });
        })
        .catch((error: unknown) => {
          forget();
          // The picture behind the canvas stays, so the app still works without the live scene.
          console.error("The scene could not start", error);
        });
    };
    follow();
    return () => {
      current = false;
    };
  }, []);
  return studio;
}
