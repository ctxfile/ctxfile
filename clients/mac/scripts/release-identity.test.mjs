import { test } from "vitest";
import assert from "node:assert/strict";
import { validPublisher, containsLocalPath } from "./release-identity.mjs";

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
