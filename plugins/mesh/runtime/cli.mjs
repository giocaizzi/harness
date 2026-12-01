// The commands behind `mesh.mjs`: list, me, send, broadcast, read, rename, inbound, sweep. It takes the arguments
// and the facts of its process as parameters and returns what to print and the exit code, so the entry stays a few
// lines and every command is testable without a process. Which session the caller is, is decided in core
// (`findSession`); what each command does is the `Mesh` use-cases; this file only reads arguments and prints.
import { describeSender, formatPeers } from "../core/format.mjs";
import { findSession } from "../core/resolve.mjs";
import { parseInbound } from "../core/schema.mjs";
const USAGE = `usage: mesh <command> [options]
  list [--json]                         live sessions on this machine
  me [--json]                           this session's id and name
  send <id|name> <text|-> [--json]      message one session (a unique id prefix works)
  broadcast <text|-> [--all] [--topic kind:value] [--json]
                                        message every live session in this repo; --all: the whole machine;
                                        topics: repo:<path> (all its worktrees), worktree:<path>, cwd:<path>, branch:<name>, harness:<name>, name:<name>
  read [--json]                         take the messages waiting for this session
  rename <name>                         change this session's name
  inbound <accept|hold|refuse>          deliver, hold (count only) or drop mail for this session
  sweep                                 remove entries of sessions that are gone
options: --as <id> names the session when it cannot be found by process (or set HARNESS_MESH_SESSION)`;
const FAILURES = {
    "unsafe-dir": "the mesh directory is not safe to use",
    unavailable: "the mesh directory is not available",
    "too-long": "the message is too long",
    "rate-limited": "too many unread messages from this session; wait for the peer to read them",
    empty: "the message is empty",
    gone: "that session has left",
    "no-sender": "this session is not registered in the mesh",
    "no-target": "no live session matches",
    ambiguous: "more than one session matches",
    refused: "that session refuses peer mail",
    self: "that is this session",
};
const WAKE_LIMITED = "note: the recipient is rate-limited for wakes; if it is idle it reads this at its next prompt or tool call";
const NOT_IN_SESSION = "this process is not inside a registered session (is the mesh hook installed and the session started after it?); pass --as <id> to act as one";
const VALUE_FLAGS = new Set(["--as", "--topic"]);
/** Positional words before a command's body: `send` has its target, `broadcast` none. */
const BEFORE_BODY = { send: 1, broadcast: 0 };
/**
 * Flags come before the body; the body (a message's text) starts at its first word that is not a flag and is kept
 * verbatim, words that look like flags included. `--` ends the flags.
 */
function parse(args) {
    const words = [];
    const flags = new Map();
    for (let i = 0; i < args.length; i++) {
        const arg = args[i] ?? "";
        const before = BEFORE_BODY[words[0] ?? ""];
        const inBody = before !== undefined && words.length > before;
        if (before !== undefined && arg === "--" && words.length >= 1) {
            words.push(...args.slice(i + 1));
            break;
        }
        const isFlag = arg.startsWith("--") && arg.length > 2;
        if (inBody && !isFlag) {
            words.push(...args.slice(i));
            break;
        }
        if (!isFlag) {
            words.push(arg);
        }
        else if (VALUE_FLAGS.has(arg)) {
            flags.set(arg, args[(i += 1)] ?? "");
        }
        else {
            flags.set(arg, true);
        }
    }
    return { words, flags };
}
const done = (out) => ({
    code: 0,
    out: `${out}\n`,
    err: "",
});
const fail = (err, code = 1) => ({
    code,
    out: "",
    err: `mesh: ${err}\n`,
});
const brief = (entry) => ({
    id: entry.id,
    name: entry.name,
    harness: entry.harness,
});
const notFound = (lookup) => {
    switch (lookup.kind) {
        case "unknown":
            return `no live session ${lookup.wanted}`;
        case "shared":
            return `several sessions share this process (${lookup.candidates.map((e) => e.id).join(", ")}); pass --as <id>`;
        case "outside":
            return NOT_IN_SESSION;
    }
};
/** A command that acts as the calling session, which must be found first. */
const asSession = (command) => (call) => call.self.kind === "found"
    ? command({ ...call, me: call.self.entry })
    : fail(notFound(call.self));
const textArg = (ctx, words) => words.length === 1 && words[0] === "-" ? ctx.stdin() : words.join(" ");
/** A refused send or broadcast: the reason, the candidates of an ambiguous name, the store's detail. */
function refusal(call, reason, extra = {}) {
    if (call.json) {
        return {
            code: 1,
            out: `${JSON.stringify({ ok: false, reason })}\n`,
            err: "",
        };
    }
    const choices = extra.candidates?.map((c) => c.id).join(", ");
    return fail([
        FAILURES[reason],
        choices === undefined ? "" : `: ${choices}`,
        extra.detail === undefined ? "" : ` (${extra.detail})`,
    ].join(""));
}
const COMMANDS = {
    list: ({ peers, self, show }) => {
        const selfId = self.kind === "found" ? self.entry.id : null;
        return show(peers.map((peer) => ({ ...peer, self: peer.id === selfId })), formatPeers(peers, selfId));
    },
    me: asSession(({ me, show }) => show(me, `${me.id} "${me.name}" (${me.harness}, inbound: ${me.inbound})`)),
    send: asSession((call) => {
        const [target, ...body] = call.rest;
        const text = textArg(call.ctx, body);
        if (target === undefined || text.trim() === "") {
            return fail("usage: mesh send <id|name> <text>", 2);
        }
        const sent = call.ctx.mesh.send(call.me.id, target, text);
        return sent.ok
            ? call.show({
                ok: true,
                to: brief(sent.to),
                messageId: sent.messageId,
                wakeLimited: sent.wakeLimited,
            }, `sent to ${describeSender(sent.to.id, sent.to)}${sent.wakeLimited ? `\n${WAKE_LIMITED}` : ""}`)
            : refusal(call, sent.reason, sent);
    }),
    broadcast: asSession((call) => {
        const text = textArg(call.ctx, call.rest);
        if (text.trim() === "") {
            return fail("usage: mesh broadcast <text> [--all] [--topic kind:value]", 2);
        }
        const topic = call.flags.get("--topic");
        const result = call.ctx.mesh.broadcast(call.me.id, text, {
            all: call.flags.has("--all"),
            topic: typeof topic === "string" ? topic : undefined,
        });
        if (!result.ok)
            return refusal(call, result.reason);
        const count = result.sent.length;
        return call.show({
            ok: true,
            filter: result.filter,
            sent: result.sent.map(brief),
            skipped: result.skipped.map((s) => ({
                ...brief(s.peer),
                reason: s.reason,
            })),
        }, [
            `broadcast ${result.filter}: sent to ${String(count)} session${count === 1 ? "" : "s"}`,
            ...result.sent.map((peer) => `  ${peer.id} "${peer.name}"`),
            ...result.skipped.map((s) => `  skipped ${s.peer.id}: ${FAILURES[s.reason]}`),
        ].join("\n"));
    }),
    read: asSession(({ ctx, me, show }) => {
        const mail = ctx.mesh.receive(me.id, "read");
        return show({ count: mail.count, text: mail.text }, mail.text === "" ? "no messages" : mail.text);
    }),
    rename: asSession(({ ctx, me, rest, show }) => {
        const [name] = rest;
        if (name === undefined)
            return fail("usage: mesh rename <name>", 2);
        const renamed = ctx.mesh.rename(me.id, name.toLowerCase());
        return renamed.ok
            ? show(brief(renamed.entry), `renamed to ${renamed.entry.name}`)
            : fail(renamed.reason);
    }),
    inbound: asSession(({ ctx, me, rest, show }) => {
        const mode = parseInbound(rest[0] ?? "");
        if (mode === null)
            return fail("usage: mesh inbound <accept|hold|refuse>", 2);
        return ctx.mesh.setInbound(me.id, mode) === null
            ? fail("this session is not registered")
            : show({ inbound: mode }, `inbound: ${mode}`);
    }),
};
/** Run one command. */
export function runCli(args, ctx) {
    const { words, flags } = parse(args);
    const [command = "", ...rest] = words;
    const json = flags.has("--json");
    const show = (value, text) => done(json ? JSON.stringify(value) : text);
    if (command === "")
        return { code: 2, out: "", err: `${USAGE}\n` };
    if (command === "help" || flags.has("--help"))
        return done(USAGE);
    if (command === "sweep") {
        const removed = ctx.mesh.sweep();
        return show({ removed }, removed.length === 0
            ? "nothing to remove"
            : `removed ${removed.join(", ")}`);
    }
    const handler = Object.hasOwn(COMMANDS, command)
        ? COMMANDS[command]
        : undefined;
    if (handler === undefined) {
        return fail(`unknown command ${command}\n${USAGE}`, 2);
    }
    const peers = ctx.mesh.live();
    const asked = flags.get("--as");
    const self = findSession(peers, {
        ancestors: ctx.ancestors,
        wanted: typeof asked === "string" ? asked : ctx.env.HARNESS_MESH_SESSION,
    });
    return handler({ ctx, peers, self, rest, flags, show, json });
}
