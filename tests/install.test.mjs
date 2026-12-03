import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { install } from "../scripts/install.mjs";
void test("codex: every generated agent lands in agents/", () => {
    const dir = mkdtempSync(join(tmpdir(), "install-codex-"));
    install("codex", dir);
    for (const agent of ["scout", "escalate", "api-reviewer"]) {
        assert.ok(existsSync(join(dir, "agents", `${agent}.toml`)), agent);
    }
});
void test("opencode: skills, agents, server stubs and TUI plugin dirs that point at this checkout; stale items are removed", () => {
    const dir = mkdtempSync(join(tmpdir(), "install-opencode-"));
    mkdirSync(join(dir, "skills", "gone"), { recursive: true });
    mkdirSync(join(dir, "plugins"), { recursive: true });
    writeFileSync(join(dir, "plugins", "giocaizzi-sounds.js"), "");
    writeFileSync(join(dir, ".giocaizzi-harness.json"), JSON.stringify(["skills/gone", "plugins/giocaizzi-sounds.js"]));
    install("opencode", dir);
    assert.ok(existsSync(join(dir, "skills", "ship", "SKILL.md")));
    assert.ok(existsSync(join(dir, "agents", "scout.md")));
    // opencode 2 takes the default export, which `export *` would drop
    for (const [stub, target] of [
        ["giocaizzi-guard.js", "guard/hooks/opencode.mjs"],
        ["giocaizzi-mesh.js", "mesh/hooks/opencode.mjs"],
        ["giocaizzi-hud/tui.js", "hud/hooks/opencode-tui.mjs"],
        ["giocaizzi-sounds/tui.js", "sounds/hooks/opencode.mjs"],
    ]) {
        const text = readFileSync(join(dir, "plugins", stub), "utf8");
        const from = /^export \{ default \} from "(file:[^"]+)"$/m.exec(text)?.[1];
        assert.ok(from?.endsWith(`plugins/${target}`), stub);
        assert.ok(existsSync(new URL(from ?? "file:///missing")), stub);
    }
    assert.ok(!existsSync(join(dir, "skills", "gone")));
    assert.ok(!existsSync(join(dir, "plugins", "giocaizzi-sounds.js")), "the opencode 1 server stub is pruned");
});
void test("opencode: the old tui.json hud entry is taken out, keeping the user's settings; one that is not JSON is left alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "install-opencode-tui-"));
    writeFileSync(join(dir, "tui.json"), JSON.stringify({
        theme: "tokyonight",
        plugin: [
            "npm-thing",
            "file:///old/checkout/plugins/hud/hooks/opencode-tui.mjs",
        ],
    }));
    install("opencode", dir);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "tui.json"), "utf8")), {
        theme: "tokyonight",
        plugin: ["npm-thing"],
    });
    const fresh = mkdtempSync(join(tmpdir(), "install-opencode-tui-"));
    install("opencode", fresh);
    assert.ok(!existsSync(join(fresh, "tui.json")), "no tui.json is created");
    for (const other of ["{ // mine\n}", '{"plugin":"x"}', "null", "[]"]) {
        writeFileSync(join(fresh, "tui.json"), other);
        install("opencode", fresh);
        assert.equal(readFileSync(join(fresh, "tui.json"), "utf8"), other);
    }
});
void test("opencode: the hud entry opencode 2 migrated into cli.json is taken out; other keys stay, a file that is not a plugins object is left alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "install-opencode-cli-"));
    writeFileSync(join(dir, "cli.json"), JSON.stringify({
        $schema: "https://opencode.ai/v2/cli.json",
        theme: "tokyonight",
        plugins: [
            "npm-thing",
            "file:///old/checkout/plugins/hud/hooks/opencode-tui.mjs",
            {
                package: "file:///old/plugins/hud/hooks/opencode-tui.mjs",
                options: {},
            },
        ],
    }));
    install("opencode", dir);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "cli.json"), "utf8")), {
        $schema: "https://opencode.ai/v2/cli.json",
        theme: "tokyonight",
        plugins: ["npm-thing"],
    });
    const fresh = mkdtempSync(join(tmpdir(), "install-opencode-cli-"));
    install("opencode", fresh);
    assert.ok(!existsSync(join(fresh, "cli.json")), "no cli.json is created");
    for (const other of ["{ // mine\n}", '{"plugins":"x"}', "null", "[]"]) {
        writeFileSync(join(fresh, "cli.json"), other);
        install("opencode", fresh);
        assert.equal(readFileSync(join(fresh, "cli.json"), "utf8"), other);
    }
});
void test("antigravity: a removed agent's file and the agents/<name>/ directory it leaves empty are pruned", () => {
    const dir = mkdtempSync(join(tmpdir(), "install-antigravity-"));
    mkdirSync(join(dir, "agents", "gone"), { recursive: true });
    writeFileSync(join(dir, "agents", "gone", "agent.md"), "");
    writeFileSync(join(dir, "agents", "gone.md"), "");
    writeFileSync(join(dir, ".giocaizzi-harness.json"), JSON.stringify(["agents/gone/agent.md", "agents/gone.md"]));
    install("antigravity", dir);
    assert.ok(!existsSync(join(dir, "agents", "gone")));
    assert.ok(!existsSync(join(dir, "agents", "gone.md")));
    assert.ok(existsSync(join(dir, "agents", "scout.md")));
});
