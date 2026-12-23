// Static export. Only configure these after checking the signed, notarized release asset.
export function macRelease() {
  const url = process.env.NEXT_PUBLIC_MAC_DMG_URL ?? "";
  const sha256 = process.env.NEXT_PUBLIC_MAC_SHA256 ?? "";
  const match =
    /^(https:\/\/github\.com\/ctxfile\/ctxfile-mac)\/releases\/download\/(v\d+\.\d+\.\d+)\/[\w.-]+\.dmg$/.exec(
      url,
    );
  if (!match || !/^[a-f0-9]{64}$/i.test(sha256)) return null;
  const [, repo, tag] = match;
  return { url, sha256, tag, source: repo + "/tree/" + tag, notes: repo + "/releases/tag/" + tag };
}
