import assert from "node:assert/strict";
import { test } from "node:test";
import { ghHidden } from "./engine.mjs";
function tuple(...values) {
    return values;
}
void test("run: bracket classes fold case, negated ones included (#274 review)", () => {
    // A class may match when it takes either case of the letter; a negated one when it lacks either.
    for (const [c, want] of [
        tuple("[!G]h", true),
        tuple("[^g]H", true),
        tuple("[!gG]h", false),
        tuple("[G]h", true),
        tuple("[gG]h", true),
        tuple("[!A-Z]h", true),
        tuple("g[!H]", true),
        tuple("[!a-zA-Z]h", false),
    ]) {
        assert.equal(ghHidden(`${c} api user`), want, c);
    }
});
void test("run: the command behind a known wrapper is read with that wrapper's options (#274 review, #282)", () => {
    for (const c of [
        "sudo -E -u root GH api user",
        "sudo -i -g staff GH api user",
        "timeout -s KILL 5 nice -n 5 GH api user",
        "time -p sudo -u x GH api user",
        "coproc NAME { GH api user; }",
        "sudo -nE GH api user",
        "sudo -Eu root GH api user",
        "stdbuf -oL GH api user",
        "ionice -c 3 GH api user",
        "chrt -f 10 GH api user",
        "taskset -c 0 GH api user",
        "setsid -f GH api user",
        "unbuffer -p GH api user",
        "watch -n 5 'GH api user'",
        "watch -x GH api user",
        "env -S 'GH api user'",
    ])
        assert.equal(ghHidden(c), true, c);
    // An option the wrapper's table does not know: the whole unit is read.
    for (const c of ["sudo --frobnicate GH api user", "env -X GH api user"])
        assert.equal(ghHidden(c), true, c);
    // An option value is not the command, so a value that looks like gh no longer over-denies.
    // time before a reserved word is a reserved word itself: the command in the group or after `!` is read (#282 review).
    for (const c of [
        "time { GH api user; }",
        "time ! GH api user",
        "time -p { GH api user; }",
        "time { sudo -E GH api user; }",
        "chrt --idle GH api user",
    ])
        assert.equal(ghHidden(c), true, c);
    for (const c of [
        "env -u GH ls",
        "sudo -g GH ls",
        "env -C G* ls",
        "timeout 5 ls *",
        "sudo -u root ls",
        "timeout -s KILL 5 make",
        "coproc NAME { make; }",
        "stdbuf -o GH ls",
    ])
        assert.equal(ghHidden(c), false, c);
});
