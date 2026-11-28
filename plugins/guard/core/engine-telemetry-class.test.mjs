import assert from "node:assert/strict";
import { test } from "node:test";
import { cmdClass } from "./engine.mjs";
import { rules } from "./rules.mjs";
void test("F4 cmdClass: a rule maps to its family, a command to its program family; never command text", () => {
    const groups = [
        "skills",
        "files",
        "deny",
        "risky",
    ];
    for (const group of groups)
        for (const r of rules[group] ?? [])
            assert.notEqual(cmdClass(r.id, ""), "other", r.id);
    assert.equal(cmdClass("host", ""), "host");
    assert.equal(cmdClass("rm", "rm -rf x"), "delete");
    assert.equal(cmdClass("secrets", ""), "secrets");
    assert.equal(cmdClass("no-such-rule", ""), "other");
    assert.equal(cmdClass(null, "cd /x && git status"), "git");
    assert.equal(cmdClass(null, "FOO=1 /usr/bin/make check"), "build");
    assert.equal(cmdClass(null, "some-private-tool --flag"), "other");
    assert.equal(cmdClass(null, ""), "other");
    for (const c of [
        "constructor x",
        "toString",
        "__proto__ a",
        "hasOwnProperty",
    ])
        assert.equal(cmdClass(null, c), "other", c);
    assert.equal(cmdClass("constructor", ""), "other");
});
