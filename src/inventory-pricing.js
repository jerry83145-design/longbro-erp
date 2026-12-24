// Multiply the entered decimals exactly and round only once per line.
// In particular, 100 x 1.005 must not round down due to binary floating point.
function decimalParts(value) {
  const [digits, exponent = "0"] = String(value).toLowerCase().split("e");
  const [whole, fraction = ""] = digits.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

export function inventoryLineCost(quantity, inputUnitCost, taxIncluded) {
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(inputUnitCost) || inputUnitCost < 0) return null;
  const qty = decimalParts(quantity);
  const price = decimalParts(inputUnitCost);
  const scale = qty.scale + price.scale + 2;
  const amount = qty.units * price.units * (taxIncluded ? 100n : 105n);
  const divisor = 10n ** BigInt(Math.max(0, scale));
  const total = Number((amount * 10n ** BigInt(Math.max(0, -scale)) + divisor / 2n) / divisor);
  return Number.isSafeInteger(total) ? total : null;
}

function priceForTotal(totalCost, quantity, taxIncluded) {
  const price = totalCost / quantity / (taxIncluded ? 1 : 1.05);
  // Historical fractional totals are preserved separately from the displayed price.
  if (!Number.isInteger(totalCost)) return Number(price.toFixed(4));
  for (const places of [2, 4, 6, 8]) {
    const candidate = Number(price.toFixed(places));
    if (inventoryLineCost(quantity, candidate, taxIncluded) === totalCost) return candidate;
  }
  return price;
}

export function newInventoryDrafts(items, grossAmount) {
  const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0);
  let allocated = 0;
  let quantity = 0;
  return items.map((item, index) => {
    quantity += item.quantity;
    const subtotal = index === items.length - 1 ? grossAmount : Math.round(grossAmount * quantity / totalQuantity);
    const total = subtotal - allocated;
    allocated = subtotal;
    // The expense is already gross. Back out the 5% before offering an unchecked price.
    return { ...item, inputUnitCost: priceForTotal(total, item.quantity, false), taxIncluded: false };
  });
}

export function savedInventoryDraft(lot) {
  const quantity = Number(lot.quantity || 1);
  const total = lot.totalCost == null || lot.totalCost === "" ? Number(lot.unitCost || 0) * quantity : Number(lot.totalCost);
  const savedPrice = typeof lot.taxIncluded === "boolean" &&
    inventoryLineCost(quantity, lot.inputUnitCost, lot.taxIncluded) === total;
  // Older lots and costs corrected directly in inventory are already posted amounts.
  return {
    name: lot.name,
    quantity,
    inputUnitCost: savedPrice ? lot.inputUnitCost : priceForTotal(total, quantity, true),
    taxIncluded: savedPrice ? lot.taxIncluded : true,
    originalTotal: total,
  };
}
