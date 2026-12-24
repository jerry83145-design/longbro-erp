import test from "node:test";
import assert from "node:assert/strict";
import { inventoryLineCost, newInventoryDrafts, savedInventoryDraft } from "../src/inventory-pricing.js";
import { reconcileSalesCosts } from "../src/inventory-cost.js";

test("mixed prices: 5% only on unchecked lines, rounded once per line", () => {
  assert.equal(inventoryLineCost(1, 1000, false), 1050);
  assert.equal(inventoryLineCost(1, 1050, true), 1050);
  assert.equal(inventoryLineCost(2, 10, false), 21);
  assert.equal(inventoryLineCost(1, 10, false), 11);
  assert.equal(inventoryLineCost(100, 1.005, true), 101);
  assert.equal(inventoryLineCost(100, 1.1, false), 116);
  assert.equal(inventoryLineCost(6, 0, false), 0);
  assert.equal(inventoryLineCost(10, 1e-7, false), 0);
  assert.equal(inventoryLineCost(1, -1, true), null);
  assert.equal(inventoryLineCost(0, 100, false), null);
  assert.equal(inventoryLineCost(1, NaN, false), null);
});

test("gross purchase suggestions balance without adding tax twice", () => {
  for (const [gross, quantities] of [[1050, [1]], [3179, [11, 9, 2, 1, 3]], [2, [1, 1, 1, 1]], [9999, [100000, 2]]]) {
    const rows = newInventoryDrafts(quantities.map(quantity => ({ quantity })), gross);
    assert.ok(rows.every(row => !row.taxIncluded && row.inputUnitCost >= 0));
    assert.equal(rows.reduce((sum, row) => sum + inventoryLineCost(row.quantity, row.inputUnitCost, row.taxIncluded), 0), gross);
  }
  assert.equal(newInventoryDrafts([{quantity: 1}], 1050)[0].inputUnitCost, 1000);
});

test("reopening keeps the tax choice unless the lot was corrected independently", () => {
  const lot = { quantity: 2, totalCost: 210, unitCost: 105, inputUnitCost: 100, taxIncluded: false };
  assert.equal(savedInventoryDraft(lot).inputUnitCost, 100);
  assert.equal(savedInventoryDraft(lot).taxIncluded, false);
  const edited = savedInventoryDraft({ ...lot, totalCost: 230 });
  assert.equal(edited.taxIncluded, true);
  assert.equal(edited.inputUnitCost, 115);
  const legacy = savedInventoryDraft({ quantity: 3, totalCost: 299.9999 });
  assert.equal(legacy.taxIncluded, true);
  assert.equal(legacy.inputUnitCost, 100);
  assert.equal(legacy.originalTotal, 299.9999);
  assert.equal(savedInventoryDraft({ quantity: 1, totalCost: 0, unitCost: 20 }).inputUnitCost, 0);
});

test("the report takes its share from the gross lot, never from the net input", () => {
  const lot = { id: "a", action: "in", quantity: 6, type: "box", inputUnitCost: 100, taxIncluded: false };
  lot.totalCost = inventoryLineCost(lot.quantity, lot.inputUnitCost, lot.taxIncluded);
  const sale = { id: "s", type: "income", inventoryLinks: [{ sourceInventoryId: "a", quantity: 2, totalCost: 200 }] };
  assert.equal(reconcileSalesCosts([sale], [lot]).records[0].productCost, 210);
});
