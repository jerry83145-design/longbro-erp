// Uses only the local Firestore emulator, seeded with fictitious statements.
// HOST_TEST_SDK points to local firebase-app.js & firebase-firestore.js (10.12.5).
// java -jar firestore.jar --host 127.0.0.1 --port 8793 --project_id demo-host-bonus --rules firestore.rules
const {chromium}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'), sdk=process.env.HOST_TEST_SDK;
const emu='http://127.0.0.1:8793/', base=emu+'test-app/';
const remote='https://www.gstatic.com/firebasejs/10.12.5/';
const fakeAuth=`
export const inMemoryPersistence={}, browserPopupRedirectResolver={};
export class GoogleAuthProvider {setCustomParameters(opts){if(opts.prompt!=='select_account')throw Error();}}
export function initializeAuth(_,options){
  if(options.persistence!==inMemoryPersistence)throw Error('Unexpected persistence');
  return {currentUser:null};
}
export function onAuthStateChanged(auth,fn){auth.notify=fn;fn(null);}
export async function signInWithPopup(auth){
  auth.currentUser={email:window.mock.email,uid:window.mock.sub,emailVerified:true};
  auth.notify(auth.currentUser);
}
export async function signOut(auth){auth.currentUser=null;auth.notify(null);}
`;
async function run(){
  assert.ok(sdk,'Set HOST_TEST_SDK for this emulator test.');
  const rules=await fs.readFile(path.join(root,'firestore.rules'),'utf8');
  const owner=rules.match(/function ownerUser\(\)[^}]+email == "([^"]+)"/)[1];
  const readonly=rules.match(/function readonlyUser\(\)[^}]+email == "([^"]+)"/)[1];
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const runId=Date.now().toString(),a='a'+runId+'@example.org',b='b'+runId+'@example.org';
  const errors=[];
  try{
    async function start(email,verified=true,provider='google.com',manager=false,anonymous=false){
      const page=await browser.newPage({viewport:{width:375,height:812}});
      page.setDefaultTimeout(11000);
      page.on('pageerror',e=>{errors.push(e.message);console.error(e.message.slice(0,120));});
      if(process.env.HOST_TEST_DEBUG){
        page.on('requestfailed',r=>console.error(r.url().split('?')[0],r.failure()?.errorText));
        page.on('console',m=>console.error(m.text().replace(/\?\S+/g,'').slice(0,245)));
      }
      await page.addInitScript(opts=>{window.mock=opts;},anonymous?null:{
        sub:manager?'demo-owner':'test-'+email,email,email_verified:verified,firebase:{sign_in_provider:provider}
      });
      await page.route('**/*',async route=>{
        const url=route.request().url();
        if(url.startsWith(emu)&&!url.startsWith(base))return route.continue();
        const js=body=>route.fulfill({body,contentType:'application/javascript',headers:{'Access-Control-Allow-Origin':'*'}});
        if(url===remote+'firebase-auth.js')return js(fakeAuth);
        if(url===remote+'firebase-firestore.js')return js(`
          export * from "${base}local-sdk.js";
          import * as real from "${base}local-sdk.js";
          export function getFirestore(app){
            const db=real.getFirestore(app);
            real.connectFirestoreEmulator(db,"127.0.0.1",8793,window.mock?{mockUserToken:window.mock}:{});
            window.database=db;window.api=real;return db;
          }`);
        if(url===remote+'firebase-app.js')return js(await fs.readFile(path.join(sdk,'firebase-app.js'),'utf8'));
        if(!url.startsWith(base))return route.abort();
        const file=url.slice(base.length).split('?')[0];
        if(file==='local-sdk.js')return js(await fs.readFile(path.join(sdk,'firebase-firestore.js'),'utf8'));
        if(file==='src/firebase-web.js')return js("export const firebaseConfig={projectId:'demo-host-bonus',apiKey:'demo',appId:'demo'};");
        if(file==='src/app.js' && manager==='erp'){
          const app=(await fs.readFile(path.join(root,file),'utf8')).replace('  initializeFirebase();',
            '  window.useTestOwner=(api,dbTest,user)=>{firebaseApi=api;db=dbTest;auth={currentUser:user};return setSalesOwner(user);};');
          return js(app);
        }
        if(!manager&&!['bonus.html','bonus-view.css','src/bonus-view.js','src/host-statement.js','src/host-calendar.js'].includes(file))throw Error('Unexpected staff resource: '+file);
        return route.fulfill({path:path.join(root,file)});
      });
      if(manager==='erp'){await page.goto(base+'index.html');return page;}
      await page.goto(base+'bonus.html');
      await page.waitForFunction(()=>window.database&&document.querySelector('#login').disabled===false);
      return page;
    }
    const admin=await start(owner,true,'google.com',true);
    if(process.env.HOST_TEST_DEBUG)console.log('Admin startup complete');
    await admin.evaluate(async({a,b,runId})=>{
      const api=window.api,db=window.database;
      const {publicationStore,openPublisher}=await import('./src/host-publishing.js');
      const {syncedSalesVersion}=await import('./src/sales-cloud.js');
      const {salesKey,trackingKey}=await import('./src/sales-store.js');
      const uid='demo-owner';
      const sales=api.doc(db,'salesSync',uid);
      const ver=crypto.randomUUID();
      await api.setDoc(sales,{version:ver,encoding:'json',count:1,updatedAt:api.serverTimestamp()});
      const ctx={uid,api,db,active:()=>true,reserved:[],versionForPublish:()=>Promise.resolve(ver)};
      const st=publicationStore(ctx,'2026-12');
      window.st=st;
      const host=(name,bonus,sku)=>({role:'主播',name,month:'2026-12',bonus,gross:1e6,
        items:[{date:'2026-12-04',sku,bonus,cost:100,customer:'private'}]});
      const first=host('測試甲',38000,'AA-01'),second=host('測試乙'+runId,9500,'BB-02');
      const prior=await st.read();
      const updated=await st.publish(prior,b,second);
      const mustFail=async fn=>{try{await fn();}catch{return;}throw Error('Expected rejection');};
      await mustFail(()=>st.publish(prior,a,first));
      await mustFail(()=>st.publish(updated,b,first));
      await mustFail(()=>st.publish(updated,a,{...first,role:'小幫手'}));
      await mustFail(()=>st.publish(updated,a,{...first,bonus:null}));
      await mustFail(()=>publicationStore({...ctx,versionForPublish:async()=>'old'},'2026-12').publish(updated,a,first));
      await mustFail(()=>syncedSalesVersion({getItem:k=>k===salesKey?'[]':k===trackingKey(uid)?JSON.stringify({version:ver,hash:'old'}):null},uid));
      openPublisher(ctx,'2026-12',[first,second]);
    },{a,b,runId});
    admin.on('dialog',d=>d.accept());
    await admin.selectOption('[data-host]','0');
    await admin.fill('[data-address]',a);
    await admin.click('[data-share]');
    await admin.getByText(/已發布給 測試甲/).waitFor();
    const alpha=await start(a.toUpperCase()), beta=await start(b);
    const photo=async (page,file)=>{
      if(process.env.HOST_PREVIEWS) await page.screenshot({path:path.join(process.env.HOST_PREVIEWS,file+'.png'),fullPage:true});
    };
    await photo(alpha,'signin');
    await beta.setViewportSize({width:1280,height:840});
    await photo(beta,'signin-desktop');
    for(const [page,amount,other] of [[alpha,'38,000','BB-02'],[beta,'9,500','AA-01']]){
      await page.click('#login');
      await page.selectOption('#month','2026-12');
      await page.locator('#published').waitFor({state:'visible'});
      assert.equal(await page.textContent('#amount'),amount);
      assert.ok(!(await page.innerText('body')).includes(other));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.equal(await page.locator('nav').count(),0);
    }
    await photo(alpha,'host');
    await photo(beta,'host-desktop');
    const getAccess=async (page,address)=>page.evaluate(async address=>{
      const api=window.api,db=window.database;
      const root=api.doc(db,'hostBonus','2026-12'),ref=api.doc(root,'views',address);
      async function allowed(fn){try{await fn();return true;}catch(e){if(e.code!=='permission-denied')throw e;return false;}}
      const get=ref=>allowed(()=>api.getDocFromServer(ref));
      return Promise.all([get(ref),get(root),get(api.doc(db,'salesSync','demo-owner')),
        get(api.doc(db,'ledgerRecords','fake')),allowed(()=>api.getDocsFromServer(api.collection(root,'views'))),
        allowed(()=>api.updateDoc(ref,{bonus:1})),allowed(()=>api.deleteDoc(ref))]);
    },address);
    const denied=Array(7).fill(false);
    assert.deepEqual(await getAccess(alpha,a),[true,...denied.slice(1)]);
    assert.deepEqual(await getAccess(alpha,b),denied);
    assert.deepEqual(await getAccess(beta,a),denied);
    for (const options of [[a,false],[a,true,'password'],[a,true,'google.com',false,true]]){
      const t=await start(...options);assert.deepEqual(await getAccess(t,a),denied);await t.close();
    }
    const audit=await start(readonly);
    assert.deepEqual(await getAccess(audit,a),[false,false,false,true,false,false,false]);
    const data=await alpha.evaluate(async email=>(await api.getDocFromServer(api.doc(database,'hostBonus','2026-12','views',email))).data(),a);
    assert.deepEqual(Object.keys(data).sort(),['bonus','items','month','name','role','updatedAt']);
    assert.deepEqual(Object.keys(data.items[0]).sort(),['bonus','date','sku']);
    await alpha.selectOption('#month','2027-01');
    await alpha.getByText(/這個月份還沒有/).waitFor();
    assert.equal(await alpha.textContent('#amount'),'');
    await alpha.selectOption('#month','2026-12');
    await alpha.locator('#published').waitFor({state:'visible'});
    await admin.locator('[data-recipients] > div').filter({hasText:a}).getByRole('button').click();
    await alpha.getByText(/這個月份還沒有/).waitFor();
    assert.equal(await alpha.textContent('#rows'),'');
    assert.equal(await beta.textContent('#amount'),'9,500');
    await beta.click('#exit');
    assert.equal(await beta.textContent('#rows'),'');
    assert.ok(!(await beta.innerText('body')).includes(b));
    const erp=await start(owner,true,'google.com','erp');
    await erp.evaluate(async({owner,runId,remote})=>{
      const api=await import(remote+'firebase-firestore.js');
      const {initializeApp}=await import(remote+'firebase-app.js');
      const uid='manager-'+runId;
      window.mock.sub=uid;
      const db=api.getFirestore(initializeApp({projectId:'demo-host-bonus',apiKey:'demo',appId:'demo'}));
      const {trialBySku}=await import('./src/sales-bonus.js?v=20261226-performance');
      const item={row:2,price:900000,sku:'TEST-1',quantity:1,override:'',name:'商品',spec:''};
      const date='2026-12-21',key=JSON.stringify([date,item.sku]);
      const config={dates:{[JSON.stringify([item.sku])]:date},terms:{[key]:{host:'範例主播',helper:'幫手甲',cost:'100000'}},
        finals:[{name:'sample.xlsx',sheet:'orders',skus:[item.sku],orders:[
          {id:'order',row:2,original:900000,status:'已成立',payment:'已付款',items:[item]}]}]};
      config.terms[key].confirmed=trialBySku([],config,'2026-12').rows[0].signature;
      localStorage.setItem('longbro:bonusTrial:v1:'+uid, JSON.stringify(config));
      localStorage.setItem('longbroSalesCalculation:v1',JSON.stringify([150,90].map((n,i)=>{
        const orders=[{id:'daily-'+i,row:2,original:n,payment:'已付款',status:'已成立',items:[{...item,sku:'0002',price:n}]}];
        orders.push({id:'shared-'+i,row:3,original:n,payment:'已付款',status:'已成立',items:[{...item,sku:'D-'+i,price:n}]});
        if(!i)orders.push(config.finals[0].orders[0]);
        const postings=[{date,codes:i?['D-1']:['D-0','TEST-1','0002']}];
        if(i)postings.push({date:'2026-12-22',codes:['0002']});
        return {id:'saved-'+i,name:'receipt-'+i,sheet:'Orders',orders,postings,savedOrders:orders,savedAt:'2026-12-0'+(i+1)};
      })));
      await window.useTestOwner(api,db,{uid,email:owner,emailVerified:true});
    },{owner,runId,remote});
    await erp.click('[data-view="sales"]');
    await erp.waitForFunction(()=>document.querySelector('[data-cloud-status]').textContent.includes('已同步'));
    await erp.click('[data-sales-bonus] > summary');
    await erp.click('[data-host-admin]');
    await erp.selectOption('[data-host]',{label:'範例主播'});
    assert.match(await erp.textContent('[data-summary]'),/28,500/);
    assert.doesNotMatch(await erp.textContent('[data-host]'),/幫手甲/);
    const recipient='test-'+runId+'@example.org';
    await erp.fill('[data-address]',recipient);
    erp.on('dialog',d=>d.accept());
    await erp.click('[data-share]');
    await erp.getByText('已發布給 範例主播。',{exact:false}).waitFor();
    assert.ok(await erp.locator('.host-publisher').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await erp.locator('[data-recipients] > div').filter({hasText:recipient}).getByRole('button').click();
    await erp.getByText('已撤回。',{exact:true}).waitFor();
    await erp.click('[data-close]');
    const performer=await start(recipient);
    await performer.click('#login');
    await performer.selectOption('#month','2026-12');
    await performer.locator('#day-note').getByText(/開通月曆/).waitFor();
    assert.equal(await performer.locator('#codes').isVisible(),false);
    await erp.click('[data-host-calendar]');
    const review=erp.locator('.calendar-review');
    await review.locator('[data-register]').waitFor();
    await review.locator('[name=person]').fill('範例主播');
    await review.locator('[name=email]').fill(recipient);
    await review.getByText('開通月曆',{exact:true}).click();
    await review.locator('[data-status]').getByText(/已開通月曆/).waitFor();
    await performer.locator('#codes').waitFor();
    assert.equal(await performer.locator('#cal-grid button').count(),31);
    await performer.click('[data-date="2026-12-21"]');
    await performer.fill('#codes','TEST-1、TEST-1');
    const helper=(page,value,index=0)=>page.locator('#helpers input').nth(index).fill(value);
    await helper(performer,'幫手甲');
    await performer.click('#save-day');
    await performer.locator('#day-items').getByText('待核對').waitFor();
    await performer.waitForFunction(()=>document.querySelector('#codes').value==='TEST-1');
    await performer.click('[data-date="2026-12-22"]');
    await performer.fill('#codes','TEST-1');
    await helper(performer,'幫手甲');
    await performer.click('#save-day');
    await performer.locator('#day-items').getByText('待核對').waitFor();
    await erp.waitForFunction(()=>document.querySelector('[data-performance-content]').textContent.includes('重複登記'));
    assert.doesNotMatch(await performer.innerText('body'),/重複登記|日期衝突/);
    await performer.fill('#codes','');
    performer.once('dialog',d=>d.accept());
    await performer.click('#save-day');
    await performer.locator('#day-items').getByText('待核對').waitFor({state:'detached'});
    await erp.waitForFunction(()=>!document.querySelector('[data-performance-content]').textContent.includes('重複登記'));
    await performer.click('[data-date="2026-12-21"]');
    assert.doesNotMatch(await performer.innerText('body'),/900,000|100,000|其他人/);
    await photo(performer,'calendar-pending');
    await review.locator('[data-reload]').click();
    const card=review.locator('.review-card').filter({hasText:recipient});
    await card.getByText('當日銷售合計　NT$ 900,000',{exact:true}).waitFor();
    await photo(erp,'review-calendar');
    await card.getByText('核對並發布銷售').click();
    await performer.locator('#day-items').getByText('NT$ 900,000',{exact:true}).waitFor();
    assert.match(await performer.innerText('#day-items'),/獎金待試算/);
    assert.equal(await performer.isVisible('#codes'),false);
    const accessCalendar=(page,email)=>page.evaluate(async address=>{
      const ok=async fn=>{try{await fn();return true;}catch(err){if(err.code==='permission-denied')return false;throw err;}};
      const p=api.doc(database,'hostCalendars',address);
      const d=api.doc(p,'days','2026-12-21'),ap=api.doc(p,'approved','2026-12-21');
      const doc={codes:'TEST-2',helpers:['測試'],updatedAt:api.serverTimestamp()};
      return Promise.all([ok(()=>api.getDocFromServer(d)),ok(()=>api.getDocFromServer(ap)),
        ok(()=>api.getDocsFromServer(api.collection(p,'approved'))),ok(()=>api.getDocsFromServer(api.collection(database,'hostCalendars'))),
        ok(()=>api.setDoc(d,doc)),ok(()=>api.setDoc(ap,{items:[{sku:'TEST-1',sales:99}],updatedAt:api.serverTimestamp()})),
        ok(()=>api.setDoc(api.doc(p,'days','2027-02-29'),doc)),
        ok(()=>api.setDoc(api.doc(p,'days','2026-12-23'),{...doc,sales:99})),ok(()=>api.setDoc(p,{name:'冒用',enabled:true})),
        ok(()=>api.deleteDoc(ap)),ok(()=>api.setDoc(api.doc(p,'days','2027-03-01'),doc))]);
    },email);
    const noCalendar=Array(11).fill(false);
    assert.deepEqual(await accessCalendar(performer,recipient),[true,true,true,...noCalendar.slice(3)]);
    for(const page of [alpha,beta,audit,await start(recipient,false),await start(recipient,true,'password')]){
      assert.deepEqual(await accessCalendar(page,recipient),noCalendar);
    }
    const approved=await performer.evaluate(async email=>(await api.getDocFromServer(api.doc(database,'hostCalendars',email,'approved','2026-12-21'))).data(),recipient);
    assert.deepEqual(approved.items,[{sku:'TEST-1',sales:900000}]);
    assert.deepEqual(Object.keys(approved).sort(),['items','updatedAt']);
    await card.getByText('已發布銷售').waitFor();
    await review.locator('[data-close]').click();
    await erp.click('[data-host-admin]');
    await erp.selectOption('[data-host]',{label:'範例主播'});
    await erp.waitForFunction(()=>document.querySelector('[data-address]').readOnly);
    assert.equal(await erp.inputValue('[data-address]'),recipient);
    await erp.click('[data-share]');
    await performer.locator('#day-items').getByText('NT$ 28,500',{exact:true}).waitFor();
    assert.doesNotMatch(await performer.innerText('body'),/100,000|其他人|成本|毛利/);
    assert.equal(await performer.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await photo(performer,'calendar');
    await performer.setViewportSize({width:1280,height:850});
    await photo(performer,'calendar-desktop');
    await erp.locator('[data-recipients] > div').filter({hasText:recipient}).getByRole('button').click();
    await performer.getByText(/這個月份還沒有/).waitFor();
    await erp.click('[data-close]');
    await erp.click('[data-host-calendar]');
    await card.getByText('撤回本日銷售').click();
    await performer.locator('#codes').waitFor();
    assert.doesNotMatch(await performer.innerText('body'),/900,000|28,500/);
    await performer.click('[data-date="2026-12-23"]');
    await performer.fill('#codes','000X');
    await helper(performer,'暫填');
    await performer.click('#save-day');
    await performer.locator('#day-items').getByText('待核對').waitFor();
    await review.locator('[data-close]').click();
    await erp.locator('[data-performance-badge]').getByText('1').waitFor();
    await erp.click('[data-view="performance"]');
    const board=erp.locator('#performanceView');
    await board.locator('[data-performance-month]').selectOption('2026-12');
    await board.getByText(/找不到貨號/).waitFor();
    await board.locator('.perf-line').filter({hasText:'000X'}).getByText('修正').click();
    const edit=erp.locator('dialog.perf-edit');
    await edit.locator('[name=date]').fill('2026-12-22');
    await edit.locator('[name=sku]').fill('0002');
    await edit.locator('[name=helper]').fill('幫手乙');
    await edit.getByText('儲存修正').click();
    await board.getByText(/上播日與入帳日不同/).waitFor();
    assert.equal(await board.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    await performer.click('[data-date="2026-12-22"]');
    await performer.waitForFunction(()=>document.querySelector('#codes').value==='0002');
    assert.equal(await performer.inputValue('#helpers input'),'幫手乙');
    assert.doesNotMatch(await performer.innerText('body'),/receipt-0|上播日與入帳日不同|當日入帳團號/);
    await erp.setViewportSize({width:1360,height:940});
    await photo(erp,'performance');
    await board.getByText('保留上播日').click();
    await board.getByText('已確認保留上播日').waitFor();
    await erp.locator('[data-performance-badge]').waitFor({state:'hidden'});
    await erp.waitForFunction(()=>document.querySelector('[data-cloud-status]').textContent.includes('已同步'));
    await board.locator('[data-performance-review]').click();
    const dailyCard=card.filter({hasText:'2026-12-22'});
    await dailyCard.getByText('當日銷售合計　NT$ 240',{exact:true}).waitFor();
    await dailyCard.getByText('核對並發布銷售').click();
    await performer.locator('#day-items').getByText('NT$ 240',{exact:true}).waitFor();
    await dailyCard.getByText('帶入上播日與主播').click();
    await review.waitFor({state:'detached'});
    await erp.click('[data-view="sales"]');
    await erp.waitForFunction(()=>document.querySelector('[data-cloud-status]').textContent.includes('已同步'));
    await erp.click('[data-host-calendar]');
    await dailyCard.getByText('已發布銷售').waitFor();
    assert.equal(await dailyCard.getByText('帶入上播日與主播').count(),0);
    if(!await review.locator('[data-roster]').isVisible()) await review.locator('summary').click();
    await review.locator('[data-roster] > div').filter({hasText:recipient}).getByRole('button',{name:'停用'}).click();
    await performer.waitForFunction(()=>!document.querySelector('#day-items').textContent.includes('240'));
    assert.deepEqual(await accessCalendar(performer,recipient),noCalendar);
    await performer.selectOption('#month','2027-02');
    assert.equal(await performer.locator('#cal-grid button').count(),28);
    assert.equal(await performer.locator('#codes').isVisible(),false);
    await performer.click('#exit');
    assert.equal(await performer.innerText('#cal-grid'),'');
    assert.ok(!(await performer.textContent('body')).includes('TEST-1'));
    console.log('PASS: calendar enrollment, edit and duplicate check, SKU reconciliation, approval lock, exact sales and bonus isolation, revocation and sign-out.');
    const company='common-'+runId+'@example.org';
    await review.locator('[data-team] [name=account]').fill(company);
    await review.locator('[data-team] [name=names]').fill('範例主播、乙主播');
    await review.getByText('開通共用月曆',{exact:true}).click();
    await review.getByText(/已儲存共用月曆/).waitFor();
    const shared=await start(company),otherWindow=await start(company);
    for(const page of [shared,otherWindow]){
      await page.click('#login');await page.selectOption('#month','2026-12');
      await page.getByRole('heading',{name:'團隊上播月曆'}).waitFor();
      await page.click('[data-date="2026-12-21"]');
      assert.equal(await page.isVisible('#day-entry'),false);
      assert.equal(await page.innerText('#monthly-margin'),'尚未發布');
    }
    await shared.selectOption('#team-host','範例主播');
    await shared.fill('#codes','TEST-1、D-0');
    await helper(shared,'幫手甲');await helper(shared,'幫手乙',1);await shared.click('#save-day');
    await otherWindow.locator('#day-items').getByText(/TEST-1 · 幫手甲/).waitFor();
    await otherWindow.locator('#day-items').getByText(/D-0 · 幫手乙/).waitFor();
    await otherWindow.selectOption('#team-host','乙主播');
    await otherWindow.fill('#codes','TEST-1');await helper(otherWindow,'幫手丙');
    await otherWindow.click('#save-day');
    await erp.waitForFunction(()=>document.querySelector('[data-performance-content]').textContent.includes('重複登記'));
    await otherWindow.fill('#codes','D-1');await helper(otherWindow,'幫手丙');await otherWindow.click('#save-day');
    await shared.locator('#day-items').getByText(/D-1 · 幫手丙/).waitFor();
    assert.equal(await shared.inputValue('#codes'),'TEST-1\nD-0');
    assert.doesNotMatch(await shared.innerText('body'),/900,000|預估獎金|個人獎金|800,000/);
    await review.locator('[data-close]').click();
    await erp.click('[data-view="performance"]');
    await board.getByText('D-1',{exact:true}).waitFor();
    const move=async host=>{
      await board.locator('.perf-line').filter({hasText:'D-0'}).getByText('修正').click();
      await edit.locator('[name=host]').selectOption(host);
      await edit.getByText('儲存修正').click();
      await edit.waitFor({state:'detached'});
      await board.locator('.perf-day').filter({hasText:host}).getByText('D-0',{exact:true}).waitFor();
    };
    await move('乙主播');
    await otherWindow.waitForFunction(()=>document.querySelector('#codes').value==='D-1\nD-0');
    assert.deepEqual(await otherWindow.locator('#helpers input').evaluateAll(xs=>xs.map(x=>x.value)),['幫手丙','幫手乙']);
    await move('範例主播');
    await shared.waitForFunction(()=>document.querySelector('#codes').value==='TEST-1\nD-0');
    await board.locator('[data-performance-review]').click();
    const sharedCards=review.locator('[data-list] .review-card').filter({hasText:company});
    for(const presenter of ['範例主播','乙主播']){
      const item=sharedCards.filter({hasText:presenter});
      await item.getByText('核對並發布銷售').click();
      await item.getByText('已發布銷售',{exact:true}).waitFor();
    }
    await shared.locator('#monthly-sales').getByText('NT$ 900,240').waitFor();
    await erp.waitForFunction(()=>!document.querySelector('#performanceView .perf-line button'));
    const locked=await erp.evaluate(async address=>{
      const ref=api.doc(database,'hostCalendars',address,'days','2026-12-21~乙主播');
      try{await api.setDoc(ref,{codes:'TEST',helpers:['x'],updatedAt:api.serverTimestamp()});return false;}
      catch(e){return e.code==='permission-denied';}
    },company);
    assert.ok(locked);
    assert.equal(await shared.innerText('#monthly-margin'),'尚未發布');
    await review.getByRole('button',{name:'發布合計毛利',exact:true}).click();
    await shared.locator('#monthly-margin').getByText('NT$ 800,000').waitFor();
    await shared.locator('#team-target').getByText('達成率 160%').waitFor();
    await shared.locator('#team-target').getByText('超標 NT$ 300,000').waitFor();
    assert.match(await otherWindow.innerText('#day-items'),/當日合計毛利\s*NT\$ 800,000/);
    assert.doesNotMatch(await shared.innerText('body'),/獎金|28,500|100,000|其他人/);
    assert.equal(await shared.isVisible('#day-entry'),false);
    assert.equal(await shared.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await photo(shared,'team');
    await otherWindow.setViewportSize({width:1280,height:840});await photo(otherWindow,'team-desktop');
    const restrictions=(page)=>page.evaluate(async address=>{
      const ok=async fn=>{try{await fn();return true;}catch(e){if(e.code==='permission-denied')return false;throw e;}};
      const profile=api.doc(database,'hostCalendars',address),margin=api.doc(profile,'margins','2026-12');
      const put=id=>ok(()=>api.setDoc(api.doc(profile,'days',id),{codes:'test',helpers:['測試'],updatedAt:api.serverTimestamp()}));
      return Promise.all([ok(()=>api.getDocFromServer(margin)),ok(()=>api.getDocsFromServer(api.collection(profile,'margins'))),
        ok(()=>api.setDoc(margin,{totals:{},updatedAt:api.serverTimestamp()})),ok(()=>api.deleteDoc(margin)),
        ok(()=>api.getDocFromServer(api.doc(database,'hostBonus','2026-12','views',address))),
        put('2026-12-20'),put('2026-12-20~其他人'),put('2026-12-21~範例主播'),put('2026-12-21~乙主播~other'),
        ok(()=>api.setDoc(profile,{hosts:['其他人'],enabled:true,name:'團隊共用'}))]);
    },company);
    const deniedTeam=Array(10).fill(false);
    assert.deepEqual(await restrictions(shared),[true,...deniedTeam.slice(1)]);
    for(const page of [alpha,audit,await start(company,false),await start(company,true,'password')]){
      assert.deepEqual(await restrictions(page),deniedTeam);
    }
    const amounts=await shared.evaluate(async address=>(await api.getDocFromServer(api.doc(database,'hostCalendars',address,'margins','2026-12'))).data(),company);
    assert.deepEqual(Object.keys(amounts).sort(),['totals','updatedAt']);
    assert.deepEqual(amounts.totals,{'2026-12-21':800000});
    await otherWindow.selectOption('#month','2027-01');
    await otherWindow.locator('#team-summary').waitFor();
    assert.doesNotMatch(await otherWindow.innerText('body'),/900,240|800,000|TEST-1|獎金/);
    await review.getByRole('button',{name:'撤回合計毛利'}).click();
    await shared.locator('#monthly-margin').getByText('尚未發布').waitFor();
    assert.equal(await shared.innerText('#monthly-sales'),'NT$ 900,240');
    if(!await review.locator('[data-roster]').isVisible())await review.locator('[data-fold]>summary').click();
    await review.locator('[data-roster] > div').filter({hasText:company}).getByRole('button',{name:'停用'}).click();
    await shared.getByText('共用月曆已停用。').waitFor();
    assert.doesNotMatch(await shared.innerText('body'),/900,240|TEST-1|800,000|獎金/);
    assert.deepEqual(await restrictions(shared),deniedTeam);
    await otherWindow.click('#exit');
    assert.ok(!(await otherWindow.textContent('body')).includes(company));
    console.log('PASS: shared Gmail, simultaneous presenters, three SKUs, review lock, sales and margin separation, no personal awards, month isolation, revoke and disable.');
    assert.deepEqual(errors,[]);
    console.log('PASS: actual ERP controls, synced trial, preview 28500, publish and withdraw.');
    console.log('PASS: owner publish, stale writes, mobile, two hosts, only own verified Google account, unverified, wrong provider, anonymous, read-only, no list/write/ERP access, month, revoke, logout.');
  } finally { await browser.close(); }
}
const timeout=setTimeout(()=>{console.error('Emulator timeout');process.exit(1);},130000);
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>clearTimeout(timeout));
