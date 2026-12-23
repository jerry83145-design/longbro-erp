const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const base = "https://report-test.invalid/";
const checkExcel = process.env.TEST_REPORT_EXCEL === "1";
const [original, corrected, other] = JSON.parse(process.env.REPORT_FIXTURE || "[9000,9750,3000]");
const amount = original + other + 30000;
const money = n => "NT$ " + n.toLocaleString("zh-TW");
const date = "2026-04-08";
const stock = (id, name, quantity, totalCost) => ({
  id, date: "2026-03-02", type: "sealedCase", action: "in", source: "進貨",
  name, quantity, totalCost, unitCost: totalCost / quantity,
});
const a = { ...stock("a", "Test Case", 1, original), linkedLedgerId: "p", source: "支出同步入庫" };
const b = stock("b", "Other Product", 2, other);
const c = stock("c", "Older Case", 1, 50);
const shipment = (lot, saleId, date, totalCost = lot.totalCost) => ({
  ...lot, date, id: "out-" + lot.id, action: "out", sourceInventoryId: lot.id,
  sourceQuantityUsed: lot.quantity, linkedLedgerId: saleId, totalCost, source: "銷售出庫",
});
const sale = (id, date, amount, outgoing) => ({
  id, date, month: date.slice(0,7).replace("-", ""), type: "income", major: "銷貨收入",
  item: "Sale " + id, amount, counterparty: "Test",
  inventoryLinks: outgoing.map(row => ({
    inventoryRecordId: row.id, sourceInventoryId: row.sourceInventoryId, quantity: row.quantity,
    type: row.type, name: row.name, totalCost: row.totalCost, unitCost: row.unitCost,
  })),
});
const current = [shipment(a, "current", date), shipment(b, "current", date)];
const prior = [shipment(c, "prior", c.date, 60), shipment(stock("lost", "Unresolved", 1, 10), "prior", c.date)];
const inventory = [a, b, c, ...current, ...prior];
const ledger = [sale("current", date, amount, current), sale("prior", c.date, 100, prior),
  { id:"p", type:"expense", major:"進貨成本", amount:corrected, date:a.date, month:"202603", counterparty:"Demo Vendor", item:a.name }];

async function run() {
  const browser = await chromium.launch({channel:"chrome", headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:940}});
    const errors = [];
    page.setDefaultTimeout(6500);
    page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
    await page.route("**/*", route => {
      const url = route.request().url();
      if (checkExcel && url === "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js") return route.continue();
      if (!url.startsWith(base)) return route.abort();
      const relative = new URL(url).pathname.slice(1) || "index.html";
      if (relative === "src/firebase-config.js") return route.fulfill({contentType:"text/javascript",
        body:'export const firebaseConfig={apiKey:"請填入"},allowedEmails=[],readonlyEmails=[];'});
      const file = path.resolve(root, relative);
      if (!file.startsWith(root + path.sep)) return route.abort();
      return route.fulfill({path:file});
    });
    await page.addInitScript(({ledger, inventory}) => {
      if (localStorage.getItem("ledgerRecordsPreview")) return;
      localStorage.setItem("ledgerRecordsPreview", JSON.stringify(ledger));
      localStorage.setItem("inventoryRecordsPreview", JSON.stringify(inventory));
    }, {ledger, inventory});
    await page.goto(base);
    const openReport = async expected => {
      await page.locator('[data-view="reports"]').click();
      await page.fill("#reportStartInput","2026-04-01");
      await page.fill("#reportEndInput","2026-04-30");
      await page.click("#generateReportButton");
      const cards = page.locator("#customReportResult .report-summary-card strong");
      await cards.first().waitFor();
      const margin = ((amount - expected) / amount * 100).toFixed(2) + "%";
      assert.deepEqual((await cards.allTextContents()).slice(0,6),
        [money(amount), money(expected), money(0), margin, margin, money(amount - expected)]);
      const detail = page.locator(".report-category-group details").filter({has:page.getByText("銷貨成本",{exact:true})});
      await detail.locator("summary").click();
      assert.equal(await detail.locator(".category-detail-row strong:last-child").innerText(), money(expected));
    };
    await openReport(original + other);
    await page.click('[data-view="inventory"]');
    await page.click('[data-inventory-action="edit"][data-inventory-id="a"]');
    assert.equal(await page.inputValue("#inventorySourceSelect"), a.source);
    await page.fill("#inventoryTotalCostInput", String(corrected));
    assert.equal(await page.inputValue("#inventoryUnitCostInput"), String(corrected));
    await page.click("#saveInventoryButton");
    await page.waitForFunction(value => JSON.parse(localStorage.inventoryRecordsPreview).find(r => r.id === "a").totalCost === value, corrected);
    await openReport(corrected + other);
    await page.reload();
    await openReport(corrected + other);
    const review = page.locator(".report-cost-review");
    await review.locator("summary").click();
    const rows = review.locator("tbody tr");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 1);
    assert.match(await rows.first().innerText(), /Demo Vendor/);
    assert.equal(await rows.first().locator("td").last().innerText(), "+" + (corrected-original).toLocaleString("zh-TW"));
    await page.selectOption("#costReviewScope","all");
    assert.equal(await rows.count(), 3);
    assert.match(await review.innerText(), /待確認 1 筆/);
    assert.match(await review.innerText(), /單位待確認/);
    await page.fill("#costReviewSearch","test case");
    assert.equal(await rows.count(), 1);
    await page.fill("#costReviewSearch","");
    if (checkExcel) {
      await page.evaluate(() => {
        window.XLSX.writeFile = book => {
          const saved = XLSX.read(XLSX.write(book,{type:"array",bookType:"xlsx"}),{type:"array"});
          window.sheets = Object.fromEntries(saved.SheetNames.map(name =>
            [name, XLSX.utils.sheet_to_json(saved.Sheets[name], {header:1,defval:null})]));
        };
      });
      await page.click("#exportReportButton");
      await page.waitForFunction(() => window.sheets);
      const sheets = await page.evaluate(() => window.sheets);
      const value = name => sheets["經營摘要"].find(row => row[0] === name)[1];
      assert.equal(value("已售商品成本"), corrected + other);
      assert.equal(value("淨利參考值"), amount - corrected - other);
      assert.equal(sheets["銷貨成本核對"].length, 3);
      assert.deepEqual(sheets["銷貨成本核對"][2].slice(7,10), [original, corrected, corrected - original]);
      assert.equal(sheets["庫存與成本"].find(row => row[3] === a.name)[7], corrected);
      assert.equal(sheets["原始流水帳"].find(row => row[3] === "Sale current")[6], corrected + other);
    }
    for (const width of [1440, 390]) {
      await page.setViewportSize({width, height:900});
      await review.evaluate(el => el.scrollIntoView({block:"center", behavior:"instant"}));
      const bounds = await review.boundingBox();
      if (process.env.COST_PREVIEWS) await page.screenshot({path:path.join(process.env.COST_PREVIEWS, "cost-"+width+".png")});
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1, JSON.stringify(bounds));
    }
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.ledgerRecordsPreview)), ledger);
    const after = await page.evaluate(() => JSON.parse(localStorage.inventoryRecordsPreview));
    assert.equal(after.length, inventory.length);
    assert.equal(after.find(row => row.id === "a").unitCost, corrected);
    assert.deepEqual(after.filter(row => row.action === "out"), [...current, ...prior]);
    assert.deepEqual(errors, []);
    console.log("PASS", { before:original+other, after:corrected+other, delta:corrected-original, checkExcel });
  } finally {
    await browser.close();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
