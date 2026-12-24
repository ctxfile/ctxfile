import path from "node:path";
import type { NextConfig } from "next";

// Static hosts serve the dashboard's directory index. Next dev needs the file path.
const nextConfig: NextConfig = {
  ...(process.env.NODE_ENV === "development"
    ? { rewrites: async () => [{ source: "/demo", destination: "/demo/index.html" }] }
    : { output: "export" as const }),
  outputFileTracingRoot: path.resolve(__dirname, "../.."),
  images: { unoptimized: true },
};

export default nextConfig;
