import assert from "node:assert/strict";
import { test } from "node:test";
import { headerSettings } from "./settings.mjs";
void test("toolHeaders defaults on and takes only a boolean", () => {
    assert.deepEqual(headerSettings({}), { enabled: true });
    assert.deepEqual(headerSettings({ toolHeaders: false }), { enabled: false });
    assert.deepEqual(headerSettings({ toolHeaders: true }), { enabled: true });
    assert.deepEqual(headerSettings({ toolHeaders: "no" }), { enabled: true });
});
