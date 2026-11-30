import assert from "node:assert/strict";
import { test } from "node:test";
import { noticeSettings } from "./settings.mjs";
void test("notices default on and turn off only when false", () => {
    assert.deepEqual(noticeSettings({}), { enabled: true });
    assert.deepEqual(noticeSettings({ notices: false }), { enabled: false });
    assert.deepEqual(noticeSettings({ notices: "no" }), { enabled: true });
});
