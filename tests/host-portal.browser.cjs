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
        if(!manager&&!['bonus.html','bonus-view.css','src/bonus-view.js','src/host-statement.js'].includes(file))throw Error('Unexpected staff resource: '+file);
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
      const {trialBySku}=await import('./src/sales-bonus.js?v=20261225-host');
      const item={row:2,price:900000,sku:'TEST-1',quantity:1,override:'',name:'商品',spec:''};
      const date='2026-12-21',key=JSON.stringify([date,item.sku]);
      const config={dates:{[JSON.stringify([item.sku])]:date},terms:{[key]:{host:'範例主播',helper:'其他人',cost:'100000'}},
        finals:[{name:'sample.xlsx',sheet:'orders',skus:[item.sku],orders:[
          {id:'order',row:2,original:900000,status:'已成立',payment:'已付款',items:[item]}]}]};
      config.terms[key].confirmed=trialBySku([],config,'2026-12').rows[0].signature;
      localStorage.setItem('longbro:bonusTrial:v1:'+uid, JSON.stringify(config));
      await window.useTestOwner(api,db,{uid,email:owner,emailVerified:true});
    },{owner,runId,remote});
    await erp.click('[data-view="sales"]');
    await erp.waitForFunction(()=>document.querySelector('[data-cloud-status]').textContent.includes('已同步'));
    await erp.click('[data-sales-bonus] > summary');
    await erp.click('[data-host-admin]');
    await erp.selectOption('[data-host]',{label:'範例主播'});
    assert.match(await erp.textContent('[data-summary]'),/28,500/);
    assert.doesNotMatch(await erp.textContent('[data-host]'),/其他人/);
    const recipient='test-'+runId+'@example.org';
    await erp.fill('[data-address]',recipient);
    erp.on('dialog',d=>d.accept());
    await erp.click('[data-share]');
    await erp.getByText('已發布給 範例主播。',{exact:false}).waitFor();
    assert.ok(await erp.locator('.host-publisher').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await erp.locator('[data-recipients] > div').filter({hasText:recipient}).getByRole('button').click();
    await erp.getByText('已撤回。',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS: actual ERP controls, synced trial, preview 28500, publish and withdraw.');
    console.log('PASS: owner publish, stale writes, mobile, two hosts, only own verified Google account, unverified, wrong provider, anonymous, read-only, no list/write/ERP access, month, revoke, logout.');
  } finally { await browser.close(); }
}
const timeout=setTimeout(()=>{console.error('Emulator timeout');process.exit(1);},90000);
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>clearTimeout(timeout));
