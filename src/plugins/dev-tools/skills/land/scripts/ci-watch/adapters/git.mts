// The local checkout's HEAD, for `--commit` without a target.
import { execFile } from "node:child_process";
import type { Git } from "../runtime/ports.mjs";

export const localGit: Git = {
  head: () =>
    new Promise((resolve) => {
      execFile("git", ["rev-parse", "HEAD"], (error, stdout) => {
        const sha = stdout.trim();
        resolve(error || sha === "" ? undefined : sha);
      });
    }),
};
