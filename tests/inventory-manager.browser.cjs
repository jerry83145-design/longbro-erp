const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}), errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>route.request().url().startsWith('http://127.0.0.1:5199/')&&!(route.request().url().includes('/src/app.js')&&route.request().resourceType()==='script')?route.continue():route.abort());
  await page.goto('http://127.0.0.1:5199/');
  await page.evaluate(async()=>{
   document.body.replaceChildren();
   const model=await import('/src/inventory-product-manager.js');
   const {inventoryAtCurrentCost}=await import('/src/inventory-cost.js');
   const text=await(await fetch('/src/app.js')).text();
   const functions=['getAvailableInventoryLots','getRemainingInventoryCost','isInventoryCostMissing','buildInventoryTypeDetails','addInventoryTypeDetail'].map(name=>{
    const start=text.indexOf(`function ${name}(`);return text.slice(start,text.indexOf('\nfunction ',start+1));
   }).join('\n');
   window.records=[{id:'a',name:'Topps Hobby',type:'box',action:'in',quantity:6,totalCost:600,unitCost:100,source:'Test Source',date:'2026-12-01'},
    {id:'b',name:'Topps Hobby Box',type:'box',action:'in',quantity:2,totalCost:400,unitCost:200,source:'Test Source',date:'2026-12-02'}];
   window.overrides={};window.saveCount=0;window.failSave=false;
   const getRows=new Function('productIdentity','inventoryProductOverrides','inventoryCache','getInventoryOpening','getRecordTimeValue','inventoryAtCurrentCost',functions+'\nreturn buildInventoryTypeDetails;')(model.productIdentity,overrides,records,()=>({}),()=>0,inventoryAtCurrentCost);
   window.openManager=readOnly=>model.openInventoryProductManager({type:'box',readOnly,getRows,
    plan:(rows,operation,name,type)=>model.planProductChange(records,overrides,rows,operation,name,type),
    commit:async plan=>{if(window.failSave)throw Error('Test failure');Object.assign(overrides,plan.after);window.saveCount++;},
    history:()=>{const overlay=document.createElement('div');overlay.className='match-dialog-overlay';overlay.innerHTML='<div class="match-dialog"><h2>Original History</h2><button data-test-close>Close history</button></div>';overlay.querySelector('button').onclick=()=>overlay.remove();document.body.append(overlay);return overlay;}});
   openManager(false);
  });
  const dialog=page.locator('.inventory-product-manager');
  await dialog.locator('[data-search]').fill('no match');
  assert.equal(await dialog.locator('[data-select]').count(),0);
  await dialog.locator('[data-search]').fill('Topps');
  await dialog.locator('[data-select]').nth(0).check();
  await dialog.locator('[data-select]').nth(1).check();
  await dialog.locator('[data-name]').fill('Unified Hobby');
  await dialog.locator('[data-submit]').click();
  assert.equal(await page.evaluate(()=>saveCount),0);
  await dialog.locator('[data-back]').click();
  assert.equal(await page.evaluate(()=>saveCount),0);
  await dialog.locator('[data-submit]').click();
  await page.screenshot({path:path.join(os.tmpdir(),'inventory-manager-desktop.png')});
  await page.evaluate(()=>window.failSave=true);
  await dialog.locator('[data-confirm]').click();
  assert.ok((await dialog.locator('[data-status]').innerText()).includes('Test failure'));
  assert.equal(await dialog.locator('[data-select]:checked').count(),2);
  await page.evaluate(()=>window.failSave=false);
  await dialog.locator('[data-confirm]').click();
  assert.equal(await page.evaluate(()=>saveCount),1);
  assert.equal(await dialog.locator('[data-name]').inputValue(),'');
  await dialog.locator('[data-search]').fill('');
  assert.equal(await dialog.locator('[data-select]').count(),1);
  assert.ok((await dialog.locator('[data-summary]').innerText()).includes('1,000'));
  await dialog.locator('[data-search]').fill('');
  await dialog.locator('[data-select]').check();
  await dialog.locator('[data-operation]').selectOption('type');
  await dialog.locator('[data-target]').selectOption('sealedCase');
  await dialog.locator('[data-submit]').click();
  await dialog.locator('[data-confirm]').click();
  assert.equal(await dialog.locator('[data-select]').count(),0);
  await dialog.locator('[data-type]').selectOption('sealedCase');
  assert.equal(await dialog.locator('[data-select]').count(),1);
  await dialog.locator('[data-history]').click();
  assert.equal(await dialog.getByText('Original History').isVisible(),true);
  await dialog.locator('[data-test-close]').click();
  await page.setViewportSize({width:390,height:844});
  await dialog.locator('[data-select]').check();
  await dialog.locator('[data-target]').selectOption('box');
  await dialog.locator('[data-submit]').click();
  await page.screenshot({path:path.join(os.tmpdir(),'inventory-manager-mobile.png')});
  const searchBox=await dialog.locator('[data-search]').boundingBox();assert.ok(searchBox.width>200);
  const box=await dialog.boundingBox();assert.ok(box.width<=390&&box.height<=844&&box.x>=0&&box.y>=0);
  await page.keyboard.press('Escape');assert.equal(await dialog.isVisible(),true);
  await dialog.locator('[data-close]').first().click();
  await page.evaluate(()=>openManager(true));
  await dialog.locator('[data-type]').selectOption('sealedCase');
  assert.equal(await dialog.locator('[data-select]').isDisabled(),true);
  assert.equal(await dialog.locator('[data-submit]').isDisabled(),true);
  assert.deepEqual(errors,[]);
  console.log('Inventory manager browser checks passed: search, merge, cancel, confirmation, failed save/retry, type change, history, mobile and read-only.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
