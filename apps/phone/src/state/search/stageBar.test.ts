import assert from "node:assert/strict";
import { test } from "node:test";
import { barCentreShown, dimPressIn, dimPressUp, SEARCH_ANCHOR_ID, SEARCH_FACE_ID, SEARCH_PLUS_ANCHOR_ID, SEARCH_PLUS_FACE_ID, stageAnchorIds } from "./stageBar.ts";

function tapDim(revealedAtDown: boolean, revealedAtUp: boolean) {
  const down = dimPressIn(revealedAtDown);
  const up = dimPressUp(down.held, revealedAtUp);
  return down.closes || up.closes;
}

test("a second tap on + while the panel is still growing never closes it", () => {
  assert.equal(tapDim(false, false), false);
  assert.equal(tapDim(false, true), false);
});

test("a tap on the dim closes the panel on touch-down once it has opened", () => {
  const down = dimPressIn(true);
  assert.equal(down.closes, true);
  assert.equal(dimPressUp(down.held, true).closes, false);
});

test("a release with no touch-down closes only an opened panel", () => {
  assert.equal(dimPressUp(false, true).closes, true);
  assert.equal(dimPressUp(false, false).closes, false);
});

test("each open grows out of, and folds back into, the control that opened it", () => {
  assert.deepEqual(stageAnchorIds("plus"), { anchor: SEARCH_PLUS_ANCHOR_ID, face: SEARCH_PLUS_FACE_ID });
  assert.deepEqual(stageAnchorIds("address"), { anchor: SEARCH_ANCHOR_ID, face: SEARCH_FACE_ID });
});

test("the anchor stays hidden while its panel is up and while it folds back in", () => {
  const bar = { onScreen: true, presented: true, morphs: true };
  assert.equal(barCentreShown(true, "cancelled", { ...bar, presented: false }), true);
  assert.equal(barCentreShown(true, "cancelled", bar), false);
  assert.equal(barCentreShown(false, "cancelled", bar), false);
  assert.equal(barCentreShown(false, "submitted", bar), true);
  assert.equal(barCentreShown(false, "cancelled", { ...bar, onScreen: false }), true);
});
