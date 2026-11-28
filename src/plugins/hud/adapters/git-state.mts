import { type GitBranchState } from "../core/statusline.mjs";
import { execFileSync } from "node:child_process";

export function gitState(cwd: string): GitBranchState | undefined {
  try {
    const out = execFileSync(
      "git",
      ["-C", cwd, "status", "--porcelain=v2", "--branch", "-uno"],
      { encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"] },
    );
    const lines = out.split("\n").filter(Boolean);
    const head = lines.find((l) => l.startsWith("# branch.head "))?.slice(14);
    const oid = lines.find((l) => l.startsWith("# branch.oid "))?.slice(13, 20);
    return {
      branch: head === "(detached)" ? oid : head,
      dirty: lines.some((l) => !l.startsWith("#")),
    };
  } catch {
    return undefined;
  }
}
