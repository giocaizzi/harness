// What a land-many run keeps for each PR, and the steps every part of a round shares: ending a PR, striking it,
// waiting on gh's `is expected` refusal, disarming a stack.
import type { PrRead } from "../../ci-watch/core/checks.mjs";
import { firstLine, lastLine } from "../../ci-watch/core/model.mjs";
import type { Call, Ctx } from "../../ci-watch/runtime/ports.mjs";
import type { StepView } from "../../ci-watch/runtime/stepview.mjs";
import type { Config } from "../core/args.mjs";
import { disarmSuffix, disarms, resultLine } from "../core/lines.mjs";

export interface Entry {
  pr: string;
  done: boolean;
  /** The line's `what` once it ended; empty until then. */
  res: string;
  /** Times it was enqueued. */
  enq: number;
  /** gh failures in a row. */
  fails: number;
  /** auto-merge asked for ("auto"), refused so it merges directly, or requested through merge-async. */
  armed: 0 | "auto" | "direct" | "async";
  /** A merge-async request was made, or gh refused the PR as part of a stack. */
  stacked: boolean;
  /** The pending merge-async request. */
  uuid: string | undefined;
  /** The PR the merge-async request and the stack arming went to: itself, or its stack's top layer. */
  tgt: string;
  tnode: string | undefined;
  /** 0 untried, 1 refused (or dropped), 2 armed on the stack's top layer with includeStack. */
  sarm: 0 | 1 | 2;
  /** What it last waited on: the TIMEOUT line names it. */
  last: string;
  /** Its url (where to listen) and head, once read. */
  url: string | undefined;
  head: string;
  /** Its required checks are pending: the step view follows its head. */
  watch: boolean;
  view: StepView | undefined;
}

export const newEntry = (pr: string): Entry => ({
  pr,
  done: false,
  res: "",
  enq: 0,
  fails: 0,
  armed: 0,
  stacked: false,
  uuid: undefined,
  tgt: pr,
  tnode: undefined,
  sarm: 0,
  last: "unknown",
  url: undefined,
  head: "",
  watch: false,
  view: undefined,
});

/** Where a PR stands in this round: what its read said. */
export type View = Pick<PrRead, "state" | "merge">;

export class Land {
  readonly entries: Entry[];
  /** 0 until a PR ends other than merged. */
  status = 0;
  left: number;
  events = true;
  /** A signal ended the run: no call goes out any more (the run is being torn down). */
  halted = false;

  constructor(
    readonly ctx: Ctx,
    readonly config: Config,
    /** `<owner>/<name>` of the repo. */
    readonly slug: string,
    /** Its default branch. */
    readonly dflt: string,
  ) {
    this.entries = config.prs.map(newEntry);
    this.left = this.entries.length;
  }

  /** gh asked to disarm the stack's top layer: the line's suffix. */
  async disarm(e: Entry, call: Call = this.ctx.call): Promise<string> {
    const r = await call("gh api", [
      "api",
      "graphql",
      "-f",
      "query=mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{number}}}",
      "-f",
      `id=${e.tnode ?? ""}`,
    ]);
    return disarmSuffix(r.code === 0 ? undefined : (lastLine(r.stderr) ?? ""));
  }

  /** Prints the entry's line, disarming an armed stack when it did not merge or close. */
  async finish(e: Entry, what: string): Promise<void> {
    const suffix = e.sarm === 2 && disarms(what) ? await this.disarm(e) : "";
    this.ctx.out(resultLine(e.pr, what, suffix));
    e.res = what;
    e.done = true;
    this.left--;
    if (!what.startsWith("MERGED")) this.status = 1;
  }

  /** One more gh failure in a row for the PR; the third ends it with the error's first line. */
  async strike(e: Entry, error: string): Promise<void> {
    e.fails++;
    if (e.fails >= 3) await this.finish(e, `ERROR ${firstLine(error)}`);
  }

  /** True when gh refused because a required check is not reported yet: the PR then waits like a pending one. */
  expected(e: Entry, v: View, stderr: string): boolean {
    if (!/Required status check .* is expected/.test(stderr)) return false;
    e.last = `${v.state} ${v.merge}, waiting: ${firstLine(stderr)}`;
    e.fails = 0;
    return true;
  }
}

/** True when gh refused because the PR is part of a stack, which only merge-async can land. */
export const stackRefused = (stderr: string): boolean =>
  stderr.includes("part of a stack");
