import { realpathSync } from "node:fs";

/** Whether this file is the program that was started, and not imported. import.meta.main says so only from Node 24.2 on. */
export const isStarted = (file) => !!process.argv[1] && realpathSync(process.argv[1]) === file;
