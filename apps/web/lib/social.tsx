import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import sharp from "sharp";
import type { BlogPost } from "@/data/blog";

// Render during static export. ImageResponse expects PNG or JPEG input.
export async function socialCard(post?: Pick<BlogPost, "title" | "category" | "topic" | "readTime">) {
  const assets = join(process.cwd(), "public");
  const [mark, art] = await Promise.all([
    readFile(join(assets, "brand/logo-mark-256.png")),
    sharp(join(assets, "topics", (post?.topic ?? "agents") + ".webp"))
      .png()
      .toBuffer(),
  ]);
  const title = post?.title ?? "Switch agents. Keep the thread.";
  return new ImageResponse(
    <div
      style={{
        display: "flex",
        width: "100%",
        height: "100%",
        alignItems: "center",
        padding: "60px 70px",
        color: "#fafafa",
        backgroundColor: "#090c12",
        backgroundImage: "radial-gradient(440px 370px at 78% 55%, rgba(255,99,47,0.2), transparent)",
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          height: "100%",
          width: 660,
          justifyContent: "space-between",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 16,
            fontSize: 45,
            fontWeight: 700,
            letterSpacing: -2,
          }}
        >
          <img src={"data:image/png;base64," + mark.toString("base64")} width={54} height={54} alt="" />
          ctxfile
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <span style={{ fontSize: 25, color: "#ff9b63" }}>
            {post?.category ?? "Local-first AI workspace"}
          </span>
          <div
            style={{
              display: "flex",
              fontSize: post ? 60 : 80,
              fontWeight: 700,
              letterSpacing: -3,
              lineHeight: 1.05,
            }}
          >
            {title}
          </div>
        </div>
        <div style={{ display: "flex", fontSize: 23, color: "#b7beca" }}>
          {post?.readTime ? "ctxfile.dev/blog   ·   " + post.readTime : post ? "ctxfile.dev/blog" : "ctxfile.dev"}
        </div>
      </div>
      <img src={"data:image/png;base64," + art.toString("base64")} width={400} height={383} alt="" />
    </div>,
    { width: 1200, height: 630 },
  );
}
