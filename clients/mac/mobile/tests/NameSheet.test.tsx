import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Keyboard, Platform, StyleSheet, type KeyboardEvent, type ViewStyle } from "react-native";
import { NameSheet } from "../src/ui/SettingsSheet";

const system = Platform.OS;
afterEach(() => {
  Platform.OS = system;
  jest.restoreAllMocks();
});

it.each([
  ["ios", "keyboardWillShow", "keyboardWillHide"],
  ["android", "keyboardDidShow", "keyboardDidHide"],
] as const)("ends above the keyboard, so the name and its button stay in reach: %s", async (os, shows, hides) => {
  Platform.OS = os;
  const listeners = new Map<string, (event: KeyboardEvent) => void>();
  jest.spyOn(Keyboard, "addListener").mockImplementation((name, listener) => {
    listeners.set(name, listener);
    return { remove: jest.fn() } as never;
  });
  await render(<NameSheet name="" onName={jest.fn()} onClose={jest.fn()} />);
  const { root } = screen;
  if (!root) throw new Error("Nothing on the screen");
  // The sheet is held by the edges of what is around it. Padding there wouldn't move it, so its height has to change.
  const height = () => (StyleSheet.flatten(screen.root?.props.style) as ViewStyle).height;
  await fireEvent(root, "layout", { persist: jest.fn(), nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } } });
  const keyboard = (screenY: number): KeyboardEvent => ({ duration: 0, easing: "keyboard", endCoordinates: { screenX: 0, screenY, width: 400, height: 800 - screenY } });
  await act(() => listeners.get(shows)?.(keyboard(500)));
  expect(height()).toBe(500);
  await act(() => listeners.get(hides)?.(keyboard(800)));
  expect(height()).toBeUndefined();
});
