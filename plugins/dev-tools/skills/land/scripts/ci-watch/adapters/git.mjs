// The local checkout's HEAD, for `--commit` without a target.
import { execFile } from "node:child_process";
export const localGit = {
    head: () => new Promise((resolve) => {
        execFile("git", ["rev-parse", "HEAD"], (error, stdout) => {
            const sha = stdout.trim();
            resolve(error || sha === "" ? undefined : sha);
        });
    }),
};
