import { Platform } from "react-native";
import { AudioContext, AudioManager, AudioRecorder } from "react-native-audio-api";
import { Sound } from "../src/remote/sound";

type Ready = (event: { buffer: { getChannelData: () => Float32Array }; numFrames: number }) => void;
const mockSystem: { interruption?: (event: { type: string }) => void; routeChange?: (event: { reason: string }) => void } = {};
/** What Android says is connected, and what it plays a conversation on. */
const mockRoute = { outputs: [] as string[], current: "" };
const mockContexts: MockContext[] = [];
const mockRecorders: MockRecorder[] = [];
const mockResume = jest.fn(() => Promise.resolve());
const mockStart = jest.fn(() => Promise.resolve<{ status: string; message?: string }>({ status: "success" }));

class MockContext {
  currentTime = 0;
  destination = {};
  onerror: (() => void) | null = null;
  close = jest.fn(() => Promise.resolve());
  resume = mockResume;
  speaker = { connect: jest.fn(), start: jest.fn(), enqueueBuffer: jest.fn(), clearBuffers: jest.fn() };
  constructor(readonly options: object) {
    mockContexts.push(this);
  }
  createBufferQueueSource = () => this.speaker;
  createBuffer = (_channels: number, length: number, rate: number) => ({ length, rate, copyToChannel: jest.fn() });
}
class MockRecorder {
  ready?: Ready;
  failed?: () => void;
  start = mockStart;
  stop = jest.fn(() => Promise.resolve({ status: "success" }));
  clearOnAudioReady = jest.fn();
  clearOnError = jest.fn();
  constructor(readonly options: object) {
    mockRecorders.push(this);
  }
  onError = (listener: () => void) => void (this.failed = listener);
  onAudioReady = (_options: object, listener: Ready) => {
    this.ready = listener;
    return { status: "success" };
  };
}
jest.mock("react-native-audio-api", () => ({
  AudioContext: jest.fn((options: object) => new MockContext(options)),
  AudioRecorder: jest.fn((options: object) => new MockRecorder(options)),
  AudioManager: {
    setSystemOptions: jest.fn(),
    observeAudioInterruptions: jest.fn(),
    setAudioSessionActivity: jest.fn(() => Promise.resolve(true)),
    checkRecordingPermissions: jest.fn(() => Promise.resolve("Undetermined")),
    requestRecordingPermissions: jest.fn(() => Promise.resolve("Granted")),
    getDevicesInfo: jest.fn(() => Promise.resolve({ availableOutputs: mockRoute.outputs.map((category) => ({ id: category, name: category, category })) })),
    getCommunicationDevice: jest.fn(() => Promise.resolve({ id: "now", name: "now", category: mockRoute.current })),
    setCommunicationDevice: jest.fn(() => Promise.resolve()),
    addSystemEventListener: jest.fn((name: "interruption" | "routeChange", listener: () => void) => {
      mockSystem[name] = listener;
      return { remove: jest.fn() };
    }),
  },
}));

const settle = async () => {
  for (let turn = 0; turn < 30; turn++) await Promise.resolve();
};
const speech = new Uint8Array(new Int16Array(2400).fill(12_000).buffer);
const talk = (recorder: MockRecorder | undefined, samples: Float32Array) =>
  recorder?.ready?.({ buffer: { getChannelData: () => samples }, numFrames: samples.length });

let failures: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(AudioManager.setAudioSessionActivity).mockImplementation(() => Promise.resolve());
  jest.mocked(AudioManager.observeAudioInterruptions).mockImplementation(() => undefined);
  mockContexts.length = mockRecorders.length = 0;
  failures = jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => failures.mockRestore());

it("asks for the microphone", async () => {
  const sound = new Sound();
  await expect(sound.allowed()).resolves.toBe(true);
  jest.mocked(AudioManager.requestRecordingPermissions).mockResolvedValueOnce("Denied");
  await expect(sound.allowed()).resolves.toBe(false);
});

it("doesn't ask again once it has the microphone, because Android would hide the app for a moment", async () => {
  jest.mocked(AudioManager.checkRecordingPermissions).mockResolvedValueOnce("Granted");
  await expect(new Sound().allowed()).resolves.toBe(true);
  expect(AudioManager.requestRecordingPermissions).not.toHaveBeenCalled();
});

it("sends the microphone as 24 kHz samples, with the phone's own voice removed", async () => {
  const sound = new Sound();
  const capture = jest.fn();
  sound.start({ capture, lost: jest.fn() });
  await settle();
  expect(AudioRecorder).toHaveBeenCalledWith({ androidInputPreset: "voiceCommunication", iosVoiceProcessing: true });
  expect(jest.mocked(AudioManager.setSystemOptions).mock.calls[0]?.[0]).toMatchObject({ ios: { category: "playAndRecord", mode: "voiceChat" } });
  talk(mockRecorders[0], new Float32Array([0.5, -0.5]));
  expect(capture).toHaveBeenCalledTimes(1);
  expect([...new Int16Array((capture.mock.calls[0] as [Uint8Array<ArrayBuffer>])[0].buffer)]).toEqual([16383, -16383]);
  expect(sound.levels().you).toBeGreaterThan(0.9);
});

it("sends nothing and shows nothing while muted", async () => {
  const sound = new Sound();
  const capture = jest.fn();
  sound.start({ capture, lost: jest.fn() });
  await settle();
  sound.muted = true;
  talk(mockRecorders[0], new Float32Array(100).fill(0.5));
  expect(capture).not.toHaveBeenCalled();
  expect(sound.levels().you).toBe(0);
});

it("never opens the microphone when the person types", async () => {
  const sound = new Sound();
  sound.start({ lost: jest.fn() });
  await settle();
  expect(AudioRecorder).not.toHaveBeenCalled();
  expect(jest.mocked(AudioManager.setSystemOptions).mock.calls[0]?.[0]).toMatchObject({ ios: { category: "playback" } });
  expect(mockContexts[0]?.speaker.start).toHaveBeenCalled();
});

it("keeps the first words while the speaker is still starting", async () => {
  const sound = new Sound();
  sound.play(speech);
  sound.start({ lost: jest.fn() });
  sound.play(speech);
  sound.play(new Uint8Array());
  await settle();
  // The chunk from before the conversation belongs to nobody.
  expect(mockContexts[0]?.speaker.enqueueBuffer).toHaveBeenCalledTimes(1);
  expect(sound.levels().voice).toBeGreaterThan(0.5);
  sound.play(speech);
  expect(mockContexts[0]?.speaker.enqueueBuffer).toHaveBeenCalledTimes(2);
  sound.clear();
  expect(mockContexts[0]?.speaker.clearBuffers).toHaveBeenCalled();
  expect(sound.levels().voice).toBe(0);
});

it("closes everything, even when one part fails to close", async () => {
  const sound = new Sound();
  sound.start({ capture: jest.fn(), lost: jest.fn() });
  await settle();
  mockRecorders[0]?.stop.mockRejectedValueOnce(new Error("stuck"));
  sound.stop();
  await settle();
  expect(mockContexts[0]?.close).toHaveBeenCalled();
  expect(AudioManager.setAudioSessionActivity).toHaveBeenLastCalledWith(false);
  expect(sound.levels()).toEqual({ you: 0, voice: 0 });
  sound.play(speech);
  expect(mockContexts[0]?.speaker.enqueueBuffer).not.toHaveBeenCalled();
});

it("hands the sound back to other apps, after the call session that would keep it", async () => {
  const calls: string[] = [];
  jest.mocked(AudioManager.setAudioSessionActivity).mockImplementation((on) => Promise.resolve(void calls.push("session " + on)));
  jest.mocked(AudioManager.observeAudioInterruptions).mockImplementation((on) => void calls.push("focus " + on));
  const sound = new Sound();
  // Typing uses the speaker too, and pauses other apps just the same.
  sound.start({ lost: jest.fn() });
  await settle();
  expect(calls).toEqual(["focus true", "session true"]);
  sound.stop();
  await settle();
  expect(calls.slice(2)).toEqual(["session false", "focus false"]);
});

it.each(["session", "speaker", "microphone"])("hands the sound back when the %s won't start", async (part) => {
  const lost = jest.fn();
  if (part === "session") jest.mocked(AudioManager.setAudioSessionActivity).mockRejectedValueOnce(new Error("refused"));
  if (part === "speaker") jest.mocked(AudioContext).mockImplementationOnce(() => { throw new Error("no output"); });
  if (part === "microphone") mockStart.mockResolvedValueOnce({ status: "error", message: "busy" });
  new Sound().start({ capture: jest.fn(), lost });
  await settle();
  expect(lost).toHaveBeenCalledTimes(1);
  expect(AudioManager.observeAudioInterruptions).toHaveBeenLastCalledWith(false);
  expect(AudioManager.setAudioSessionActivity).toHaveBeenLastCalledWith(false);
});

it("is only offered to Android versions that can hold a spoken conversation", () => {
  const { expo } = jest.requireActual<{ expo: { plugins: (string | [string, { android?: { minSdkVersion?: number } }])[] } }>("../app.json");
  const build = expo.plugins.find((plugin) => plugin[0] === "expo-build-properties");
  // The audio library refuses a call session before Android 12.
  expect(typeof build === "object" && build[1].android?.minSdkVersion).toBe(31);
});

it("follows the last of several quick taps", async () => {
  const sound = new Sound();
  const lost = jest.fn();
  sound.start({ capture: jest.fn(), lost });
  sound.stop();
  sound.start({ capture: jest.fn(), lost });
  sound.stop();
  await settle();
  expect(mockRecorders.every(({ stop }) => stop.mock.calls.length > 0)).toBe(true);
  expect(mockContexts.every(({ close }) => close.mock.calls.length > 0)).toBe(true);
  sound.start({ capture: jest.fn(), lost });
  await settle();
  expect(mockContexts.at(-1)?.close).not.toHaveBeenCalled();
  expect(lost).not.toHaveBeenCalled();
});

it("says so when a call takes the sound or the microphone fails", async () => {
  const sound = new Sound();
  const lost = jest.fn();
  sound.start({ capture: jest.fn(), lost });
  await settle();
  mockSystem.interruption?.({ type: "ended" });
  expect(lost).not.toHaveBeenCalled();
  mockSystem.interruption?.({ type: "began" });
  expect(lost).toHaveBeenCalledTimes(1);
  mockRecorders[0]?.failed?.();
  expect(lost).toHaveBeenCalledTimes(2);
});

it("lets go of the speaker when the microphone won't start", async () => {
  const sound = new Sound();
  const lost = jest.fn();
  mockStart.mockResolvedValueOnce({ status: "error", message: "busy" });
  sound.start({ capture: jest.fn(), lost });
  await settle();
  expect(lost).toHaveBeenCalledTimes(1);
  expect(mockContexts[0]?.close).toHaveBeenCalled();
  expect(AudioContext).toHaveBeenCalledTimes(1);
});

it.each(["microphone", "keyboard"])("stops everything when the speaker fails, also with only a %s", async (by) => {
  const sound = new Sound();
  const lost = jest.fn(() => sound.stop());
  sound.start({ ...(by === "microphone" ? { capture: jest.fn() } : {}), lost });
  await settle();
  mockContexts[0]?.onerror?.();
  await settle();
  expect(lost).toHaveBeenCalledTimes(1);
  expect(mockContexts[0]?.close).toHaveBeenCalledTimes(1);
  expect(mockRecorders.every(({ stop }) => stop.mock.calls.length > 0)).toBe(true);
  // Closing it can fail in the same way, and by then nobody needs to know.
  mockContexts[0]?.onerror?.();
  expect(lost).toHaveBeenCalledTimes(1);
});

it("notices when the speaker never starts", async () => {
  mockResume.mockRejectedValueOnce(new Error("no output"));
  const lost = jest.fn();
  new Sound().start({ capture: jest.fn(), lost });
  await settle();
  expect(lost).toHaveBeenCalledTimes(1);
  expect(mockContexts[0]?.close).toHaveBeenCalled();
  expect(AudioRecorder).not.toHaveBeenCalled();
});

it("says nothing about a problem that comes after the end", async () => {
  const sound = new Sound();
  const lost = jest.fn();
  sound.start({ capture: jest.fn(), lost });
  await settle();
  sound.stop();
  mockRecorders[0]?.failed?.();
  mockSystem.interruption?.({ type: "began" });
  await settle();
  expect(lost).not.toHaveBeenCalled();
});

describe("where Android plays a conversation", () => {
  const system = Platform.OS;
  const phone = ["Built-in Earpiece", "Built-in Speaker", "Other (18)"];
  beforeEach(() => {
    Platform.OS = "android";
    Object.assign(mockRoute, { outputs: phone, current: "Built-in Speaker" });
    delete mockSystem.routeChange;
  });
  afterEach(() => {
    Platform.OS = system;
  });
  const begin = async () => {
    const sound = new Sound();
    sound.start({ capture: jest.fn(), lost: jest.fn() });
    await settle();
    return sound;
  };
  const asked = () => jest.mocked(AudioManager.setSystemOptions).mock.calls[0]?.[0].android;
  const change = async (outputs: string[], current: string) => {
    Object.assign(mockRoute, { outputs, current });
    mockSystem.routeChange?.({ reason: "NewDeviceAvailable" });
    await settle();
  };

  it("is the loudspeaker when nothing is connected", async () => {
    await begin();
    expect(asked()).toEqual({ mode: "inCommunication", communicationDevice: "speaker" });
  });
  it.each(["Wired Headset", "Wired Headphones", "USB Headset", "Bluetooth SCO", "Bluetooth A2DP", "Bluetooth LE Headset", "Other (23)"])("is never the loudspeaker with this connected: %s", async (device) => {
    mockRoute.outputs = [...phone, device];
    await begin();
    expect(asked()).toEqual({ mode: "inCommunication", communicationDevice: "systemDefault" });
    expect(AudioManager.setCommunicationDevice).not.toHaveBeenCalled();
  });
  it("moves to a headset plugged in later, and back when it is taken off", async () => {
    await begin();
    await change([...phone, "Wired Headset"], "Built-in Speaker");
    expect(jest.mocked(AudioManager.setCommunicationDevice).mock.calls).toEqual([["systemDefault"]]);
    // Hearing about its own change is no reason for another.
    await change([...phone, "Wired Headset"], "Wired Headset");
    await change(phone, "Built-in Earpiece");
    await change(phone, "Built-in Speaker");
    expect(jest.mocked(AudioManager.setCommunicationDevice).mock.calls).toEqual([["systemDefault"], ["speaker"]]);
  });
  it("leaves a Bluetooth headset to the recorder, which opens the link it needs", async () => {
    await begin();
    await change([...phone, "Bluetooth SCO", "Bluetooth A2DP"], "Built-in Speaker");
    await change([...phone, "Bluetooth SCO", "Bluetooth A2DP"], "Bluetooth SCO");
    expect(AudioManager.setCommunicationDevice).not.toHaveBeenCalled();
  });
  it("carries on when the sound can't move", async () => {
    await begin();
    jest.mocked(AudioManager.setCommunicationDevice).mockRejectedValueOnce(new Error("refused"));
    await change([...phone, "Wired Headset"], "Built-in Speaker");
    expect(failures).toHaveBeenCalledWith("The sound could not move", expect.any(Error));
    await change([...phone, "Wired Headset"], "Built-in Speaker");
    expect(AudioManager.setCommunicationDevice).toHaveBeenCalledTimes(2);
  });
  it("chooses nothing once the conversation is over, or Android would keep it", async () => {
    const sound = await begin();
    const heard = mockSystem.routeChange;
    Object.assign(mockRoute, { outputs: [...phone, "Wired Headset"], current: "Built-in Speaker" });
    heard?.({ reason: "NewDeviceAvailable" });
    sound.stop();
    await settle();
    expect(AudioManager.setCommunicationDevice).not.toHaveBeenCalled();
  });
  it("isn't looked at on iPhone, which does all this by itself", async () => {
    Platform.OS = "ios";
    await begin();
    expect(mockSystem.routeChange).toBeUndefined();
    expect(AudioManager.getDevicesInfo).not.toHaveBeenCalled();
  });
});
