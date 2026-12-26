import { render, screen, waitFor } from "@testing-library/react-native";
import { StyleSheet, Text, type ImageStyle } from "react-native";
import { AgentIcon } from "../src/ui/AgentIcon";
import { LookProvider, themed, useLook } from "../src/ui/look";
import { looks, type Colors } from "../src/ui/theme";

const mockSystem = { scheme: "dark" };
jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({ __esModule: true, default: () => mockSystem.scheme }));
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(() => Promise.resolve(null)), setItemAsync: jest.fn(() => Promise.resolve()) }));

type RGB = [number, number, number];
function parse(color: string): { rgb: RGB; alpha: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
  if (hex) return { rgb: [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) as RGB, alpha: 1 };
  const parts = /^rgba?\(([^)]+)\)$/.exec(color)?.[1]?.split(",").map(Number);
  if (!parts || parts.length < 3) throw new Error("Not a color: " + color);
  return { rgb: parts.slice(0, 3) as RGB, alpha: parts[3] ?? 1 };
}
const over = (color: string, below: RGB): RGB => {
  const { rgb, alpha } = parse(color);
  return rgb.map((value, at) => value * alpha + (below[at] ?? 0) * (1 - alpha)) as RGB;
};
const light = (rgb: RGB) => {
  const [r, g, b] = rgb.map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4)) as RGB;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
function contrast(color: string, below: RGB): number {
  const [bright, dim] = [light(over(color, below)), light(below)].sort((a, b) => b - a) as [number, number];
  return (bright + 0.05) / (dim + 0.05);
}

describe.each(Object.entries(looks))("the %s look", (_name, { color }) => {
  const page = parse(color.dusk).rgb;
  const card = parse(color.solid).rgb;

  it.each(["text", "quiet", "frost", "emberInk", "warning"] satisfies (keyof Colors)[])("keeps %s readable on a card and on the page", (name) => {
    expect(contrast(color[name], card)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color[name], page)).toBeGreaterThanOrEqual(4.5);
  });
  it("keeps labels readable on every button", () => {
    for (const fill of [color.on, ...(color.main.match(/#[0-9a-f]{6}/gi) ?? [])]) expect(contrast("#FFFFFF", parse(fill).rgb)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color.text, over(color.glass, card))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color.text, over(color.danger, card))).toBeGreaterThanOrEqual(4.5);
  });
});

it("changes what is shown when the system turns light, and makes each theme's styles once", async () => {
  const make = jest.fn(({ dark }: { dark: boolean }) => ({ at: dark ? "night" : "day" }));
  const useStyles = themed(make);
  function Sample() {
    return (
      <Text>
        {useStyles().at} {useLook().dark ? "dark" : "light"}
      </Text>
    );
  }
  const app = () => (
    <LookProvider>
      <Sample />
      <Sample />
    </LookProvider>
  );
  await render(app());
  expect(screen.getAllByText("night dark")).toHaveLength(2);
  mockSystem.scheme = "light";
  await screen.rerender(app());
  expect(await screen.findAllByText("day light")).toHaveLength(2);
  expect(make).toHaveBeenCalledTimes(2);
});

it("tints the white icons in both themes, because iOS ignores a tint that comes after the picture has loaded", async () => {
  const agents = ["chatgpt", "grok", "claude"] as const;
  const app = () => (
    <LookProvider>
      {agents.map((agent) => (
        <AgentIcon key={agent} agent={agent} size={22} />
      ))}
    </LookProvider>
  );
  const tints = () =>
    screen.container.queryAll(({ type }) => type === "Image").map(({ props }) => StyleSheet.flatten<ImageStyle>(props.style)?.tintColor);
  mockSystem.scheme = "dark";
  await render(app());
  expect(tints()).toEqual(["#FFFFFF", "#FFFFFF", undefined]);
  mockSystem.scheme = "light";
  await screen.rerender(app());
  await waitFor(() => expect(tints()).toEqual(["#1B2230", "#1B2230", undefined]));
});
