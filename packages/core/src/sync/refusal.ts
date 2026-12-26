import { z } from "zod";
import { singleLine } from "../tasks.js";

const refusal = z.object({ error: z.string() });
const LONGEST = 300;

/** Why a relay said no, in its own words. Something else can answer at its address, such as a proxy with a page
    of its own, and that is not quoted. Neither is anything that could change how a terminal shows it. */
export async function refusalOf(response: Response, route: string): Promise<Error> {
  const parsed = refusal.safeParse(await response.json().catch(() => null));
  const said = parsed.success ? singleLine(parsed.data.error).slice(0, LONGEST) : "";
  return new Error(said ? `the relay refused this (${response.status}): ${said}` : `the relay answered ${response.status} to ${route}`);
}
