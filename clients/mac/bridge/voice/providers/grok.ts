import WebSocket from "ws";
import { z } from "zod";
import { SAMPLE_RATE } from "../../../shared/voice.js";
import { briefing, prompting, type VoiceFailure, type VoiceOptions, type VoiceProvider } from "../provider.js";

// Contract: https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech
const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("conversation.created"), conversation: z.object({ id: z.string() }) }),
  z.object({ type: z.literal("session.updated") }),
  z.object({ type: z.literal("input_audio_buffer.speech_started") }),
  z.object({ type: z.literal("input_audio_buffer.speech_stopped") }),
  z.object({ type: z.literal("conversation.item.input_audio_transcription.updated"), transcript: z.string() }),
  z.object({ type: z.literal("conversation.item.input_audio_transcription.completed"), transcript: z.string() }),
  z.object({ type: z.literal("response.created") }),
  z.object({ type: z.literal("response.output_audio.delta"), delta: z.string() }),
  z.object({ type: z.literal("response.output_audio_transcript.delta"), delta: z.string() }),
  z.object({ type: z.literal("response.output_audio_transcript.done") }),
  z.object({
    type: z.literal("response.function_call_arguments.done"),
    call_id: z.string(),
    name: z.string(),
    arguments: z.string(),
  }),
  z.object({ type: z.literal("response.done") }),
  z.object({
    type: z.literal("error"),
    error: z.object({ code: z.string().nullish(), type: z.string().nullish() }).optional(),
  }),
]);

/** Keys only travel over TLS. A loopback address is allowed so tests can stand in for the service. */
export function realtimeURL(base: string, model: string, resume?: string): URL {
  const url = new URL(base);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== "wss:" && !(local && url.protocol === "ws:")))
    throw new Error("Voice endpoint must use wss");
  url.searchParams.set("model", model);
  if (resume) url.searchParams.set("conversation_id", resume);
  return url;
}

function rejection(status = 0): VoiceFailure {
  if (status === 401 || status === 403) return "credential";
  return status === 402 || status === 429 ? "limit" : "voice";
}

export const grok: VoiceProvider = {
  id: "grok",
  label: "Grok Voice",
  needsKey: true,
  typed: false,
  model: "grok-voice-3.0",
  voice: "eve",
  voices: ["eve"],
  about: "Your voice, the replies and the agents’ results are sent to xAI while voice is on.",
  keyPage: "https://console.x.ai/team/default/api-keys",
  open(options, events) {
    const url = realtimeURL(options.endpoint ?? "wss://api.grok.com/v1/realtime", options.model, options.resume);
    const socket = new WebSocket(url, {
      headers: { authorization: "Bearer " + options.key },
      handshakeTimeout: 15_000,
      maxPayload: 8 * 1024 * 1024,
    });
    let failure: VoiceFailure | undefined;
    let opened = false;
    let ended = false;
    // After an interruption the service may still deliver the tail of the old response.
    let discard = false;

    const send = (value: unknown) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
    };
    const say = (text: string) => {
      send({
        type: "conversation.item.create",
        item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
      });
      send({ type: "response.create" });
    };
    const finish = () => {
      clearTimeout(waiting);
      if (ended) return;
      ended = true;
      events.closed(failure);
    };
    /** The line is fine but no conversation comes of it. The service may keep it open, and nothing would ever happen. */
    const giveUp = (reason: VoiceFailure) => {
      failure = reason;
      finish();
      socket.terminate();
    };
    let waiting: NodeJS.Timeout | undefined;

    const format = { type: "audio/pcm", rate: SAMPLE_RATE };
    const configure = ({ instructions, terms }: Pick<VoiceOptions, "instructions" | "terms">) => {
      send({
        type: "session.update",
        session: {
          voice: options.voice,
          instructions,
          turn_detection: { type: "server_vad" },
          resumption: { enabled: true },
          replace: { ctxfile: "context file" },
          audio: {
            input: {
              format,
              transcription: { model: "grok-transcribe", keyterms: terms.slice(0, 100) },
            },
            output: { format },
          },
          tools: options.tools.map((tool) => ({ type: "function", ...tool })),
        },
      });
    };
    socket.on("open", () => {
      waiting = setTimeout(() => giveUp("offline"), options.patience ?? 15_000);
      configure(options);
    });
    socket.on("unexpected-response", (request, response) => {
      failure = rejection(response.statusCode);
      request.destroy();
      finish();
    });
    socket.on("error", () => {
      failure ??= "offline";
      // A failed connection may never emit "close".
      if (!opened) finish();
    });
    socket.on("close", finish);
    socket.on("message", (data, binary) => {
      if (binary || ended) return;
      let parsed;
      try {
        parsed = event.safeParse(JSON.parse(data.toString()));
      } catch {
        return;
      }
      // Unknown events are normal: the service adds new ones without a version change.
      if (!parsed.success) return;
      const message = parsed.data;
      switch (message.type) {
        case "conversation.created":
          return events.resumable(message.conversation.id);
        case "session.updated":
          if (!opened) {
            opened = true;
            clearTimeout(waiting);
            events.ready();
          }
          return;
        case "input_audio_buffer.speech_started":
          discard = true;
          return events.hearing(true);
        case "input_audio_buffer.speech_stopped":
          return events.hearing(false);
        case "conversation.item.input_audio_transcription.updated":
          return events.heard(message.transcript, false);
        case "conversation.item.input_audio_transcription.completed":
          return events.heard(message.transcript, true);
        case "response.created":
          discard = false;
          return events.responding(true);
        case "response.output_audio.delta":
          if (!discard) events.audio(Buffer.from(message.delta, "base64"));
          return;
        case "response.output_audio_transcript.delta":
          if (!discard) events.said(message.delta, false);
          return;
        case "response.output_audio_transcript.done":
          if (!discard) events.said("", true);
          return;
        case "response.function_call_arguments.done":
          return events.call({ id: message.call_id, name: message.name, input: message.arguments });
        case "response.done":
          return events.responding(false);
        case "error":
          // Never log the payload.
          console.error("Voice service reported " + (message.error?.code ?? message.error?.type ?? "an error"));
          // Most errors are recoverable and the session stays open. Before it is set up, only the setup can be meant.
          if (!opened) giveUp("voice");
      }
    });

    return {
      audio: (chunk) => send({ type: "input_audio_buffer.append", audio: chunk.toString("base64") }),
      text: say,
      cue: (cue) => say(prompting(cue)),
      brief: configure,
      inform: (news) => say(briefing(news)),
      result: (callID, output) =>
        send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callID, output } }),
      proceed: () => send({ type: "response.create" }),
      interrupt() {
        discard = true;
        send({ type: "response.cancel" });
      },
      close() {
        ended = true;
        clearTimeout(waiting);
        if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
        else socket.close();
      },
    };
  },
};
