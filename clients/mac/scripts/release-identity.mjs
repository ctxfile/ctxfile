import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isStarted } from "./started.mjs";

export function validPublisher({ team, publisher, identity }) {
  return /^[A-Z0-9]{10}$/.test(team ?? "") &&
    Boolean(publisher?.trim()) &&
    identity === `Developer ID Application: ${publisher} (${team})`;
}

export function containsLocalPath(buffer, home) {
  return buffer.includes(Buffer.from(home + "/")) || buffer.includes(Buffer.from(home + "/", "utf16le"));
}

/**
 * The folder whose name in the app would tell who built it, or where: the home folder.
 * GitHub's computers all share one, and libraries built there contain it, so on those
 * it is the folder of this project.
 */
export function telltaleFolder(home, project) {
  return home === "/Users/runner" ? project : home;
}

function checkPaths(directory, folder = telltaleFolder(homedir(), dirname(import.meta.dirname))) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) checkPaths(path, folder);
    if (entry.isFile() && containsLocalPath(readFileSync(path), folder)) {
      throw new Error("Local home directory embedded in " + entry.name);
    }
  }
}

const certificates = () => execFileSync("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" });

/** The publisher everyone will see, once it is sure that the certificate is theirs. */
export function checkIdentity(env = process.env, list = certificates) {
  const { CTXFILE_SIGN_IDENTITY: fingerprint, CTXFILE_TEAM_ID: team, CTXFILE_PUBLISHER: publisher } = env;
  if (!/^[A-F0-9]{40}$/.test(fingerprint ?? "")) throw new Error("A certificate fingerprint is required.");
  const identity = list().split("\n").find(line => line.includes(' ' + fingerprint + ' "'))?.split('"')[1];
  if (!validPublisher({ team, publisher, identity })) {
    throw new Error("Signing blocked. CTXFILE_PUBLISHER and CTXFILE_TEAM_ID must match the chosen Developer ID certificate exactly.");
  }
  return publisher;
}

if (isStarted(import.meta.filename)) {
  try {
    if (process.argv[2] === "--check-signing") console.log("Signing as " + checkIdentity() + ". Everyone who opens the app can see this name.");
    else if (process.argv[2]?.endsWith(".app")) checkPaths(process.argv[2]);
    else throw new Error("Specify the app bundle or --check-signing.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
