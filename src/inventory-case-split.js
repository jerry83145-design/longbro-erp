export function planCaseSplit(lots, selected, options) {
  const { name, cases, boxesPerCase, date } = options;
  const target = String(name || '').trim();
  if (selected.length !== 1 || selected[0].type !== 'sealedCase' || selected[0].locked) throw Error('請勾選一個完整箱品項。');
  if (!target || target.length > 200) throw Error('請填寫散盒品名（最多 200 字）。');
  if (!Number.isSafeInteger(cases) || cases < 1 || !Number.isSafeInteger(boxesPerCase) || boxesPerCase < 1 || !Number.isSafeInteger(cases * boxesPerCase)) throw Error('拆箱數與每箱盒數必須是正整數。');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + 'T00:00:00Z').toISOString().slice(0,10) !== date) throw Error('請填寫有效的拆箱日期。');
  const sources = lots.filter(lot => lot.type === 'sealedCase' && lot.name === selected[0].name)
    .sort((a,b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));
  let remaining = cases;
  const parts = [];
  for (const lot of sources) {
    if (!remaining) break;
    // A previously partially sold case cannot be converted as a whole case.
    const quantity = Math.min(remaining, Math.floor(lot.remainingQuantity));
    if (!quantity) continue;
    if (lot.date > date) throw Error('拆箱日期不可早於來源入庫日期。');
    if ([lot.totalCost,lot.unitCost].every(v => v == null || v === '')) throw Error('來源成本尚未確認，請先補齊成本再拆箱。');
    const unitCost = Number(lot.unitCost || lot.totalCost / lot.quantity || 0);
    if (!Number.isFinite(unitCost) || unitCost < 0) throw Error('來源成本無效，請先修正。');
    parts.push({ sourceId: lot.id, sourceName: lot.name, cases: quantity, boxes: quantity * boxesPerCase,
      totalCost: unitCost * quantity, unitCost, source: lot.source || '', reference: lot.reference || '',
      note: lot.note || '', originLedgerId: lot.originLedgerId || lot.linkedLedgerId || '' });
    remaining -= quantity;
  }
  if (remaining) throw Error('可用完整箱不足；已部分售出的箱數不可當成完整箱拆出。');
  return { operation: 'split', name: target, date, cases, boxesPerCase, boxes: cases * boxesPerCase, parts,
    totalCost: parts.reduce((sum,p)=>sum+p.totalCost,0), affectedIds: parts.map(p=>p.sourceId) };
}

export function buildCaseSplitRecords(plan, id, makeId) {
  return plan.parts.flatMap(part => {
    const common = { date:plan.date, month:plan.date.slice(0,7).replace('-',''), conversionId:id,
      originInventoryId:part.sourceId, originLedgerId:part.originLedgerId, linkedLedgerId:'',
      reference:part.reference, note:`拆箱：${part.sourceName} ${part.cases} 箱 → ${plan.name} ${part.boxes} 盒；原來源：${part.source}；${part.note}`,
      totalCost:part.totalCost };
    return [
      { ...common, id:makeId(), action:'out', source:'拆箱轉出', type:'sealedCase', name:part.sourceName,
        quantity:part.cases, sourceQuantityUsed:part.cases, sourceInventoryId:part.sourceId, unitCost:part.unitCost },
      { ...common, id:makeId(), action:'in', source:`拆箱轉入 · ${part.source}`, type:'box', name:plan.name,
        quantity:part.boxes, unitCost:part.totalCost/part.boxes },
    ];
  });
}
