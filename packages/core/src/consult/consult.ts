import { ProviderHttpError, type Provider } from "./providers.js";

export interface ConsultAnswer {
  provider: string;
  answer: string | null;
  error?: string;
}

export interface ConsultResult {
  answers: ConsultAnswer[];
  diff: string;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
/** Scripts that put no spaces between words, or where one or two characters are a whole word. */
const COMPACT_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/** The words that carry meaning, in any script. */
function tokenize(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}_]+/u)
    .flatMap((piece) => (COMPACT_SCRIPT.test(piece) ? [...segmenter.segment(piece)].map(({ segment }) => segment) : [piece]));
  return new Set(words.filter((word) => word.length > (COMPACT_SCRIPT.test(word) ? 1 : 3)));
}

/** null when one of them has no words to compare. */
function overlap(a: Set<string>, b: Set<string>): number | null {
  if (a.size === 0 || b.size === 0) return null;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

/** Composes a local, structural diff — no extra model call. */
function buildDiff(answers: ConsultAnswer[]): string {
  const ok = answers.filter((a): a is ConsultAnswer & { answer: string } => a.answer !== null);
  const failed = answers.filter((a) => a.answer === null);
  const lines: string[] = [];

  lines.push(`Consulted ${answers.length} provider(s): ${ok.length} answered, ${failed.length} failed.`);
  for (const failure of failed) lines.push(`- ${failure.provider} failed: ${failure.error}`);

  if (ok.length >= 2) {
    lines.push("", "Pairwise agreement (vocabulary overlap):");
    for (let i = 0; i < ok.length; i += 1) {
      for (let j = i + 1; j < ok.length; j += 1) {
        const score = overlap(tokenize(ok[i]!.answer), tokenize(ok[j]!.answer));
        if (score === null) {
          lines.push(`- ${ok[i]!.provider} vs ${ok[j]!.provider}: too short to compare`);
          continue;
        }
        const label = score > 0.5 ? "largely agree" : score > 0.25 ? "partially agree" : "diverge";
        lines.push(`- ${ok[i]!.provider} vs ${ok[j]!.provider}: ${label} (${Math.round(score * 100)}% shared terms)`);
      }
    }
  }

  lines.push("", "Answers side-by-side:");
  for (const answer of ok) {
    lines.push("", `### ${answer.provider}`, answer.answer);
  }
  return lines.join("\n");
}

const DEFAULT_TIMEOUT_MS = 120_000;

export interface ConsultOptions {
  /** Aborting it stops every request; models that didn't answer yet count as cancelled. */
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Called as each model settles, in that order. */
  onAnswer?: (answer: ConsultAnswer) => void;
}

function describeFailure(error: unknown): string {
  if (!(error instanceof ProviderHttpError)) return "could not answer";
  if (error.status === 401 || error.status === 403) return "did not accept the key";
  if (error.status === 404) return "does not know this model";
  return error.status === 429 ? "is busy or over its limit" : "could not answer";
}

async function askOne(provider: Provider, context: string, question: string, stop: AbortSignal | undefined, timeoutMs: number): Promise<ConsultAnswer> {
  const failed = (error: string): ConsultAnswer => ({ provider: provider.name, answer: null, error });
  if (stop?.aborted) return failed("cancelled");
  const late = AbortSignal.timeout(timeoutMs);
  const signal = stop ? AbortSignal.any([stop, late]) : late;
  // Raced as well as passed on, so a provider that ignores the signal can't hold up the rest.
  let giveUp = (): void => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    giveUp = () => reject(signal.reason);
    signal.addEventListener("abort", giveUp, { once: true });
  });
  try {
    return { provider: provider.name, answer: await Promise.race([provider.ask(context, question, signal), aborted]) };
  } catch (error) {
    if (stop?.aborted) return failed("cancelled");
    if (late.aborted) return failed("took too long to answer");
    console.error(`ctxfile: ${provider.name} failed: ${error instanceof Error ? error.message : String(error)}`);
    return failed(describeFailure(error));
  } finally {
    signal.removeEventListener("abort", giveUp);
  }
}

/** Asks every model at the same time. One that fails never takes the others with it. */
export async function consult(
  providers: Provider[],
  context: string,
  question: string,
  { signal, timeoutMs = DEFAULT_TIMEOUT_MS, onAnswer }: ConsultOptions = {}
): Promise<ConsultResult> {
  const answers = await Promise.all(
    providers.map(async (provider) => {
      const answer = await askOne(provider, context, question, signal, timeoutMs);
      onAnswer?.(answer);
      return answer;
    })
  );
  return { answers, diff: buildDiff(answers) };
}
