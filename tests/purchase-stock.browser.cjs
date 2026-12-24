const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");

const base = "https://purchase-test.invalid/";
const root = path.resolve(__dirname, "..");
const date = "2026-04-12", month = "202604";
const purchase = {
  id: "p", date, month, type: "expense", major: "進貨成本", middle: "貨品", minor: "卡盒",
  item: "Basketball Hobby Full Case*1、Baseball Hobby Box*6", counterparty: "Test Vendor", amount: 2730,
};
const boxes = {
  id: "a", date, month, type: "box", action: "in", source: "支出同步入庫", name: "Baseball Hobby Box",
  linkedLedgerId: "p", quantity: 6, unitCost: 105, totalCost: 630, inputUnitCost: 100, taxIncluded: false,
};
const full = { ...boxes, id: "b", name: "Basketball Hobby Full Case", type: "sealedCase",
  quantity: 1, totalCost: 2100, unitCost: 2100, inputUnitCost: 2100, taxIncluded: true };
const other = { ...boxes, id: "other", linkedLedgerId: "other-purchase" };
const sale = { id: "s", date, month, type: "income", major: "銷貨收入", amount: 700, item: "Sale",
  inventoryLinks: [{ inventoryRecordId: "out", sourceInventoryId: "a", quantity: 2, totalCost: 210 }] };
const out = { ...boxes, id: "out", action: "out", sourceInventoryId: "a", linkedLedgerId: "s",
  quantity: 2, sourceQuantityUsed: 2, totalCost: 210 };

async function main() {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [], prompts = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
    page.on("dialog", async d => {
      prompts.push(d.message());
      if (d.message().includes("偵測到可能重複入帳")) await d.accept();
      else await d.dismiss();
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
    await page.goto(base);
    const seed = async (inventory, ledger = [purchase]) => {
      await page.evaluate(([stock, entries]) => {
        localStorage.inventoryRecordsPreview = JSON.stringify(stock);
        localStorage.ledgerRecordsPreview = JSON.stringify(entries);
        localStorage.deletedRecordsPreview = localStorage.auditLogsPreview = "[]";
      }, [inventory, ledger]);
      await page.reload();
      await page.click(".nav-item[data-type=expense]");
    };
    const state = () => page.evaluate(() => ({
      ledger: JSON.parse(localStorage.ledgerRecordsPreview), inventory: JSON.parse(localStorage.inventoryRecordsPreview),
      deleted: JSON.parse(localStorage.deletedRecordsPreview), logs: JSON.parse(localStorage.auditLogsPreview),
    }));
    const action = name => page.click('[data-record-id="p"][data-record-action="' + name + '"]');
    const choice = page.locator("dialog.purchase-action-dialog");
    const choose = async value => {
      await choice.locator('button[value="' + value + '"]').click();
      await choice.waitFor({ state: "detached" });
    };
    const edit = async (amount, sync = "no") => {
      await action("edit");
      await page.fill("#amountInput", String(amount));
      await page.selectOption("#inventorySyncSelect", sync);
      await page.click("#saveButton");
      await choice.waitFor();
    };
    const capture = async (target, name) => {
      assert.ok(await target.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
        el.getBoundingClientRect().bottom <= window.innerHeight));
      if (process.env.COST_PREVIEWS) await page.screenshot({path:path.join(process.env.COST_PREVIEWS, "purchase-" + name + ".png")});
    };
    const saved = () => page.waitForSelector("#saveButton:enabled");
    const editor = page.getByRole("dialog", { name: "修改庫存成本" });
    const price = editor.locator("[data-inventory-draft-unit-cost]").first();
    const submit = () => editor.getByRole("button", { name: "確認更新" }).click();

    await seed([boxes, full, other]);
    const before = await state();
    await action("delete");
    assert.equal(await choice.locator("li").count(), 2);
    await capture(choice, "delete");
    await page.keyboard.press("Escape");
    await choice.waitFor({state:"detached"});
    assert.deepEqual(await state(), before);
    await action("delete");
    await choose("both");
    await page.waitForSelector('[data-record-id="p"]', {state:"detached"});
    const deleted = await state();
    assert.deepEqual(deleted.inventory, [other]);
    assert.equal(deleted.ledger.length, 0);
    assert.deepEqual(deleted.deleted.map(row => row.id).sort(), ["a", "b", "p"]);
    assert.equal(deleted.logs.length, 3);
    await page.click('[data-view="settings"]');
    assert.equal(await page.locator("#recycleBinList [data-recycle-restore]").count(), 3);
    await page.click('#recycleBinList [data-record-id="a"]');
    assert.equal((await state()).inventory.find(row => row.id === "a").quantity, 6);

    await seed([boxes, full, out], [purchase, sale]);
    await action("delete");
    assert.ok(await choice.locator('[value="both"]').isDisabled());
    assert.match(await choice.innerText(), /已配對收入/);
    await page.setViewportSize({ width: 390, height: 740 });
    await capture(choice, "blocked");
    await choose("ledger");
    assert.deepEqual((await state()).inventory, [boxes, full, out]);
    assert.deepEqual((await state()).ledger, [sale]);

    await seed([boxes, full, out], [purchase, sale]);
    await edit(2863);
    await capture(choice, "price");
    await choose("both");
    assert.equal(await price.inputValue(), "100");
    assert.equal(await editor.locator("[data-inventory-draft-remove], [data-inventory-draft-add]").count(), 0);
    assert.ok(!await editor.locator("[data-inventory-draft-qty]").first().isEditable());
    await price.fill("121");
    await capture(editor, "editor");
    await submit();
    assert.match(prompts.pop(), /仍要依上述金額更新/);
    await editor.getByRole("button", { name:"取消", exact:true }).click();
    await saved();
    assert.deepEqual((await state()).ledger, [purchase, sale]);
    assert.deepEqual((await state()).inventory, [boxes, full, out]);
    assert.equal((await state()).logs.length, 0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.fill("#amountInput", "2856");
    await page.click("#saveButton");
    await choose("both");
    await price.fill("120");
    await capture(editor, "editor-wide");
    await submit();
    await saved();
    const changed = await state();
    assert.equal(changed.ledger[0].amount, 2856);
    assert.equal(changed.inventory[0].totalCost, 756);
    assert.equal(changed.inventory[0].unitCost, 126);
    assert.deepEqual(changed.inventory.slice(1), [full, out]);
    assert.equal(changed.logs.length, 2);
    await page.click('[data-view="reports"]');
    await page.fill("#reportStartInput", "2026-04-01");
    await page.fill("#reportEndInput", "2026-04-30");
    await page.click("#generateReportButton");
    const cards = page.locator("#customReportResult .report-summary-card strong");
    await cards.first().waitFor();
    assert.equal(await cards.nth(1).innerText(), "NT$ 252");

    await seed([boxes], [{ ...purchase, amount:630 }]);
    await edit(900, "yes");
    await choose("cancel");
    await saved();
    assert.equal((await state()).ledger[0].amount, 630);
    await page.click("#saveButton");
    await choose("ledger");
    await saved();
    assert.equal((await state()).ledger[0].amount, 900);
    assert.deepEqual((await state()).inventory, [boxes]);
    assert.equal(await page.locator(".inventory-draft-dialog").count(), 0);
    await edit(1200);
    await choose("both");
    assert.equal(await price.inputValue(), "100");
    await price.fill("200");
    await editor.locator("[data-inventory-draft-tax-included]").check();
    await submit();
    await saved();
    assert.equal((await state()).inventory[0].totalCost, 1200);
    assert.equal((await state()).inventory.length, 1);

    await seed([boxes, full]);
    await action("delete");
    await page.evaluate(row => {
      localStorage.inventoryRecordsPreview = JSON.stringify([...JSON.parse(localStorage.inventoryRecordsPreview), row]);
    }, out);
    await choose("both");
    await page.locator("#toast").filter({hasText:"已變動"}).waitFor();
    assert.deepEqual((await state()).ledger, [purchase]);
    assert.equal((await state()).logs.length, 0);
    await seed([boxes, full]);
    await page.fill("#dateInput", date);
    await page.fill("#counterpartySelect", purchase.counterparty);
    await page.fill("#itemInput", purchase.item);
    await page.fill("#amountInput", String(purchase.amount));
    await page.setInputFiles("#voucherInput", { name: "test-receipt.pdf", mimeType: "application/pdf", buffer: Buffer.from("fixture") });
    await page.click("#saveButton");
    await choose("cancel");
    await saved();
    assert.match(prompts.pop(), /偵測到可能重複入帳/);
    assert.deepEqual(await state(), { ledger:[purchase], inventory:[boxes,full], logs:[], deleted:[] });
    await seed([other]);
    await action("delete");
    assert.match(prompts.pop(), /確定要刪除這筆紀錄/);
    assert.deepEqual(await state(), { ledger:[purchase], inventory:[other], logs:[], deleted:[] });
    assert.deepEqual(prompts, []);
    assert.deepEqual(errors, []);
    console.log("PASS: stock and ledger decisions, guarded deletion, stale stock, bin, cancellation, manual pricing and sold COGS");
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
