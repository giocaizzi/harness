import assert from "node:assert/strict";
import { test } from "node:test";
import { unattendedSet } from "./engine.mjs";
void test("unattendedSet reads GUARD_UNATTENDED set by any command spelling, never from quoted text (G23)", () => {
    for (const c of [
        "export GUARD_UNATTENDED=1",
        "GUARD_UNATTENDED=1 git rebase main",
        "GUARD_UNATTENDED=true",
        'export GUARD_UNATTENDED="on"; make test',
        "cd x && GUARD_UNATTENDED=1 make",
    ])
        assert.equal(unattendedSet(c), true, c);
    for (const c of [
        "export GUARD_UNATTENDED=0",
        "GUARD_UNATTENDED= make",
        "export GUARD_UNATTENDED=1; export GUARD_UNATTENDED=off",
        "unset GUARD_UNATTENDED",
    ])
        assert.equal(unattendedSet(c), false, c);
    for (const c of [
        'git commit -m "set GUARD_UNATTENDED=1"',
        "echo GUARD_UNATTENDED",
        "ssh h 'GUARD_UNATTENDED=1 x'",
        "cat <<EOF\nGUARD_UNATTENDED=1\nEOF",
        "make test",
    ])
        assert.equal(unattendedSet(c), null, c);
});
void test("unattendedSet reads PowerShell's $env: assignment and Remove-Item Env:, and past reserved words (#382)", () => {
    for (const c of [
        "$env:GUARD_UNATTENDED='1'",
        "$env:GUARD_UNATTENDED = '1'",
        '$Env:GUARD_UNATTENDED="true"; npm test',
        "$env:GUARD_UNATTENDED=$true",
        "if ($ci) { $env:GUARD_UNATTENDED='1' }",
        "if true; then export GUARD_UNATTENDED=1; fi",
        "{ GUARD_UNATTENDED=1 make; }",
    ])
        assert.equal(unattendedSet(c), true, c);
    for (const c of [
        "$env:GUARD_UNATTENDED='0'",
        "$env:GUARD_UNATTENDED = 'off'",
        "$env:GUARD_UNATTENDED=$null",
        "$env:GUARD_UNATTENDED = ''",
        "$env:GUARD_UNATTENDED='1'; Remove-Item Env:GUARD_UNATTENDED",
        "Remove-Item -Path Env:\\GUARD_UNATTENDED -ErrorAction SilentlyContinue",
        "ri env:GUARD_UNATTENDED",
        "if true; then unset GUARD_UNATTENDED; fi",
    ])
        assert.equal(unattendedSet(c), false, c);
    for (const c of [
        "$env:GUARD_UNATTENDED",
        "Write-Output $env:GUARD_UNATTENDED",
        "if ($env:GUARD_UNATTENDED -eq '1') { make }",
        'git commit -m "$env:GUARD_UNATTENDED=1"',
        "echo '$env:GUARD_UNATTENDED=1'",
        "Remove-Item Env:GUARD_OTHER",
        "$env:GUARD_UNATTENDED_X='1'",
    ])
        assert.equal(unattendedSet(c), null, c);
});
