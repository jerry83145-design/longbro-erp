const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');
const base = process.env.TEST_URL || 'http://127.0.0.1:5197';
(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:1000}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = route.request().url();
      return url.startsWith(base+'/') && !url.includes('/src/app.js') ? route.continue() : route.abort();
    });
    await page.goto(base+'/');
    await page.evaluate(async () => {
      const root = document.querySelector('#salesView');
      document.body.replaceChildren(root);
      root.style.display='block';
      const orders = [{id:'TESTORDER',status:'已成立',payment:'未付款',original:0,override:'',
        items:[{sku:'TESTSKU',name:'Test Product',spec:'Test',price:100,quantity:1,row:2,override:'100'}]}];
      localStorage.setItem('longbroSalesCalculation:v1',JSON.stringify(['a','b'].map(id=>({id,name:'Test '+id,
        created:'2026-12-10',savedAt:'2026-12-10T00:00:00Z',orders:structuredClone(orders),savedOrders:structuredClone(orders)}))));
      (await import('/src/sales-calculation.js')).initSalesCalculation();
    });
    const view = id => page.locator(`[data-sales-record-view="${id}"]`);
    const detail = page.locator('[data-sales-record-detail]');
    await view('a').click();
    assert.equal(await detail.isVisible(),true);
    assert.equal(await view('a').innerText(),'收起明細');
    assert.equal(await view('a').getAttribute('aria-expanded'),'true');
    await view('a').click();
    assert.equal(await detail.isVisible(),false);
    assert.equal(await view('a').innerText(),'查看明細');
    await view('a').click();
    await view('b').click();
    assert.equal(await view('a').getAttribute('aria-expanded'),'false');
    assert.ok((await detail.innerText()).includes('Test b'));
    await detail.locator('[data-sales-detail-close]').click();
    assert.equal(await view('b').innerText(),'查看明細');
    await page.click('[data-sales-record-edit="a"]');
    const amount = page.locator('[data-sales-items] [data-field=override]');
    await amount.fill('125.5');
    await amount.blur();
    await page.click('[data-sales-save]');
    assert.equal(await page.locator('[data-sales-editor]').isVisible(),false);
    assert.equal(await detail.isVisible(),false);
    assert.equal(await page.locator('[data-sales-save]').isDisabled(),true);
    await view('a').click();
    assert.ok((await detail.innerText()).includes('125.5'));
    await page.screenshot({path:path.join(os.tmpdir(),'sales-collapse-desktop.png')});
    await page.setViewportSize({width:390,height:844});
    await view('a').scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(os.tmpdir(),'sales-collapse-mobile.png')});
    await page.click('[data-sales-record-edit="a"]');
    assert.equal(await amount.inputValue(),'125.5');
    await amount.fill('150');
    await amount.blur();
    await page.evaluate(() => {
      window.originalSetItem=Storage.prototype.setItem;
      Storage.prototype.setItem=function(){throw new DOMException('Quota exceeded','QuotaExceededError');};
    });
    await page.click('[data-sales-save]');
    assert.equal(await page.locator('[data-sales-editor]').isVisible(),true);
    assert.equal(await amount.inputValue(),'150');
    assert.ok((await page.locator('[data-sales-status]').innerText()).includes('保存失敗'));
    const stored = await page.evaluate(()=>JSON.parse(localStorage.getItem('longbroSalesCalculation:v1')));
    assert.equal(stored.find(b=>b.id==='a').savedOrders[0].items[0].override,'125.5');
    await page.evaluate(()=>Storage.prototype.setItem=window.originalSetItem);
    await page.click('[data-sales-save]');
    assert.equal(await page.locator('[data-sales-editor]').isVisible(),false);
    await page.locator('[data-sales-history]').selectOption('a');
    assert.equal(await page.locator('[data-sales-editor]').isVisible(),true);
    assert.equal(await amount.inputValue(),'150');
    await amount.fill('175');
    await page.click('[data-sales-save]');
    assert.equal(await page.locator('[data-sales-editor]').isVisible(),false);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('longbroSalesCalculation:v1')).find(b=>b.id==='a').savedOrders[0].items[0].override),'175');
    assert.deepEqual(errors,[]);
    console.log('Sales collapse tests passed: repeated toggle, record switching, close, save/reopen, failed save preservation and retry.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
