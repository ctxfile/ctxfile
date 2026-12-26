import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDeniedPath } from "ctxfile";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { antigravity } from "../providers/antigravity.js";
import { claude } from "../providers/claude.js";
import { codex } from "../providers/codex.js";
import { grok } from "../providers/grok.js";
import { boundary, isSecret, overlap, places, secretFiles, secretsIn } from "../protection.js";

let home: string;
let root: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ctxfile-protection-")));
  root = join(home, "my (shop) “1”");
  for (const folder of [root, join(root, "api"), join(root, ".config"), join(root, "node_modules/pkg"), join(home, ".ssh")]) mkdirSync(folder, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const put = (path: string, text = "value") => writeFileSync(path, text);

describe("files agents may never open", () => {
  it("knows them by name, however they are written", () => {
    for (const name of [".env", ".ENV", ".env.local", ".env-prod", ".env_backup", ".envrc", "server.pem", "Server.PEM", "app.key", "AuthKey_1.p8", "id_rsa", "id_ed25519.pub", ".netrc", "credentials.json", ".npmrc", "aws_credentials", "CredentialsForm.tsx"])
      expect(isSecret(name), name).toBe(true);
    for (const name of ["env.ts", "my.env.ts", "keyboard.ts", "monkey.png", "README.md", "npmrc.md"]) expect(isSecret(name), name).toBe(false);
  });

  it("closes to agents all that ctxfile never reads itself, by name and by the patterns clients are told", () => {
    const names = [".env", ".env.local", "a.pem", "a.key", "id_rsa", "id_rsa.pub", "id_ed25519", "id_ecdsa", "id_dsa.old", "a.p12", "a.pfx", "a.p8", "a.ppk", ".npmrc", ".netrc", "credentials", ".credentials.json", "gcloud-credentials.json", "aws_credentials", "awsCredentials.json", "a.keystore"];
    const patterns = secretFiles.map((pattern) => new RegExp("^" + pattern.replaceAll(".", "\\.").replaceAll("*", ".*") + "$"));
    for (const name of names) {
      expect(isDeniedPath(name), name).toBe(true);
      expect(isSecret(name), name).toBe(true);
      expect(patterns.some((pattern) => pattern.test(name)), name).toBe(true);
    }
  });

  it("tells Codex where files with unusual capitals are, and leaves it a project whose own folder has such a name", () => {
    const shop = join(home, "credentials-shop");
    mkdirSync(join(shop, "src"), { recursive: true });
    for (const file of ["Server.PEM", "server.pem", "src/CREDENTIALS.txt"]) put(join(shop, file));
    const told = codex.work({ prompt: "Go", promptFile: () => "/tmp/q", root: shop, edit: false }).args.join("\n");
    expect(told).toContain(JSON.stringify(join(shop, "src/CREDENTIALS.txt")) + '="deny"');
    expect(told).toContain('"**/*credentials*"="deny"');
    if (process.platform === "darwin") expect(told).toContain(JSON.stringify(home + "/**/*.pem") + '="deny"');
    expect(told).not.toContain("/**/*credentials*");
  });

  it("finds the ones a project has, hidden folders included, and names the usual ones even before they exist", () => {
    for (const file of ["api/.env.local", ".config/server.pem", "cart.ts", "node_modules/pkg/test.pem"]) put(join(root, file));
    symlinkSync(join(home, ".ssh"), join(root, "id_rsa"));
    const { files, skipped, unseen } = secretsIn(root);
    expect(files.sort()).toEqual([...[".config/server.pem", ".env", ".env.local", "api/.env.local", "id_rsa"].map((file) => join(root, file)), join(home, ".ssh")].sort());
    expect(skipped).toEqual([join(root, "node_modules")]);
    expect(unseen).toEqual([]);
    expect(secretsIn(join(home, "gone"))).toEqual({ files: [join(home, "gone", ".env"), join(home, "gone", ".env.local")], skipped: [], unseen: [join(home, "gone")] });
  });

  it("follows links to where the secret really is, and looks through the innocent name of one", () => {
    put(join(home, "shop-secrets"));
    symlinkSync(join(home, "shop-secrets"), join(root, ".env"));
    put(join(root, "api/server.pem"));
    symlinkSync("api/server.pem", join(root, "notes.txt"));
    mkdirSync(join(home, "shared"));
    symlinkSync(join(home, "shared"), join(root, "shared"));
    // Someone's source code, not a secret.
    mkdirSync(join(root, "credentials"));
    put(join(home, "shared/.env"));
    const { files, skipped } = secretsIn(root);
    expect(files).toEqual(expect.arrayContaining([join(home, "shared/.env"), join(home, "shop-secrets"), join(root, "notes.txt"), join(root, "api/server.pem")]));
    expect(files).not.toContain(join(root, "credentials"));
    expect(skipped).toContain(join(root, "shared"));
    // Codex sets the system's limits itself, so it has to know these places too.
    const told = codex.work({ prompt: "Go", promptFile: () => "/tmp/q", root, edit: false }).args.join("\n");
    for (const file of ["shop-secrets", "shared/.env"]) expect(told).toContain(JSON.stringify(join(home, file)) + '="deny"');
  });

  it("finds a link however many protected files come before it, and closes what it couldn't search", () => {
    mkdirSync(join(root, "certificates/deep"), { recursive: true });
    for (let index = 0; index < 320; index++) put(join(root, "certificates", index + ".pem"));
    put(join(home, "shop-secrets"));
    symlinkSync(join(home, "shop-secrets"), join(root, "certificates/deep/.env"));
    expect(places(root)).toEqual([join(home, "shop-secrets")]);
    expect(places(root, 3).some((folder) => join(root, "certificates/deep/.env").startsWith(folder + "/"))).toBe(true);
  });

  it("names every folder it didn't get to, in a list that stays short", () => {
    for (const folder of ["a/1", "a/2", "b/1", "b/2", "c"]) mkdirSync(join(root, folder), { recursive: true });
    put(join(root, "b/2/.env"));
    const covered = (path: string, folders: string[]) => folders.some((folder) => path.startsWith(folder + "/"));
    const few = secretsIn(root, { folders: 3 });
    expect(few.files).not.toContain(join(root, "b/2/.env"));
    expect(covered(join(root, "b/2/.env"), few.unseen)).toBe(true);
    const short = secretsIn(root, { folders: 5, most: 2 }).unseen;
    expect(covered(join(root, "b/2/.env"), short)).toBe(true);
    // Closing the project itself would leave nothing to work with, so that is where it ends.
    for (const folder of short) expect(folder).toMatch(new RegExp("/(a|b|c|api|\\.config|a/1|a/2)$"));
    for (const name of ["1", "2", "3"]) put(join(root, "c", name + ".pem"));
    const full = secretsIn(root, { most: 4 });
    expect(covered(join(root, "c/3.pem"), full.unseen) || full.files.includes(join(root, "c/3.pem"))).toBe(true);
    expect(full.files.length).toBeLessThanOrEqual(4);
  });

  it("is told to every client that has rules of its own", () => {
    const turn = { prompt: "Go", promptFile: () => "/tmp/q", root, edit: true };
    put(join(root, "server.pem"));
    const [first, second, third, fourth] = [claude, codex, grok, antigravity].map((adapter) => adapter.work(turn).args);
    expect(first).toEqual(expect.arrayContaining(["Read(**/.env*)", "Edit(**/.env*)", "Edit(**/*.pem)", "Read(~/.ssh/**)"]));
    expect(second?.join("\n")).toContain('"**/.env*"="deny"');
    expect(second?.join("\n")).toContain('"~/.ssh"="deny"');
    // Not even what the clients sign in with, their own included.
    for (const file of [".codex/auth.json", ".grok/auth.json", ".claude/.credentials.json"]) {
      expect(first).toEqual(expect.arrayContaining(["Read(~/" + file + ")", "Edit(~/" + file + ")"]));
      expect(second?.join("\n")).toContain(JSON.stringify("~/" + file) + '="deny"');
      expect(third).toEqual(expect.arrayContaining(["Read(~/" + file + ")", "Grep(~/" + file + ")"]));
      expect(fourth?.join("\n")).toContain("read_file(" + join(homedir(), file) + ")");
    }
    // It may read outside the project, where other projects have such files too.
    if (process.platform === "darwin") for (const folder of [realpathSync(homedir()), home]) expect(second?.join("\n")).toContain(JSON.stringify(folder + "/**/.env*") + '="deny"');
    expect(second).toContain('permissions.ctxfile.extends=":workspace"');
    expect(codex.work({ ...turn, edit: false }).args).toContain('permissions.ctxfile.extends=":read-only"');
    // Both at once would let the older flag win, without the denied files.
    expect(second).not.toContain("--sandbox");
    expect(third?.join("\n")).toMatch(/--deny\nRead\(\*\*\/\.env\*\)\n/);
    expect(third?.join("\n")).toMatch(/--deny\nGrep\(\*\*\/\*\.pem\)\n/);
    // Its rules take whole paths and ignore patterns without saying so.
    expect(fourth?.[fourth.indexOf("--settings") + 1]).toContain(JSON.stringify("read_file(" + join(root, "server.pem") + ")"));
  });

  it("doesn't wander off through a link to the whole disk, and looks through finished builds", () => {
    symlinkSync("/", join(root, "disk"));
    mkdirSync(join(root, "dist"));
    put(join(home, "shop-secrets"));
    symlinkSync(join(home, "shop-secrets"), join(root, "dist/.env"));
    expect(places(root)).toEqual([join(home, "shop-secrets")]);
  });

  it("keeps the list of closed folders short, without going above what a link leads to", () => {
    for (let index = 0; index < 400; index++) mkdirSync(join(home, "library", String(index)), { recursive: true });
    symlinkSync(join(home, "library"), join(root, "library"));
    const closed = places(root, 12);
    expect(closed.length).toBeLessThanOrEqual(300);
    expect(closed).toContain(join(home, "library"));
    expect(closed).not.toContain(home);
  });

  it("still closes every folder it couldn't search when a project has very many", () => {
    for (let index = 0; index < 340; index++) mkdirSync(join(root, "parts", String(index), "deep"), { recursive: true });
    for (let index = 0; index < 310; index++) mkdirSync(join(root, "part-" + index));
    const closed = places(root, 2);
    for (const path of ["parts/339/deep", "part-309", "api"]) expect(closed.some((folder) => (join(root, path) + "/").startsWith(folder + "/")), path).toBe(true);
    expect(closed).not.toContain(join(root, "parts/339"));
  });

  it.runIf(process.platform === "darwin")("closes every other project in the home folder too, but not the files clients sign in with", () => {
    const group = join(home, "work");
    const own = [join(home, ".client/.credentials.json"), join(home, "Library/Client/credentials.json")];
    const others = [join(group, "other/.env"), join(home, "elsewhere/deep/.env"), join(home, "elsewhere/server.pem"), join(home, ".env")];
    for (const folder of [join(group, "shop"), join(group, "other"), join(home, "elsewhere/deep"), join(home, ".client"), join(home, "Library/Client")]) mkdirSync(folder, { recursive: true });
    for (const file of [...others, ...own, join(group, "other/plain.txt")]) put(file, "CANARY\n");
    const read = (project: string, file: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", boundary(project, home), "/bin/cat", file], { encoding: "utf8" }).stdout;
    // One of them is right in the home folder, with everything else around it.
    for (const project of [group, join(group, "shop")]) {
      for (const file of others) expect(read(project, file), file).toBe("");
      for (const file of [...own, join(group, "other/plain.txt")]) expect(read(project, file), file).toBe("CANARY\n");
    }
  });

  it.runIf(process.platform === "darwin")("closes what other clients sign in with, and leaves a client its own", () => {
    const files = [".codex/auth.json", ".grok/auth.json", ".claude/.credentials.json"].map((file) => join(home, file));
    for (const file of files) {
      mkdirSync(dirname(file), { recursive: true });
      put(file, "CANARY\n");
    }
    const open = (own?: string) => files.filter((file) => spawnSync("/usr/bin/sandbox-exec", ["-p", boundary(root, home, own), "/bin/cat", file], { encoding: "utf8" }).stdout);
    expect(open()).toEqual([]);
    expect(open("claude")).toEqual([join(home, ".claude/.credentials.json")]);
    expect(open("muse")).toEqual([]);
  });

  it("means the folder itself when its name looks like a pattern", () => {
    const shop = join(home, "gr[ou]p {1}*", "shop");
    mkdirSync(shop, { recursive: true });
    const told = codex.work({ prompt: "Go", promptFile: () => "/tmp/q", root: shop, edit: false }).args.join("\n");
    if (process.platform === "darwin") expect(told).toContain(JSON.stringify(join(home, "gr?ou?p ?1??") + "/**/.env*") + '="deny"');
  });

  it("closes whole folders to Gemini's app where no system limits stand behind its rules", () => {
    mkdirSync(join(root, "target"));
    const rules = () => antigravity.work({ prompt: "Go", promptFile: () => "/tmp/q", root, edit: false }).args.join("\n");
    const closed = JSON.stringify("read_file(" + join(root, "target") + "/)");
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    expect(rules()).toContain(closed);
    expect(rules()).toContain("/.ssh/)");
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    expect(rules()).not.toContain(closed);
    vi.restoreAllMocks();
  });

  it.runIf(process.platform === "darwin")("closes files named after credentials, and still shows what is in folders with such a name", () => {
    const shop = join(home, "credentials-shop");
    for (const folder of [join(shop, "user-credentials"), join(home, "credentials-lib")]) mkdirSync(folder, { recursive: true });
    symlinkSync(join(home, "credentials-lib"), join(shop, "lib"));
    for (const file of [join(shop, "gcloud-Credentials.json"), join(shop, ".npmrc"), join(shop, "user-credentials/form.ts"), join(home, "credentials-lib/index.ts")]) put(file, "CANARY\n");
    const run = (...command: string[]) => spawnSync("/usr/bin/sandbox-exec", ["-p", boundary(shop, home), ...command], { cwd: shop, encoding: "utf8" }).stdout;
    for (const file of ["gcloud-Credentials.json", ".npmrc"]) expect(run("/bin/cat", file), file).toBe("");
    for (const file of ["user-credentials/form.ts", "lib/index.ts"]) expect(run("/bin/cat", file), file).toBe("CANARY\n");
    expect(run("/bin/ls", ".")).toContain("user-credentials");
    expect(run("/bin/ls", "user-credentials")).toBe("form.ts\n");
  });

  it.runIf(process.platform === "darwin")("stays closed under the Mac's own limits when a protected file or folder is a link", () => {
    mkdirSync(join(home, "dotfiles/ssh"), { recursive: true });
    rmSync(join(home, ".ssh"), { recursive: true });
    symlinkSync(join(home, "dotfiles/ssh"), join(home, ".ssh"));
    for (const folder of ["shared", "other"]) mkdirSync(join(home, folder));
    for (const file of ["dotfiles/ssh/id_work", "shop-secrets", "shared/.env", "shared/guide.md", "other/.env"]) put(join(home, file), "CANARY\n");
    symlinkSync(join(home, "other/.env"), join(root, "api/.env.local"));
    symlinkSync(join(home, "shared"), join(root, "shared"));
    symlinkSync(join(home, "shop-secrets"), join(root, ".env"));
    put(join(root, "api/values.txt"), "CANARY\n");
    symlinkSync("values.txt", join(root, "api/.env"));
    put(join(root, "cart.ts"), "CANARY\n");
    // Following this one would close the whole project.
    symlinkSync("..", join(root, "api/credentials"));
    const read = (file: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", boundary(root, home), "/bin/cat", file], { cwd: root, encoding: "utf8" }).stdout;
    for (const file of [".env", join(home, "shop-secrets"), "api/.env", "api/values.txt", join(home, ".ssh/id_work"), join(home, "dotfiles/ssh/id_work"), "api/.env.local", "shared/.env"])
      expect(read(file), file).toBe("");
    for (const file of ["cart.ts", "shared/guide.md"]) expect(read(file), file).toBe("CANARY\n");
  });

  it.runIf(process.platform === "darwin")("stays closed under the Mac's own limits: other capitals, searches, links, renaming and writing", () => {
    for (const file of [".env", "api/.env.local", "cart.ts"]) put(join(root, file), "CANARY\n");
    put(join(home, ".ssh/id_rsa"), "CANARY\n");
    symlinkSync(join(root, ".env"), join(root, "plain.txt"));
    const run = (...command: string[]) => spawnSync("/usr/bin/sandbox-exec", ["-p", boundary(root, home), ...command], { cwd: root, encoding: "utf8" });
    expect(run("/bin/cat", "cart.ts").stdout).toBe("CANARY\n");
    for (const file of [".env", ".ENV", "api/.env.local", "plain.txt", join(home, ".ssh/id_rsa")]) expect(run("/bin/cat", file)).toMatchObject({ stdout: "", status: 1 });
    expect(run("/usr/bin/grep", "-rl", "CANARY", ".").stdout.trim()).toBe("./cart.ts");
    expect(run("/bin/mv", ".env", "moved.txt").status).toBe(1);
    expect(run("/usr/bin/touch", "api/.env.new").status).toBe(1);
    expect(run("/usr/bin/touch", "new.ts").status).toBe(0);
    expect(run("/bin/ls", join(home, ".ssh")).status).toBe(1);
  });
});

it("sees when two folders share files", () => {
  symlinkSync(root, join(home, "link"));
  expect(overlap(root, root)).toBe(true);
  expect(overlap(join(home, "link"), root)).toBe(true);
  expect(overlap(join(root, "api"), root)).toBe(true);
  expect(overlap(root, join(root, "api"))).toBe(true);
  mkdirSync(join(home, "shop"));
  mkdirSync(join(home, "shop-web"));
  expect(overlap(join(home, "shop"), join(home, "shop-web"))).toBe(false);
  expect(overlap(join(home, "gone"), join(home, "gone"))).toBe(true);
});
