import assert from "node:assert/strict";
import test from "node:test";
import { closeAllTabs, deckOrder, emptyTabs, openTab, reopenLastClosed, selectTab, type TabsData } from "./tabsState.ts";
import type { BrowserTab } from "./tabModels.ts";

test("undoing Close All puts the tabs back in the deck order they had, with the front card in front", () => {
  let data: TabsData = emptyTabs();
  const [a, b, c, d] = ["a", "b", "c", "d"].map((name, at) => {
    const made = openTab(data, { url: `https://${name}.example/`, origin: "typed", isPrivate: false }, at + 1, `T-${name}`);
    data = made.change.data;
    return made.tab;
  }) as [BrowserTab, BrowserTab, BrowserTab, BrowserTab];
  for (const [at, tab] of [d, a, c, b].entries()) data = selectTab(data, tab.id, 10 + at).data;
  const order = (shown: TabsData) => deckOrder(shown).map((tab) => tab.id);
  assert.deepEqual(order(data), [d.id, a.id, c.id, b.id]);

  const { change } = reopenLastClosed(closeAllTabs(data, 20).data, 30);

  assert.deepEqual(order(change.data), [d.id, a.id, c.id, b.id]);
  assert.equal(change.data.selectedId, b.id);
});
