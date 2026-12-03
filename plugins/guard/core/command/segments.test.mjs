import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FD_DUP, REDIRECT, expandLoops } from "./segments.mjs";
void test("a plain loop becomes its body once per word", () => {
    assert.equal(expandLoops("for w in a b; do rm -rf .claude/worktrees/$w; done"), "rm -rf .claude/worktrees/a\nrm -rf .claude/worktrees/b");
    assert.equal(expandLoops("for w in a b\ndo\n  rm -rf ${w}\ndone"), "rm -rf a\nrm -rf b");
});
void test("text before and after a loop is preserved", () => {
    assert.equal(expandLoops("cd x && for w in a b; do rm $w; done && echo ok"), "cd x && rm a\nrm b && echo ok");
    assert.equal(expandLoops("echo hi\nfor w in a; do rm $w; done # c"), "echo hi\nrm a # c");
});
void test("loops nested in compound lists are expanded", () => {
    assert.equal(expandLoops("if true; then for w in a b; do rm $w; done; fi"), "if true; then rm a\nrm b; fi");
});
void test("a loop inside a heredoc body or quotes is left alone", () => {
    const heredoc = "cat <<EOF\nfor w in a b; do rm $w; done\nEOF";
    assert.equal(expandLoops(heredoc), heredoc);
    const quoted = 'echo "for w in a b; do rm $w; done"';
    assert.equal(expandLoops(quoted), quoted);
    const single = "echo 'for w in a b; do rm $w; done'";
    assert.equal(expandLoops(single), single);
});
void test("loops that cannot be judged are not expanded", () => {
    for (const c of [
        "for w in *.txt; do rm $w; done",
        'for w in "a b" c; do rm $w; done',
        "for w in $(ls); do rm $w; done",
        "for w in a b; do w=/; rm -rf $w; done",
        "for w in a b; do echo w; done",
        "for w in a b; do for v in c; do rm $w$v; done; done",
        "for w in a b; do while true; do rm $w; done; done",
        "for x; do rm $x; done",
        "for w in a b; do rm $w;",
        "for w in a b; do rm $w",
    ])
        assert.equal(expandLoops(c), c, c);
});
// The redirect scans before #310: quadratic on a long run of digits, kept here as the oracle the linear ones must
// match exactly.
const OLD_REDIRECT = /\d*[<>]+(&\d+|\s*[^\s;&|]+)/g;
const OLD_FD_DUP = /\d*[<>]&\d+/g;
const corpus = JSON.parse(readFileSync(new URL("../corpus.json", import.meta.url), "utf8")).map(([command]) => command);
// A fixed-seed generator over the characters the scans care about, so every run checks the same strings.
function* samples(count) {
    const alphabet = "0123<>&|; \tab-";
    let seed = 310;
    const next = () => {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        return seed;
    };
    for (let i = 0; i < count; i++) {
        let s = "";
        for (let n = next() % 14; n > 0; n--)
            s += alphabet.charAt(next() % alphabet.length);
        yield s;
    }
}
void test("the linear redirect scans drop exactly what the old ones dropped (#310)", () => {
    for (const s of [
        ...corpus,
        ...samples(50_000),
        "make 2>&1 | tee log",
        "cmd 12>out 3<&0 >>log <in",
        "a12>f",
        "x>&12 2>y",
        "1>>&-",
        "echo 1234 5>f",
    ]) {
        assert.equal(s.replace(REDIRECT, " "), s.replace(OLD_REDIRECT, " "), s);
        assert.equal(s.replace(FD_DUP, " "), s.replace(OLD_FD_DUP, " "), s);
    }
});
