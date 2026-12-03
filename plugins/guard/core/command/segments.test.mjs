import assert from "node:assert/strict";
import { test } from "node:test";
import { expandLoops } from "./segments.mjs";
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
