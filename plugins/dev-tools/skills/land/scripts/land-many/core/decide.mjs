import { topEndedWhat } from "./lines.mjs";
/**
 * The checks on the head against the PR: any failure ends it, pending required checks and any workflow run still
 * running on the head (even with every required check green) hold it. `at` is its `<state> <merge state>`.
 */
export function gate(v, running, at) {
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
/** An armed stack: the entry ends as for a normal PR, judged on its top layer (`own` when the PR is that layer). */
export function stackStep(own, top, t, v) {
    if (t.state === "CLOSED") {
        return own
            ? { kind: "end", what: "CLOSED", released: false }
            : { kind: "end", what: topEndedWhat(top, "CLOSED"), released: true };
    }
    if (t.state !== "OPEN")
        return { kind: "armed" };
    if (t.merge === "DIRTY")
        return { kind: "end", what: "DIRTY", released: false };
    if (v.kind === "fail") {
        return { kind: "end", what: `FAILED check ${v.text}`, released: false };
    }
    return !t.armed && !t.queued ? { kind: "dropped" } : { kind: "armed" };
}
