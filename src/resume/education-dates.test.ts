import assert from "node:assert/strict";
import { test } from "node:test";
import { educationDates } from "./education-dates.ts";

test("a school's dates are read as months and years, and nothing they do not say is made up", () => {
  assert.deepEqual(educationDates("Aug 2018 – May 2022"), { startMonth: "August", startYear: "2018", endMonth: "May", endYear: "2022" });
  assert.deepEqual(educationDates("September 2016 - June 2020"), { startMonth: "September", startYear: "2016", endMonth: "June", endYear: "2020" });
  assert.deepEqual(educationDates("09/2018 – 05/2022"), { startMonth: "September", startYear: "2018", endMonth: "May", endYear: "2022" });
  assert.deepEqual(educationDates("2018 – 2022"), { startYear: "2018", endYear: "2022" });
  assert.deepEqual(educationDates("Aug 2023 – Present"), { startMonth: "August", startYear: "2023" });
  assert.deepEqual(educationDates("Expected May 2027"), { endMonth: "May", endYear: "2027" });
  assert.deepEqual(educationDates("2022"), { endYear: "2022" });
  // A short range cannot be read safely, and words with no date give nothing.
  assert.deepEqual(educationDates("2018–22"), {});
  assert.deepEqual(educationDates(""), {});
  assert.deepEqual(educationDates("Fall semester"), {});
});
