import { socialCard } from "@/lib/social";

export const dynamic = "force-static";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "Working across agents | ctxfile blog";

export default function BlogImage() {
  return socialCard({
    title: "Working across agents",
    category: "Field tests and engineering guides",
    topic: "spark",
    readTime: "",
  });
}
