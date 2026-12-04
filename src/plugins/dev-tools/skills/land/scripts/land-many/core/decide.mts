// What a PR's read says to do next: verdicts and queue facts in, a decision out. Pure.
import type { Verdict } from "../../forge-watch/core/checks.mjs";
import { topEndedWhat } from "./lines.mjs";

export type Gate =
  | { kind: "fail"; what: string }
  | { kind: "wait"; last: string; pending: boolean }
  | { kind: "go" };

/**
 * The checks on the head against the PR: any failure ends it, pending required checks and any workflow run still
 * running on the head (even with every required check green) hold it. `at` is its `<state> <merge state>`.
 */
export function gate(v: Verdict, running: readonly string[], at: string): Gate {
  if (v.kind === "fail")
    return { kind: "fail", what: `FAILED check ${v.text}` };
  if (v.kind === "pending") {
    return {
      kind: "wait",
      last: `${at}, pending: ${v.names.join(",")}`,
      pending: true,
    };
  }
  if (running.length > 0) {
    return {
      kind: "wait",
      last: `${at}, running: ${running.join(",")}`,
      pending: false,
    };
  }
  return { kind: "go" };
}

/** The top layer of an armed stack, as one read of it says. */
export interface Top {
  state: string;
  merge: string;
  queued: boolean;
  armed: boolean;
}

export type StackStep =
  /** The entry ends; `released` when there is nothing left to disarm. */
  | { kind: "end"; what: string; released: boolean }
  /** GitHub dropped the arming: back to the merge-async request. */
  | { kind: "dropped" }
  | { kind: "armed" };

/** An armed stack: the entry ends as for a normal PR, judged on its top layer (`own` when the PR is that layer). */
export function stackStep(
  own: boolean,
  top: string,
  t: Top,
  v: Verdict,
): StackStep {
  if (t.state === "CLOSED") {
    return own
      ? { kind: "end", what: "CLOSED", released: false }
      : { kind: "end", what: topEndedWhat(top, "CLOSED"), released: true };
  }
  if (t.state !== "OPEN") return { kind: "armed" };
  if (t.merge === "DIRTY")
    return { kind: "end", what: "DIRTY", released: false };
  if (v.kind === "fail") {
    return { kind: "end", what: `FAILED check ${v.text}`, released: false };
  }
  return !t.armed && !t.queued ? { kind: "dropped" } : { kind: "armed" };
}
