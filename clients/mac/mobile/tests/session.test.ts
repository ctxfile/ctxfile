import type { Socket } from "../src/remote/remote";
import { Session, type SoundPort } from "../src/remote/session";
import type { SoundOptions } from "../src/remote/sound";
import { Computer, pairing, state } from "./support/computer";

const typed = { ...state().provider, id: "practice", label: "Practice", typed: true };
const other = { ...state().provider, id: "openai", label: "OpenAI" };
let computer: Computer;
let restore: () => void;
let session: Session;
let sound: jest.Mocked<Pick<SoundPort, "allowed" | "start" | "stop">> & SoundPort;

beforeEach(() => {
  jest.useFakeTimers();
  computer = new Computer();
  restore = computer.install();
  sound = {
    muted: false,
    allowed: jest.fn(() => Promise.resolve(true)),
    start: jest.fn<void, [SoundOptions]>(),
    stop: jest.fn(),
    play: jest.fn(),
    clear: jest.fn(),
    levels: () => ({ you: 0, voice: 0 }),
  };
  session = new Session({ pairing, phone: "iPhone", sound, open: (url) => new WebSocket(url) as unknown as Socket, nonce: () => "n".repeat(32) });
});
afterEach(() => {
  session.close();
  restore();
  jest.useRealTimers();
});

const pass = (milliseconds: number) => jest.advanceTimersByTimeAsync(milliseconds);
async function join(view = state()) {
  computer.view = view;
  session.open();
  await pass(0);
  expect(session.getSnapshot().link).toBe("joined");
}
async function converse(change: Parameters<Computer["talk"]>[0] = {}) {
  await session.begin();
  computer.talk(change);
  expect(session.getSnapshot().talking).toBe(true);
}
/** The connection breaks, and the next one gets a new name on the computer, as it always does. */
async function reconnect() {
  computer.drop();
  computer.id = "phone-2";
  await pass(500);
  expect(session.getSnapshot()).toMatchObject({ link: "joined", id: "phone-2" });
}

describe("picking up again after a short drop", () => {
  it("carries on by itself, and stays muted if it was", async () => {
    await join();
    await converse();
    session.mute(true);
    computer.view = state();
    await reconnect();
    expect(computer.commands()).toEqual(["start", "mute", "start", "mute"]);
    computer.talk();
    expect(session.getSnapshot().talking).toBe(true);
    expect(sound.muted).toBe(true);
  });
  it.each(["muted", "asleep"] as const)("doesn’t after the user told the voice to be quiet: %s", async (how) => {
    await join();
    await converse();
    // The state that says so comes a moment later, and never arrives here.
    computer.send({ type: "rest", how });
    expect(session.getSnapshot().talking).toBe(false);
    expect(sound.stop).toHaveBeenCalled();
    computer.view = state();
    await reconnect();
    expect(computer.commands()).toEqual(["start"]);
    await converse();
  });
  it("takes over from its own old connection, which the computer hasn’t given up yet", async () => {
    await join();
    await converse();
    await reconnect();
    expect(computer.commands()).toEqual(["start", "start"]);
    computer.talk();
    expect(session.getSnapshot().talking).toBe(true);
  });
  it.each([
    ["the Mac", { id: "mac", kind: "mac" as const, name: "Studio" }],
    ["another phone that got the old name after a restart", { id: "phone-1", kind: "phone" as const, name: "Pixel 11" }],
  ])("leaves the conversation to %s", async (_who, other) => {
    await join();
    await converse();
    computer.view = state({ phase: "listening", floor: other.id, screens: [other] });
    await reconnect();
    computer.show({ phase: "idle", floor: undefined });
    expect(computer.commands()).toEqual(["start"]);
    expect(session.getSnapshot().talking).toBe(false);
  });
});

describe("which voice service hears it", () => {
  const start = { type: "start", provider: "grok" };
  const setup = { type: "setup", on: true, hears: false };
  const text = { type: "text", text: "Hey Claude", provider: "grok" };
  it.each([
    ["a tap", () => session.begin(), [start]],
    ["a message", () => session.say("Hey Claude"), [start, text]],
    ["setup", () => session.setUp(), [setup, start]],
  ])("is the one shown at the time of %s, also when it changes during the system’s question", async (_what, act, sent) => {
    let allow: (yes: boolean) => void = () => undefined;
    sound.allowed.mockImplementationOnce(() => new Promise((resolve) => (allow = resolve)));
    await join();
    const acting = act();
    computer.show({ provider: other });
    expect(session.getSnapshot().voice?.provider.id).toBe("openai");
    allow(true);
    await acting;
    // The computer refuses this, and says which one it is now.
    expect(computer.received).toEqual(sent);
  });
  it("is nobody’s choice when none was shown yet", async () => {
    let allow: (yes: boolean) => void = () => undefined;
    sound.allowed.mockImplementationOnce(() => new Promise((resolve) => (allow = resolve)));
    session.open();
    const beginning = session.begin();
    await pass(0);
    expect(session.getSnapshot().link).toBe("joined");
    allow(true);
    await beginning;
    expect(computer.received).toEqual([]);
  });
  it("is named for a message in a running conversation too", async () => {
    await join();
    await converse();
    await session.say("Hey Claude");
    expect(computer.received).toEqual([start, text]);
  });
  it("is named when a conversation picks up again, because it can change just then", async () => {
    await join();
    await converse();
    session.mute(true);
    computer.view = state();
    await reconnect();
    expect(computer.received.slice(2)).toEqual([start, { type: "mute", on: true }]);
  });
  it.each([
    ["nobody", state({ provider: other })],
    ["its own old connection", state({ provider: other, phase: "listening", floor: "phone-1", screens: [{ id: "phone-1", kind: "phone", name: "iPhone" }] })],
  ])("isn’t changed by picking up again, whoever holds the conversation: %s", async (_who, view) => {
    await join();
    await converse();
    computer.view = view;
    await reconnect();
    expect(computer.commands()).toEqual(["start"]);
    expect(session.getSnapshot().talking).toBe(false);
  });
});

describe("an answer that comes too late", () => {
  it("ends the conversation nobody waits for any more, and says so", async () => {
    await join();
    await session.begin();
    await pass(6_000);
    computer.talk();
    expect(computer.commands()).toEqual(["start", "stop"]);
    expect(sound.start).not.toHaveBeenCalled();
    expect(session.getSnapshot()).toMatchObject({ talking: false, problem: "late" });
    await converse();
    expect(session.getSnapshot().problem).toBeUndefined();
  });
  it("also when something else arrived in between", async () => {
    await join();
    await session.begin();
    await pass(6_000);
    computer.show({ project: "/Users/someone/projects/shop" });
    expect(session.getSnapshot().problem).toBeUndefined();
    computer.talk();
    expect(computer.commands()).toEqual(["start", "stop"]);
    expect(session.getSnapshot().problem).toBe("late");
  });
  it("isn’t expected any more once the computer said why it can’t start", async () => {
    await join();
    await session.begin();
    computer.show({ notice: "Add a voice key first." });
    await pass(6_000);
    computer.talk({ notice: undefined });
    expect(computer.commands()).toEqual(["start"]);
    expect(session.getSnapshot()).toMatchObject({ talking: false, problem: undefined });
  });
  it("is still expected when all it said is from before the tap", async () => {
    const notice = "The connection to the voice service was lost.";
    await join(state({ notice }));
    await session.begin();
    computer.show({ notice });
    await pass(6_000);
    computer.talk({ notice: undefined });
    expect(computer.commands()).toEqual(["start", "stop"]);
    expect(session.getSnapshot().problem).toBe("late");
  });
  it("isn’t a refusal because a warning comes with it", async () => {
    await join();
    await session.begin();
    await pass(6_000);
    computer.talk({ notice: "One of the settings can’t be used." });
    expect(computer.commands()).toEqual(["start", "stop"]);
    expect(session.getSnapshot().problem).toBe("late");
  });
  it("counts for a second tap", async () => {
    await join();
    await session.begin();
    await pass(6_000);
    await session.begin();
    computer.talk();
    expect(session.getSnapshot().talking).toBe(true);
    expect(computer.commands()).toEqual(["start", "start"]);
  });
  it("is fine for a typed message, which needs no microphone", async () => {
    await join(state({ provider: typed }));
    await session.say("Hey Claude");
    await pass(6_000);
    computer.talk();
    expect(computer.commands()).toEqual(["start", "text"]);
    expect(session.getSnapshot()).toMatchObject({ talking: true, problem: undefined });
  });
});

describe("what the computer shared of its memory", () => {
  const map = { points: [{ id: "core", kind: "core" as const, title: "Everything", note: "", place: [0, 0, 0] as [number, number, number], size: 1 }], links: [], reach: 1, hidden: 0 };
  beforeEach(async () => {
    await join();
    session.recall();
    computer.send({ type: "map", map });
    expect(session.getSnapshot().memory?.map).toEqual(map);
  });
  it("is gone once the computer no longer takes this phone’s code", async () => {
    computer.key = "z".repeat(43);
    computer.drop();
    await pass(500);
    expect(session.getSnapshot()).toMatchObject({ link: "refused", memory: undefined });
  });
  it("is gone once the versions no longer fit", async () => {
    computer.version = 99;
    computer.drop();
    await pass(500);
    expect(session.getSnapshot()).toMatchObject({ link: "outdated", memory: undefined });
  });
  it("is gone when the computer stays away, which is all a phone sees when it is shut out there", async () => {
    computer.online = false;
    computer.drop();
    expect(session.getSnapshot().memory?.map).toEqual(map);
    await pass(3_000);
    expect(session.getSnapshot()).toMatchObject({ link: "looking", slow: true, memory: undefined });
  });
  it("stays through a short drop", async () => {
    await reconnect();
    expect(session.getSnapshot().memory?.map).toEqual(map);
  });
});

describe("switching from typing to a voice that listens", () => {
  it("ends the conversation once, with its setup", async () => {
    await join(state({ provider: typed }));
    await session.setUp();
    computer.talk({ setup: { named: false, calls: 0 } });
    computer.show({ provider: state().provider });
    expect(computer.received.slice(2)).toEqual([{ type: "setup", on: false }, { type: "stop" }]);
    expect(session.getSnapshot().talking).toBe(false);
    expect(sound.start).toHaveBeenCalledTimes(1);
  });
});

describe("leaving the app on a phone that cuts the microphone then", () => {
  it("ends a conversation", async () => {
    await join();
    await converse();
    session.leave();
    expect(computer.commands()).toEqual(["start", "stop"]);
  });
  it("takes back a start the computer hasn’t answered", async () => {
    await join();
    await session.begin();
    session.leave();
    computer.talk();
    expect(computer.commands()).toEqual(["start", "stop"]);
    expect(sound.start).not.toHaveBeenCalled();
  });
  it("doesn’t pick up a conversation that was cut off", async () => {
    await join();
    await converse();
    computer.view = state();
    computer.drop();
    session.leave();
    await pass(500);
    expect(session.getSnapshot().link).toBe("joined");
    expect(computer.commands()).toEqual(["start"]);
    session.wake();
    expect(computer.commands()).toEqual(["start"]);
  });
  it("starts nothing when the microphone is allowed after that", async () => {
    let allow: (yes: boolean) => void = () => undefined;
    sound.allowed.mockImplementationOnce(() => new Promise((resolve) => (allow = resolve)));
    await join();
    const beginning = session.begin();
    session.leave();
    allow(true);
    await beginning;
    expect(computer.commands()).toEqual([]);
    session.wake();
    await converse();
  });
  it("starts after the system’s question, which Android also shows in place of the app", async () => {
    let allow: (yes: boolean) => void = () => undefined;
    sound.allowed.mockImplementationOnce(() => new Promise((resolve) => (allow = resolve)));
    await join();
    const beginning = session.begin();
    session.leave();
    session.wake();
    allow(true);
    await beginning;
    expect(computer.commands()).toEqual(["start"]);
  });
  it("says nothing to the computer when nobody was talking", async () => {
    await join();
    session.leave();
    expect(computer.received).toEqual([]);
  });
});
