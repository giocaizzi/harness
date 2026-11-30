import assert from "node:assert/strict";
import { test } from "node:test";
import { isFocusView } from "./view.mjs";
void test("only viewMode focus is the focus view", () => {
    assert.equal(isFocusView("focus"), true);
    for (const v of [undefined, null, "", "default", "verbose", "Focus", 1])
        assert.equal(isFocusView(v), false);
});
