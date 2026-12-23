// Build read-only views. The original lot, movement and sale snapshots are
// retained so a later price correction can always be traced and reversed.
const present = value => value != null && String(value).trim() !== "";
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0;
const close = (a, b) => Math.abs(a - b) < 1e-8;
const cost = value => present(value) && Number.isFinite(Number(value)) && Number(value) >= 0;
const caseKey = (conversion, source) => JSON.stringify([conversion, source]);

function lotPrice(lot) {
  if (!positive(lot.quantity)) return { ...lot, costIssue: "入庫數量無效" };
  // An explicit zero total denotes a bundled item, even if an older unit
  // price remains. Only use the unit price if the total was not supplied.
  const total = present(lot.totalCost) ? lot.totalCost
    : cost(lot.unitCost) ? Number(lot.unitCost) * lot.quantity : null;
  if (!cost(total)) return { ...lot, costIssue: "入庫成本缺漏或無效" };
  return { ...lot, totalCost: Number(total), unitCost: total / lot.quantity };
}

export function inventoryAtCurrentCost(records) {
  const rows = records.filter(row => !row.deletedAt);
  const lots = new Map(), transfers = new Map(), consumed = new Map();
  for (const row of rows) {
    if (row.action !== "out") {
      lots.set(row.id, lotPrice(row));
      continue;
    }
    const id = row.sourceInventoryId;
    if (!id) continue;
    const used = Number(row.sourceQuantityUsed || row.quantity);
    consumed.set(id, (consumed.get(id) ?? 0) + (positive(used) ? used : NaN));
    if (row.conversionId) {
      const key = caseKey(row.conversionId, id);
      transfers.set(key, transfers.has(key) ? null : row);
    }
  }
  for (const [id, used] of consumed) {
    const lot = lots.get(id);
    if (lot && (!positive(used) || used > Number(lot.quantity) + 1e-8)) {
      lot.costIssue = "累計出庫數量異常";
    }
  }
  const repriced = new Map();
  // A split can span several purchase lots. Match both the conversion and
  // the exact parent lot; never pool similar names or use the whole case cost twice.
  for (const lot of lots.values()) {
    if (!lot.conversionId || lot.costIssue) continue;
    const parent = lots.get(lot.originInventoryId);
    const transfer = transfers.get(caseKey(lot.conversionId, lot.originInventoryId));
    if (!parent || parent.conversionId || parent.costIssue || !transfer) {
      lot.costIssue = "拆箱來源或轉出數量待核對";
      continue;
    }
    lot.totalCost = parent.unitCost * Number(transfer.sourceQuantityUsed || transfer.quantity);
    lot.unitCost = lot.totalCost / lot.quantity;
    repriced.set(transfer.id, { ...transfer, totalCost: lot.totalCost, unitCost: parent.unitCost });
  }
  return rows.map(row => row.action === "out" ? repriced.get(row.id) || row : lots.get(row.id));
}

function resolveLink(sale, link, byId, reused) {
  const out = byId.get(link.inventoryRecordId);
  const sourceId = link.sourceInventoryId || link.inventoryId || link.sourceId || link.lotId || out?.sourceInventoryId || link.id;
  const lot = byId.get(sourceId);
  const hold = reason => ({ lot, reason });
  if (link.inventoryRecordId && (!out || out.action !== "out")) return hold("找不到有效出庫紀錄");
  if (out && (reused.has(out.id) || out.conversionId ||
      (out.linkedLedgerId && out.linkedLedgerId !== sale.id) ||
      (out.sourceInventoryId && out.sourceInventoryId !== sourceId))) {
    return hold("出庫配對重複或來源不符");
  }
  if (!sourceId || !lot || lot.action === "out") return hold("找不到原入庫批次");
  if (lot.type === "supply") return hold("商品配對指向包材");
  if (lot.costIssue) return hold(lot.costIssue);
  const sold = Number(link.splitSoldUnits || out?.splitSoldUnits || 0);
  const total = Number(link.splitTotalUnits || out?.splitTotalUnits || 0);
  const split = sold !== 0 || total !== 0;
  if (split && (!positive(sold) || !positive(total) || sold > total ||
      (present(link.quantity) && Number(link.quantity) !== sold) ||
      (out?.splitSoldUnits && Number(out.splitSoldUnits) !== sold) ||
      (out?.splitTotalUnits && Number(out.splitTotalUnits) !== total))) {
    return hold("拆盒比例不符");
  }
  const used = Number(out?.sourceQuantityUsed ?? link.sourceQuantityUsed ?? out?.quantity ??
    (split ? lot.quantity * sold / total : link.quantity));
  if (!positive(used) || used > Number(lot.quantity) + 1e-8 ||
      (out && !close(used, Number(out.quantity))) ||
      (split && !close(used, lot.quantity * sold / total)) ||
      (!split && present(link.quantity) && !close(used, Number(link.quantity)))) {
    return hold("出庫數量與配對不符");
  }
  const amount = lot.unitCost * used;
  if (!cost(amount)) return hold("無法計算出庫成本");
  return { lot, amount, used, quantity: split ? sold : used, split };
}

export function reconcileSalesCosts(ledger, inventory) {
  const movements = inventoryAtCurrentCost(inventory);
  const byId = new Map(movements.map(row => [row.id, row]));
  const active = ledger.filter(row => !row.deletedAt);
  const purchases = new Map(active.filter(row => row.type === "expense").map(row => [row.id, row]));
  const seen = new Set(), reused = new Set();
  for (const sale of active) {
    if (sale.type !== "income" || !Array.isArray(sale.inventoryLinks)) continue;
    for (const link of sale.inventoryLinks) {
      if (!link?.inventoryRecordId) continue;
      if (seen.has(link.inventoryRecordId)) reused.add(link.inventoryRecordId);
      seen.add(link.inventoryRecordId);
    }
  }
  // Older links may have only a source lot. Check their combined consumption
  // independently of the outbound journal, without counting it twice.
  const reviews = new Map(), claimed = new Map();
  for (const sale of active) {
    if (sale.type !== "income" || !Array.isArray(sale.inventoryLinks) || !sale.inventoryLinks.length) continue;
    reviews.set(sale, sale.inventoryLinks.map(link => {
      if (link?.type === "supply") return null;
      const result = resolveLink(sale, link || {}, byId, reused);
      if (!result.reason) {
        const id = result.lot.id;
        claimed.set(id, (claimed.get(id) || 0) + result.used);
      }
      return result;
    }));
  }
  const differences = [];
  let checked = 0;
  const records = active.map(sale => {
    const results = reviews.get(sale);
    if (!results) return sale;
    let productCost = 0, packagingCost = 0;
    const inventoryLinks = results.map((result, index) => {
      const link = sale.inventoryLinks[index] || {};
      if (!result) {
        packagingCost += Number(link.totalCost || 0);
        return link;
      }
      checked++;
      const { lot, quantity, split } = result;
      const reason = result.reason || (claimed.get(lot.id) > Number(lot.quantity) + 1e-8 ? "累計配對超過入庫數量" : "");
      const amount = reason ? null : result.amount;
      const original = cost(link.totalCost) ? Number(link.totalCost) : null;
      const price = amount ?? original ?? 0;
      productCost += price;
      if (reason || original === null || !close(price, original)) {
        const purchase = purchases.get(lot?.originLedgerId || lot?.linkedLedgerId);
        const soldAsBoxes = split || positive(link.splitSoldUnits);
        const type = soldAsBoxes ? "box" : link.type || lot?.type;
        // A missing dispatch for a case may represent either whole cases or loose boxes.
        const unknownUnit = !type || (reason && type === "sealedCase" && !soldAsBoxes);
        differences.push({
          date: sale.date, item: sale.item, saleId: sale.id, name: lot?.name || link.name,
          sourceId: lot?.id || link.sourceInventoryId, purchaseDate: lot?.action === "out" ? null : lot?.date,
          supplier: purchase?.counterparty || lot?.source, quantity: quantity ?? link.quantity,
          type: unknownUnit ? null : type, original, amount, delta: reason ? null : price - (original ?? 0), reason,
        });
      }
      if (reason) return { ...link, totalCost: price };
      const current = { totalCost: price, unitCost: price / quantity };
      const out = byId.get(link.inventoryRecordId);
      if (out) byId.set(out.id, { ...out, ...current });
      return { ...link, ...current };
    });
    return { ...sale, inventoryLinks, productCost, packagingCost };
  });
  differences.sort((a,b) => String(a.date).localeCompare(String(b.date)));
  return { records, movements: movements.map(row => byId.get(row.id)), differences, checked };
}
