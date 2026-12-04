// The calls that merge: the merge queue, auto-merge, a direct merge, and the stack's asynchronous merge.
import type { PrRead } from "../../forge-watch/core/checks.mjs";
import type { Done } from "../../forge-watch/runtime/ports.mjs";
import { asyncAction, parseAsync } from "../core/async.mjs";
import { queueLeftWhat } from "../core/lines.mjs";
import { stackRefused, type Entry, type Land, type View } from "./state.mjs";

/** The REST version whose docs define merge-async. */
const API_VERSION = "2026-03-10";
const VERSION_HEADER = ["-H", `X-GitHub-Api-Version: ${API_VERSION}`];

const ENQUEUE =
  "mutation($id:ID!,$head:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head}){mergeQueueEntry{position}}}";
const ARM_STACK =
  "mutation($id:ID!,$head:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,expectedHeadOid:$head,includeStack:true,mergeMethod:SQUASH}){pullRequest{number autoMergeRequest{enabledAt}}}}";

/** A stack layer's merge goes to its top layer: that PR's number, head, the default branch's queue flag and node id. */
export interface Target {
  pr: string;
  sha: string;
  queue: boolean;
  node: string;
}

/** Acts on the merge-async reply (the request or a poll of it): pending keeps its uuid, enqueued and merged and failed end the wait. */
export async function asyncResult(
  land: Land,
  e: Entry,
  v: View,
  r: Done,
): Promise<void> {
  const reply = parseAsync(r.stdout);
  const action = asyncAction(reply);
  const at = `${v.state} ${v.merge}`;
  switch (action.kind) {
    case "pending":
      // A pending reply without a uuid (parsed as "-") is requested again on a later round, never polled.
      e.uuid = action.uuid === "-" ? undefined : action.uuid;
      e.last = `${at}, merge-async pending${e.uuid === undefined ? "" : ` ${e.uuid}`}`;
      break;
    case "enqueued":
      e.uuid = undefined;
      e.enq++;
      e.last = `${at}, queued through merge-async`;
      break;
    case "merged":
      await land.finish(e, `MERGED ${action.sha}`);
      break;
    case "wait":
      e.uuid = undefined;
      e.armed = 0;
      e.last = `${at}, waiting: ${action.message}`;
      break;
    case "failed":
      await land.finish(e, `FAILED merge-async: ${action.message}`);
      break;
    case "unexpected":
      await land.strike(
        e,
        r.stderr === ""
          ? `merge-async: unexpected reply ${r.stdout.slice(0, 200)}`
          : r.stderr,
      );
      return;
  }
  e.fails = 0;
}

/**
 * Lands that PR's stack (the PR itself by default). First, once per PR, arms auto-merge on it with includeStack
 * (`sarm`); armed, later rounds only wait on the PR states. Refused: requests the asynchronous merge of its head
 * (enqueue with a queue, else the default action).
 */
export async function mergeAsync(
  land: Land,
  e: Entry,
  p: PrRead,
  top?: Target,
): Promise<void> {
  const t = top ?? { pr: e.pr, sha: p.head, queue: p.queue, node: p.id };
  const { call } = land.ctx;
  e.stacked = true;
  e.armed = "async";
  e.tgt = t.pr;
  e.tnode = t.node;
  if (e.sarm === 0) {
    e.sarm = 1;
    const armed = await call("gh api", [
      "api",
      "graphql",
      "-f",
      `query=${ARM_STACK}`,
      "-f",
      `id=${t.node}`,
      "-f",
      `head=${t.sha}`,
    ]);
    if (armed.code === 0) e.sarm = 2;
  }
  if (e.sarm === 2) {
    e.last = `${p.state} ${p.merge}, auto-merge armed on stack top ${t.pr}`;
    e.fails = 0;
    return;
  }
  const action = t.queue
    ? ["-f", "merge_action=merge_queue"]
    : ["-f", "merge_action=default", "-f", "merge_method=squash"];
  const r = await call("gh api", [
    "api",
    "-X",
    "PUT",
    `repos/${land.slug}/pulls/${t.pr}/merge-async`,
    ...VERSION_HEADER,
    ...action,
    "-f",
    `sha=${t.sha}`,
  ]);
  await asyncResult(land, e, p, r);
}

/** The pending merge-async request of the entry, read again. */
export async function pollAsync(land: Land, e: Entry, v: View): Promise<void> {
  const r = await land.ctx.call("gh api", [
    "api",
    `repos/${land.slug}/pulls/${e.tgt}/merge-async/${e.uuid ?? ""}`,
    ...VERSION_HEADER,
  ]);
  await asyncResult(land, e, v, r);
}

/** gh refused: a stack's layer goes through merge-async, a required check not reported yet waits, else a strike. */
async function refused(
  land: Land,
  e: Entry,
  p: PrRead,
  r: Done,
): Promise<void> {
  if (stackRefused(r.stderr)) await mergeAsync(land, e, p);
  else if (!land.expected(e, p, r.stderr)) await land.strike(e, r.stderr);
}

/** With a queue: enqueues the PR (a stack's layer through merge-async). */
export async function enqueue(land: Land, e: Entry, p: PrRead): Promise<void> {
  if (p.queued) {
    e.fails = 0;
    return;
  }
  if (e.enq > land.config.requeues) {
    await land.finish(e, queueLeftWhat(e.enq));
    return;
  }
  if (e.stacked) {
    await mergeAsync(land, e, p);
    return;
  }
  const r = await land.ctx.call("gh api", [
    "api",
    "graphql",
    "-f",
    `query=${ENQUEUE}`,
    "-f",
    `id=${p.id}`,
    "-f",
    `head=${p.head}`,
  ]);
  if (r.code !== 0) {
    await refused(land, e, p, r);
    return;
  }
  e.enq++;
  e.last = `${p.state} ${p.merge}, queued`;
  e.fails = 0;
}

/** Without a queue: auto-merge once, where it is allowed; else a direct merge once every check passed. */
export async function mergeDirect(
  land: Land,
  e: Entry,
  p: PrRead,
  everyCheckPassed: boolean,
): Promise<void> {
  const { call } = land.ctx;
  if (e.stacked) {
    await mergeAsync(land, e, p);
    return;
  }
  if (e.armed === 0) {
    const r = await call("gh pr merge", [
      "pr",
      "merge",
      e.pr,
      "--auto",
      "--squash",
      "--match-head-commit",
      p.head,
    ]);
    if (r.code !== 0) {
      if (stackRefused(r.stderr)) {
        await mergeAsync(land, e, p);
        return;
      }
      if (!r.stderr.includes("Auto merge is not allowed")) {
        if (!land.expected(e, p, r.stderr)) await land.strike(e, r.stderr);
        return;
      }
      e.armed = "direct";
    } else {
      e.armed = "auto";
      e.last = `${p.state} ${p.merge}, auto-merge armed`;
    }
  }
  // Auto-merge unavailable: merge directly once every check on the head passed, as `land` step 4 does.
  if (e.armed === "direct") {
    if (!everyCheckPassed) {
      e.last = `${p.state} ${p.merge}, waiting for every check before a direct merge`;
      e.fails = 0;
      return;
    }
    const r = await call("gh pr merge", [
      "pr",
      "merge",
      e.pr,
      "--squash",
      "--match-head-commit",
      p.head,
    ]);
    if (r.code !== 0) {
      await refused(land, e, p, r);
      return;
    }
  }
  e.fails = 0;
}
