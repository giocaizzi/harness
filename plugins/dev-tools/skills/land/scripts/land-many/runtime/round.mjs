// One round: every PR still open is read once and acted on, one after another.
import { verdict } from "../../forge-watch/core/checks.mjs";
import { readMergeQueue, readPr, requiredChecks, } from "../../forge-watch/runtime/prchecks.mjs";
import { gate, stackStep } from "../core/decide.mjs";
import { queueLeftWhat, stackedWhat, topEndedWhat } from "../core/lines.mjs";
import { enqueue, mergeAsync, mergeDirect, pollAsync } from "./merge.mjs";
import { stackTop } from "./stack.mjs";
const topOf = (p) => ({
    state: p.state,
    merge: p.merge,
    queued: p.queued,
    armed: p.armed,
});
/** An armed stack: its top layer is read again and the entry ends as for a normal PR. True when the entry is settled. */
async function armedStack(land, required, e, p) {
    const own = e.tgt === e.pr;
    let top = p;
    if (!own) {
        const r = await readPr(land.ctx.call, land.slug, e.tgt);
        if (!r.ok) {
            await land.strike(e, r.error);
            return true;
        }
        top = r.value;
    }
    const req = await required(land.dflt);
    if (!req.ok) {
        await land.strike(e, req.error);
        return true;
    }
    const v = verdict(top.checks, req.value);
    if (own && top.state === "OPEN" && v.kind === "pending")
        e.watch = true;
    const step = stackStep(own, e.tgt, topOf(top), v);
    if (step.kind === "end") {
        if (step.released)
            e.sarm = 1;
        await land.finish(e, step.what);
        return true;
    }
    if (step.kind === "dropped")
        e.sarm = 1;
    if (e.sarm === 2) {
        e.fails = 0;
        e.last = `${p.state} ${p.merge}, auto-merge armed on stack top ${e.tgt}`;
        return true;
    }
    return false;
}
/** A PR based on another branch: a layer of a native stack lands through one merge-async request on its top layer. */
async function stackLayer(land, e, p) {
    const { call } = land.ctx;
    const top = await stackTop(call, land.slug, e.pr);
    if (!top.ok) {
        await land.strike(e, top.error);
        return;
    }
    if (top.value === undefined) {
        await land.finish(e, stackedWhat(p.base));
        return;
    }
    const t = top.value;
    if (t.pr !== e.pr) {
        const owner = land.entries.find((x) => x.pr === t.pr);
        if (owner) {
            // The top layer's own request covers this one.
            if (owner.res !== "" && !owner.res.startsWith("MERGED")) {
                await land.finish(e, topEndedWhat(t.pr, owner.res));
                return;
            }
            e.last = `${p.state} ${p.merge}, covered by the merge of stack layer ${t.pr}`;
            e.fails = 0;
            return;
        }
    }
    if (p.queued) {
        e.fails = 0;
        return;
    }
    if (e.enq > land.config.requeues) {
        await land.finish(e, queueLeftWhat(e.enq));
        return;
    }
    const queue = await readMergeQueue(call, land.slug, land.dflt);
    if (!queue.ok) {
        await land.strike(e, queue.error);
        return;
    }
    await mergeAsync(land, e, p, { ...t, queue: queue.value });
}
/** A PR on the default branch: the checks decide, then it is enqueued, armed or merged directly. */
async function onDefault(land, required, e, p) {
    if (p.merge === "DIRTY") {
        await land.finish(e, "DIRTY");
        return;
    }
    if (p.merge === "BEHIND" && !p.queue) {
        await land.finish(e, "BEHIND");
        return;
    }
    const req = await required(p.base);
    if (!req.ok) {
        await land.strike(e, req.error);
        return;
    }
    const v = verdict(p.checks, req.value);
    const g = gate(v, p.running, `${p.state} ${p.merge}`);
    if (g.kind === "fail") {
        await land.finish(e, g.what);
        return;
    }
    if (g.kind === "wait") {
        e.last = g.last;
        e.fails = 0;
        e.watch = g.pending;
        return;
    }
    if (p.queue)
        await enqueue(land, e, p);
    else
        await mergeDirect(land, e, p, v.kind === "pass");
}
async function step(land, required, e) {
    const r = await readPr(land.ctx.call, land.slug, e.pr);
    if (!r.ok) {
        await land.strike(e, r.error);
        return;
    }
    const p = r.value;
    e.url = p.url;
    e.head = p.head;
    e.watch = false;
    e.last = `${p.state} ${p.merge}`;
    if (p.state === "MERGED") {
        await land.finish(e, `MERGED ${p.sha}`);
        return;
    }
    if (p.state === "CLOSED") {
        await land.finish(e, "CLOSED");
        return;
    }
    if (e.sarm === 2 && (await armedStack(land, required, e, p)))
        return;
    // A merge-async request still pending: poll it until it ends.
    if (e.uuid !== undefined) {
        await pollAsync(land, e, p);
        return;
    }
    if (p.base !== land.dflt)
        await stackLayer(land, e, p);
    else
        await onDefault(land, required, e, p);
}
/** Walks every PR still open. */
export async function round(land, required) {
    for (const e of land.entries) {
        if (!e.done)
            await step(land, required, e);
    }
}
