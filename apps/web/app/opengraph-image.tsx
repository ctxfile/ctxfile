import { socialCard } from "@/lib/social";

// Render once at build time so the route is compatible with `output: export`.
export const dynamic = "force-static";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "ctxfile — Switch agents. Keep the thread.";

export default function OpengraphImage() {
  return socialCard();
}
