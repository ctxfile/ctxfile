import { clean } from "../protection.js";

const tail = (text: string, limit: number) =>
  text.length > limit ? "[Earlier material omitted]\n" + text.slice(-limit) : text;

/** The app thread that work belongs to. */
export interface Place {
  thread?: string;
  /** What happens in a private chat is only ever visible inside it. */
  private: boolean;
}
export const visible = (from: Place, to: Place) => !from.private || (to.private && from.thread === to.thread);

/** What agents get to see of earlier work. Newest material survives when space runs out. */
export class SharedContext {
  private entries: { who: string; text: string; from: Place }[] = [];
  /** The open thread on the Mac, supplied by the app. */
  reference = "";
  place: Place = { private: false };
  /** The project the open thread is about. */
  root?: string;

  constructor(private readonly budget = 40_000) {}

  add(who: string, text: string, from: Place = { private: false }) {
    this.entries.push({ who, text: clean(text).slice(0, 8_000), from });
    this.entries = this.entries.slice(-40);
  }

  /** Saved facts go last: when a long discussion needs the room, the oldest material at the front makes way first. */
  render(project?: string, saved = "", reference = this.reference): string {
    const entries = this.entries.filter(({ from }) => visible(from, this.place));
    const recent = tail(entries.map(({ who, text }) => who + ":\n" + text).join("\n\n"), this.budget / 2);
    const thread = tail(clean(reference), this.budget - recent.length - saved.length - 200);
    return [
      project ? "Project: " + project : "",
      thread ? "Open thread\n" + thread : "",
      recent ? "Work from this voice session\n" + recent : "",
      saved ? "Saved memory\n" + saved : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }
}
