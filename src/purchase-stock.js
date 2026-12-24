const staleMessage = "支出或關聯庫存已變動，請重新整理後再確認。";

export function purchaseLots(id, inventory) {
  if (!id) return [];
  return inventory.filter(row => !row.deletedAt && row.action === "in" && row.linkedLedgerId === id);
}

// Use explicit links for the deletion set. FIFO balances are only a safety
// check for older dispatches that did not record a source inventory ID.
export function purchaseUsage(lots, inventory, ledger, available) {
  const remaining = new Map(available.map(row => [row.id, row.remainingQuantity]));
  const used = new Set(), converted = new Set(), sold = new Set();
  for (const row of inventory) {
    if (row.deletedAt) continue;
    if (row.sourceInventoryId) used.add(row.sourceInventoryId);
    if (row.originInventoryId) converted.add(row.originInventoryId);
    if (row.conversionId && row.sourceInventoryId) converted.add(row.sourceInventoryId);
  }
  for (const row of ledger) {
    if (row.deletedAt || row.type !== "income" || !Array.isArray(row.inventoryLinks)) continue;
    for (const link of row.inventoryLinks) {
      if (!link) continue;
      sold.add(link.sourceInventoryId || link.inventoryId || link.sourceId || link.lotId || link.id);
      if (link.inventoryRecordId) sold.add(link.inventoryRecordId);
    }
  }
  const blocked = new Map();
  for (const lot of lots) {
    if (lot.conversionId || converted.has(lot.id)) blocked.set(lot.id, "已拆箱");
    else if (sold.has(lot.id)) blocked.set(lot.id, "已配對收入");
    else if (used.has(lot.id) || remaining.get(lot.id) !== Number(lot.quantity)) blocked.set(lot.id, "已出庫或數量待核對");
  }
  return blocked;
}

export function assertPurchaseCurrent(expected, current) {
  // Compare the document values, not the order of keys returned by Firestore.
  const fingerprint = row => JSON.stringify(row, (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  if (!current || current.deletedAt || fingerprint(expected) !== fingerprint(current)) throw Error(staleMessage);
}

export function checkPurchasePlan(plan, fresh) {
  assertPurchaseCurrent(plan.record, fresh.record);
  if (plan.lots.length !== fresh.lots.length) throw Error(staleMessage);
  const byId = new Map(fresh.lots.map(row => [row.id, row]));
  for (const lot of plan.lots) {
    assertPurchaseCurrent(lot, byId.get(lot.id));
    if (fresh.blocked.get(lot.id) !== plan.blocked.get(lot.id)) throw Error(staleMessage);
  }
}

export async function writePurchaseCloud(api, db, changes) {
  const writes = changes.map(change => ({
    ...change,
    ref: api.doc(db, change.collectionName, change.record.id),
    audit: api.doc(api.collection(db, "auditLogs")),
  }));
  await api.runTransaction(db, async transaction => {
    // Dispatches and case splits increment the source stockRevision. A
    // concurrent write must abort this confirmation, including on retries.
    for (const { ref, record } of writes) {
      const current = await transaction.get(ref);
      assertPurchaseCurrent(record, current.exists() && { ...current.data(), id: current.id });
    }
    for (const { ref, updates, audit, log } of writes) {
      transaction.update(ref, updates);
      transaction.set(audit, log);
    }
  });
}

export function writePurchaseLocal(storage, changes) {
  const read = key => JSON.parse(storage.getItem(key) || "[]");
  const result = {};
  const deleted = [];
  for (const collectionName of ["ledgerRecords", "inventoryRecords"]) {
    const key = collectionName + "Preview";
    const rows = read(key);
    const edits = changes.filter(change => change.collectionName === collectionName);
    for (const { record, updates } of edits) {
      const index = rows.findIndex(row => row.id === record.id);
      assertPurchaseCurrent(record, rows[index]);
      const updated = { ...record, ...updates };
      if (updated.deletedAt) {
        deleted.push({ ...updated, collectionName });
        rows.splice(index, 1);
      } else rows[index] = updated;
    }
    if (edits.length) result[key] = rows;
  }
  if (deleted.length) result.deletedRecordsPreview = [...deleted, ...read("deletedRecordsPreview")];
  const logs = changes.map(({ log }) => ({ ...log, id: crypto.randomUUID() }));
  result.auditLogsPreview = [...logs, ...read("auditLogsPreview")].slice(0, Math.max(300, logs.length));

  // Local preview uses several keys. Restore earlier writes on quota errors.
  const saved = [];
  try {
    for (const [key, rows] of Object.entries(result)) {
      const previous = storage.getItem(key);
      storage.setItem(key, JSON.stringify(rows));
      saved.push([key, previous]);
    }
  } catch (error) {
    for (const [key, previous] of saved.reverse()) {
      if (previous === null) storage.removeItem(key);
      else storage.setItem(key, previous);
    }
    throw error;
  }
}
