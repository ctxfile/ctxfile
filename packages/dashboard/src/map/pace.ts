/** Pixels drawn per point, sharpest first. A computer that can't keep up moves down until the scene is smooth. */
export const sharpness = [2, 1.5, 1] as const;

const WINDOW = 1.5;
/** Browsers draw thirty a second to save power, and that looks fine. */
const SLOWEST = 27;
/** Longer than this between two pictures means the page was in the background. */
const AWAY = 2;

export interface Pace {
  frames: number;
  seconds: number;
  /** The first moments after a start or a change are always slower, so they don't count. */
  settled: boolean;
}

export const createPace = (): Pace => ({ frames: 0, seconds: 0, settled: false });

/** Counts one picture, drawn this many seconds after the last. True when the scene needs fewer pixels. */
export function count(pace: Pace, elapsed: number): boolean {
  if (elapsed > AWAY) {
    Object.assign(pace, createPace());
    return false;
  }
  pace.frames += 1;
  pace.seconds += elapsed;
  if (pace.seconds < WINDOW) return false;
  const slow = pace.settled && pace.frames / pace.seconds < SLOWEST;
  Object.assign(pace, createPace(), { settled: !slow });
  return slow;
}
