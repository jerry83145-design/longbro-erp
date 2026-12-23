import test from "node:test";
import assert from "node:assert/strict";
import { reconcileSalesCosts } from "../src/inventory-cost.js";
import { buildCaseSplitRecords } from "../src/inventory-case-split.js";

const lot = (id, quantity, totalCost) => ({
  id, name: "Same product", date: "2026-03-01", action: "in", type: "box", quantity, totalCost,
});
const link = (sourceInventoryId, quantity, totalCost) => ({
  sourceInventoryId, type: "box", quantity, totalCost,
});
const sale = (id, ...inventoryLinks) => ({ id, date: "2026-04-01", type: "income", inventoryLinks });
const out = (id, sourceInventoryId, linkedLedgerId, quantity) => ({
  id, action: "out", type: "box", sourceInventoryId, linkedLedgerId, quantity, sourceQuantityUsed: quantity,
});

test("an earlier purchase corrects only its own sold share, even across periods", () => {
  const stock = [
    { ...lot("a", 6, 720), unitCost: 100, linkedLedgerId: "purchase" },
    lot("b", 1, 50), { ...out("u", "a", "s", 2), totalCost: 200 }, out("v", "b", "s", 1),
  ];
  const ledger = [
    { id: "purchase", type: "expense", counterparty: "Vendor", amount: 720 },
    { ...sale("s", { ...link("a", 2, 200), inventoryRecordId: "u" },
        { ...link("b", 1, 50), inventoryRecordId: "v" }, { type: "supply", totalCost: 5 }),
      productCost: 255, amount: 640, logisticsCost: 8 },
    { ...sale("import"), productCost: 85 }, { ...sale("deleted", link("a", 2, 200)), deletedAt: true },
  ];
  const before = structuredClone({ ledger, stock });
  const result = reconcileSalesCosts(ledger, stock);
  assert.equal(result.checked, 2);
  assert.equal(result.records.length, 3);
  assert.equal(result.records[1].productCost, 290);
  assert.equal(result.records[1].packagingCost, 5);
  assert.equal(result.records[1].logisticsCost, 8);
  assert.equal(result.records[1].inventoryLinks[0].unitCost, 120);
  assert.equal(result.records[2].productCost, 85);
  assert.equal(result.movements[2].totalCost, 240);
  assert.equal(result.movements[0].unitCost, 120);
  assert.deepEqual(result.differences.map(d => [d.supplier, d.original, d.amount, d.delta]), [["Vendor", 200, 240, 40]]);
  assert.deepEqual(reconcileSalesCosts(ledger, stock), result);
  assert.deepEqual({ ledger, stock }, before);
});

test("fractional sales from the same case use the original split ratio without rounding", () => {
  const stock = [lot("a", 1, 1000)];
  const ledger = [];
  for (const [id, sold] of [["u", 1], ["v", 2], ["w", 9]]) {
    const split = { splitSoldUnits: sold, splitTotalUnits: 12, type: "sealedCase" };
    stock.push({ ...out(id, "a", id, sold / 12), ...split });
    ledger.push(sale(id, { ...link("a", sold, 100 * sold), ...split, inventoryRecordId: id }));
  }
  const result = reconcileSalesCosts(ledger, stock);
  assert.equal(result.records.reduce((sum, row) => sum + row.productCost, 0), 1000);
  assert.ok(result.differences.every(d => d.type === "box" && d.delta < 0));
  assert.equal(result.movements[1].quantity, 1 / 12);
  assert.equal(result.movements[3].unitCost, 750 / 9);
});

test("real case transfers preserve source-specific cost when two batches were unpacked together", () => {
  let n = 0;
  const parts = ["a","b"].map(sourceId => ({ sourceId, sourceName: "Case", cases: 1, boxes: 6, totalCost: 600, unitCost: 600 }));
  const transfers = buildCaseSplitRecords({ name: "Box", date: "2026-03-12", parts }, "conversion", () => String(++n));
  const stock = [lot("a", 2, 1800), lot("b", 1, 300), ...transfers, out("sale-out", "2", "s", 2)];
  const result = reconcileSalesCosts([sale("s", { ...link("2", 2, 200), inventoryRecordId: "sale-out" })], stock);
  assert.deepEqual(result.movements.slice(2).map(row => row.totalCost), [900, 900, 300, 300, 300]);
  assert.equal(result.records[0].productCost, 300);
  assert.equal(result.differences[0].delta, 100);
});

test("explicit zero, unit-only legacy prices, source aliases and unpaired manual outbounds", () => {
  const stock = [
    { ...lot("a", 1, 0), unitCost: 12 }, { ...lot("b", 2, ""), unitCost: 30 },
    { ...out("manual", "b", "", 1), totalCost: 19 },
  ];
  const ledger = [sale("s", link("a", 1, 12), { lotId: "b", quantity: 1, totalCost: 32 })];
  const result = reconcileSalesCosts(ledger, stock);
  assert.equal(result.records[0].productCost, 30);
  assert.deepEqual(result.differences.map(d => d.delta), [-12, -2]);
  assert.equal(result.movements[2].totalCost, 19);
});

test("incomplete, deleted, conflicting, reused and overdrawn links preserve snapshots", () => {
  const stock = [lot("a", 8, 800), { ...lot("gone", 1, 0), deletedAt: true }, lot("empty", 1, null),
    lot("bad", 1, -1), lot("small", 1, 300), out("tooMuch", "small", "s", 2),
    out("other", "a", "other-sale", 1), out("duplicate", "a", "s", 1),
    out("wrongQty", "a", "s", 2), out("sourceMismatch", "empty", "s", 1),
    { ...out("deleted", "a", "s", 1), deletedAt: true }];
  const links = ["gone", "empty", "bad", "small", "unknown"].map(id => link(id, 1, 25));
  for (const id of ["other", "duplicate", "duplicate", "deleted", "wrongQty", "sourceMismatch"]) {
    links.push({ ...link("a", 1, 25), inventoryRecordId: id });
  }
  links.push({ ...link("a", 1, 25), splitSoldUnits: 3, splitTotalUnits: 2 });
  const result = reconcileSalesCosts([sale("s", ...links)], stock);
  assert.equal(result.differences.length, links.length);
  assert.ok(result.differences.every(d => d.reason && d.delta === null));
  assert.equal(result.records[0].productCost, links.length * 25);
});

test("legacy links cannot collectively reprice more units than the lot holds", () => {
  const first = sale("first", link("a", 2, 80));
  const second = { ...sale("second", link("a", 2, 70)), date: "2026-05-02" };
  const result = reconcileSalesCosts([second, first], [lot("a", 3, 150)]);
  assert.deepEqual(result.records.map(record => record.productCost), [70, 80]);
  assert.deepEqual(result.differences.map(row => row.saleId), ["first", "second"]);
  assert.ok(result.differences.every(row => row.reason && row.amount === null));
});

test("a missing case dispatch does not turn a possible box count into cases", () => {
  const old = { ...link("a", 2, 90), type: "sealedCase", inventoryRecordId: "missing" };
  const rows = [sale("s", old, { ...old, inventoryRecordId: "missing2", splitSoldUnits: 2, splitTotalUnits: 12 }),
    { id: "p", type: "expense", date: "2026-03-09", counterparty: "Vendor" }];
  const result = reconcileSalesCosts(rows, [{ ...lot("a", 1, 600), type: "sealedCase", linkedLedgerId: "p" }]);
  assert.deepEqual(result.differences.map(row => row.type), [null, "box"]);
  assert.equal(result.differences[0].purchaseDate, "2026-03-01");
  assert.equal(result.records[0].productCost, 180);
});
