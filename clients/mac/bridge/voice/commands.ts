import type { Rest } from "../../shared/voice.js";

const words: Record<Rest, string[]> = {
  muted: ["mute", "mute yourself", "stop listening", "microphone off", "mic off", "turn off the microphone", "turn the microphone off"],
  asleep: ["go to sleep", "go back to sleep", "sleep", "that's all", "that is all", "that will be all", "goodbye", "good night"],
};

/**
 * "Hey Jarvis, mute." Understood here, so the microphone closes at once and even if the voice model
 * would rather talk about it. Only when nothing else was said: "mute the video" is a request.
 */
export function restCommand(text: string, name: string): Rest | undefined {
  const plain = (value: string) => value.toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{M}' ]+/gu, " ").replace(/\s+/g, " ").trim();
  const called = plain(name);
  let said = " " + plain(text) + " ";
  for (const extra of [" hey ", " okay ", " ok ", " please ", " now ", " thanks ", " thank you ", " " + called + " "]) said = said.replaceAll(extra, " ");
  const left = said.trim();
  return words.muted.includes(left) ? "muted" : words.asleep.includes(left) ? "asleep" : undefined;
}
