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
