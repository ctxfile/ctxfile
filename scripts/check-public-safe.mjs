// Publish-time guard: fails if anything private would enter an npm tarball.
// Wired into the packing scripts of the public packages (core, relay), so a
// stray `npm publish` cannot leak billing code, signing material, internal
// notes, a secret, or the paths of the computer that built it. Complements the
// pre-push guard.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const FORBIDDEN = [
  { re: /(^|\/)packages\/pro\//i, why: "sources of the former closed add-on" },
  { re: /(^|\/)(fulfillment|billing)\//i, why: "billing code or customer records" },
  { re: /(^|\/)(license-issuer|issue-license)\b/i, why: "license issuing" },
  { re: /(^|\/)FOUNDER-ACTIONS\.md$/i, why: "private founder runbook" },
  { re: /(^|\/)TESTING\.md$/i, why: "internal test plan" },
  { re: /(^|\/)\.env(\.|$)/i, why: "environment secrets" },
  { re: /\.(pem|key|p12|pfx|p8|ppk|jks|keystore|mobileprovision|provisionprofile)$/i, why: "key material" },
  { re: /(^|\/)keys?\//i, why: "key directory" },
];

const LEAKS = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\n|\s)*[A-Za-z0-9+/]{4}|MC4CAQAwBQYDK2VwBCIEI[A-Za-z0-9+/]{43}/, why: "a private key" },
  // The kinds that ctxfile itself redacts (packages/core/src/redact.ts). A key
  // has digits in it; a made-up "sk-your-key-goes-here" has none.
  {
    re: new RegExp(
      [
        /\bsk-(?:ant-|proj-|or-)[\w-]{32,}/,
        /\bsk-(?=[\w-]*\d)[\w-]{20,}/,
        /\bgh[pousr]_\w{20,}/,
        /\bgithub_pat_\w{20,}/,
        /\bctx_[\w-]{43}(?![\w-])/,
        /\bnpm_[A-Za-z0-9]{36}/,
        /\bAKIA[0-9A-Z]{16}\b/,
        /\bxai-\w{40,}/,
        /\b(?:ntn|secret)_[A-Za-z0-9]{20,}\b/,
        /\bxox[baprs]-[A-Za-z0-9-]{8,}/,
        /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/,
      ]
        .map((kind) => kind.source)
        .join("|")
    ),
    why: "an access token",
  },
  { re: /(?:\/Users\/|\/home\/|\b[A-Z]:\\+Users\\+)(?!(?:me|you|user|username|name)\b)[\w.-]+[/\\]/, why: "a path on the computer that built it" },
  { re: /\bpolar\.sh\b|\bctxfile-fulfillment\b/, why: "the former shop" },
];

export function violations(paths) {
  return paths.flatMap((file) => {
    const rule = FORBIDDEN.find(({ re }) => re.test(file));
    return rule ? [`${file} (${rule.why})`] : [];
  });
}

/** What a file's text gives away, without repeating it. */
export function leaks(text) {
  return LEAKS.filter(({ re }) => re.test(text)).map(({ why }) => why);
}

function fail(message) {
  console.error(`check-public-safe: ${message}`);
  process.exit(1);
}

function packedFiles() {
  let raw;
  try {
    // --ignore-scripts: we only need the file manifest, not to run prepack (whose
    // build output would otherwise pollute the JSON on stdout).
    raw = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (error) {
    fail(`could not compute pack contents: ${error instanceof Error ? error.message : error}`);
  }
  try {
    return JSON.parse(raw).flatMap((entry) => (entry.files ?? []).map((file) => file.path));
  } catch {
    fail("could not parse `npm pack --dry-run --json` output");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = packedFiles();
  if (paths.length === 0) fail("the tarball would be empty");
  const found = [
    ...violations(paths),
    ...paths.flatMap((file) => leaks(readFileSync(file, "latin1")).map((why) => `${file} contains ${why}`)),
  ];
  if (found.length > 0) fail(`REFUSING to publish:\n${found.map((line) => `  - ${line}`).join("\n")}`);
  console.error(`check-public-safe: ${paths.length} files, nothing private. OK to publish.`);
}
