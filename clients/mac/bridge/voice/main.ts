import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import qrcode from "qrcode-generator";
import { DEFAULT_PORT, socketURL } from "../../shared/voice.js";
import { Harness } from "../harness/harness.js";
import { fileJournal } from "../harness/journal.js";
import { projectRoot } from "../protection.js";
import type { DesktopServices } from "../service.js";
import { channelKey, openChannel, type Channel } from "./channel.js";
import { finishedJob, serveLocal, type LocalFrame } from "./local.js";
import { voiceProviders } from "./provider.js";
import { Station, type VoiceSettings } from "./station.js";

const folder = join(homedir(), ".ctxfile");
const keyFile = join(folder, "voice-channel.key");
const services: DesktopServices = { request: (url, init) => fetch(url, init) };
const name = hostname().replace(/\.local$/, "").replaceAll("-", " ").slice(0, 60) || "My computer";

const help = `ctxfile voice station

Runs the voice agent on this computer so a phone can control it.

  npm run station -- [options]

  --project <folder>   Project agents work in (repeat to offer more)
  --edits              Let agents change files in the projects given with --project
  --control            Let agents open apps, click and type on this Mac. Anything that sends, deletes or buys needs your yes on the phone
  --memory             Give agents the facts saved in ctxfile, and let them be added to by voice
  --provider <id>      ${Object.keys(voiceProviders).join(" or ")} (default: grok with a key, otherwise practice)
  --model <name>       Voice model, instead of the provider's default
  --voice <name>       Voice, instead of the provider's default
  --port <number>      Port for phones (default ${DEFAULT_PORT})
  --public <address>   Extra address for the pairing code: host:port or wss://host/channel
  --new-key            Replace the pairing key, which disconnects every paired phone
  --help               Show this message

Set the voice key in CTXFILE_VOICE_KEY. It is never accepted as an option.
Phones reach this computer on the same network, over Tailscale, or at the --public address.
`;

function build(finished?: (frame: LocalFrame) => void): Station {
  const events = Station.events(
    () => station,
    (job) => finished?.({ type: "finished", job: finishedJob(job) }),
  );
  const station: Station = new Station(name, new Harness(services, events, fileJournal(join(folder, "harness.log"))));
  return station;
}

/** Agents run in their own process groups. Give them a moment to stop before leaving. */
async function leave(station: Station, channel?: Channel) {
  const busy = station.harness.jobs.working.length > 0;
  station.close();
  await channel?.close();
  if (busy) await new Promise((resolve) => setTimeout(resolve, 1500));
  process.exit(0);
}

async function local() {
  let channel: Channel | undefined;
  let wanted = false;
  let port = DEFAULT_PORT;
  let root: string | undefined;
  let models: string | undefined;
  let work = Promise.resolve();
  let recovered = false;
  const station = build((frame) => app.send(frame));

  // Opening and closing are queued so a quick off and on cannot leave two servers behind.
  const phones = (renew = false) => {
    work = work.then(async () => {
      if (channel && (!wanted || renew)) {
        await channel.close();
        channel = undefined;
      }
      try {
        // A new key has to take effect even while phones are off, or old phones would still work later.
        const key = channelKey(keyFile, renew);
        if (!wanted) return app.send({ type: "pairing" });
        channel ??= await openChannel(station, { key, name, port });
        app.send({ type: "pairing", link: channel.link });
      } catch {
        app.send({ type: "pairing", problem: "Phones can’t connect because another app is using port " + port + "." });
      }
    });
  };
  const app = serveLocal({
    station,
    input: process.stdin,
    output: process.stdout,
    renew: () => phones(true),
    configure(value) {
      const { harness } = station;
      harness.context.reference = value.reference;
      harness.context.root = value.root;
      station.enter({ thread: value.thread, private: value.private });
      // A project chosen by voice stays until the person picks a different one in the app.
      const moved = value.root !== root;
      root = value.root;
      harness.settings = {
        edits: value.edits,
        control: value.control,
        memory: value.memory,
        models: value.models,
        folders: value.folders,
        discover: true,
        root: moved ? value.root : harness.settings.root,
      };
      const picked = JSON.stringify(value.models);
      if (picked !== models) harness.recheck();
      models = picked;
      const { provider, key, model, voice, endpoint } = value;
      station.configure({ provider, key, model, voice, endpoint });
      station.attend(value.attentive, value.hears);
      if (!recovered) harness.recover();
      recovered = true;
      port = value.port ?? DEFAULT_PORT;
      if (value.phone !== wanted) {
        wanted = value.phone;
        phones();
      }
    },
  });
  process.on("SIGTERM", () => void leave(station, channel));
  await app.ended;
  await leave(station, channel);
}

async function headless() {
  const { values } = parseArgs({
    options: {
      project: { type: "string", multiple: true },
      edits: { type: "boolean" },
      control: { type: "boolean" },
      memory: { type: "boolean" },
      provider: { type: "string" },
      model: { type: "string" },
      voice: { type: "string" },
      port: { type: "string" },
      public: { type: "string" },
      "new-key": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return void process.stdout.write(help);
  const key = process.env.CTXFILE_VOICE_KEY ?? "";
  // Agents are separate programs. They have no reason to see the voice key.
  delete process.env.CTXFILE_VOICE_KEY;
  const provider = values.provider ?? (key ? "grok" : "practice");
  const port = Number(values.port ?? DEFAULT_PORT);
  if (!voiceProviders[provider]) throw new Error("Unknown voice provider. See --help.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Choose a port from 1 to 65535.");
  if (values.public && !socketURL(values.public)) throw new Error("--public takes host:port or a wss:// address.");
  if (voiceProviders[provider].needsKey && !key) throw new Error("Set CTXFILE_VOICE_KEY first, or use --provider practice.");

  const folders = (values.project ?? []).map(projectRoot);
  const station = build();
  station.harness.settings = { edits: values.edits ?? false, control: values.control ?? false, memory: values.memory ?? false, models: {}, folders, discover: !folders.length, root: folders[0] };
  const settings: VoiceSettings = { provider, key, model: values.model, voice: values.voice };
  station.configure(settings);
  station.harness.recover();
  const channel = await openChannel(station, {
    key: channelKey(keyFile, values["new-key"]),
    name,
    port,
    publicURL: values.public,
  });
  const code = qrcode(0, "L");
  code.addData(channel.link);
  code.make();
  process.stdout.write(
    `\n${code.createASCII(1, 2)}\n\nScan this in the ctxfile phone app, or paste the link:\n${channel.link}\n\n` +
      `Voice: ${station.view().provider.label} · Project: ${station.harness.project ?? "none"} · File changes: ${values.edits ? "allowed" : "off"} · Computer control: ${values.control ? "allowed" : "off"} · Saved memory: ${values.memory ? "shared with agents" : "off"}\n` +
      `Anyone with this code can use your agents. Press Control-C to stop.\n`,
  );
  await station.harness.refresh();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void leave(station, channel));
}

(process.argv.includes("--stdio") ? local() : headless()).catch((error: unknown) => {
  const code = error instanceof Error && "code" in error ? String(error.code) : "";
  const known = error instanceof Error && (!code || code.startsWith("ERR_PARSE_ARGS"));
  console.error(known ? error.message : "The voice station couldn’t start.");
  process.exitCode = 1;
});
