const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const origin='https://sku-test.invalid/',root=path.resolve(__dirname,'..');
const heads=['訂單編號','訂單狀態','付款狀態','商品貨號','訂單總金額','商品價格','購買數量','商品名稱','商品規格','顧客姓名','團拆暱稱(會顯示在直播表單上)'];
const row=(id,sku,price,name,status='已成立',payment='已付款')=>[id,status,payment,sku,price,price,1,name,'隊名','test','test'];
const sample=[
  ['10001','已成立','已付款','AA100',90,60,1,'2026 Topps Chrome Update Hobby Box #1'],
  row('','BB200',40,'2026 Topps Chrome Update Jumbo'),
  row('10002','BB200',100,'2026 Topps Chrome Update Jumbo'),
  row('10003','CC300',200,'2026-27 Basketball Hobby Box #3','已成立','未付款'),
  row('10004','CC300',50,'2026-27 Basketball Hobby Box #3','已取消'),
  row('10005','AA100',1000,'2026 Topps Chrome Update Hobby Box #1')
];

(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:840}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const section=(await fs.readFile(path.join(root,'index.html'),'utf8')).match(/<section id="salesView"[\s\S]*?(?=<section id="ledgerView")/)[0];
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),file=url.pathname.slice(1);
      if(url.origin+'/'!==origin)return route.abort();
      if(!file)return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/sales-bonus.css"><style>#salesView{display:block}</style>'+section});
      if(!['styles.css','sales-bonus.css','src/sales-calculation.js','src/sales-store.js'].includes(file))return route.abort();
      return route.fulfill({path:path.join(root,file),contentType:file.endsWith('.js')?'text/javascript':'text/css'});
    });
    async function load(){
      await page.goto(origin);
      await page.evaluate(async()=>{
        const {initSalesCalculation}=await import('/src/sales-calculation.js');
        window.sales=initSalesCalculation();
        window.XLSX={
          read(buf){
            const data=JSON.parse(new TextDecoder().decode(buf));
            data['!merges']=[{s:{r:1,c:0},e:{r:2,c:0}}];
            return {SheetNames:['訂單'],Sheets:{'訂單':data}};
          },
          utils:{sheet_to_json:s=>s,book_new:()=>({}),aoa_to_sheet:rows=>({rows}),book_append_sheet:(wb,s,n)=>{wb[n]=s.rows;}},
          writeFile:wb=>{window.exported=wb;}
        };
      });
    }
    const upload=async(name,rows=sample)=>{
      await page.locator('[data-sales-file]').setInputFiles({name,mimeType:'application/octet-stream',buffer:Buffer.from(JSON.stringify([heads,...rows]))});
      await page.waitForSelector('.sales-sku-picker');
    };
    const picker=page.locator('.sales-sku-picker');
    const check=code=>picker.getByRole('checkbox',{name:code,exact:true});
    const apply=async()=>{
      await page.click('[data-sales-sku-apply]');
      await picker.waitFor({state:'detached'});
    };
    const records=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('longbroSalesCalculation:v1')||'[]'));
    const preview=async name=>{
      assert.ok(await picker.evaluate(d=>[d,d.querySelector('form'),d.querySelector('.sku-pick-list')].every(el=>el.scrollWidth<=el.clientWidth+1)));
      assert.ok(await picker.evaluate(d=>d.querySelector('footer').getBoundingClientRect().bottom<=innerHeight));
      if(process.env.COST_PREVIEWS)await page.screenshot({path:path.join(process.env.COST_PREVIEWS,name+'.png')});
    };
    await load();
    await upload('20261223.xlsx');
    assert.equal(await picker.locator('input:checked').count(),3);
    await picker.locator('summary').first().click();
    assert.match(await picker.innerText(),/10001.*\n/);
    await page.click('[data-sku-none]');
    assert.equal(await page.isDisabled('[data-sales-sku-apply]'),true);
    await page.click('[data-sku-all]');
    await check('BB200').uncheck();
    assert.match(await picker.innerText(),/1,054 元/);
    await preview('sales-sku-desktop');
    await page.setViewportSize({width:375,height:720});
    await preview('sales-sku-mobile');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sales-sku-picker',{state:'detached'});
    assert.deepEqual(await records(),[]);
    await upload('20261223.xlsx');
    await check('BB200').uncheck();
    await apply();
    const input=page.locator('[data-sales-items] [data-field=override]');
    await input.fill('125');
    await input.blur();
    await page.click('[data-sales-save]');
    const first=(await records())[0];
    assert.equal(first.savedOrders.flatMap(o=>o.items).some(i=>i.sku==='BB200'),false);
    assert.equal(first.savedOrders.some(o=>o.id==='10002'),false);
    const adjust=()=>page.click('[data-sales-record-skus="'+first.id+'"]');
    await adjust();
    await check('CC300').uncheck();
    page.once('dialog',d=>d.dismiss());
    await apply();
    assert.deepEqual((await records())[0],first);
    await adjust();
    await check('CC300').uncheck();
    const notice=page.waitForEvent('dialog').then(async d=>{await d.accept();return d.message();});
    await apply();
    assert.match(await notice,/1,179 → 1,054.*\n1 列手填金額/);
    await page.getByText('已排除：CC300',{exact:true}).waitFor();
    await load();
    const adjusted=(await records())[0];
    assert.deepEqual(adjusted.savedOrders,first.savedOrders);
    assert.deepEqual(adjusted.excludedSkus,['CC300']);
    await page.click('[data-sales-record-view]');
    const detail=await page.locator('[data-sales-record-detail]').innerText();
    assert.match(detail,/1,054/);
    assert.doesNotMatch(detail,/CC300|10003/);
    await page.click('[data-sales-export]');
    const book=await page.evaluate(()=>window.exported);
    assert.equal(book['商品明細'].length,3);
    assert.equal(book['訂單明細'][1][5],10);
    assert.equal(book['統計摘要'].find(row=>row[0]==='剔除已取消')[1],0);
    await adjust();
    await check('CC300').check();
    assert.match(await picker.innerText(),/1,179 元/);
    await page.click('.sales-sku-picker [value=cancel]');
    await upload('20261224.xlsx');
    assert.match(await picker.locator('[data-sku-summary]').innerText(),/合計 136 元/);
    assert.match(await picker.locator('summary').first().innerText(),/本次新增 0 元/);
    await apply();
    await page.click('[data-confirm-fresh]');
    await input.fill('115');
    await input.blur();
    await page.click('[data-sales-save]');
    const both=await records();
    assert.equal(both.length,2);
    assert.deepEqual(both[1].orders[0].items.map(i=>i.sku),['BB200']);
    assert.match(await page.locator('[data-sales-records]').innerText(),/已儲存合計：251/);
    await adjust();
    await check('CC300').check();
    assert.ok(await page.isDisabled('[data-sales-sku-apply]'));
    assert.match(await picker.innerText(),/無法恢復/);
    await page.keyboard.press('Escape');
    await upload('again.xlsx');
    await apply();
    await page.click('.sales-import-review [value=cancel]');
    assert.deepEqual(await records(),both);
    const more=Array.from({length:25},(_,i)=>row('900'+i,'SKU'+i,20,'A'.repeat(90)));
    await upload('many.xlsx',more);
    await picker.locator('.sku-pick-list').evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await preview('sales-sku-many');
    await page.evaluate(()=>window.sales.reloadSaved());
    await page.waitForSelector('.sales-sku-picker',{state:'detached'});
    assert.deepEqual(await records(),both);
    assert.deepEqual(errors,[]);
    console.log('Passed: desktop/mobile SKU selection, cancel and confirm, mixed order export, released ID, reload, reimport and restore protection.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
