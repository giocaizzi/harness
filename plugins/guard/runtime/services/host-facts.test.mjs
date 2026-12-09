import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveGitleaks } from "./host-facts.mjs";
void test("resolveGitleaks searches PATH using PATHEXT", () => {
    const root = mkdtempSync(join(tmpdir(), "guard-gitleaks-"));
    try {
        const executable = join(root, process.platform === "win32" ? "gitleaks.EXE" : "gitleaks");
        writeFileSync(executable, "");
        const found = resolveGitleaks({
            PATH: root,
            PATHEXT: process.platform === "win32" ? ".COM;.EXE" : "",
        });
        assert.equal(found, executable);
    }
    finally {
        rmSync(root, { recursive: true, force: true });
    }
});
void test("resolveGitleaks finds the WinGet Links shim when it is absent from PATH", { skip: process.platform !== "win32" }, () => {
    const root = mkdtempSync(join(tmpdir(), "guard-winget-links-"));
    try {
        const local = join(root, "local");
        const links = join(local, "Microsoft", "WinGet", "Links");
        const executable = join(links, "gitleaks.EXE");
        mkdirSync(links, { recursive: true });
        writeFileSync(executable, "");
        assert.equal(resolveGitleaks({
            LOCALAPPDATA: local,
            PATH: "",
            PATHEXT: ".EXE",
        }), executable);
    }
    finally {
        rmSync(root, { recursive: true, force: true });
    }
});
