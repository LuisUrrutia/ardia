import assert from "node:assert/strict";
import { test } from "node:test";
import { contrastBetween } from "../../lib/color.ts";
import { barUsesSystemGlass, DARK_BAR_GLASS, inkOnGlass, PLUS_GLYPH_CONTRAST, plusTint } from "./barGlassRules.ts";

test("the bar draws iOS's own glass only in the redesign with the Glass interface style", () => {
  assert.equal(barUsesSystemGlass(true, "redesigned", "glass"), true);
  assert.equal(barUsesSystemGlass(true, "redesigned", "classic"), false, "Classic keeps its solid fills");
  assert.equal(barUsesSystemGlass(false, "redesigned", "glass"), false, "Android and builds without the module keep their drawn glass");
  assert.equal(barUsesSystemGlass(true, "original", "glass"), false);
  assert.equal(barUsesSystemGlass(true, "material", "glass"), false);
});

test("in light mode + tints its glass with the Space's color while Tint New Tab Button is on", () => {
  const light = plusTint(true, false, "#B059EE", false);
  assert.ok(light.glass);
  assert.equal(light.glyph, null);
  assert.deepEqual(plusTint(false, false, "#B059EE", false), { glass: null, glyph: null }, "off is plain glass like the rest of the bar");
  assert.deepEqual(plusTint(true, true, "#B059EE", false), { glass: null, glyph: null }, "a neutral Space has no color to lend");
});

test("in dark mode the glass stays neutral and the + glyph takes the Space's color, lifted to clear 3:1", () => {
  for (const color of ["#B059EE", "#3B1F8C", "#0A3D2A", "#FF5A5F"]) {
    const dark = plusTint(true, false, color, true);
    assert.equal(dark.glass, null);
    assert.ok(dark.glyph);
    assert.ok(contrastBetween(DARK_BAR_GLASS, dark.glyph) >= PLUS_GLYPH_CONTRAST, `${color} -> ${dark.glyph}`);
  }
  assert.deepEqual(plusTint(false, false, "#B059EE", true), { glass: null, glyph: null });
});

test("ink on the glass follows the glass's own style once it reports one, and Incognito is always dark", () => {
  assert.equal(inkOnGlass(false, null, false), false);
  assert.equal(inkOnGlass(false, null, true), true);
  assert.equal(inkOnGlass(false, true, false), true);
  assert.equal(inkOnGlass(true, false, false), true);
});
