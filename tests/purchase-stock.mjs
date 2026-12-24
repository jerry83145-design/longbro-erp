import test from "node:test";
import assert from "node:assert/strict";
import { purchaseLots, purchaseUsage, checkPurchasePlan, writePurchaseCloud, writePurchaseLocal } from "../src/purchase-stock.js";

const purchase = { id: "p", type: "expense", amount: 600 };
const lot = { id: "a", action: "in", linkedLedgerId: "p", name: "Hobby Box", quantity: 6, totalCost: 600 };
const available = [{ ...lot, remainingQuantity: 6 }];
const plan = { record: purchase, lots: [lot], blocked: new Map() };

test("only active inbounds from this purchase are targets, never a product name or split child", () => {
  const inventory = [
    lot, { ...lot, id: "b", linkedLedgerId: "other" }, { ...lot, id: "c", deletedAt: 1 },
    { ...lot, id: "d", action: "out" }, { ...lot, id: "e", action: "adjust" },
    { ...lot, id: "f", linkedLedgerId: "", originLedgerId: "p" },
  ];
  assert.deepEqual(purchaseLots("p", inventory), [lot]);
  assert.deepEqual(purchaseLots("", inventory), []);
});

test("partial dispatch, legacy FIFO, conversion and all supported sale links block removal", () => {
  const dispatch = { action: "out", sourceInventoryId: "a" };
  const sale = link => ({ type: "income", inventoryLinks: [link] });
  const reason = (rows, ledger = [], balance = available) =>
    purchaseUsage([lot], [lot, ...rows], ledger, balance).get("a");
  assert.match(reason([dispatch]), /出庫/);
  assert.match(reason([], [], [{ ...lot, remainingQuantity: 5 }]), /出庫/);
  assert.match(reason([], [], []), /出庫/);
  assert.match(reason([{ action: "in", originInventoryId: "a" }]), /拆箱/);
  assert.match(reason([{ ...dispatch, conversionId: "split" }]), /拆箱/);
  for (const key of ["sourceInventoryId", "inventoryId", "sourceId", "lotId", "id", "inventoryRecordId"]) {
    assert.match(reason([], [sale({ [key]: "a" })]), /配對收入/);
  }
  assert.equal(reason([{ ...dispatch, deletedAt: 1 }, { ...dispatch, sourceInventoryId: "b" }],
    [{ ...sale({ lotId: "a" }), deletedAt: 1 }]), undefined);
});

test("rechecking rejects a new lot, a new allocation, or a changed amount", () => {
  checkPurchasePlan(plan, structuredClone(plan));
  for (const diff of [
    { lots: [lot, { ...lot, id: "c" }] }, { blocked: new Map([["a", "已出庫"]]) },
    { record: { ...purchase, amount: 500 } }, { lots: [{ ...lot, totalCost: 501 }] },
  ]) assert.throws(() => checkPurchasePlan(plan, { ...plan, ...diff }), /已變動/);
});

const changes = [purchase, lot].map((record, i) => ({
  collectionName: i ? "inventoryRecords" : "ledgerRecords", record,
  updates: { deletedAt: "now" }, log: { recordId: record.id, action: "delete" },
}));

test("cloud writes and audit entries share one transaction, with no writes on a stale source", async () => {
  const rows = new Map([["p", purchase], ["a", lot]]);
  const writes = [];
  let calls = 0;
  const api = {
    collection: (_, name) => name,
    doc: (parent, name, id) => id || parent,
    runTransaction: async (_, fn) => {
      calls++;
      await fn({
        get: async id => ({ exists: () => rows.has(id), data: () => rows.get(id), id }),
        update: (id, data) => writes.push([id, data.deletedAt]),
        set: (id, log) => writes.push([id, log.recordId]),
      });
    },
  };
  await writePurchaseCloud(api, {}, changes);
  assert.equal(calls, 1);
  assert.deepEqual(writes, [["p", "now"], ["auditLogs", "p"], ["a", "now"], ["auditLogs", "a"]]);
  writes.length = 0;
  rows.set("a", { ...lot, stockRevision: 1 });
  await assert.rejects(writePurchaseCloud(api, {}, changes), /已變動/);
  assert.deepEqual(writes, []);
});

test("a local quota failure rolls back stock, ledger and recycle bin", () => {
  const keys = new Map(changes.map(c => [c.collectionName + "Preview", JSON.stringify([c.record])]));
  const before = new Map(keys);
  const storage = {
    getItem: key => keys.get(key) ?? null,
    setItem(key, value) {
      if (key === "auditLogsPreview") throw Error("quota");
      keys.set(key, value);
    },
    removeItem: key => keys.delete(key),
  };
  assert.throws(() => writePurchaseLocal(storage, changes), /quota/);
  assert.deepEqual(keys, before);
});
