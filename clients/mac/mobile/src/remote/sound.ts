import {
  AudioContext,
  AudioManager,
  AudioRecorder,
  type AudioBufferQueueSourceNode,
} from "react-native-audio-api";
import { Platform } from "react-native";
import { SAMPLE_RATE } from "../../../shared/voice";
import { loudness, Meter, toBytes, toFloats } from "./pcm";
import { chooseRoute, followRoute } from "./route";

export interface Levels {
  you: number;
  voice: number;
}

export interface SoundOptions {
  /** Left out when the person types instead of speaking. */
  capture?: (chunk: Uint8Array) => void;
  /** Another app took the sound, such as a phone call, or it could not start. */
  lost: () => void;
}

interface Graph {
  context: AudioContext;
  speaker: AudioBufferQueueSourceNode;
  recorder?: AudioRecorder;
  release: () => void;
}

/** The phone's microphone and speaker. Calls can come in any order and quickly: the last one wins. */
export class Sound {
  private graph?: Graph;
  private work: Promise<void> = Promise.resolve();
  private wanted?: SoundOptions;
  /** Speech that arrived while the speaker was still starting. */
  private early: Uint8Array[] = [];
  private readonly meter = new Meter();
  private you = 0;
  muted = false;

  /** Asks for the microphone the first time. */
  async allowed(): Promise<boolean> {
    // Asking again would put the app in the background for a moment on Android, even without a question.
    if ((await AudioManager.checkRecordingPermissions()) === "Granted") return true;
    return (await AudioManager.requestRecordingPermissions()) === "Granted";
  }

  start(options: SoundOptions) {
    this.wanted = options;
    this.work = this.work.then(() => this.settle(options));
  }

  stop() {
    this.wanted = undefined;
    this.clear();
    this.you = 0;
    this.work = this.work.then(() => (this.wanted ? undefined : this.close()));
  }

  play(chunk: Uint8Array) {
    if (!this.wanted) return;
    if (!this.graph) {
      this.early = [...this.early, chunk].slice(-200);
      return;
    }
    const { context, speaker } = this.graph;
    const floats = toFloats(chunk);
    if (!floats.length) return;
    const buffer = context.createBuffer(1, floats.length, SAMPLE_RATE);
    buffer.copyToChannel(floats, 0);
    speaker.enqueueBuffer(buffer);
    this.meter.add(floats, SAMPLE_RATE, context.currentTime);
  }

  /** The person interrupted. Whatever hasn't been heard yet is dropped. */
  clear() {
    this.early = [];
    this.meter.clear();
    this.graph?.speaker.clearBuffers();
  }

  levels(): Levels {
    return { you: this.muted ? 0 : this.you, voice: this.graph ? this.meter.at(this.graph.context.currentTime) : 0 };
  }

  private async settle(options: SoundOptions) {
    // A newer call has replaced this one while it waited its turn.
    if (this.wanted !== options) return;
    await this.close();
    // Whatever fails after someone ended it, or while it closes, is no longer a loss.
    const lost = () => {
      if (this.wanted === options) options.lost();
    };
    try {
      const graph = await this.open({ ...options, lost });
      if (this.wanted !== options) return this.end(graph);
      this.graph = graph;
      const { early } = this;
      this.early = [];
      for (const chunk of early) this.play(chunk);
    } catch (error) {
      console.error("Sound could not start", error);
      if (this.wanted === options) {
        this.wanted = undefined;
        options.lost();
      }
    }
  }

  private async open(options: SoundOptions): Promise<Graph> {
    const { capture, lost } = options;
    const parts: Partial<Graph> = {};
    const routed = !!capture && Platform.OS === "android";
    try {
      AudioManager.setSystemOptions({
        ios: capture
          ? { category: "playAndRecord", mode: "voiceChat", options: ["defaultToSpeaker", "allowBluetoothHFP"], allowHaptics: true }
          : { category: "playback", mode: "spokenAudio" },
        android: routed ? { mode: "inCommunication", communicationDevice: await chooseRoute() } : {},
      });
      const letGo = routed ? followRoute() : undefined;
      parts.release = letGo;
      AudioManager.observeAudioInterruptions(true);
      await AudioManager.setAudioSessionActivity(true);
      const context = new AudioContext({ sampleRate: SAMPLE_RATE, androidOutputProfile: capture ? "voiceCommunication" : "media" });
      parts.context = context;
      // Another app or a device that goes away can end the output for good. Without this only the replies would stop.
      context.onerror = lost;
      const speaker = context.createBufferQueueSource();
      speaker.connect(context.destination);
      // Starting the speaker does this too, but keeps it to itself when it fails.
      await context.resume();
      speaker.start();
      const interruption = AudioManager.addSystemEventListener("interruption", ({ type }) => {
        if (type === "began") lost();
      });
      parts.release = () => {
        interruption.remove();
        letGo?.();
      };
      if (capture) {
        // Voice processing removes the phone's own speech from what the microphone hears.
        parts.recorder = new AudioRecorder({ androidInputPreset: "voiceCommunication", iosVoiceProcessing: true });
        await this.listen(parts.recorder, capture, lost);
      }
      return { ...parts, context, speaker, release: parts.release };
    } catch (error) {
      await this.end(parts);
      throw error;
    }
  }

  private async listen(recorder: AudioRecorder, capture: (chunk: Uint8Array) => void, lost: () => void) {
    recorder.onError(() => lost());
    const ready = recorder.onAudioReady({ sampleRate: SAMPLE_RATE, bufferLength: SAMPLE_RATE / 20, channelCount: 1 }, ({ buffer, numFrames }) => {
      const floats = buffer.getChannelData(0).subarray(0, numFrames);
      this.you = loudness(floats);
      if (!this.muted) capture(toBytes(floats));
    });
    if (ready.status === "error") throw new Error(ready.message);
    const started = await recorder.start();
    if (started.status === "error") throw new Error(started.message);
  }

  private async close() {
    const { graph } = this;
    this.graph = undefined;
    if (graph) await this.end(graph);
  }

  /** Also after a start that got only part of the way. */
  private async end({ context, recorder, release }: Partial<Graph>) {
    release?.();
    if (context) context.onerror = null;
    recorder?.clearOnAudioReady();
    recorder?.clearOnError();
    const steps = [
      () => recorder?.stop(),
      () => context?.close(),
      () => AudioManager.setAudioSessionActivity(false),
      // Lets other apps play again. Android ignores this for as long as the session above is on.
      () => AudioManager.observeAudioInterruptions(false),
    ];
    // Each step is worth trying even when the one before it failed.
    for (const step of steps) {
      try {
        await step();
      } catch (error) {
        console.error("Sound did not close cleanly", error);
      }
    }
  }
}
