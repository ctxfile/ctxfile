import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";

const message = z.looseObject({ type: z.string() });
type Message = z.infer<typeof message>;

/**
 * Stands in for the Grok voice service, following the published event contract:
 * https://docs.x.ai/developers/rest-api-reference/inference/voice#realtime
 */
export async function realtimeServer(options: { key?: string; status?: number; setup?: "accepted" | "refused" | "ignored" } = {}) {
  const { key = "test-key", status = 401, setup = "accepted" } = options;
  const server = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    verifyClient: ({ req }, done) => done(req.headers.authorization === "Bearer " + key, status),
  });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  const received: Message[] = [];
  const requests: IncomingMessage[] = [];
  let socket: WebSocket | undefined;
  let onMessage: (value: Message) => void = () => undefined;

  const send = (value: Message) => socket?.send(JSON.stringify(value));
  server.on("connection", (client, request) => {
    socket = client;
    requests.push(request);
    send({ type: "session.created", session: {} });
    send({ type: "conversation.created", conversation: { id: "conv-" + requests.length } });
    client.on("message", (data) => {
      const value = message.parse(JSON.parse(data.toString()));
      received.push(value);
      // A refusal leaves the socket open, as the real service may.
      if (value.type === "session.update" && setup === "refused") send({ type: "error", error: { type: "invalid_request_error", code: "invalid_voice" } });
      if (value.type === "session.update" && setup === "accepted") send({ type: "session.updated", session: value.session });
      onMessage(value);
    });
  });

  return {
    url: "ws://127.0.0.1:" + address.port + "/v1/realtime",
    received,
    requests,
    send,
    on: (handler: typeof onMessage) => (onMessage = handler),
    /** A spoken reply lasting about `ms` milliseconds. */
    speak(text: string, ms = 20) {
      send({ type: "response.created", response: {} });
      send({ type: "response.output_audio.delta", delta: Buffer.alloc(ms * 48, 1).toString("base64") });
      send({ type: "response.output_audio_transcript.delta", delta: text });
      send({ type: "response.output_audio_transcript.done", transcript: text });
      send({ type: "response.done", response: {} });
    },
    call(name: string, input: unknown, id = "call-1") {
      send({ type: "response.created", response: {} });
      send({ type: "response.function_call_arguments.done", call_id: id, name, arguments: JSON.stringify(input) });
      send({ type: "response.done", response: {} });
    },
    drop: () => socket?.terminate(),
    /** How many are connected right now. */
    connected: () => server.clients.size,
    async close() {
      for (const client of server.clients) client.terminate();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
export type RealtimeServer = Awaited<ReturnType<typeof realtimeServer>>;
