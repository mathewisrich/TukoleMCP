import assert from "node:assert/strict";
import { test } from "node:test";
import { lowestAllowed, nodeTooOld } from "./node-version.ts";

test("the lowest version a range allows", () => {
  assert.equal(lowestAllowed(">=22.13.0"), "22.13.0");
  assert.equal(lowestAllowed(">=22"), "22.0.0");
});

test("a new enough Node passes, an older one gets one plain sentence with what to do", () => {
  for (const ok of ["22.13.0", "v22.13.0", "22.13.1", "22.20.8", "24.0.0", "26.7.0"]) assert.equal(nodeTooOld(ok, ">=22.13.0"), null, ok);
  const message = nodeTooOld("v20.11.1", ">=22.13.0");
  assert.match(message ?? "", /^Tukole needs Node\.js 22\.13\.0 or newer, and this computer has 20\.11\.1\./);
  assert.match(message ?? "", /https:\/\/nodejs\.org/);
  assert.notEqual(nodeTooOld("22.12.9", ">=22.13.0"), null);
  assert.notEqual(nodeTooOld("18.20.0", ">=22.13.0"), null);
});
