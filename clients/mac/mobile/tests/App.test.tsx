import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import * as Linking from "expo-linking";
import * as SecureStore from "expo-secure-store";
import { AccessibilityInfo, Appearance, AppState, Keyboard, Linking as Settings, Platform } from "react-native";
import { pairingLink, parsePairing, type MapPoint } from "../../shared/voice";
import { App } from "../src/App";
import type { SoundOptions } from "../src/remote/sound";
import { agents, Computer, job, pairing, state } from "./support/computer";
import { quiet } from "./support/quiet";

const mockSound = {
  muted: false,
  options: undefined as SoundOptions | undefined,
  allowed: jest.fn(() => Promise.resolve(true)),
  start: jest.fn((options: SoundOptions) => void (mockSound.options = options)),
  stop: jest.fn(),
  play: jest.fn(),
  clear: jest.fn(),
  levels: jest.fn(() => ({ you: 0, voice: 0 })),
};
jest.mock("../src/remote/sound", () => ({ Sound: jest.fn(() => mockSound) }));
const mockSaved = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn((name: string) => Promise.resolve(mockSaved.get(name) ?? null)),
  setItemAsync: jest.fn((name: string, value: string) => Promise.resolve(void mockSaved.set(name, value))),
  deleteItemAsync: jest.fn((name: string) => Promise.resolve(void mockSaved.delete(name))),
}));
const mockCamera: { scan?: (event: { data: string }) => void } = {};
jest.mock("expo-camera", () => ({
  useCameraPermissions: jest.fn(),
  CameraView: ({ onBarcodeScanned }: { onBarcodeScanned: (event: { data: string }) => void }) => {
    mockCamera.scan = onBarcodeScanned;
    return null;
  },
}));
const mockLinks: { open?: (event: { url: string }) => void } = {};
jest.mock("expo-linking", () => ({
  getInitialURL: jest.fn(() => Promise.resolve(null)),
  addEventListener: jest.fn((_name: string, listener: (event: { url: string }) => void) => {
    mockLinks.open = listener;
    return { remove: jest.fn() };
  }),
}));

const link = pairingLink(pairing);
let computer: Computer;
let restore: () => void;
let appState: (next: "active" | "background") => Promise<void>;

function camera(granted: boolean, answer = granted) {
  const response = (allowed: boolean) => ({ granted: allowed }) as never;
  const ask = jest.fn(() => Promise.resolve(response(answer)));
  jest.mocked(useCameraPermissions).mockReturnValue([response(granted), ask, ask]);
  return ask;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSaved.clear();
  mockSound.muted = false;
  mockSound.options = undefined;
  computer = new Computer();
  restore = computer.install();
  camera(true);
  // Graphics that never finish starting: the picture stands in for the live scene.
  Object.assign(navigator, { gpu: { requestAdapter: () => new Promise(() => undefined) } });
  const listeners = new Set<(state: string) => void>();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_name, listener) => {
    listeners.add(listener as (state: string) => void);
    return { remove: () => listeners.delete(listener as (state: string) => void) } as never;
  });
  appState = (next) => act(() => listeners.forEach((listener) => listener(next)));
});
afterEach(() => {
  restore();
  jest.restoreAllMocks();
});

/** Opens the app with a computer already paired, and waits until it has answered. */
async function open(view = state()) {
  mockSaved.set("pairing", link);
  computer.view = view;
  await render(<App />);
  if (computer.online) await screen.findByLabelText("Studio, connected");
}
const press = (label: string) => fireEvent.press(screen.getByRole("button", { name: label }));
const change = (update: () => void) => act(update);
const point = (kind: MapPoint["kind"], title: string): MapPoint => ({ id: kind + ":" + title, kind, title, note: "", place: [0, 0, 0], size: 0.2 });
/** Taps to talk, and has the computer go along with it. */
async function converse(view: Partial<ReturnType<typeof state>> = {}) {
  await press("Start talking");
  await waitFor(() => expect(computer.commands()).toEqual(["start"]));
  await change(() => computer.talk(view));
}

describe("pairing", () => {
  it("scans the code, remembers the computer and connects", async () => {
    await render(<App />);
    await screen.findByText("Talk to every agent on your computer.");
    await press("Scan the code");
    await screen.findByText(/Point at the code/);
    await change(() => mockCamera.scan?.({ data: "https://example.com" }));
    expect(screen.getByText(/different kind of code/)).toBeOnTheScreen();
    await change(() => {
      mockCamera.scan?.({ data: link });
      mockCamera.scan?.({ data: link });
    });
    await screen.findByLabelText("Studio, connected");
    expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
    expect(parsePairing(mockSaved.get("pairing") ?? "")).toEqual(pairing);
    expect(computer.tried).toEqual(["ws://192.168.1.5:8791/channel"]);
  });
  it("closes the camera", async () => {
    await render(<App />);
    await screen.findByText("Talk to every agent on your computer.");
    await press("Scan the code");
    await press("Close");
    expect(await screen.findByText("Talk to every agent on your computer.")).toBeOnTheScreen();
  });
  it("asks for the camera, and offers other ways when the answer is no", async () => {
    const ask = camera(false);
    const settings = jest.spyOn(Settings, "openSettings").mockResolvedValue();
    await render(<App />);
    await screen.findByText("Talk to every agent on your computer.");
    await press("Scan the code");
    expect(ask).toHaveBeenCalled();
    await screen.findByText("Turn on the camera");
    await press("Open settings");
    expect(settings).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("Turn on the camera")).toBeNull());
    await press("Scan the code");
    await screen.findByText("Turn on the camera");
    await press("Paste a link");
    expect(screen.getByLabelText("Pairing link")).toBeOnTheScreen();
  });
  it("takes a pasted link, and explains a wrong one", async () => {
    await render(<App />);
    await screen.findByText("Talk to every agent on your computer.");
    await press("Paste a link instead");
    const field = screen.getByLabelText("Pairing link");
    await fireEvent.changeText(field, "ctxfile://pair?v=1");
    await press("Connect");
    expect(screen.getByText(/isn’t a pairing link/)).toBeOnTheScreen();
    await fireEvent.changeText(field, "  " + link + "  ");
    expect(screen.queryByText(/isn’t a pairing link/)).toBeNull();
    await press("Connect");
    await screen.findByLabelText("Studio, connected");
  });
  it("asks before a link from outside connects this phone to anything", async () => {
    const other = pairingLink({ ...pairing, name: "Stranger", at: ["evil.example:1"] });
    await open();
    await change(() => mockLinks.open?.({ url: "ctxfile://something" }));
    expect(screen.queryByText(/Connect to/)).toBeNull();
    await change(() => mockLinks.open?.({ url: other }));
    expect(screen.getByText("Connect to Stranger?")).toBeOnTheScreen();
    expect(computer.tried).toHaveLength(1);
    await press("Not now");
    expect(parsePairing(mockSaved.get("pairing") ?? "")?.name).toBe("Studio");
    expect(computer.tried).toHaveLength(1);
  });
  it("connects from a link that started the app", async () => {
    jest.mocked(Linking.getInitialURL).mockResolvedValueOnce(link);
    await render(<App />);
    await screen.findByText("Connect to Studio?");
    expect(computer.tried).toHaveLength(0);
    await press("Connect");
    await screen.findByLabelText("Studio, connected");
  });
  it("uses new addresses of the same computer right away", async () => {
    await open();
    const moved = { ...pairing, at: ["10.0.0.7:8791"] };
    await change(() => mockLinks.open?.({ url: pairingLink(moved) }));
    await press("Connect");
    await waitFor(() => expect(computer.tried).toEqual(["ws://192.168.1.5:8791/channel", "ws://10.0.0.7:8791/channel"]));
    await screen.findByLabelText("Studio, connected");
    expect(parsePairing(mockSaved.get("pairing") ?? "")).toEqual(moved);
    // Opening the same link again is no reason to hang up.
    await change(() => mockLinks.open?.({ url: pairingLink(moved) }));
    await press("Connect");
    expect(computer.tried).toHaveLength(2);
  });
  it("starts over when the saved computer can't be read", async () => {
    const failure = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error("locked"));
    await render(<App />);
    expect(await screen.findByText("Talk to every agent on your computer.")).toBeOnTheScreen();
    expect(failure).toHaveBeenCalled();
  });
  it("forgets a computer only after asking", async () => {
    await open();
    await press("Settings");
    expect(screen.getByText("Agents can only read files. You can change that on the computer.")).toBeOnTheScreen();
    await press("Forget this computer");
    await press("Keep it");
    expect(mockSaved.has("pairing")).toBe(true);
    await press("Forget this computer");
    await press("Forget Studio");
    expect(await screen.findByText("Talk to every agent on your computer.")).toBeOnTheScreen();
    expect(mockSaved.has("pairing")).toBe(false);
    expect(screen.queryByText("Studio is still saved")).toBeNull();
  });
  it("says when a computer couldn’t be forgotten, and tries again", async () => {
    const failure = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const refuse = () => jest.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(new Error("locked"));
    await open();
    refuse();
    await press("Settings");
    await press("Forget this computer");
    await press("Forget Studio");
    await screen.findByText("Studio is still saved");
    // It hangs up in any case.
    expect(screen.getByText("Talk to every agent on your computer.", { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.queryByLabelText("Studio, connected", { includeHiddenElements: true })).toBeNull();
    expect(failure).toHaveBeenCalledWith("The computer could not be forgotten", expect.any(Error));
    expect(screen.queryByText(/locked/)).toBeNull();
    refuse();
    await press("Try again");
    await screen.findByText("Studio is still saved");
    expect(mockSaved.has("pairing")).toBe(true);
    await press("Try again");
    await waitFor(() => expect(mockSaved.has("pairing")).toBe(false));
    expect(screen.queryByText("Studio is still saved")).toBeNull();
  });
  it("lets go of the question about an old computer once there is another", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    await open();
    jest.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(new Error("locked"));
    await press("Settings");
    await press("Forget this computer");
    await press("Forget Studio");
    await screen.findByText("Studio is still saved");
    await press("Not now");
    expect(screen.queryByText("Studio is still saved")).toBeNull();
    await change(() => mockLinks.open?.({ url: link }));
    await press("Connect");
    await screen.findByLabelText("Studio, connected");
    expect(screen.queryByText("Studio is still saved")).toBeNull();
    expect(mockSaved.has("pairing")).toBe(true);
  });
});

describe("talking", () => {
  it("starts, mutes, interrupts and ends", async () => {
    await open();
    expect(screen.getByText("Say a name and what you need.")).toBeOnTheScreen();
    await press("Start talking");
    expect(mockSound.allowed).toHaveBeenCalled();
    expect(computer.commands()).toEqual(["start"]);
    expect(mockSound.start).not.toHaveBeenCalled();
    await change(() => computer.talk());
    expect(mockSound.start).toHaveBeenCalledTimes(1);
    expect(activateKeepAwakeAsync).toHaveBeenCalled();
    expect(screen.getByText("Listening")).toBeOnTheScreen();

    mockSound.options?.capture?.(new Uint8Array([1, 2]));
    expect(computer.audio.map((chunk) => [...chunk])).toEqual([[1, 2]]);
    await change(() => computer.send(new Uint8Array([3, 4])));
    expect(mockSound.play).toHaveBeenCalledTimes(1);

    await press("Mute");
    expect(mockSound.muted).toBe(true);
    await change(() => computer.show({ muted: true }));
    expect(screen.getByText("Muted")).toBeOnTheScreen();
    await press("Unmute");
    await change(() => computer.show({ muted: false, phase: "speaking" }));
    expect(computer.received.filter(({ type }) => type === "mute")).toEqual([{ type: "mute", on: true }, { type: "mute", on: false }]);

    await press("Interrupt");
    expect(mockSound.clear).toHaveBeenCalled();
    expect(computer.commands().at(-1)).toBe("interrupt");
    await press("End");
    expect(computer.commands().at(-1)).toBe("stop");
    await change(() => computer.show({ phase: "idle", floor: undefined }));
    expect(mockSound.stop).toHaveBeenCalled();
    expect(deactivateKeepAwake).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start talking" })).toBeOnTheScreen();
  });
  it("never records because the computer says so", async () => {
    await open();
    await change(() => computer.talk());
    expect(mockSound.start).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start talking" })).toBeOnTheScreen();
    // A conversation that was typed doesn't turn into one that listens.
    const provider = state().provider;
    await change(() => computer.show({ phase: "idle", floor: undefined, provider: { ...provider, typed: true } }));
    await press("Start");
    await change(() => computer.talk());
    expect(mockSound.start).toHaveBeenCalledTimes(1);
    await change(() => computer.show({ provider }));
    expect(mockSound.start).toHaveBeenCalledTimes(1);
    expect(mockSound.stop).toHaveBeenCalled();
    expect(computer.commands()).toEqual(["start", "stop"]);
  });
  it("stays muted when the computer says it isn't", async () => {
    await open();
    await converse();
    await press("Mute");
    await change(() => computer.show({ muted: false }));
    expect(mockSound.muted).toBe(true);
    expect(screen.getByText("Muted")).toBeOnTheScreen();
    await press("Unmute");
    expect(mockSound.muted).toBe(false);
  });
  it("interrupts with a tap on the scene, but not with a drag", async () => {
    await open();
    await converse({ phase: "speaking" });
    const scene = screen.getByTestId("scene", { includeHiddenElements: true });
    const at = (pageX: number, pageY: number) => ({ nativeEvent: { pageX, pageY } });
    await fireEvent(scene, "responderGrant", at(100, 100));
    await fireEvent(scene, "responderMove", at(180, 100));
    await fireEvent(scene, "responderMove", at(100, 100));
    await fireEvent(scene, "responderRelease", at(100, 100));
    expect(computer.commands()).not.toContain("interrupt");
    await fireEvent(scene, "responderGrant", at(100, 100));
    await fireEvent(scene, "responderRelease", at(100, 100));
    expect(computer.commands()).toContain("interrupt");
    await change(() => computer.show({ phase: "listening" }));
    await fireEvent(scene, "responderGrant", at(100, 100));
    await fireEvent(scene, "responderRelease", at(100, 100));
    expect(computer.commands().filter((type) => type === "interrupt")).toHaveLength(1);
  });
  it("explains what to do without the microphone", async () => {
    mockSound.allowed.mockResolvedValue(false);
    const settings = jest.spyOn(Settings, "openSettings").mockResolvedValue();
    await open();
    await press("Start talking");
    await screen.findByText("Turn on the microphone");
    expect(computer.commands()).toEqual([]);
    await press("Not now");
    expect(screen.queryByText("Turn on the microphone")).toBeNull();
    await press("Start talking");
    await screen.findByText("Turn on the microphone");
    await press("Open settings");
    expect(settings).toHaveBeenCalled();
    mockSound.allowed.mockResolvedValue(true);
  });
  it("ends the conversation when a call takes the sound, and can start again", async () => {
    await open();
    await converse();
    await change(() => mockSound.options?.lost());
    expect(computer.commands()).toEqual(["start", "stop"]);
    expect(screen.getByText("The conversation stopped")).toBeOnTheScreen();
    await press("Start again");
    await waitFor(() => expect(computer.commands()).toEqual(["start", "stop", "start"]));
    expect(screen.queryByText("The conversation stopped")).toBeNull();
  });
  it("moves a conversation over from the Mac", async () => {
    const screens = [{ id: "mac", kind: "mac" as const, name: "Studio" }, { id: "phone-1", kind: "phone" as const, name: "iPhone" }];
    await open(state({ phase: "listening", floor: "mac", screens }));
    expect(mockSound.start).not.toHaveBeenCalled();
    await press("Move here from Studio");
    expect(computer.commands()).toEqual(["start"]);
  });
  it("types instead of talking when the computer uses Practice", async () => {
    const provider = { ...state().provider, label: "Practice", typed: true };
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    await open(state({ provider }));
    await press("Claude, ready");
    await press("Message Claude");
    expect(screen.queryByRole("header", { name: "Claude" })).toBeNull();
    const field = screen.getByLabelText("Message");
    expect(field.props).toMatchObject({ defaultValue: "Hey Claude, ", autoFocus: true });
    await fireEvent.changeText(field, "   ");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await fireEvent.changeText(field, "Hey Claude, check the cart");
    expect(dismiss).not.toHaveBeenCalled();
    await press("Send");
    expect(dismiss).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(computer.received).toEqual([{ type: "start", provider: "grok" }, { type: "text", text: "Hey Claude, check the cart", provider: "grok" }]));
    expect(mockSound.allowed).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Message").props).toMatchObject({ defaultValue: "", autoFocus: false });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await change(() => computer.talk());
    expect(mockSound.options?.capture).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Mute" })).toBeNull();
    await fireEvent.changeText(screen.getByLabelText("Message"), "What’s everyone working on?");
    await fireEvent(screen.getByLabelText("Message"), "submitEditing");
    await waitFor(() => expect(computer.commands()).toEqual(["start", "text", "text"]));
  });
  it("keeps a message that is too long to send, and says so", async () => {
    await open(state({ provider: { ...state().provider, label: "Practice", typed: true } }));
    const field = screen.getByLabelText("Message");
    await fireEvent.changeText(field, "a".repeat(6_001) + "  ");
    expect(screen.getByText("This message is too long to send.")).toBeOnTheScreen();
    expect(screen.getByText("Take out 1 character.")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await fireEvent(field, "submitEditing");
    expect(computer.received).toEqual([]);
    expect(screen.getByLabelText("Message")).toBe(field);
    await fireEvent.changeText(field, "a".repeat(7_234));
    expect(screen.getByText("Take out 1,234 characters.")).toBeOnTheScreen();
    await fireEvent.changeText(field, " " + "a".repeat(6_000) + " ");
    expect(screen.queryByText("This message is too long to send.")).toBeNull();
    await press("Send");
    await waitFor(() => expect(computer.received.at(-1)).toEqual({ type: "text", text: "a".repeat(6_000), provider: "grok" }));
    expect(screen.getByLabelText("Message").props).toMatchObject({ defaultValue: "" });
  });
  it("never writes into the message while someone types, which loses fast typing on a busy phone", async () => {
    await open(state({ provider: { ...state().provider, label: "Practice", typed: true } }));
    const field = screen.getByLabelText("Message");
    await fireEvent.changeText(field, "Hey Cl");
    await change(() => computer.show({ jobs: [job()] }));
    expect(screen.getByLabelText("Message")).toBe(field);
    expect(field.props).toMatchObject({ defaultValue: "" });
    expect(field.props.value).toBeUndefined();
    await fireEvent.changeText(field, "Hey Claude, what’s left?");
    await press("Send");
    await waitFor(() => expect(computer.received).toEqual([{ type: "start", provider: "grok" }, { type: "text", text: "Hey Claude, what’s left?", provider: "grok" }]));
  });
  it("points to the computer when there is no voice key", async () => {
    await open(state({ provider: { ...state().provider, ready: false } }));
    expect(screen.getByText("Add a voice key on Studio.")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Start talking" })).toBeDisabled();
  });
  it("shows a message from the computer until it is put away, and a new one after that", async () => {
    await open(state({ notice: "Voice paused after a quiet spell. Tap to continue." }));
    await press("Dismiss message");
    expect(screen.queryByText(/Voice paused/)).toBeNull();
    await change(() => computer.show({ notice: "The voice key wasn’t accepted. Check it in voice settings." }));
    expect(screen.getByText(/wasn’t accepted/)).toBeOnTheScreen();
  });
  it("shows the same message again when it happens again", async () => {
    const notice = "The voice key wasn’t accepted. Check it in voice settings.";
    await open();
    await converse();
    await change(() => computer.show({ phase: "idle", floor: undefined, notice }));
    await press("Dismiss message");
    // Hearing about it once more is not another time.
    await change(() => computer.show({ jobs: [job()] }));
    expect(screen.queryByText(notice)).toBeNull();
    await press("Start talking");
    await change(() => computer.show({ notice }));
    expect(screen.getByText(notice)).toBeOnTheScreen();
  });
  it("shows a refused name each time it is refused", async () => {
    const notice = "Grok is already an agent’s name. Pick another one.";
    await open(state({ name: "ctxfile", preferences: {} }));
    const refused = async () => {
      await press("Settings");
      await press("Your voice agent: ctxfile");
      await fireEvent.changeText(screen.getByLabelText("Name"), "Grok");
      await press("Save name");
      await change(() => computer.show({ notice }));
      expect(screen.getByText(notice)).toBeOnTheScreen();
      await press("Dismiss message");
      expect(screen.queryByText(notice)).toBeNull();
    };
    await refused();
    await refused();
  });
});

describe("agents at work", () => {
  it("shows who does what, stops a job and puts a result away", async () => {
    const team = job({ kind: "team", lead: "grok", agents: ["grok", "chatgpt"], task: "Name the project", access: "edit" });
    const busy = agents({ grok: { job: "j1", with: ["chatgpt"], step: "Comparing names" }, chatgpt: { job: "j1", with: ["grok"] }, muse: { availability: "signIn" } });
    await open(state({ jobs: [team], agents: busy }));
    expect(screen.getByText("Grok with ChatGPT")).toBeOnTheScreen();
    expect(screen.getByText("Grok: Comparing names")).toBeOnTheScreen();
    expect(screen.getByText("Can change files")).toBeOnTheScreen();
    expect(screen.getByLabelText("Grok, Working")).toBeOnTheScreen();
    expect(screen.getByLabelText("ChatGPT, Working")).toBeOnTheScreen();
    expect(screen.getByLabelText("Muse, Needs sign-in")).toBeOnTheScreen();
    await press("Stop Grok with ChatGPT");
    expect(computer.received).toEqual([{ type: "cancel", job: "j1" }]);
    await change(() => computer.show({ agents: agents(), jobs: [{ ...team, state: "done", excerpt: "Call it Basket." }] }));
    expect(screen.getByText("Call it Basket.")).toBeOnTheScreen();
    expect(Haptics.notificationAsync).toHaveBeenCalledWith("success");
    await press("Dismiss result");
    expect(screen.queryByText("Call it Basket.")).toBeNull();
  });
  it("shows new work that got the number of a result put away before the computer started again", async () => {
    const old = job({ id: "job-1", state: "done", startedAt: 1_000, endedAt: 2_000, excerpt: "Old result." });
    await open(state({ jobs: [old] }));
    await press("Dismiss result");
    await change(() => computer.show({ jobs: [{ ...old }] }));
    expect(screen.queryByText("Old result.")).toBeNull();
    await change(() => computer.show({ jobs: [{ ...old, startedAt: 9_000, endedAt: 9_500, excerpt: "New result." }] }));
    expect(screen.getByText("New result.")).toBeOnTheScreen();
  });
  it("doesn’t show another discussion in the place of the one that was open", async () => {
    const said = (text: string) => ({ status: "", open: false, stands: [], turns: [{ agent: "claude" as const, round: 0, text }] });
    const old = job({ id: "job-1", state: "done", startedAt: 1_000, endedAt: 2_000, agents: ["claude", "grok"], discussion: said("Keep it small.") });
    await open(state({ jobs: [old] }));
    await press("Read the discussion");
    expect(screen.getByText("Keep it small.")).toBeOnTheScreen();
    await change(() => computer.show({ jobs: [{ ...old, startedAt: 9_000, endedAt: 9_500, discussion: said("Something else.") }] }));
    expect(screen.queryByText("Something else.")).toBeNull();
  });
  it("credits each agent with its model as it answers", async () => {
    const team = job({ kind: "team", lead: "claude", agents: ["claude", "chatgpt"] });
    await open(state({ jobs: [team] }));
    await change(() => computer.show({ jobs: [{ ...team, replies: [{ agent: "chatgpt", model: "GPT-9", ms: 5200, failed: false }] }] }));
    expect(screen.getByText("ChatGPT with GPT-9, 5 s")).toBeOnTheScreen();
  });

  it("follows a discussion, and lets you end it", async () => {
    const turns = [
      { agent: "claude" as const, model: "Opus 9", round: 0, text: "Keep it in memory." },
      { round: 0, text: "It has to be free." },
      { agent: "chatgpt" as const, round: 1, text: "Deploys worry me.", stand: "Still open: deploys" },
    ];
    const going = {
      status: "Answering each other, round 1 of 2",
      open: true,
      stands: [{ agent: "claude" as const, text: "Answering ChatGPT" }, { agent: "chatgpt" as const, text: "Still open: deploys" }],
      turns: [],
    };
    const team = job({ kind: "team", lead: "claude", agents: ["claude", "chatgpt"], task: "Pick a cache", discussion: going, replies: [{ agent: "claude", model: "Opus 9", ms: 900, failed: false }] });
    await open(state({ jobs: [team] }));
    expect(screen.getByText("Answering each other, round 1 of 2")).toBeOnTheScreen();
    expect(screen.getByText("Claude  Answering ChatGPT")).toBeOnTheScreen();
    // Nothing has been said yet, and credits would only repeat what this shows.
    expect(screen.queryByRole("button", { name: going.status })).toBeNull();
    expect(screen.queryByText("Claude with Opus 9, 1 s")).toBeNull();
    await change(() => computer.show({ jobs: [{ ...team, discussion: { ...going, turns } }] }));
    await press(going.status);
    expect(screen.getByText("Keep it in memory.")).toBeOnTheScreen();
    expect(screen.getByText("Claude  Opus 9")).toBeOnTheScreen();
    expect(screen.getByText("You")).toBeOnTheScreen();
    expect(screen.getByText("Still open: deploys")).toBeOnTheScreen();
    await press("Finish up");
    expect(computer.received).toEqual([{ type: "finish", job: "j1" }]);
    await change(() => computer.show({ jobs: [{ ...team, state: "done", excerpt: "Memory, for now.", discussion: { status: "Agreed after 1 round", open: false, stands: [], turns } }] }));
    expect(screen.getByRole("header", { name: "Final answer" })).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "Finish up" })).toBeNull();
    await press("Done");
    expect(screen.queryByRole("header", { name: "Final answer" })).toBeNull();
    expect(screen.getByRole("button", { name: "Agreed after 1 round" })).toBeOnTheScreen();
    // With nothing to say about how it ended, it can still be read.
    await change(() => computer.show({ jobs: [{ ...team, state: "failed", discussion: { status: "", open: false, stands: [], turns } }] }));
    await press("Read the discussion");
    expect(screen.getByText("Keep it in memory.")).toBeOnTheScreen();
  });

  it("shows which model an agent uses and everything else known about it", async () => {
    const details = {
      model: { id: "opus-9", name: "Opus 9" },
      picked: true,
      version: "2.1.319",
      plan: "Max",
      replies: 2,
      average: 9000,
      last: { task: "Check the tests", failed: false, excerpt: "Looks right." },
    };
    const crew = agents({ claude: { details }, grok: { details: { picked: false, replies: 0, trouble: "update" } }, muse: { availability: "missing" } });
    await open(state({ agents: crew, preferences: { coding: "claude", review: "claude" } }));
    expect(screen.getByText("Opus 9")).toBeOnTheScreen();
    expect(screen.getByLabelText("Grok, Needs an update")).toBeOnTheScreen();
    await press("Claude, ready, Opus 9");
    expect(screen.getByRole("header", { name: "Claude" })).toBeOnTheScreen();
    expect(screen.getByLabelText("Model: Opus 9, The model you picked")).toBeOnTheScreen();
    expect(screen.getByLabelText("Preferred for: coding and reviews")).toBeOnTheScreen();
    expect(screen.getByLabelText("Plan: Max")).toBeOnTheScreen();
    expect(screen.getByLabelText("App version: 2.1.319")).toBeOnTheScreen();
    expect(screen.getByLabelText("This session: 2 replies, about 9 s each")).toBeOnTheScreen();
    expect(screen.getByText("Looks right.")).toBeOnTheScreen();
    // There is nothing to type into when you talk.
    expect(screen.queryByRole("button", { name: "Message Claude" })).toBeNull();
    // It stays current while it is open.
    await change(() => computer.show({ agents: agents({ claude: { details: { ...details, model: { id: "s", name: "Sonnet 9" }, picked: false } } }) }));
    expect(screen.getByLabelText("Model: Sonnet 9, Its default model")).toBeOnTheScreen();
    await press("Done");
    expect(screen.queryByText("Looks right.")).toBeNull();
    await change(() => computer.show({ agents: crew }));
    await press("Grok, Needs an update");
    expect(screen.getByText(/is outdated/)).toBeOnTheScreen();
    expect(screen.getByLabelText("Model: Named with its first reply")).toBeOnTheScreen();
    await press("Done");
    await press("Muse, Not installed");
    expect(screen.getByLabelText("Model: No model yet")).toBeOnTheScreen();
  });

  it("sets who does what on the computer", async () => {
    await open(state({ preferences: { coding: "claude" } }));
    await press("Settings");
    await press("Who does what");
    expect(screen.getByRole("button", { name: "Claude for coding" })).toBeSelected();
    expect(screen.getByRole("button", { name: "Grok for research" })).not.toBeSelected();
    await press("Grok for research");
    await press("Claude for coding");
    expect(computer.received).toEqual([{ type: "prefer", kind: "research", agent: "grok" }, { type: "prefer", kind: "coding" }]);
    expect(Haptics.selectionAsync).toHaveBeenCalled();
    // The computer decides what is saved.
    expect(screen.getByRole("button", { name: "Claude for coding" })).toBeSelected();
    await change(() => computer.show({ preferences: { research: "grok" } }));
    expect(screen.getByRole("button", { name: "Claude for coding" })).not.toBeSelected();
    expect(screen.getByRole("button", { name: "Grok for research" })).toBeSelected();
    await press("Done");
    expect(screen.queryByRole("button", { name: "Grok for research" })).toBeNull();
  });

  it("doesn't offer what an older ctxfile on the computer can't do", async () => {
    await open();
    await press("Settings");
    for (const name of ["Who does what", /^Your voice agent/, /^Set up/]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByText(/use the computer/)).toBeNull();
  });

  it.each([-90_000, 0, 90_000])("times work by the computer's clock when it is %d ms ahead", async (ahead) => {
    computer.ahead = ahead;
    await open(state({ jobs: [job({ startedAt: Date.now() + ahead - 65_000 })] }));
    expect(screen.getByText(/^1:0[5-9]$/)).toBeOnTheScreen();
  });

  it("feels different when work fails, and says nothing about old results", async () => {
    await open(state({ jobs: [job({ state: "done", excerpt: "Old." })] }));
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();
    await change(() => computer.show({ jobs: [job({ id: "j2" })] }));
    await change(() => computer.show({ jobs: [job({ id: "j2", state: "failed", excerpt: "Claude stopped early." })] }));
    expect(Haptics.notificationAsync).toHaveBeenCalledWith("error");
  });
  it("captions your question, then the reply in its place", async () => {
    const asked = { id: 1, who: "you" as const, text: "Hey Claude", final: true };
    await open(state({ lines: [asked] }));
    expect(screen.getByLabelText("You said: Hey Claude")).toBeOnTheScreen();
    await change(() => computer.show({ lines: [asked, { id: 2, who: "voice", text: "Claude is on it.", final: false }] }));
    expect(screen.getByLabelText("ctxfile said: Claude is on it.")).toBeOnTheScreen();
    expect(screen.queryByLabelText("You said: Hey Claude")).toBeNull();
  });
});

describe("making the voice yours", () => {
  const named = { name: "Jarvis", preferences: {} };

  it("gives the voice a name, and leaves it to the computer to refuse one", async () => {
    await open(state({ name: "ctxfile", preferences: {} }));
    await press("Settings");
    await press("Your voice agent: ctxfile");
    expect(screen.getByLabelText("Name")).toHaveProp("value", "");
    expect(screen.getByRole("button", { name: "Save name" })).toBeDisabled();
    await press("Nova");
    expect(screen.getByLabelText("Name")).toHaveProp("value", "Nova");
    await fireEvent.changeText(screen.getByLabelText("Name"), " Grok ");
    await press("Save name");
    expect(computer.received).toEqual([{ type: "name", name: "Grok" }]);
    expect(screen.queryByLabelText("Name")).toBeNull();
    await change(() => computer.show({ notice: "Grok is already an agent’s name. Pick another one." }));
    expect(screen.getByText(/already an agent’s name/)).toBeOnTheScreen();
    await press("Settings");
    await press("Your voice agent: ctxfile");
    await fireEvent.changeText(screen.getByLabelText("Name"), "Jarvis");
    await fireEvent(screen.getByLabelText("Name"), "submitEditing");
    expect(computer.received.at(-1)).toEqual({ type: "name", name: "Jarvis" });
    await change(() => computer.show({ name: "Jarvis", notice: undefined }));
    await press("Settings");
    await press("Your voice agent: Jarvis");
    expect(screen.getByLabelText("Name")).toHaveProp("value", "Jarvis");
    await press("Close");
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(computer.received).toHaveLength(2);
  });

  it("is set up by talking, and by hand at the same time", async () => {
    await open(state({ name: "ctxfile", preferences: {} }));
    await press("Settings");
    await press("Set up by talking");
    await waitFor(() => expect(computer.received).toEqual([{ type: "setup", on: true, hears: false }, { type: "start", provider: "grok" }]));
    expect(mockSound.allowed).toHaveBeenCalled();
    await change(() => computer.talk({ setup: { named: false, calls: 0 } }));
    await press("Name: not chosen yet");
    await press("Close");
    await press("Who does what: not chosen yet");
    await press("ChatGPT for coding");
    expect(computer.received.at(-1)).toEqual({ type: "prefer", kind: "coding", agent: "chatgpt" });
    await press("Done");
    await change(() => computer.show({ name: "Jarvis", setup: { named: true, calls: 0 }, preferences: { coding: "chatgpt" } }));
    expect(screen.getByRole("button", { name: "Name: Jarvis" })).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Who does what: 1 of 5 chosen" })).toBeOnTheScreen();
    // An agent that waits for an answer gets the room.
    await change(() => computer.show({ request: { id: "r1", agent: "claude", text: "Claude wants to open “https://example.com/”." } }));
    expect(screen.queryByText("Making this voice yours")).toBeNull();
    await change(() => computer.show({ request: undefined }));
    await press("Finish");
    expect(computer.received.at(-1)).toEqual({ type: "setup", on: false });
    await change(() => computer.show({ setup: undefined }));
    expect(screen.queryByText("Making this voice yours")).toBeNull();
  });

  it("starts setup within a conversation, and doesn't leave it open when that ends", async () => {
    await open(state(named));
    await converse();
    await press("Settings");
    await press("Set up by talking");
    expect(computer.commands()).toEqual(["start", "setup"]);
    await change(() => computer.show({ setup: { named: true, calls: 0 } }));
    await press("End");
    expect(computer.received.slice(-2)).toEqual([{ type: "setup", on: false }, { type: "stop" }]);
  });

  it("doesn't start setup without the microphone", async () => {
    mockSound.allowed.mockResolvedValueOnce(false);
    await open(state(named));
    await press("Settings");
    await press("Set up by talking");
    expect(await screen.findByText(/microphone/i)).toBeOnTheScreen();
    expect(computer.received).toEqual([]);
  });

  it("shows whose words are read out", async () => {
    await open(state({ ...named, lines: [{ id: 1, who: "voice", text: "On it.", final: true }] }));
    expect(screen.getByLabelText("Jarvis said: On it.")).toBeOnTheScreen();
  });
});

describe("using the computer", () => {
  const request = { id: "r1", agent: "claude" as const, text: "Claude wants to press “Send” in Mail, in the window “New message”, with “Hello” in “Message”." };

  it.each([
    ["Allow", true],
    ["Don’t allow", false],
  ])("shows all that an agent asks for, and answers with “%s”", async (label, allow) => {
    const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility");
    await open(state({ control: true, jobs: [job({ access: "control" })] }));
    expect(screen.getByText("Can use the computer")).toBeOnTheScreen();
    await change(() => computer.show({ request }));
    expect(screen.getByText(request.text)).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledWith("Claude needs your answer. " + request.text);
    expect(Haptics.notificationAsync).toHaveBeenCalledWith("warning");
    await press(label);
    expect(computer.received).toEqual([{ type: "answer", request: "r1", allow }]);
    await change(() => computer.show({ request: undefined }));
    expect(screen.queryByText(request.text)).toBeNull();
  });

  it("says when there is more to read than fits", async () => {
    await open(state({ request }));
    const words = screen.getByText(request.text).parent?.parent;
    if (!words) throw new Error("The words aren’t in a scroll view");
    expect(screen.queryByText("Scroll to read all of it")).toBeNull();
    await fireEvent(words, "contentSizeChange", 300, 5000);
    expect(screen.getByText("Scroll to read all of it")).toBeOnTheScreen();
  });

  it("answers the request on screen, not the one before", async () => {
    await open(state({ request }));
    await change(() => computer.show({ request: { ...request, id: "r2", text: "Claude wants to open “https://example.com/”." } }));
    await press("Allow");
    expect(computer.received).toEqual([{ type: "answer", request: "r2", allow: true }]);
  });

  it("says whether agents may, and that only the computer can change it", async () => {
    await open(state({ control: false }));
    await press("Settings");
    expect(screen.getByText("Agents can’t use the computer. You can change that there.")).toBeOnTheScreen();
    await change(() => computer.show({ control: true }));
    expect(screen.getByText(/ask before anything that counts/)).toBeOnTheScreen();
  });
});

describe("light and dark", () => {
  it("follows the choice made here, and keeps it", async () => {
    const wear = jest.spyOn(Appearance, "setColorScheme");
    await open();
    expect(wear).toHaveBeenLastCalledWith("auto");
    await press("Settings");
    expect(screen.getByRole("radio", { name: "Automatic" })).toBeChecked();
    for (const [name, theme] of [["Dark", "dark"], ["Light", "light"]] as const) {
      await fireEvent.press(screen.getByRole("radio", { name }));
      expect(wear).toHaveBeenLastCalledWith(theme);
      expect(mockSaved.get("theme")).toBe(theme);
      expect(screen.getByRole("radio", { name })).toBeChecked();
    }
    expect(screen.getByRole("radio", { name: "Dark" })).not.toBeChecked();
    expect(Haptics.selectionAsync).toHaveBeenCalledTimes(2);
  });

  it("puts the saved look on before the first picture", async () => {
    const wear = jest.spyOn(Appearance, "setColorScheme");
    mockSaved.set("theme", "dark");
    await open();
    expect(wear.mock.calls).toEqual([["dark"]]);
  });

  it("changes when the user asks the voice for it", async () => {
    const wear = jest.spyOn(Appearance, "setColorScheme");
    await open();
    await change(() => computer.send({ type: "theme", theme: "dark" }));
    expect(wear).toHaveBeenLastCalledWith("dark");
    expect(mockSaved.get("theme")).toBe("dark");
    // Nothing this version doesn't know.
    await change(() => computer.send({ type: "theme", theme: "neon" }));
    expect(wear).toHaveBeenLastCalledWith("dark");
  });
});

describe("the connection", () => {
  it("works without the live scene", async () => {
    const failure = jest.spyOn(console, "error").mockImplementation(() => undefined);
    Object.assign(navigator, { gpu: { requestAdapter: () => Promise.resolve(null) } });
    await open();
    expect(failure).toHaveBeenCalledWith("The scene could not start", expect.any(Error));
    await press("Start talking");
    expect(computer.commands()).toEqual(["start"]);
  });
  it.each([
    ["can’t start", () => Promise.resolve(null)],
    ["never finish starting", () => new Promise(() => undefined)],
  ])("names the agents in the picture when graphics %s, so they can be opened", async (_how, requestAdapter) => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    Object.assign(navigator, { gpu: { requestAdapter } });
    jest.useFakeTimers();
    await open();
    await fireEvent(screen.getByTestId("scene", { includeHiddenElements: true }), "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } } });
    await act(() => jest.advanceTimersByTimeAsync(100));
    const spot = (name: string) => {
      const label = screen.getByRole("button", { name: name + ", ready" }).parent;
      const { value } = label?.props.jestAnimatedStyle as { value: { opacity: number; transform: [{ translateX: number }, { translateY: number }] } };
      const { opacity, transform } = value;
      expect(opacity).toBe(1);
      return { x: transform[0].translateX + 56, y: transform[1].translateY };
    };
    const [left, middle, right] = [spot("ChatGPT"), spot("Gemini"), spot("Muse")];
    expect(middle.x).toBeCloseTo(200, 0);
    expect(left.x + right.x).toBeCloseTo(400, 0);
    expect(left.x).toBeGreaterThan(20);
    expect(middle.y).toBeLessThan(left.y);
    expect(left.y).toBeLessThan(400);
    await press("Claude, ready");
    expect(screen.getByRole("header", { name: "Claude" })).toBeOnTheScreen();
    jest.useRealTimers();
  });
  it("explains what to check when the computer can't be found, and connects once it is there", async () => {
    jest.useFakeTimers();
    computer.online = false;
    await open();
    expect(await screen.findByText("Looking for Studio")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Start talking" })).toBeDisabled();
    await act(() => jest.advanceTimersByTimeAsync(4_000));
    expect(screen.getByText(/same Wi-Fi/)).toBeOnTheScreen();
    await press("Settings");
    expect(screen.getByText("Not connected right now.")).toBeOnTheScreen();
    await press("Done");
    computer.online = true;
    await act(() => jest.advanceTimersByTimeAsync(9_000));
    expect(screen.getByLabelText("Studio, connected")).toBeOnTheScreen();
    jest.useRealTimers();
  });
  it("keeps a message you were typing when the connection drops", async () => {
    jest.useFakeTimers();
    await open(state({ provider: { ...state().provider, label: "Practice", typed: true } }));
    await fireEvent.changeText(screen.getByLabelText("Message"), "Hey Claude, what’s le");
    await change(() => computer.drop());
    expect(screen.queryByLabelText("Message")).toBeNull();
    await act(() => jest.advanceTimersByTimeAsync(9_000));
    expect(screen.getByLabelText("Message").props).toMatchObject({ defaultValue: "Hey Claude, what’s le" });
    await press("Send");
    await waitFor(() => expect(computer.received.at(-1)).toEqual({ type: "text", text: "Hey Claude, what’s le", provider: "grok" }));
    jest.useRealTimers();
  });
  it("keeps TalkBack within the sheet on top", async () => {
    await open();
    const all = { includeHiddenElements: true };
    expect(quiet(screen.getByText("Start talking", all))).toBe(false);
    await press("Settings");
    expect(quiet(screen.getByText("Start talking", all))).toBe(true);
    expect(quiet(screen.getByText("Forget this computer", all))).toBe(false);
    // The computer can replace the code at any time, which opens a second one over the first.
    computer.key = "z".repeat(43);
    await change(() => computer.drop(4401));
    await screen.findByText("This code no longer works");
    expect(quiet(screen.getByText("Forget this computer", all))).toBe(true);
    expect(quiet(screen.getByText("Try again", all))).toBe(false);
  });
  it("keeps TalkBack within a question about a new computer, and within the camera", async () => {
    await open();
    const behind = () => screen.getByText("Start talking", { includeHiddenElements: true });
    await change(() => mockLinks.open?.({ url: pairingLink({ ...pairing, name: "Stranger" }) }));
    expect(quiet(behind())).toBe(true);
    expect(quiet(screen.getByText("Not now"))).toBe(false);
    await press("Not now");
    expect(quiet(behind())).toBe(false);
    computer.key = "z".repeat(43);
    await change(() => computer.drop(4401));
    await screen.findByText("This code no longer works");
    await press("Scan the new code");
    await screen.findByText(/Point at the code/);
    expect(quiet(behind())).toBe(true);
  });
  it("offers to scan again when the code was replaced", async () => {
    computer.key = "z".repeat(43);
    mockSaved.set("pairing", link);
    await render(<App />);
    await screen.findByText("This code no longer works");
    await press("Try again");
    await waitFor(() => expect(computer.tried).toHaveLength(2));
    await screen.findByText("This code no longer works");
    await press("Scan the new code");
    await screen.findByText(/Point at the code/);
    await change(() => mockCamera.scan?.({ data: pairingLink({ ...pairing, key: computer.key }) }));
    await screen.findByLabelText("Studio, connected");
    expect(parsePairing(mockSaved.get("pairing") ?? "")?.key).toBe(computer.key);
  });
  it.each(["the form", "the denied camera", "a pasted link"])("goes back from scanning again without the camera, from %s", async (place) => {
    camera(false);
    computer.key = "z".repeat(43);
    mockSaved.set("pairing", link);
    await render(<App />);
    await screen.findByText("This code no longer works");
    await press("Scan the new code");
    await screen.findByText("Talk to every agent on your computer.");
    if (place === "the denied camera") {
      await press("Scan the code");
      await screen.findByText("Turn on the camera");
      await press("Close");
    }
    if (place === "a pasted link") await press("Paste a link instead");
    await press("Cancel");
    expect(screen.queryByText("Talk to every agent on your computer.")).toBeNull();
    computer.key = pairing.key;
    await press("Try again");
    await screen.findByLabelText("Studio, connected");
  });
  it("offers no way back when there is nothing to go back to", async () => {
    await render(<App />);
    await screen.findByText("Talk to every agent on your computer.");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });
  it("asks for an update when the versions are too far apart", async () => {
    computer.version = 99;
    mockSaved.set("pairing", link);
    await render(<App />);
    await screen.findByText("Update ctxfile");
    computer.version = 1;
    await press("Try again");
    await screen.findByLabelText("Studio, connected");
  });
  it("keeps talking in the background on iPhone, and ends it on Android", async () => {
    await open();
    await converse();
    await appState("background");
    expect(computer.commands()).toEqual(["start"]);
    const system = Platform.OS;
    Platform.OS = "android";
    await appState("background");
    Platform.OS = system;
    expect(computer.commands()).toEqual(["start", "stop"]);
    await appState("active");
    expect(computer.tried).toHaveLength(1);
  });
  it("starts nothing by itself after someone left the app on Android", async () => {
    jest.useFakeTimers();
    const system = Platform.OS;
    Platform.OS = "android";
    try {
      await open();
      await press("Start talking");
      await appState("background");
      expect(computer.commands()).toEqual(["start", "stop"]);
      await appState("active");
      await press("Start talking");
      await change(() => computer.talk());
      computer.view = state();
      await change(() => computer.drop());
      await appState("background");
      await act(() => jest.advanceTimersByTimeAsync(1_000));
      expect(screen.getByLabelText("Studio, connected")).toBeOnTheScreen();
      expect(computer.commands()).toEqual(["start", "stop", "start"]);
    } finally {
      Platform.OS = system;
      jest.useRealTimers();
    }
  });
  it("says when the computer took too long to start, and tries again", async () => {
    jest.useFakeTimers();
    await open();
    await press("Start talking");
    await act(() => jest.advanceTimersByTimeAsync(6_000));
    await change(() => computer.talk());
    expect(screen.getByText("The conversation didn’t start")).toBeOnTheScreen();
    await press("Not now");
    expect(screen.queryByText("The conversation didn’t start")).toBeNull();
    await press("Start talking");
    await act(() => jest.advanceTimersByTimeAsync(6_000));
    await change(() => computer.talk());
    await press("Start again");
    await change(() => computer.talk());
    expect(screen.queryByText("The conversation didn’t start")).toBeNull();
    expect(screen.getByRole("button", { name: "End" })).toBeOnTheScreen();
    jest.useRealTimers();
  });
});

describe("memory", () => {
  it("opens the map over the conversation, with what the computer sends", async () => {
    await open(state({ jobs: [job()] }));
    await press("Memory");
    expect(computer.commands()).toEqual(["map"]);
    await change(() => computer.send({ type: "map", map: { points: [point("core", "Everything"), point("project", "cart")], links: [[0, 1]], reach: 2, hidden: 0 } }));
    expect(screen.getByRole("switch", { name: "1 project" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    // Finished work may have added something.
    await change(() => computer.show({ jobs: [job({ state: "done" })] }));
    expect(computer.commands()).toEqual(["map", "map"]);
    await press("Close memory");
    expect(screen.queryByRole("switch", { name: "1 project" })).toBeNull();
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  });
  it("stops showing memory once it was switched off on the computer", async () => {
    await open();
    await press("Memory");
    await change(() => computer.send({ type: "map", map: { points: [point("core", "Everything"), point("project", "cart")], links: [[0, 1]], reach: 2, hidden: 0 } }));
    await change(() => computer.send({ type: "map", problem: "Saved memory is off for voice." }));
    expect(screen.getByText("Saved memory is off for voice.")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "1 project" })).toBeNull();
  });
  it("makes way for the reason when the computer turns this phone away", async () => {
    await open();
    await press("Memory");
    await change(() => computer.send({ type: "map", map: { points: [point("core", "Everything"), point("project", "cart")], links: [[0, 1]], reach: 2, hidden: 0 } }));
    computer.key = "z".repeat(43);
    await change(() => computer.drop());
    await screen.findByText("This code no longer works");
    expect(screen.queryByRole("switch", { name: "1 project", includeHiddenElements: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close memory", includeHiddenElements: true })).toBeNull();
    // It doesn't open again by itself either.
    computer.key = pairing.key;
    await press("Try again");
    await screen.findByLabelText("Studio, connected");
    expect(screen.queryByRole("button", { name: "Close memory" })).toBeNull();
  });
  it("can’t be opened without the computer", async () => {
    await open();
    computer.online = false;
    await change(() => computer.drop());
    expect(screen.getByRole("button", { name: "Memory" })).toBeDisabled();
  });
});
