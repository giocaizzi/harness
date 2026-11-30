import assert from "node:assert/strict";
import { test } from "node:test";
import { spinnerSettings } from "./settings.mjs";
void test("spinner defaults to tool and takes native", () => {
    assert.deepEqual(spinnerSettings({}), { mode: "tool" });
    assert.deepEqual(spinnerSettings({ spinner: "native" }), { mode: "native" });
    assert.deepEqual(spinnerSettings({ spinner: "tool" }), { mode: "tool" });
    assert.deepEqual(spinnerSettings({ spinner: 3 }), { mode: "tool" });
});
