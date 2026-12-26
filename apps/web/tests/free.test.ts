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

  it("keeps the old tier out of names in the code too", () => {
    expect(naming(/proGold|["']pro["']/)).toEqual([]);
  });

  it("promises a keychain only together with what happens where there is none", () => {
    const claims = text.filter(({ file, content }) => file !== "app/changelog/page.tsx" && file.startsWith("app/") && /keychain/.test(content));
    expect(claims.length).toBeGreaterThan(3);
    for (const { file, content } of claims) expect(content, file).toMatch(/only\s+(you|your\s+user)\s+can\s+read/);
  });

  it("presents what the relay does already as something to use now", () => {
    const threads = text.find(({ file }) => file === "app/docs/threads/page.tsx");
    expect(threads?.content).toContain("ctxfile-relay grants issue");
    expect(threads?.content).not.toMatch(/will be shareable|second beat/);
  });

  it("says which part of a playbook or memory entry is not encrypted, wherever it promises encryption at rest", () => {
    const file = (name: string) => text.find((page) => page.file === name)?.content ?? "";
    for (const page of ["app/docs/playbooks/page.tsx", "app/docs/privacy/page.tsx"]) {
      expect(file(page), page).toMatch(/title\s+and\s+source\s+are\s+not\s+encrypted/);
    }
    expect(readFileSync(path.join(SITE, "../../SECURITY.md"), "utf8")).toMatch(/title and source are not encrypted/);
  });

  it("promises no more of the Memory page than it shows", () => {
    const pro = text.find(({ file }) => file === "app/docs/pro/page.tsx")?.content;
    expect(pro).not.toContain("lists every entry");
    expect(pro).toMatch(/newest 500\s+entries/);
  });

  it("asks for Xcode 26 where it tells people to build the Mac app, and keeps macOS 14 for running it", () => {
    for (const page of ["app/mac/page.tsx", "app/docs/mac/page.tsx"]) {
      const content = text.find(({ file }) => file === page)?.content;
      expect(content, page).toContain("Xcode 26");
      expect(content, page).toMatch(/macOS 14/);
    }
  });

  it("calls nothing a paid tier", () => {
    expect(naming(/\b(Pro|Sync|Team|Enterprise|paid) tier\b|free core|licensed (tool|feature)|activation code/i)).toEqual(["app/changelog/page.tsx"]);
  });
});
