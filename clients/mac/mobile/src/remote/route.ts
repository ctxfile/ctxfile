import { AudioManager } from "react-native-audio-api";

// Where Android plays a conversation. Left alone it picks the earpiece when nothing is connected, and this
// app is for talking hands-free. iOS needs none of this: "defaultToSpeaker" already gives way to a headset.

const SPEAKER = "Built-in Speaker";
/** Whatever isn't part of the phone. The number is a hearing aid, which the audio library has no name for. */
const connected = /^(Wired|USB|Bluetooth) |^Other \(23\)$/;

async function outputs(): Promise<string[]> {
  return (await AudioManager.getDevicesInfo()).availableOutputs.map(({ category }) => category);
}

/** A headset or a car always wins, so nobody else in the room hears the replies. */
export async function chooseRoute(): Promise<"speaker" | "systemDefault"> {
  return (await outputs()).some((name) => connected.test(name)) ? "systemDefault" : "speaker";
}

/** Keeps to that while something is plugged in or taken off. Returns how to stop. */
export function followRoute(): () => void {
  let over = false;
  const follow = async () => {
    const [found, now] = [await outputs(), await AudioManager.getCommunicationDevice()];
    const loud = !found.some((name) => connected.test(name));
    // Android keeps a choice made after the end, for every other app too.
    if (over || loud === (now?.category === SPEAKER)) return;
    // The recorder moves to a Bluetooth headset by itself, and choosing again would cut the link it just opened.
    if (!loud && found.includes("Bluetooth SCO")) return;
    await AudioManager.setCommunicationDevice(loud ? "speaker" : "systemDefault");
  };
  let work = Promise.resolve();
  const listener = AudioManager.addSystemEventListener("routeChange", () => {
    work = work.then(follow).catch((error: unknown) => console.error("The sound could not move", error));
  });
  return () => {
    over = true;
    listener.remove();
  };
}
