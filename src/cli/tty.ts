import { isCIEnv } from "./work-hint.js";

export function isPlain(): boolean {
  return (
    !process.stdout.isTTY ||
    isCIEnv(process.env) ||
    Boolean(process.env.NO_COLOR) ||
    process.env.TERM === "dumb"
  );
}
