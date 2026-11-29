#!/usr/bin/env node
// The "tool" a scripted model runs in the mesh scenario of run.mts: it plays a peer session. It registers itself (this
// process is live while it runs), then sends one message to every other live session, so the harness under test finds
// mail waiting at its next tool boundary. Prints the ids it sent to. Usage: node mesh-drop.mjs <text>
import { openMesh } from "../../plugins/mesh/runtime/create.mjs";
const opened = openMesh();
if (!opened.ok) {
    process.stderr.write(`mesh-drop: ${opened.reason}\n`);
    process.exitCode = 1;
}
else {
    const { mesh, probe } = opened.value;
    const me = "peer-e2edrop";
    mesh.register({
        id: me,
        harness: "pi",
        name: "e2e-peer",
        pid: process.pid,
        pidStartedAt: probe(process.pid).startedAt,
        cwd: process.cwd(),
        repo: null,
        worktree: null,
        branch: null,
    });
    const text = process.argv.slice(2).join(" ");
    const sent = mesh
        .live()
        .filter((entry) => entry.id !== me)
        .map((entry) => mesh.send(me, entry.id, text))
        .flatMap((outcome) => (outcome.ok ? [outcome.to.id] : []));
    process.stdout.write(`${sent.join(",")}\n`);
    mesh.deregister(me);
}
