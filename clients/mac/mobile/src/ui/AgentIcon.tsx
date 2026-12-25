import { Image, type ImageStyle, type StyleProp } from "react-native";
import type { AgentID } from "../../../shared/voice";
import { useLook } from "./look";

const icons: Record<AgentID, number> = {
  chatgpt: require("../../assets/icons/chatgpt.png"),
  claude: require("../../assets/icons/claude.png"),
  gemini: require("../../assets/icons/gemini.png"),
  grok: require("../../assets/icons/grok.png"),
  muse: require("../../assets/icons/muse.png"),
};

/** These two are white, and turn to ink on a light page. */
const white: readonly AgentID[] = ["chatgpt", "grok"];

/** The agent's own icon, flat. Its name is always written next to it. */
export function AgentIcon({ agent, size, style }: { agent: AgentID; size: number; style?: StyleProp<ImageStyle> }) {
  const { dark } = useLook();
  const ink = !dark && white.includes(agent) ? { tintColor: "#1B2230" } : undefined;
  return <Image source={icons[agent]} style={[{ width: size, height: size }, ink, style]} accessible={false} />;
}
