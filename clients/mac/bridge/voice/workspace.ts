import type { Configuration } from "./local.js";
import type { Station } from "./station.js";

/** Follows the app: what agents may do, the chat that is open there, and the voice. "phones" opens and closes the way in for them. */
export function follow(station: Station, phones: (on: boolean, port?: number) => void): (value: Configuration) => void {
  const { harness } = station;
  let root: string | undefined;
  let models: string | undefined;
  let recovered = false;
  return (value) => {
    // A project chosen by voice stays until the person picks a different one in the app.
    const moved = value.root !== root;
    root = value.root;
    const { edits, control, memory, folders, reference, provider, key, model, voice, endpoint } = value;
    // First, because it takes rights away, and because a conversation that starts afresh below is told about it.
    harness.settings = { edits, control, memory, models: value.models, folders, discover: true, root: moved ? root : harness.settings.root };
    phones(value.phone, value.port);
    const picked = JSON.stringify(value.models);
    if (picked !== models) harness.recheck();
    models = picked;
    station.open({ root, reference, place: { thread: value.thread, private: value.private } });
    station.configure({ provider, key, model, voice, endpoint });
    station.attend(value.attentive, value.hears);
    if (!recovered) harness.recover();
    recovered = true;
  };
}
