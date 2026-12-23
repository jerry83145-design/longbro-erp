const {chromium}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const base='https://sales-test.invalid/',root=path.resolve(__dirname,'..');
async function run(){
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const errors=[];
    const page=await browser.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const url=route.request().url();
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
    await login();await state('已同步至雲端');
    const reloadEmpty=async()=>{
      await page.evaluate(()=>{
        window.mockSalesAuth(null);
        localStorage.clear();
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
    await reloadEmpty();
    assert.deepEqual(await summaries(),initial);
    await page.click('[data-posting-editor]>summary');
    await page.fill('[data-posting-codes]','123、456');
    await page.click('[data-posting-save]');
    await state('已同步至雲端');
    await reloadEmpty();
    assert.deepEqual(await summaries(),initial);
    assert.equal(await page.inputValue('[data-posting-codes]'),'123、456');
    await page.evaluate(()=>{window.rulesDenied=true;});
    await page.click('[data-cloud-now]');
    await state('未授權');
    await page.evaluate(()=>{window.rulesDenied=false;});
    await page.click('[data-cloud-now]');await state('已同步');
    await page.evaluate(()=>window.mockSalesAuth(null));
    assert.equal(await page.locator('[data-sales-records]').isVisible(),false);
    assert.equal(await page.locator('[data-sales-transfer]').isVisible(),false);
    assert.deepEqual(errors,[]);
    console.log('PASS: 52 mixed-format batches, 11 pending rows, owner sync, autosave, new-browser load, permission failure, sign-out.');
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
