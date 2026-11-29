#!/usr/bin/env node
// The agent-facing CLI: `node mesh.mjs <command>`. See runtime/cli.mts for the commands. Named by the mesh skill by its
// path (`${CLAUDE_PLUGIN_ROOT}/skills/mesh/scripts/mesh.mjs`); the script and the hooks use the same mesh directory.
import { readFileSync } from "node:fs";
import { runCli } from "../../../runtime/cli.mjs";
import { openMesh } from "../../../runtime/create.mjs";
import { ancestors } from "../../../runtime/process.mjs";
const opened = openMesh();
if (opened.ok) {
    const result = runCli(process.argv.slice(2), {
        mesh: opened.value.mesh,
        ancestors: ancestors(process.pid, opened.value.run),
        env: process.env,
        stdin: () => readFileSync(0, "utf8"),
    });
    process.stdout.write(result.out);
    process.stderr.write(result.err);
    process.exitCode = result.code;
}
else {
    const why = opened.detail === undefined ? "" : `: ${opened.detail}`;
    process.stderr.write(`mesh: ${opened.reason}${why}\n`);
    process.exitCode = 1;
}
