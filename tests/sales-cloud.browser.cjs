const {chromium}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const base='https://sales-test.invalid/',root=path.resolve(__dirname,'..');
const checkExcel=process.env.TEST_SALES_EXCEL==='1';
async function testIsolatedStores(page){
  const result=await page.evaluate(async()=>{
    const {openSalesStore,salesKey,trialKey}=await import('/src/sales-store.js');
    const {restoreSnapshot,salesSnapshot}=await import('/src/sales-transfer.js');
    const uid='second-manager';
    const owner=await openSalesStore('simulated-admin');
    const first=await openSalesStore(uid),stale=await openSalesStore(uid);
    try{
      const rolledBack=!JSON.parse(owner.getItem(salesKey)).find(b=>b.id==='quota').savedAt;
      const isolated=first.getItem(salesKey)==='[]';
      const bonus={dates:{},terms:{},finals:[]};
      const data={format:'parahood-sales-1',uid,bonus,sales:[{id:'test',name:'new',savedAt:'2026-12-24',savedOrders:[]}]};
      await restoreSnapshot(first,uid,data);
      let refused=false;
      try{await stale.saveBatch('test',null,()=>true);}
      catch(e){refused=e.message.includes('其他分頁');}
      const fresh=await openSalesStore(uid);
      try{
        const restored=salesSnapshot(fresh,uid);
        return {rolledBack,isolated,refused,name:restored.sales[0].name,bonus:fresh.getItem(trialKey(uid))===JSON.stringify(bonus)};
      }finally{fresh.close();}
    }finally{owner.close();first.close();stale.close();}
  });
  assert.deepEqual(result,{rolledBack:true,isolated:true,refused:true,name:'new',bonus:true});
}
async function testRecovery(page,amount){
  const download=page.waitForEvent('download');
  await page.click('[data-sales-export]');
  const buffer=await fs.readFile(await (await download).path());
  const restore=()=>page.locator('[data-sales-file]').setInputFiles({name:'sales-backup.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer});
  const notice=text=>page.waitForFunction(t=>document.querySelector('[data-sales-status]').textContent.includes(t),text);
  await page.selectOption('[data-sales-history]','demo');
  await restore();await notice('未儲存草稿');
  await page.selectOption('[data-sales-history]','quota');
  await restore();await notice('未重複匯入');
  await amount.fill('120');await amount.blur();await notice('草稿已存');
  page.once('dialog',d=>d.dismiss());
  await restore();await notice('未還原');
  assert.equal(await amount.inputValue(),'120');
  page.once('dialog',d=>d.accept());
  await restore();await notice('已還原草稿金額');
  assert.equal(await amount.inputValue(),'599');
  assert.equal(await page.locator('[data-sales-items] [data-field=override]').nth(1).inputValue(),'0');
  assert.equal(await page.locator('[data-sales-history] option[value="quota"]').count(),1);
  console.log('PASS: Excel export / repair roundtrip, saved-batch protection, no-op, cancel, zero and confirm.');
}
async function run(){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const errors=[];
    const page=await browser.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const url=route.request().url();
      if(checkExcel&&url==='https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js')return route.continue();
      if(!url.startsWith(base))return route.abort();
      const relative=new URL(url).pathname.slice(1)||'index.html';
      const file=path.resolve(root,relative);
      if(!file.startsWith(root+path.sep))return route.abort();
      if(relative==='src/app.js'){
        const app=(await fs.readFile(file,'utf8')).replace('  initializeFirebase();',
          "  firebaseApi=window.fakeCloud;auth={currentUser:null};window.mockSalesAuth=u=>{auth.currentUser=u;setSalesOwner(u);};");
        return route.fulfill({body:app,contentType:'text/javascript'});
      }
      return route.fulfill({path:file});
    });
    await page.addInitScript(()=>{
      // Only the simulated remote persists between these two page loads.
      const docs=new Map(JSON.parse(sessionStorage.getItem('remote')||'[]'));
      for(const v of docs.values())if(v.payload)v.payload.toUint8Array=()=>Uint8Array.from(v.payload.raw);
      window.fakeCloud={
        doc:(_, ...parts)=>parts.join('/'),
        Bytes:{fromUint8Array:data=>({raw:[...data],toUint8Array:()=>data})},
        serverTimestamp:()=>1,onSnapshot:()=>()=>{},
        async runTransaction(_,fn){
          const writes=new Map();
          if(window.rulesDenied)throw Object.assign(Error('denied'),{code:'permission-denied'});
          const result=await fn({
            get:async k=>({exists:()=>docs.has(k),data:()=>docs.get(k)}),
            set:(k,v)=>writes.set(k,v)
          });
          for(const [k,v] of writes)docs.set(k,v);
          sessionStorage.setItem('remote',JSON.stringify([...docs]));
          return result;
        }
      };
      // Some old records only carry orders, without a separate savedOrders copy.
      const legacy=Array.from({length:51},(_,i)=>{
        const orders=[{id:'test-'+i,original:i<9?0:1500,payment:i<9?'未付款':'已付款',
          items:Array.from({length:i<2?2:1},(_,j)=>({sku:'TEST'+i,price:1500,quantity:1,row:j+2}))}];
        return {id:'batch-'+i,name:'sample-'+i,savedAt:'2026-12-04',orders,
          ...(i%2?{savedOrders:orders}:{})};
      });
      if(!docs.size)localStorage.setItem('longbroSalesCalculation:v1',JSON.stringify([...legacy,{
        id:'demo',name:'day.xlsx',savedAt:'2026-12-06',orders:[],savedOrders:[],
        postings:[{date:'2026-12-06',codes:['123']}]
      }]));
    });
    await page.goto(base);
    assert.deepEqual(errors,[]);
    await page.evaluate(()=>document.querySelector('#salesView').style.display='block');
    assert.ok(await page.locator('[data-sales-login]').isVisible());
    assert.equal(await page.locator('[data-sales-records]').isVisible(),false);
    const login=()=>page.evaluate(()=>window.mockSalesAuth({uid:'simulated-admin'}));
    const state=text=>page.waitForFunction(t=>document.querySelector('[data-cloud-status]').textContent.includes(t),text);
    // Reproduce the legacy failure with an imported draft that fits until a
    // second copy of the 170 retained and 11 cancelled orders is appended.
    const legacyError=await page.evaluate(()=>{
      const key='longbroSalesCalculation:v1';
      const records=JSON.parse(localStorage.getItem(key));
      const orders=Array.from({length:181},(_,i)=>({
        id:'sample-order-'+i,original:i<8?0:2000,row:i+2,
        status:i<170?'已成立':'已取消',payment:i<8?'未付款':'已付款',
        items:[{row:i+2,sku:'SKU-'+i%10,name:'sample',spec:'',price:2000,quantity:1,
          override:i<8?(['599','0','4000'][i]??'2000'):''}]
      }));
      const draft={id:'quota',name:'order_with_items.xlsx',sheet:'訂單',orders};
      const earlier=structuredClone(draft);
      earlier.id='earlier';
      earlier.orders[0].items[0].override='590';
      earlier.orders.push({...structuredClone(orders[0]),id:'fresh-one',row:183,
        items:[{row:183,sku:'NEW-001',price:3500,quantity:1,override:'3500'}]});
      records.push(earlier);
      records.push(draft);
      window.originalLegacy=JSON.stringify(records);
      localStorage.setItem(key,window.originalLegacy);
      for(let n=1024*1024;n>=1024;n/=2){
        try{while(true)localStorage.setItem('pad-'+localStorage.length,'x'.repeat(n));}
        catch(e){if(e.name!=='QuotaExceededError')throw e;}
      }
      draft.savedOrders=orders;
      try{localStorage.setItem(key,JSON.stringify(records));}
      catch(e){return e.name;}
    });
    assert.equal(legacyError,'QuotaExceededError');
    await login();await state('已同步至雲端');
    const reloadEmpty=async()=>{
      await page.evaluate(async()=>{
        window.mockSalesAuth(null);
        localStorage.clear();
        // This isolated test origin stands in for a second device.
        await new Promise((resolve,reject)=>{
          const request=indexedDB.deleteDatabase('longbro-sales');
          request.onsuccess=resolve;
          request.onerror=()=>reject(request.error);
        });
      });
      await page.reload();
      await page.evaluate(()=>document.querySelector('#salesView').style.display='block');
      await login();await state('已從雲端載入');
    };
    const summaries=()=>page.locator('[data-sales-records] article > p').allTextContents();
    const initial=await summaries();
    assert.equal(initial.length,52);
    const pending=initial.map(t=>Number(t.match(/待補填 (\d+) 列/)[1]));
    assert.equal(pending.filter(n=>n>0).length,9);
    assert.equal(pending.reduce((a,b)=>a+b,0),11);
    const checkDraft=async()=>{
      const summary=await page.locator('[data-sales-summary]').innerText();
      assert.match(summary,/338,599/);
      assert.match(summary,/保留訂單 170 筆\s+已取消 11 筆\s+未付款 8 筆\s+待補填商品 0 列/);
    };
    await checkDraft();
    const amount=page.locator('[data-sales-items] [data-field=override]').first();
    if(checkExcel){
      assert.equal(await page.evaluate(()=>!!window.XLSX),true);
      await testRecovery(page,amount);
      await checkDraft();await state('已同步至雲端');
    }
    const failNextWrite=()=>page.evaluate(()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args){
        if(this.name==='catalog'){
          IDBObjectStore.prototype.put=put;
          throw new DOMException('Quota exceeded','QuotaExceededError');
        }
        return put.apply(this,args);
      };
    });
    await failNextWrite();
    await page.click('[data-sales-save]');
    await page.waitForFunction(()=>document.querySelector('[data-sales-status]').textContent.includes('空間不足'));
    assert.match(await page.locator('[data-sales-saved-at]').innerText(),/尚未儲存/);
    assert.deepEqual(await summaries(),initial);
    await checkDraft();
    await testIsolatedStores(page);
    await amount.fill('598');await amount.blur();
    await amount.fill('599');await page.click('[data-sales-save]');
    await page.waitForSelector('[data-sales-record-view="quota"]');
    await state('已同步至雲端');
    const saved=await summaries();
    assert.match(saved[0],/338,599.*貨號 10 種.*待補填 0 列/);
    assert.deepEqual(saved.slice(1),initial);
    assert.equal(await page.evaluate(()=>window.originalLegacy===localStorage.getItem('longbroSalesCalculation:v1')),true);
    await page.evaluate(()=>{window.mockSalesAuth(null);window.rulesDenied=true;});
    await login();await state('未授權');
    assert.deepEqual(await summaries(),saved);
    await checkDraft();
    await reloadEmpty();
    assert.deepEqual(await summaries(),saved);
    await page.selectOption('[data-sales-history]','quota');
    await checkDraft();
    const posting=page.locator('[data-posting-id="demo"]');
    await posting.locator('[data-posting-editor]>summary').click();
    await posting.locator('[data-posting-codes]').fill('123、456');
    await posting.locator('[data-posting-save]').click();
    await state('已同步至雲端');
    await reloadEmpty();
    assert.deepEqual(await summaries(),saved);
    assert.equal(await posting.locator('[data-posting-codes]').inputValue(),'123、456');
    const dialog=page.locator('.sales-save-review');
    const review=async()=>{
      await page.selectOption('[data-sales-history]','earlier');
      await page.click('[data-sales-save]');
      await dialog.waitFor();
    };
    await review();
    assert.deepEqual(await dialog.locator('[data-review-group] b').allTextContents(),['1','180','1']);
    assert.match(await dialog.innerText(),/手填 590[\s\S]*order_with_items.xlsx[\s\S]*手填 599/);
    const preview=async name=>{
      assert.ok(await dialog.evaluate(el=>[el,...el.querySelectorAll('header,footer,.draft-comparison')].every(r=>r.scrollWidth<=r.clientWidth+1)));
      if(process.env.SALES_PREVIEWS)await dialog.screenshot({path:path.join(process.env.SALES_PREVIEWS,name+'.png')});
    };
    await preview('save-review-desktop');
    await dialog.locator('[data-origin]').first().click();
    const match=page.locator('[data-sales-record-detail] .matched-order').first();
    await match.waitFor();
    assert.match(await match.innerText(),/sample-order-0/);
    await match.getByText('返回草稿核對').click();
    await dialog.locator('[data-edit-origin]').click();
    await page.waitForFunction(()=>document.querySelector('[data-sales-history]').value==='quota');
    assert.equal(await amount.inputValue(),'599');
    await review();
    await page.setViewportSize({width:390,height:844});
    await preview('save-review-mobile');
    await dialog.locator('[data-review-group="repeated"]').click();
    await dialog.locator('input').fill('sample-order-169');
    assert.equal(await dialog.locator('article:visible').count(),1);
    await dialog.locator('input').fill('');
    await dialog.locator('[data-review-group="fresh"]').click();
    assert.match(await dialog.innerText(),/fresh-one[\s\S]*3,500/);
    await dialog.locator('[value="cancel"]').click();
    assert.deepEqual(await summaries(),saved);
    await page.setViewportSize({width:1280,height:900});
    await review();await failNextWrite();
    await dialog.locator('[data-save-fresh]').click();
    await page.waitForFunction(()=>document.querySelector('[data-sales-status]').textContent.includes('空間不足'));
    assert.deepEqual(await summaries(),saved);
    assert.equal(await amount.inputValue(),'590');
    await review();
    await dialog.locator('[data-save-fresh]').click();
    await page.waitForFunction(()=>document.querySelector('[data-sales-status]').textContent.includes('已另存 1 筆'));
    await state('已同步至雲端');
    await reloadEmpty();
    const split=await summaries();
    assert.match(split[0],/3,500.*貨號 1 種/);
    assert.deepEqual(split.slice(1),saved);
    await review();
    assert.deepEqual(await dialog.locator('[data-review-group] b').allTextContents(),['0','181','1']);
    assert.equal(await dialog.locator('[data-save-fresh]').count(),0);
    await page.keyboard.press('Escape');
    assert.equal(await amount.inputValue(),'590');
    await amount.fill('599');await amount.blur();
    await page.click('[data-sales-save]');
    assert.deepEqual(await dialog.locator('[data-review-group] b').allTextContents(),['0','182','0']);
    assert.equal(await dialog.locator('[data-save-fresh]').count(),0);
    await dialog.locator('button[value="done"]').click();
    await page.waitForSelector('[data-sales-editor]',{state:'hidden'});
    await state('已同步至雲端');
    assert.deepEqual(await summaries(),split);
    console.log('PASS: draft review, corrected amounts, original navigation, cancellation, rollback, new-only save, cloud reload, no duplicate revenue.');
    await page.evaluate(()=>{window.rulesDenied=true;});
    await page.click('[data-cloud-now]');
    await state('未授權');
    await page.evaluate(()=>{window.rulesDenied=false;});
    await page.click('[data-cloud-now]');await state('已同步');
    await page.evaluate(()=>window.mockSalesAuth(null));
    assert.equal(await page.locator('[data-sales-records]').isVisible(),false);
    assert.equal(await page.locator('[data-sales-transfer]').isVisible(),false);
    assert.deepEqual(errors,[]);
    console.log('PASS: quota, rollback, retry, 52 prior batches + 170 kept / 11 cancelled / 338599, offline sign-in, cloud round trip, postings, sign-out.');
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
