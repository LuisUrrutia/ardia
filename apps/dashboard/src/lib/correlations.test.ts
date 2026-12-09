import assert from "node:assert/strict";
import { test } from "node:test";
import { alignDailySeries, cohortRetentionRule, formatSlope, interpretCorrelation, pearson } from "./correlations.ts";

const DAY = 86_400_000;

test("a day with no percentile samples stays empty instead of becoming a 0 ms point", () => {
  const days = [0, DAY, 2 * DAY, 3 * DAY];
  const launch = new Map([
    [0, 900],
    [2 * DAY, 950],
  ]);
  assert.deepEqual(alignDailySeries(days, launch, false), [900, null, 950, null]);
});

test("count series are zero on quiet days but empty before the metric existed", () => {
  const days = [0, DAY, 2 * DAY, 3 * DAY];
  const crashes = new Map([
    [DAY, 4],
    [3 * DAY, 1],
  ]);
  assert.deepEqual(alignDailySeries(days, crashes, true), [null, 4, 0, 1]);
  assert.deepEqual(alignDailySeries(days, new Map(), true), [null, null, null, null]);
});

test("pearson skips unpaired days rather than reading them as zero", () => {
  const left = [1, 2, null, 4, 5, 6];
  const right = [2, 4, 0, 8, 10, 12];
  assert.equal(pearson(left, right), 1);
  assert.equal(pearson([1, null, 3], [1, 2, null]), null);
  assert.equal(pearson([1, 1, 1, 1], [1, 2, 3, 4]), null);
});

test("small slopes keep their signal instead of rounding to +0", () => {
  assert.equal(formatSlope(0.4, "ms"), "+0.4 ms");
  assert.equal(formatSlope(0.0234, "count"), "+0.023");
  assert.equal(formatSlope(-0.5, "mb"), "−0.5 MB");
  assert.equal(formatSlope(42, "mb"), "+42 MB");
  assert.equal(formatSlope(0, "ms"), "+0 ms");
  assert.equal(formatSlope(null, "ms"), "–");
});

test("too few pairs never claim a strength", () => {
  assert.equal(interpretCorrelation(0.95, 9).strength, "Insufficient data");
  assert.equal(interpretCorrelation(0.95, 30).strength, "Strong positive");
});

test("retention outcomes need room for users to come back; other outcomes work on any range", () => {
  assert.deepEqual(cohortRetentionRule("retained_2d", 1 * DAY), { retentionDays: 2, tooShort: true });
  assert.deepEqual(cohortRetentionRule("retained_2d", 7 * DAY), { retentionDays: 2, tooShort: false });
  assert.deepEqual(cohortRetentionRule("retained_4d", 6 * DAY), { retentionDays: 4, tooShort: true });
  assert.deepEqual(cohortRetentionRule("retained_4d", 7 * DAY), { retentionDays: 4, tooShort: false });
  assert.deepEqual(cohortRetentionRule("had_freeze", 1 * DAY), { retentionDays: undefined, tooShort: false });
});
