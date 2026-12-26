import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ServerGoneError } from "../lib/api";
import { streamSse, type StreamSseOptions } from "../lib/sse";
import { Consult } from "./Consult";

vi.mock("../lib/sse", async (original) => ({ ...(await original<typeof import("../lib/sse")>()), streamSse: vi.fn() }));

const READY = { status: "ready", detail: "2 of 2 models can be asked." } as const;
const SETTINGS = { hash: "a".repeat(64), asks: ["send this project's content to https://api.anthropic.com"], allowed: false, restart: false };

function show(props: Partial<Parameters<typeof Consult>[0]> = {}) {
  const all = { capability: READY, settings: null, providers: [{ type: "anthropic", model: null }], onSettingsAllowed: vi.fn(), onServerGone: vi.fn(), ...props };
  render(<Consult {...all} />);
  return all;
}

function ask(question = "Which database?") {
  fireEvent.change(screen.getByRole("textbox", { name: "Consult question" }), { target: { value: question } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
}

describe("Consult", () => {
  let stream: StreamSseOptions;
  let finish: () => void;
  let fail: (error: Error) => void;
  const send = (event: string, data: unknown) => stream.onEvent({ event, data: JSON.stringify(data) });

  beforeEach(() => {
    vi.mocked(streamSse).mockReset().mockImplementation((_path, options) => {
      stream = options;
      return new Promise((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("says what is missing while no model is set up", () => {
    show({ capability: { status: "missing", detail: "Set ANTHROPIC_API_KEY in the environment ctxfile starts in." } });
    expect(screen.getByText("Set ANTHROPIC_API_KEY in the environment ctxfile starts in.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ask" })).not.toBeInTheDocument();
  });

  it("asks for the user's OK before any question can be sent", () => {
    show({ capability: { status: "needs_ok", detail: "needs your OK" }, settings: SETTINGS });
    expect(screen.getByText(SETTINGS.asks[0]!)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow for this project" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ask" })).not.toBeInTheDocument();
  });

  it("puts a suggestion into the question field", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /riskiest part/ }));
    expect(screen.getByRole("textbox", { name: "Consult question" })).toHaveValue("What is the riskiest part of the current diff, and why?");
    expect(streamSse).not.toHaveBeenCalled();
  });

  it("shows who is asked, each answer as it comes, and who could not answer", async () => {
    show();
    ask();
    expect(streamSse).toHaveBeenCalledWith("/api/internal/consult", expect.objectContaining({ method: "POST", body: { question: "Which database?" } }));
    send("provider:start", { provider: "anthropic" });
    send("provider:start", { provider: "openai" });
    expect(await screen.findAllByText("Waiting for the answer…")).toHaveLength(2);
    send("provider:answer", { provider: "anthropic", answer: "Use **SQLite**.", error: null });
    expect(await screen.findByText("SQLite")).toBeInTheDocument();
    expect(screen.getAllByText("Waiting for the answer…")).toHaveLength(1);
    send("provider:answer", { provider: "openai", answer: null, error: "did not accept the key" });
    expect(await screen.findByText("This model did not accept the key.")).toBeInTheDocument();
    send("diff", { diff: "Consulted 2 provider(s): 1 answered, 1 failed.\n\nAnswers side-by-side:\n\n### anthropic", answers: [] });
    expect(await screen.findByText(/1 answered, 1 failed/)).toBeInTheDocument();
    expect(screen.queryByText(/side-by-side/)).not.toBeInTheDocument();
    finish();
    await waitFor(() => expect(screen.getByRole("button", { name: "Ask" })).toBeEnabled());
  });

  it("says what goes along with a question, and promises nothing that doesn't", () => {
    show();
    expect(screen.getByText(/this project's key files and git state, as they are now/i)).toHaveTextContent(/chats and memory stay here/i);
    expect(document.body).not.toHaveTextContent(/snapshot/i);
    fireEvent.click(screen.getByRole("button", { name: /not committed yet/ }));
    expect(screen.getByRole("textbox", { name: "Consult question" })).toHaveValue("Summarise what is not committed yet in three bullets.");
  });

  it("lists the same model at two addresses twice, each with its own answer", async () => {
    const problems = vi.spyOn(console, "error").mockImplementation(() => {});
    show({ providers: [{ type: "ollama", model: "llama" }, { type: "ollama", model: "llama" }] });
    expect(screen.getAllByText("· llama")).toHaveLength(2);
    expect(problems).not.toHaveBeenCalled();
    ask();
    send("provider:start", { provider: "ollama/llama (localhost:1)" });
    send("provider:start", { provider: "ollama/llama (localhost:2)" });
    send("provider:answer", { provider: "ollama/llama (localhost:1)", answer: "Yes.", error: null });
    send("provider:answer", { provider: "ollama/llama (localhost:2)", answer: "No.", error: null });
    expect(await screen.findByText("Yes.")).toBeInTheDocument();
    expect(await screen.findByText("No.")).toBeInTheDocument();
  });

  it("stops asking on request", async () => {
    show();
    ask();
    send("provider:start", { provider: "anthropic" });
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(stream.signal?.aborted).toBe(true);
    expect(await screen.findByText("Stopped before an answer came.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask" })).toBeEnabled();
  });

  it("shows what the server says went wrong, never a raw error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { onServerGone } = show();
    ask();
    send("error", { message: "The models could not be asked. Try again." });
    finish();
    expect(await screen.findByRole("alert")).toHaveTextContent("The models could not be asked. Try again.");
    ask("Again?");
    fail(new TypeError("Cannot read properties of undefined"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The question could not be sent. Try again."));
    ask("And again?");
    fail(new ServerGoneError());
    await waitFor(() => expect(onServerGone).toHaveBeenCalledOnce());
  });
});
