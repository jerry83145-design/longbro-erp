const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const base = "https://inventory-test.invalid/";

async function run() {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 780 } });
    const errors = [], prompts = [];
    let accept = false;
    page.setDefaultTimeout(6000);
    page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
    page.on("dialog", async d => {
      prompts.push(d.message());
      if (accept) await d.accept(); else await d.dismiss();
    });
    await page.route("**/*", route => {
      const url = route.request().url();
      if (!url.startsWith(base)) return route.abort();
      const relative = new URL(url).pathname.slice(1) || "index.html";
      if (relative === "src/firebase-config.js") return route.fulfill({ contentType: "text/javascript",
        body: 'export const firebaseConfig={apiKey:"請填入"},allowedEmails=[],readonlyEmails=[];' });
      const file = path.resolve(root, relative);
      if (!file.startsWith(root + path.sep)) return route.abort();
      return route.fulfill({ path: file });
    });
    const dialog = page.getByRole("dialog", { name: "確認入庫品項" });
    const rows = dialog.locator("tbody tr");
    const field = (i, key) => rows.nth(i).locator("[data-inventory-draft-" + key + "]");
    const checked = i => field(i, "tax-included").isChecked();
    const type = i => field(i, "type").inputValue();
    const minors = () => page.locator("#minorSelect option").allTextContents();
    const summary = async () => (await page.locator("#inventorySummary .inventory-card strong").allTextContents()).slice(0, 4);
    const open = async () => {
      await page.selectOption("#inventorySyncSelect", "yes");
      await page.click("#saveButton");
      await dialog.waitFor();
    };
    const visit = async () => {
      await page.goto(base);
      await page.click(".nav-item[data-type=expense]");
    };
    const edit = async () => {
      await page.click('[data-record-action="edit"]');
      await open();
    };
    const data = () => page.evaluate(() => ({
      ledger: JSON.parse(localStorage.ledgerRecordsPreview || "[]"),
      inventory: JSON.parse(localStorage.inventoryRecordsPreview || "[]"),
    }));
    const confirm = () => dialog.getByRole("button", { name: "確認入庫", exact: true }).click();
    await visit();
    await page.selectOption("#majorSelect", "進貨成本");
    await page.selectOption("#middleSelect", "貨品");
    assert.deepEqual(await minors(), ["卡盒", "單卡", "自訂"]);
    // Use an existing account tree as well as the new defaults.
    await page.evaluate(() => {
      localStorage.ledgerOptionsByType = JSON.stringify({ expense: { accountTree: {
        進貨成本: { 貨品: ["散盒", "完整箱", "單卡", "自訂", "特殊品"] },
      } } });
    });
    await visit();
    await page.fill("#dateInput", "2026-04-12");
    await page.fill("#counterpartySelect", "Test Vendor");
    await page.fill("#itemInput", "Basketball Hobby 12 Boxes Full Case*1、Baseball Chrome Hobby Box*11、足球卡 Hobby Box*3");
    await page.fill("#amountInput", "3639");
    await page.selectOption("#majorSelect", "進貨成本");
    await page.selectOption("#middleSelect", "貨品");
    assert.deepEqual(await minors(), ["卡盒", "單卡", "特殊品", "自訂"]);
    assert.equal(await page.inputValue("#minorSelect"), "卡盒");
    await open();
    assert.equal(await rows.count(), 3);
    assert.equal(await type(0), "sealedCase");
    assert.equal(await type(1), "box");
    assert.equal(await type(2), "box");
    await field(2, "type").selectOption("sealedCase");
    await field(2, "name").fill("足球卡 Hobby Box 特別版");
    assert.equal(await type(2), "sealedCase");
    assert.match(await dialog.innerText(), /與支出相符/);
    for (let i = 0; i < 3; i++) assert.equal(await checked(i), false);
    await field(0, "unit-cost").fill("1000");
    await field(1, "unit-cost").fill("95");
    await field(2, "unit-cost").fill("490.24");
    await confirm();
    assert.match(prompts.pop(), /支出金額 NT\$ 3,639[\s\S]*比支出多 NT\$ 52/);
    assert.equal((await data()).inventory.length, 0);
    assert.equal(await field(1, "unit-cost").inputValue(), "95");
    await field(1, "tax-included").check();
    assert.equal(await field(1, "total-cost").innerText(), "1,045");
    assert.match(await dialog.innerText(), /與支出相符/);
    await dialog.locator("[data-inventory-draft-add]").click();
    assert.equal(await checked(3), false);
    await field(3, "name").fill("搭貨 散盒");
    assert.equal(await type(3), "box");
    await field(3, "name").fill("搭貨");
    assert.equal(await type(3), "");
    await field(3, "unit-cost").fill("0");
    await confirm();
    assert.match(await dialog.innerText(), /請選擇庫存類型/);
    assert.equal(await dialog.isVisible(), true);
    assert.equal((await data()).inventory.length, 0);
    await field(3, "type").selectOption("card");
    await field(3, "unit-cost").fill("");
    await confirm();
    assert.match(await dialog.innerText(), /請輸入有效的單價/);
    await field(3, "unit-cost").fill("0");
    await field(3, "name").fill("卡磚");
    await confirm();
    assert.match(await dialog.innerText(), /包材已改為直接認列費用/);
    await field(3, "name").fill("搭貨");
    await dialog.locator("[data-inventory-draft-add-batch]").click();
    assert.equal(await rows.count(), 9);
    assert.equal(await checked(8), false);
    await field(8, "remove").click();
    await field(0, "unit-cost").focus();
    for (const [width, height] of [[1280, 780], [961, 640], [800, 650], [680, 640], [390, 844], [320, 568]]) {
      await page.setViewportSize({width, height});
      const layout = await dialog.evaluate(el => {
        const scroller = el.querySelector(".inventory-draft-table-wrap");
        const footer = el.querySelector(".inventory-draft-footer").getBoundingClientRect();
        return { maxX: el.getBoundingClientRect().right, bottom: footer.bottom,
          extra: scroller.scrollWidth - scroller.clientWidth, listHeight: scroller.clientHeight };
      });
      if (process.env.COST_PREVIEWS) await page.screenshot({path:path.join(process.env.COST_PREVIEWS,"inventory-type-"+width+".png")});
      assert.ok(layout.maxX <= width && layout.bottom <= height && layout.extra <= 1 && layout.listHeight > 60,
        JSON.stringify({width, layout}));
    }
    await confirm();
    await dialog.waitFor({state:"hidden"});
    await page.waitForSelector("#saveButton:enabled");
    const first = await data();
    assert.deepEqual(first.ledger.map(r => r.amount), [3639]);
    assert.equal(first.ledger[0].minor, "卡盒");
    assert.deepEqual(first.inventory.sort((a,b) => a.syncOrder-b.syncOrder).map(r => [r.inputUnitCost, r.taxIncluded, r.totalCost]),
      [[1000, false, 1050], [95, true, 1045], [490.24, false, 1544], [0, false, 0]]);
    assert.equal(first.inventory[2].unitCost, 1544 / 3);
    assert.deepEqual(first.inventory.map(r => r.type), ["sealedCase", "box", "sealedCase", "card"]);
    assert.deepEqual(await summary(), ["4 箱", "11 盒", "1 張", "NT$ 3,639"]);
    await page.setViewportSize({width:1280, height:780});
    await visit();
    await edit();
    assert.equal(await field(0, "unit-cost").inputValue(), "1000");
    assert.equal(await checked(1), true);
    assert.equal(await type(2), "sealedCase");
    assert.equal(await type(3), "card");
    await field(2, "type").selectOption("box");
    assert.match(await dialog.innerText(), /與支出相符/);
    await field(0, "tax-included").check();
    accept = true;
    await confirm();
    await page.waitForSelector("#saveButton:enabled");
    assert.match(prompts.pop(), /比支出少 NT\$ 50/);
    const changed = await data();
    assert.equal(changed.inventory.length, 4);
    assert.equal(changed.inventory.find(row => row.syncOrder === 0).totalCost, 1000);
    assert.equal(changed.inventory.find(row => row.id === first.inventory[2].id).type, "box");
    assert.deepEqual(await summary(), ["1 箱", "14 盒", "1 張", "NT$ 3,589"]);
    assert.deepEqual(changed.ledger.map(r => r.amount), [3639]);

    // Pre-tax-feature records can include earlier fractional totals.
    await page.evaluate(() => {
      const ledger = JSON.parse(localStorage.ledgerRecordsPreview);
      ledger[0].minor = "完整箱";
      localStorage.ledgerRecordsPreview = JSON.stringify(ledger);
      const lots = JSON.parse(localStorage.inventoryRecordsPreview);
      const lot = lots.find(r => r.syncOrder === 2);
      delete lot.inputUnitCost;
      delete lot.taxIncluded;
      lot.totalCost = 1594.0001;
      localStorage.inventoryRecordsPreview = JSON.stringify(lots);
    });
    await visit();
    await edit();
    assert.equal(await page.inputValue("#minorSelect"), "完整箱");
    assert.equal(await type(1), "box");
    assert.equal(await checked(2), true);
    await confirm();
    await page.waitForSelector("#saveButton:enabled");
    assert.equal((await data()).inventory.find(row => row.syncOrder === 2).totalCost, 1594.0001);
    assert.equal((await data()).ledger[0].minor, "完整箱");
    assert.deepEqual(await minors(), ["卡盒", "單卡", "特殊品", "自訂"]);
    await edit();
    await field(0, "remove").click();
    await confirm();
    await page.waitForSelector("#saveButton:enabled");
    assert.match(prompts.pop(), /比支出少 NT\$ 1,000/);
    const remaining = (await data()).inventory.sort((a,b) => a.syncOrder-b.syncOrder);
    assert.deepEqual(remaining.map(lot => lot.id), first.inventory.slice(1).map(lot => lot.id));
    assert.deepEqual(remaining.map(lot => lot.type), ["box", "box", "card"]);
    await page.evaluate(() => {
      const name = "Baseball Chrome Hobby Box";
      localStorage.inventoryProductOverridesPreview = JSON.stringify({
        [JSON.stringify(["box", name])]: { name, type: "sealedCase" },
      });
    });
    await visit();
    await edit();
    assert.equal(await type(0), "sealedCase");
    await field(0, "type").selectOption("box");
    await confirm();
    assert.match(await dialog.innerText(), /此品名已改列為完整箱/);
    await field(0, "type").selectOption("sealedCase");
    await confirm();
    await page.waitForSelector("#saveButton:enabled");
    assert.match(prompts.pop(), /比支出少 NT\$ 1,000/);
    assert.equal((await data()).inventory.find(row => row.id === remaining[0].id).type, "box");
    await page.fill("#dateInput", "2026-04-13");
    await page.fill("#counterpartySelect", "Test Vendor");
    await page.fill("#itemInput", "Rookie #1");
    await page.fill("#amountInput", "210");
    await page.selectOption("#minorSelect", "單卡");
    await open();
    assert.equal(await type(0), "card");
    await confirm();
    await page.waitForSelector("#saveButton:enabled");
    assert.equal((await data()).inventory.find(row => row.name === "Rookie #1").type, "card");
    assert.deepEqual(prompts, []);
    assert.deepEqual(errors, []);
    console.log("PASS: mixed inventory types, manual overrides, preserved lot IDs, taxes, rounding, validation, edits, old lots and responsive layout");
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
