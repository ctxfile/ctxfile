import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MemoryMap } from "../../shared/voice";
import type { MemoryView } from "../src/remote/remote";
import { Memory } from "../src/screens/Memory";
import { counted, search, since, ties } from "../src/view";
import { quiet } from "./support/quiet";

const map = JSON.parse(readFileSync(join(__dirname, "../../Tests/Fixtures/memory-map.json"), "utf8")) as MemoryMap;
const place = (title: string) => map.points.findIndex((point) => point.title === title);
const onLoad = jest.fn();
const onClose = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  Object.assign(navigator, { gpu: { requestAdapter: () => new Promise(() => undefined) } });
});
afterEach(() => jest.useRealTimers());

const view = (memory?: MemoryView, joined = true, version = 0) => (
  <Memory computer="Studio" memory={memory} joined={joined} version={version} onLoad={onLoad} onClose={onClose} />
);
const press = (label: string | RegExp) => fireEvent.press(screen.getByRole("button", { name: label }));
async function find(words: string) {
  await press("Find in memory");
  await fireEvent.changeText(screen.getByLabelText("Search memory"), words);
}

describe("loading", () => {
  it("asks once, and again after agents finished something", async () => {
    const { rerender } = await render(view());
    expect(onLoad).toHaveBeenCalledTimes(1);
    await rerender(view({ map }));
    expect(onLoad).toHaveBeenCalledTimes(1);
    await rerender(view({ map }, true, 1));
    expect(onLoad).toHaveBeenCalledTimes(2);
  });
  it("waits for the computer, and asks as soon as it is back", async () => {
    const { rerender } = await render(view(undefined, false));
    expect(screen.getByText("Looking for Studio")).toBeTruthy();
    expect(onLoad).not.toHaveBeenCalled();
    await rerender(view());
    expect(screen.getByText("On Studio")).toBeTruthy();
    expect(onLoad).toHaveBeenCalledTimes(1);
  });
  it("says when the computer never answers, and gives it the same time again", async () => {
    await render(view());
    await act(() => jest.advanceTimersByTime(12_100));
    expect(screen.getByText(/Studio didn’t answer/)).toBeTruthy();
    await press("Try again");
    expect(onLoad).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/didn’t answer/)).toBeNull();
    await act(() => jest.advanceTimersByTime(12_100));
    expect(screen.getByText(/didn’t answer/)).toBeTruthy();
  });
  it("doesn’t blame the computer for an old request once it is back", async () => {
    const { rerender } = await render(view({ map }));
    await act(() => jest.advanceTimersByTime(12_100));
    await rerender(view(undefined, false));
    expect(screen.queryByText(/didn’t answer/)).toBeNull();
    await rerender(view());
    expect(screen.queryByText(/didn’t answer/)).toBeNull();
    await act(() => jest.advanceTimersByTime(12_100));
    expect(screen.getByText(/didn’t answer/)).toBeTruthy();
  });
  it("shows what the computer says went wrong", async () => {
    await render(view({ problem: "Saved memory is off for voice." }));
    expect(screen.getByText("Saved memory is off for voice.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Find in memory" })).toBeNull();
    await press("Try again");
    expect(onLoad).toHaveBeenCalledTimes(2);
  });
  it("explains an empty memory", async () => {
    await render(view({ map: { points: map.points.slice(0, 1), links: [], reach: 1, hidden: 0 } }));
    expect(screen.getByText("Nothing is saved yet.")).toBeTruthy();
    expect(screen.queryAllByRole("switch")).toHaveLength(0);
  });
  it("closes", async () => {
    await render(view({ map }));
    await press("Close memory");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("finding and reading", () => {
  it("lists everything, narrows it down, and opens a choice", async () => {
    await render(view({ map }));
    await press("Find in memory");
    expect(screen.getAllByRole("button", { name: /^(project|thread|decision|fact|task|agent), / })).toHaveLength(map.points.length - 1);
    await fireEvent.changeText(screen.getByLabelText("Search memory"), "zebra");
    expect(screen.getByText("Nothing saved matches that.")).toBeTruthy();
    await fireEvent(screen.getByLabelText("Search memory"), "submitEditing");
    expect(screen.getByLabelText("Search memory")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Search memory"), "checkout redesign");
    await fireEvent(screen.getByLabelText("Search memory"), "submitEditing");
    expect(screen.queryByLabelText("Search memory")).toBeNull();
    expect(screen.getByRole("header", { name: "Checkout redesign" })).toBeTruthy();
    expect(screen.getByText("Thread")).toBeTruthy();
    expect(Haptics.selectionAsync).toHaveBeenCalled();
  });
  it("keeps TalkBack within the search while it is open", async () => {
    await render(view({ map }));
    const all = { includeHiddenElements: true };
    const behind = () => [screen.getByText("Memory", all), screen.getAllByRole("switch", all)[0]];
    behind().forEach((element) => expect(element && quiet(element)).toBe(false));
    await press("Find in memory");
    behind().forEach((element) => expect(element && quiet(element)).toBe(true));
    expect(quiet(screen.getByLabelText("Search memory"))).toBe(false);
    await press("Close");
    behind().forEach((element) => expect(element && quiet(element)).toBe(false));
  });
  it("closes the search without choosing", async () => {
    await render(view({ map }));
    await press("Find in memory");
    await press("Close");
    expect(screen.queryByLabelText("Search memory")).toBeNull();
    expect(screen.queryByRole("button", { name: "Close details" })).toBeNull();
  });
  it("closes the search when there is nothing left to search", async () => {
    const { rerender } = await render(view({ map }));
    await press("Find in memory");
    await rerender(view({ problem: "Saved memory is off for voice." }));
    expect(screen.queryByLabelText("Search memory")).toBeNull();
    expect(screen.getByText("Saved memory is off for voice.")).toBeTruthy();
  });
  it.each([
    [1, "1 older item isn’t"],
    [12, "12 older items aren’t"],
  ])("says that it left out %i, also when a search finds nothing", async (hidden, words) => {
    await render(view({ map: { ...map, hidden } }));
    expect(screen.getByText(words + " shown here.")).toBeTruthy();
    await find("zebra");
    expect(screen.getByText(words + " searched here.")).toBeTruthy();
  });
  it("walks from one memory to the next through what ties them together", async () => {
    await render(view({ map }));
    await find("checkout redesign");
    await press("thread, Checkout redesign");
    await press(/^decision, Drop the address step/);
    const stone = map.points[place("Drop the address step")];
    expect(screen.getByText("Decision")).toBeTruthy();
    expect(screen.getByText(stone?.text ?? stone?.title ?? "missing")).toBeTruthy();
    await press("thread, Checkout redesign");
    expect(screen.getByRole("header", { name: "Checkout redesign" })).toBeTruthy();
    await press("Close details");
    expect(screen.queryByRole("header", { name: "Checkout redesign" })).toBeNull();
    expect(screen.getAllByRole("switch").length).toBeGreaterThan(3);
  });
  it("keeps the choice when memory grows, and lets go of one that was forgotten", async () => {
    const { rerender } = await render(view({ map }));
    await find("checkout redesign");
    await press("thread, Checkout redesign");
    const [core, ...rest] = map.points;
    if (!core) throw new Error("The sample is empty");
    await rerender(view({ map: { ...map, links: [], points: [core, { ...core, id: "new", kind: "project", title: "New" }, ...rest] } }));
    expect(screen.getByRole("header", { name: "Checkout redesign" })).toBeTruthy();
    await rerender(view({ map: { ...map, links: [], points: [core, { ...core, id: "new", kind: "project", title: "New" }] } }));
    expect(screen.queryByRole("header", { name: "Checkout redesign" })).toBeNull();
  });
  it("hides and shows a kind", async () => {
    await render(view({ map }));
    const count = map.points.filter(({ kind }) => kind === "decision").length;
    const chip = () => screen.getByRole("switch", { name: count + " decisions" });
    expect(chip()).toBeChecked();
    await fireEvent.press(chip());
    expect(chip()).not.toBeChecked();
    await fireEvent.press(chip());
    expect(chip()).toBeChecked();
  });
  it("shows a kind again when something of it is opened from the search", async () => {
    await render(view({ map }));
    const chip = () => screen.getByRole("switch", { name: / threads$/ });
    await fireEvent.press(chip());
    expect(chip()).not.toBeChecked();
    await find("checkout redesign");
    await press("thread, Checkout redesign");
    await press("Close details");
    expect(chip()).toBeChecked();
  });
});

describe("words", () => {
  it("counts in plain words", () => {
    expect(counted(1, "thread")).toBe("thread");
    expect(counted(0, "fact")).toBe("facts");
  });
  it("puts matching titles before matching text", () => {
    const point = map.points[1];
    if (!point) throw new Error("The sample is empty");
    const small: MemoryMap = { ...map, points: [{ ...point, kind: "core" }, { ...point, title: "Second", text: "about maps" }, { ...point, title: "Maps" }] };
    expect(search(small, " MAPS ")).toEqual([2, 1]);
    expect(search(small, "")).toEqual([1, 2]);
  });
  it("lists both ends of a link, without the core and without broken ones", () => {
    const small: MemoryMap = { ...map, links: [[0, 1], [1, 2], [3, 1], [1, 9_999]] };
    expect(ties(small, 1)).toEqual([2, 3]);
  });
  it.each([
    [0, "Changed just now"],
    [-5, "Changed just now"],
    [1, "Changed 1 minute ago"],
    [59, "Changed 59 minutes ago"],
    [60, "Changed 1 hour ago"],
    [1_440, "Changed 1 day ago"],
    [59 * 1_440, "Changed 59 days ago"],
    [90 * 1_440, "Changed 3 months ago"],
  ])("says how long ago %i minutes is", (minutes, words) => {
    expect(since(1_000_000_000_000 - minutes * 60_000, 1_000_000_000_000)).toBe(words);
  });
});
