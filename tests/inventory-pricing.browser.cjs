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
    await page.fill("#dateInput", "2026-04-12");
    await page.fill("#counterpartySelect", "Test Vendor");
    await page.fill("#itemInput", "Basketball Hobby Full Case*1、Baseball Chrome Hobby Box*11、足球卡 Hobby Box*3");
    await page.fill("#amountInput", "3639");
    await page.selectOption("#majorSelect", "進貨成本");
    await page.selectOption("#middleSelect", "貨品");
    await open();
    assert.equal(await rows.count(), 3);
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
    await field(3, "name").fill("搭貨");
    await confirm();
    assert.equal(await dialog.isVisible(), true);
    assert.equal((await data()).inventory.length, 0);
    await field(3, "unit-cost").fill("0");
    await dialog.locator("[data-inventory-draft-add-batch]").click();
    assert.equal(await rows.count(), 9);
    assert.equal(await checked(8), false);
    await field(8, "remove").click();
    await field(0, "unit-cost").focus();
    for (const [width, height] of [[1280, 780], [800, 650], [390, 844], [320, 568]]) {
      await page.setViewportSize({width, height});
      const layout = await dialog.evaluate(el => {
        const scroller = el.querySelector(".inventory-draft-table-wrap");
        const footer = el.querySelector(".inventory-draft-footer").getBoundingClientRect();
        return { maxX: el.getBoundingClientRect().right, bottom: footer.bottom,
          extra: scroller.scrollWidth - scroller.clientWidth, listHeight: scroller.clientHeight };
      });
      if (process.env.COST_PREVIEWS) await page.screenshot({path:path.join(process.env.COST_PREVIEWS,"inventory-price-"+width+".png")});
      assert.ok(layout.maxX <= width && layout.bottom <= height && layout.extra <= 1 && layout.listHeight > 60,
        JSON.stringify({width, layout}));
    }
    await confirm();
    await dialog.waitFor({state:"hidden"});
    await page.waitForSelector("#saveButton:enabled");
    const first = await data();
    assert.deepEqual(first.ledger.map(r => r.amount), [3639]);
    assert.deepEqual(first.inventory.sort((a,b) => a.syncOrder-b.syncOrder).map(r => [r.inputUnitCost, r.taxIncluded, r.totalCost]),
      [[1000, false, 1050], [95, true, 1045], [490.24, false, 1544], [0, false, 0]]);
    assert.equal(first.inventory[2].unitCost, 1544 / 3);
    await page.setViewportSize({width:1280, height:780});
    await visit();
    await edit();
    assert.equal(await field(0, "unit-cost").inputValue(), "1000");
    assert.equal(await checked(1), true);
    assert.match(await dialog.innerText(), /與支出相符/);
    await field(0, "tax-included").check();
    accept = true;
    await confirm();
    await page.waitForSelector("#saveButton:enabled");
    assert.match(prompts.pop(), /比支出少 NT\$ 50/);
    const changed = await data();
    assert.equal(changed.inventory.length, 4);
    assert.equal(changed.inventory.find(row => row.syncOrder === 0).totalCost, 1000);
    assert.deepEqual(changed.ledger.map(r => r.amount), [3639]);

    // Pre-tax-feature records can include earlier fractional totals.
    await page.evaluate(() => {
      const lots = JSON.parse(localStorage.inventoryRecordsPreview);
      const lot = lots.find(r => r.syncOrder === 2);
      delete lot.inputUnitCost;
      delete lot.taxIncluded;
      lot.totalCost = 1594.0001;
      localStorage.inventoryRecordsPreview = JSON.stringify(lots);
    });
    await visit();
    await edit();
    assert.equal(await checked(2), true);
    await confirm();
    await page.waitForSelector("#saveButton:enabled");
    assert.equal((await data()).inventory.find(row => row.syncOrder === 2).totalCost, 1594.0001);
    assert.deepEqual(prompts, []);
    assert.deepEqual(errors, []);
    console.log("PASS: mixed taxes, rounding, amount warning and cancellation, edits, old lots, zero costs and responsive layout");
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
