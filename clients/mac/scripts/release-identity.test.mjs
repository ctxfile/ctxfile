import { test } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkIdentity, validPublisher, containsLocalPath, telltaleFolder } from "./release-identity.mjs";

const team = "T3ST123456";
const publisher = "Example Software";
const certificate = (name) => `Developer ID Application: ${name} (${team})`;

test("signs only as the publisher and team that were named for this build", () => {
  assert.ok(validPublisher({ team, publisher, identity: certificate(publisher) }));
  assert.equal(validPublisher({ team, publisher, identity: certificate("Example Software LLC") }), false);
  assert.equal(validPublisher({ team, publisher: "Example", identity: certificate(publisher) }), false);
  assert.equal(validPublisher({ team: "AN0TH3R123", publisher, identity: certificate(publisher) }), false);
});

test("has no publisher of its own: a missing name, team or certificate stops the signing", () => {
  for (const identity of ["-", "", undefined, certificate("Someone Else")]) {
    assert.equal(validPublisher({ team, publisher, identity }), false);
  }
  for (const missing of ["", "  ", undefined]) {
    assert.equal(validPublisher({ team, publisher: missing, identity: certificate(missing) }), false);
    assert.equal(validPublisher({ team: missing, publisher, identity: certificate(publisher) }), false);
  }
});

test("detects local paths in binary contents and leaves remapped paths alone", () => {
  for (const encoding of ["utf8", "utf16le"]) {
    assert.ok(containsLocalPath(Buffer.from("\0/Users/example/Projects/File.swift", encoding), "/Users/example"));
  }
  assert.equal(containsLocalPath(Buffer.from("/ctxfile/Sources/File.swift"), "/Users/example"), false);
});

test("looks for the builder's home folder, and on GitHub's shared computers for this project's own", () => {
  assert.equal(telltaleFolder("/Users/example", "/Users/example/ctxfile/clients/mac"), "/Users/example");
  assert.equal(telltaleFolder("/Users/runner-up", "/Users/runner-up/ctxfile"), "/Users/runner-up");
  // Other people's libraries are built there too, so its home folder is in some of them.
  const shared = telltaleFolder("/Users/runner", "/Users/runner/work/ctxfile/ctxfile/clients/mac");
  assert.equal(containsLocalPath(Buffer.from("/Users/runner/.cargo/registry/src/lib.rs"), shared), false);
  assert.ok(containsLocalPath(Buffer.from("/Users/runner/work/ctxfile/ctxfile/clients/mac/Sources/File.swift"), shared));
});

const script = join(import.meta.dirname, "release-identity.mjs");
/** Runs it like the signing script does. Before Node 24.2 a program couldn't ask whether it was the one that was started. */
const run = ({ args, env = {}, path = script, older = false }) => {
  const before = older ? ["--import", "data:text/javascript," + encodeURIComponent('import { registerHooks } from "node:module"; registerHooks({ load(url, context, next) { const result = next(url, context); return url.endsWith("release-identity.mjs") ? { ...result, source: "delete import.meta.main;" + result.source } : result; } });')] : [];
  return spawnSync(process.execPath, [...before, path, ...args], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: homedir(), ...env } });
};
const fingerprint = "0".repeat(40);

test.each([false, true])("stops the signing when it is run without a certificate (older Node: %s)", (older) => {
  // Anything that looks like a fingerprint would have it read the certificates on this computer.
  for (const CTXFILE_SIGN_IDENTITY of [undefined, "", "Developer ID Application", fingerprint.slice(1)]) {
    const env = { CTXFILE_TEAM_ID: team, CTXFILE_PUBLISHER: publisher, ...(CTXFILE_SIGN_IDENTITY === undefined ? {} : { CTXFILE_SIGN_IDENTITY }) };
    const result = run({ args: ["--check-signing"], env, older });
    assert.notEqual(result.status, 0, JSON.stringify(env));
    assert.match(result.stderr, /certificate/);
  }
  assert.notEqual(run({ args: [], older }).status, 0);
});

test("signs only with the certificate that has the fingerprint, and only when its name and team are the ones given", () => {
  const complete = { CTXFILE_SIGN_IDENTITY: fingerprint, CTXFILE_TEAM_ID: team, CTXFILE_PUBLISHER: publisher };
  const certificates = () => `  1) ${"1".repeat(40)} "${certificate("Someone Else")}"\n  2) ${fingerprint} "${certificate(publisher)}"\n     2 valid identities found\n`;
  assert.equal(checkIdentity(complete, certificates), publisher);
  for (const wrong of [{ CTXFILE_TEAM_ID: "" }, { CTXFILE_TEAM_ID: "AN0TH3R123" }, { CTXFILE_PUBLISHER: "" }, { CTXFILE_PUBLISHER: "Someone Else" }, { CTXFILE_SIGN_IDENTITY: "1".repeat(40) }, { CTXFILE_SIGN_IDENTITY: "2".repeat(40) }])
    assert.throws(() => checkIdentity({ ...complete, ...wrong }, certificates), /Signing blocked/, JSON.stringify(wrong));
});

test.each([false, true])("reads the app it is given, also through a link (older Node: %s)", (older) => {
  const folder = mkdtempSync(join(tmpdir(), "ctxfile-identity-"));
  try {
    const app = join(folder, "Example.app");
    mkdirSync(app);
    writeFileSync(join(app, "program"), "/ctxfile/Sources/File.swift");
    const link = join(folder, "check.mjs");
    symlinkSync(script, link);
    for (const path of [script, link]) assert.equal(run({ args: [app], older, path }).status, 0);
    // The folder it looks for is another one on GitHub's computers.
    writeFileSync(join(app, "program"), telltaleFolder(homedir(), dirname(import.meta.dirname)) + "/Sources/File.swift");
    for (const path of [script, link]) {
      const result = run({ args: [app], older, path });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Local home directory/);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
