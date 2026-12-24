import Image from "next/image";

const artwork = {
  ChatGPT: "chatgpt.png",
  Claude: "claude.png",
  Gemini: "gemini.png",
  Grok: "grok.png",
  Muse: "muse.svg",
  Cursor: "cursor.png",
} as const;

export type ProviderName = Exclude<keyof typeof artwork, "Cursor">;
export const providers: readonly ProviderName[] = ["ChatGPT", "Claude", "Gemini", "Grok", "Muse"];

export function ClientMark({ name }: { name: keyof typeof artwork }) {
  return (
    <Image
      className="client-mark"
      src={"/providers/" + artwork[name]}
      width={24}
      height={24}
      loading="eager"
      unoptimized
      alt=""
    />
  );
}
