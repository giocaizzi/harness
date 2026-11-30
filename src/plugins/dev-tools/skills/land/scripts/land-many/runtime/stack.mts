// A PR's native stack: which of its layers is the top one, whose merge lands them all.
import {
  isRecord,
  list,
  parseJson,
  text,
} from "../../forge-watch/core/model.mjs";
import type { Call } from "../../forge-watch/runtime/ports.mjs";
import type { Read } from "../../forge-watch/runtime/prchecks.mjs";
import type { Target } from "./merge.mjs";

const PAGE = 100;

/** The REST object of a PR (or of one of the open PRs) as the stack lookup reads it. */
interface Layer {
  stack: { number: number; position: number } | undefined;
  number: number;
  sha: string;
  node: string;
}

function layer(v: unknown): Layer | undefined {
  if (!isRecord(v) || typeof v.number !== "number") return undefined;
  const s = v.stack;
  const head = isRecord(v.head) ? v.head : {};
  return {
    stack:
      isRecord(s) && typeof s.number === "number"
        ? {
            number: s.number,
            position: typeof s.position === "number" ? s.position : 0,
          }
        : undefined,
    number: v.number,
    sha: text(head.sha),
    node: text(v.node_id),
  };
}

const failed = (error: string): { ok: false; error: string } => ({
  ok: false,
  error,
});

/**
 * For a PR whose REST object has a non-null `stack`: its top layer (the highest `position` among the open PRs of that
 * stack) as a merge target without the queue flag; undefined when the PR is in no stack.
 */
export async function stackTop(
  call: Call,
  slug: string,
  pr: string,
): Promise<Read<Omit<Target, "queue"> | undefined>> {
  const own = await call("gh api", ["api", `repos/${slug}/pulls/${pr}`]);
  if (own.code !== 0) return failed(own.stderr);
  const mine = layer(parseJson(own.stdout));
  if (!mine) return failed("unexpected response from gh api pulls");
  if (!mine.stack) return { ok: true, value: undefined };
  const id = mine.stack.number;
  const layers: Layer[] = [];
  for (let page = 1; ; page++) {
    const r = await call("gh api", [
      "api",
      `repos/${slug}/pulls?per_page=${String(PAGE)}&page=${String(page)}`,
    ]);
    if (r.code !== 0) return failed(r.stderr);
    const rows = list(parseJson(r.stdout));
    for (const row of rows) {
      const l = layer(row);
      if (l?.stack?.number === id) layers.push(l);
    }
    if (rows.length < PAGE) break;
  }
  const top = layers.reduce<Layer | undefined>(
    (best, l) =>
      best === undefined ||
      (l.stack?.position ?? 0) > (best.stack?.position ?? 0)
        ? l
        : best,
    undefined,
  );
  return top
    ? {
        ok: true,
        value: { pr: String(top.number), sha: top.sha, node: top.node },
      }
    : failed(`stack ${String(id)} lists no open layer`);
}
