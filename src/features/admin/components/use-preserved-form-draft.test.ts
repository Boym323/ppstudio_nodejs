import assert from "node:assert/strict";
import test from "node:test";

import { getUncheckedCheckboxNames } from "./use-preserved-form-draft";

test("zachování draftu zaznamená checkbox, který FormData vynechá", () => {
  assert.deepEqual(getUncheckedCheckboxNames([
    { name: "autoLunchEnabled", type: "checkbox", checked: false },
    { name: "terms", type: "checkbox", checked: true },
    { name: "amount", type: "number", checked: false },
  ]), ["autoLunchEnabled"]);
});
