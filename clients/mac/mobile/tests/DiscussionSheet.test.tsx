import { fireEvent, render, screen } from "@testing-library/react-native";
import { ScrollView } from "react-native";
import type { DiscussionView, JobView } from "../../shared/voice";
import { DiscussionSheet } from "../src/ui/DiscussionSheet";
import { job } from "./support/computer";

const { scrollToEnd } = (ScrollView as unknown as { prototype: { scrollToEnd: jest.Mock } }).prototype;
const going: DiscussionView = { status: "Giving first views", open: true, stands: [], turns: [{ agent: "claude", round: 0, text: "Keep it in memory." }] };
const over: DiscussionView = { ...going, status: "Agreed after 1 round", open: false };
const close = jest.fn();
const finish = jest.fn();
const sheet = (state: JobView["state"], discussion: DiscussionView) => (
  <DiscussionSheet job={job({ kind: "team", state, ...(state === "done" ? { excerpt: "Memory, for now." } : {}) })} discussion={discussion} onFinish={finish} onClose={close} />
);
const grow = () => fireEvent(screen.getByTestId("sheet"), "contentSizeChange", 300, 900);
const scrollTo = (y: number) =>
  fireEvent(screen.getByTestId("sheet"), "scrollEndDrag", { nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 300, height: 900 }, layoutMeasurement: { width: 300, height: 400 } } });

beforeEach(() => jest.clearAllMocks());

describe("reading a discussion", () => {
  it("follows the talk up to its final answer", async () => {
    await render(sheet("working", going));
    await grow();
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
    await screen.rerender(sheet("done", over));
    expect(screen.getByText("Memory, for now.")).toBeOnTheScreen();
    await grow();
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
  });

  it("stays where the person is reading until they return to the end", async () => {
    await render(sheet("working", going));
    await scrollTo(100);
    await grow();
    expect(scrollToEnd).not.toHaveBeenCalled();
    await scrollTo(500);
    await grow();
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("starts at the top when the discussion is over", async () => {
    await render(sheet("done", over));
    await grow();
    expect(scrollToEnd).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Finish up" })).toBeNull();
  });

  it("passes on both buttons", async () => {
    await render(sheet("working", going));
    await fireEvent.press(screen.getByRole("button", { name: "Finish up" }));
    expect(finish).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));
    expect(close).toHaveBeenCalledTimes(1);
  });
});
