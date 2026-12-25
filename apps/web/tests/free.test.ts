import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SITE = path.resolve(__dirname, "..");
const text = ["app", "components", "data", "lib", "public"].flatMap((folder) =>
  readdirSync(path.join(SITE, folder), { recursive: true, encoding: "utf8" })
    .map((file) => path.join(folder, file).split(path.sep).join("/"))
    .filter((file) => /\.(tsx?|css|md|txt|json)$/.test(file) && !file.startsWith("public/demo/"))
    .map((file) => ({ file, content: readFileSync(path.join(SITE, file), "utf8") })),
);
const naming = (pattern: RegExp) => text.filter(({ content }) => pattern.test(content)).map(({ file }) => file).sort();

describe("the site of a free program", () => {
  it("links to no checkout and names no price", () => {
    expect(naming(/polar\.sh|\$12|"price": ?"12"|price: "12"|waitlist/i)).toEqual([]);
  });

  it("speaks of Pro only where it helps people who had it, and in the dated history", () => {
    expect(naming(/\bPro\b/)).toEqual([
      "app/changelog/page.tsx",
      "app/docs/cli/page.tsx",
      "app/docs/pro/page.tsx",
      "app/pricing/page.tsx",
      "app/welcome/page.tsx",
    ]);
  });

  it("calls nothing a paid tier", () => {
    expect(naming(/\b(Pro|Sync|Team|Enterprise|paid) tier\b|free core|licensed (tool|feature)|activation code/i)).toEqual(["app/changelog/page.tsx"]);
  });
});
