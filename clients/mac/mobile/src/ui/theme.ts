import type { TextStyle } from "react-native";

export interface Colors {
  /** What is behind everything. */
  dusk: string;
  text: string;
  quiet: string;
  /** Buttons and fields that let the scene through. */
  glass: string;
  line: string;
  /** Your own words, and what an agent is busy with. */
  frost: string;
  /** The core's color, for shapes and outlines. */
  ember: string;
  /** The same for words, which need more contrast on a light page. */
  emberInk: string;
  /** Filled buttons, with white words on them. */
  main: string;
  on: string;
  danger: string;
  /** Something needs attention. */
  warning: string;
  /** The color of glass panels, over the blur and where nothing can blur. */
  panel: string;
  solid: string;
  chip: string;
  /** What dims the scene behind a sheet, and what keeps words readable in front of it. */
  shade: string;
  veil: string;
  halo: string;
  /** The shapes on the map. */
  star: string;
  thread: string;
  stone: string;
}

const lines = {
  title: { fontSize: 28, lineHeight: 34, fontWeight: "600", letterSpacing: -0.5 },
  reply: { fontSize: 21, lineHeight: 28, fontWeight: "500", letterSpacing: -0.25 },
  body: { fontSize: 16, lineHeight: 22 },
  you: { fontSize: 15, lineHeight: 20 },
  label: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  /** Names a value, and stays out of its way. */
  caption: { fontSize: 11, lineHeight: 16, fontWeight: "600", letterSpacing: 0.9, textTransform: "uppercase" },
  value: { fontSize: 17, lineHeight: 23, fontWeight: "600" },
  small: { fontSize: 13, lineHeight: 18 },
  button: { fontSize: 16, lineHeight: 21, fontWeight: "600" },
} satisfies Record<string, TextStyle>;

export interface Look {
  dark: boolean;
  color: Colors;
  type: Record<keyof typeof lines, TextStyle>;
}

function look(dark: boolean, color: Colors): Look {
  const { text, quiet, frost, halo } = color;
  /** Keeps words readable where the scene is bright or busy behind them. */
  const lift = { textShadowColor: halo, textShadowRadius: 10, textShadowOffset: { width: 0, height: 0 } };
  return {
    dark,
    color,
    type: {
      title: { ...lines.title, color: text, ...lift },
      reply: { ...lines.reply, color: text, ...lift },
      body: { ...lines.body, color: text },
      you: { ...lines.you, color: frost, ...lift },
      label: { ...lines.label, color: text, ...lift },
      caption: { ...lines.caption, color: quiet },
      value: { ...lines.value, color: text },
      small: { ...lines.small, color: quiet },
      button: { ...lines.button, color: text },
    },
  };
}

// The Mac app's colors, from Palette.swift.
const shared = { ember: "#F56B2B", main: "linear-gradient(180deg, #CE4912, #BC380F)", on: "#C7400F" };
export const looks = {
  dark: look(true, {
    ...shared,
    dusk: "#0D172E",
    text: "#FFFFFF",
    quiet: "rgba(255,255,255,0.68)",
    glass: "rgba(255,255,255,0.12)",
    line: "rgba(255,255,255,0.16)",
    frost: "#BDE0FF",
    emberInk: "#FA854A",
    danger: "rgba(204,64,20,0.34)",
    warning: "#FFB88C",
    panel: "rgba(24,36,66,0.55)",
    solid: "rgb(20,30,57)",
    chip: "rgba(24,36,66,0.78)",
    shade: "rgba(6,11,24,0.55)",
    veil: "9,16,36",
    halo: "rgba(8,14,30,0.85)",
    star: "#FFEDC9",
    thread: "#FFE0BD",
    stone: "#8FCCFF",
  }),
  light: look(false, {
    ...shared,
    dusk: "#ECEFF4",
    text: "#0F1A30",
    quiet: "rgba(15,26,48,0.70)",
    glass: "rgba(255,255,255,0.66)",
    line: "rgba(15,26,48,0.14)",
    frost: "#124A99",
    emberInk: "#A83D0D",
    danger: "rgba(204,64,20,0.16)",
    warning: "#A83D0D",
    panel: "rgba(246,248,252,0.68)",
    solid: "rgb(244,247,251)",
    chip: "rgba(250,252,255,0.82)",
    shade: "rgba(44,58,88,0.34)",
    veil: "236,240,246",
    halo: "rgba(240,244,250,0.9)",
    star: "#A87408",
    thread: "#B9691B",
    stone: "#2B7FD0",
  }),
};
