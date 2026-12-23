const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>route.request().url().startsWith('http://127.0.0.1:5199/')&&!(route.request().url().includes('/src/app.js')&&route.request().resourceType()==='script')?route.continue():route.abort());
  await page.goto('http://127.0.0.1:5199/');
  await page.evaluate(async()=>{
   document.body.replaceChildren();
   const model=await import('/src/inventory-product-manager.js');
   const split=await import('/src/inventory-case-split.js');
   let available=2,boxes=0;window.saveCount=0;window.failSave=false;
   const row={name:'2026 Topps Chrome Update Baseball Hobby Full Case',type:'sealedCase',quantity:2,totalCost:240000,sources:new Set(['Mars']),references:new Set(['原始進貨']),latestDate:'2026-12-01'};
   const box={...row,name:'2026 Topps Chrome Update Baseball Hobby Box',type:'box',quantity:0,totalCost:0};
   const getRows=type=>type==='sealedCase'?(available?[{...row,quantity:available,totalCost:available*120000}]:[]):[{...box,quantity:boxes,totalCost:boxes*10000}];
   const lots=()=>[{...row,id:'source',action:'in',date:'2026-12-01',remainingQuantity:available,unitCost:120000,source:'Mars'}];
   window.openManager=readOnly=>model.openInventoryProductManager({type:'sealedCase',readOnly,getRows,
    splitPlan:(selected,options)=>split.planCaseSplit(lots(),selected,options),
    plan:()=>{throw Error('Unexpected classification');},history:()=>{},
    commit:async plan=>{if(window.failSave)throw Error('離線測試');available-=plan.cases;boxes+=plan.boxes;window.saveCount++;}});
   openManager(false);
  });
  const dialog=page.locator('.inventory-product-manager');
  const splitValues=()=>dialog.locator('footer input').evaluateAll(inputs=>inputs.map(input=>input.value));
  const draft=['2026 Topps Chrome Update Baseball Hobby Box','1','12','2026-12-23'];
  async function fillDraft() {
   await dialog.locator('[data-name]').fill(draft[0]);
   await dialog.locator('[data-cases]').fill(draft[1]);
   await dialog.locator('[data-boxes]').fill(draft[2]);
   await dialog.locator('[data-split-date]').fill(draft[3]);
  }
  await dialog.locator('[data-search]').fill('Topps');
  await dialog.locator('[data-select]').check();
  await dialog.locator('[data-operation]').selectOption('split');
  await dialog.locator('[data-submit]').click();
  assert.ok((await dialog.locator('[data-status]').innerText()).includes('品名'));
  await fillDraft();
  await dialog.locator('[data-submit]').click();
  assert.equal(await page.evaluate(()=>saveCount),0);
  assert.ok((await dialog.locator('[data-preview]').innerText()).includes('增加 12 盒'));
  await page.screenshot({path:path.join(os.tmpdir(),'inventory-case-split-desktop.png')});
  await dialog.locator('[data-back]').click();assert.equal(await page.evaluate(()=>saveCount),0);
  assert.deepEqual(await splitValues(),draft);
  await dialog.locator('[data-submit]').click();
  await page.evaluate(()=>window.failSave=true);
  await dialog.locator('[data-confirm]').click();
  assert.ok((await dialog.locator('[data-status]').innerText()).includes('離線測試'));
  assert.equal(await dialog.locator('[data-select]:checked').count(),1);
  assert.deepEqual(await splitValues(),draft);
  await page.evaluate(()=>window.failSave=false);
  await dialog.locator('[data-confirm]').click();assert.equal(await page.evaluate(()=>saveCount),1);
  assert.deepEqual(await splitValues(),['','','','']);
  assert.equal(await dialog.locator('[data-select]:checked').count(),0);
  assert.equal(await dialog.locator('[data-operation]').inputValue(),'split');
  assert.equal(await dialog.locator('[data-search]').inputValue(),'Topps');
  assert.ok((await dialog.locator('[data-summary]').innerText()).includes('目前 1 箱'));
  await dialog.locator('[data-type]').selectOption('box');
  assert.ok((await dialog.locator('[data-summary]').innerText()).includes('目前 12 盒'));
  await dialog.locator('[data-type]').selectOption('sealedCase');
  await dialog.locator('[data-select]').check();
  await page.setViewportSize({width:390,height:844});
  await fillDraft();
  await dialog.locator('[data-submit]').click();
  await page.screenshot({path:path.join(os.tmpdir(),'inventory-case-split-mobile.png')});
  const rect=await dialog.boundingBox();assert.ok(rect.width<=390&&rect.height<=844&&rect.x>=0&&rect.y>=0);
  const confirm=await dialog.locator('[data-confirm]').boundingBox();assert.ok(confirm.y>=0&&confirm.y+confirm.height<=844);
  assert.equal(await dialog.locator('[data-confirm]').isVisible(),true);
  await dialog.locator('[data-back]').click();
  await dialog.locator('[data-cases]').fill('2');
  await dialog.locator('[data-submit]').click();assert.ok((await dialog.locator('[data-status]').innerText()).includes('不足'));
  assert.equal(await dialog.locator('[data-cases]').inputValue(),'2');
  await dialog.locator('[data-cases]').fill('1');
  await dialog.locator('[data-submit]').click();
  await dialog.locator('[data-confirm]').click();
  assert.equal(await page.evaluate(()=>saveCount),2);
  assert.deepEqual(await splitValues(),['','','','']);
  assert.equal(await dialog.locator('[data-select]').count(),0);
  await dialog.locator('[data-close]').last().click();
  await page.evaluate(()=>openManager(true));
  await dialog.locator('[data-type]').selectOption('box');
  assert.ok((await dialog.locator('[data-summary]').innerText()).includes('目前 24 盒'));
  assert.equal(await dialog.locator('[data-select]').isDisabled(),true);
  assert.equal(await dialog.locator('[data-submit]').isDisabled(),true);
  assert.deepEqual(errors,[]);
  console.log('PASS: desktop/mobile, preview/back, atomic failure UI, successful split, partial case, stock limits, read-only, zero page errors.');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
