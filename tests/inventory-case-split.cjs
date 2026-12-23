const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const app=fs.readFileSync('src/app.js','utf8');
const ctx=vm.createContext({console,structuredClone,Date,Intl,crypto:require('node:crypto')});
for(const file of ['inventory-product-manager.js','inventory-case-split.js','inventory-cost.js']) vm.runInContext(fs.readFileSync('src/'+file,'utf8').replace(/export /g,''),ctx);
for(const name of ['getAvailableInventoryLots','getRemainingInventoryCost','commitInventoryCaseSplit','addInventoryRecord']) {
 const start=app.indexOf(`${name.startsWith('commit')||name==='addInventoryRecord'?'async ':''}function ${name}(`);
 let end=app.indexOf('\nfunction ',start+1), asyncEnd=app.indexOf('\nasync function ',start+1);
 if(asyncEnd!==-1)end=Math.min(end===-1?Infinity:end,asyncEnd);
 vm.runInContext(app.slice(start,end),ctx);
}
const raw=[{id:'a',name:'Case',type:'sealedCase',action:'in',quantity:2,totalCost:200,unitCost:100,date:'2026-12-01',source:'Mars',linkedLedgerId:'ledger-a'},
 {id:'b',name:'Case',type:'sealedCase',action:'in',quantity:1,totalCost:250,unitCost:250,date:'2026-12-02',source:'Dada'},
 {id:'old',name:'Case',type:'sealedCase',action:'out',quantity:1,sourceInventoryId:'a'}];
Object.assign(ctx,{inventoryCache:structuredClone(raw),inventoryProductOverrides:{},getRecordTimeValue:()=>0,
 isReadOnlyUser:false,isConfigured:false,currentUser:{uid:'u',email:'test@example.invalid'},renderInventory:()=>{},renderLedgerInventorySync:()=>{},db:{}});
const opts={name:'Box',cases:2,boxesPerCase:12,date:'2026-12-23'},selected=[{name:'Case',type:'sealedCase'}];
const prepare=()=>{
 const p=ctx.planCaseSplit(ctx.getAvailableInventoryLots(),selected,opts);
 Object.assign(p,{before:{},recordSnapshot:vm.runInContext('inventoryChangeFingerprint(inventoryCache)',ctx),conversionId:require('node:crypto').randomUUID()});
 p.records=ctx.buildCaseSplitRecords(p,p.conversionId,()=>require('node:crypto').randomUUID());return p;
};
let p=prepare();
assert.equal(p.boxes,24);assert.equal(p.totalCost,350);assert.equal(p.parts[0].sourceId,'a');
assert.equal(p.records.filter(r=>r.action==='in').reduce((n,r)=>n+r.totalCost,0),350);
assert.equal(p.records.filter(r=>r.action==='out').reduce((n,r)=>n+r.totalCost,0),350);
assert.equal(p.records[1].originLedgerId,'ledger-a');assert.equal(p.records[1].linkedLedgerId,'');
assert.equal(raw[0].quantity,2);
const lots=ctx.getAvailableInventoryLots();
for(const bad of [{cases:4},{cases:0},{cases:1.5},{boxesPerCase:0},{boxesPerCase:NaN},{name:''},{date:'2026-02-30'},{date:'2026-11-30'}])assert.throws(()=>ctx.planCaseSplit(lots,selected,{...opts,...bad}));
assert.throws(()=>ctx.planCaseSplit(lots,[...selected,...selected],opts));
assert.throws(()=>ctx.planCaseSplit(lots,[{...selected[0],type:'box'}],opts));
assert.throws(()=>ctx.planCaseSplit([{...lots[0],remainingQuantity:0.5}],selected,{...opts,cases:1}));
assert.equal(ctx.planCaseSplit([{...lots[0],unitCost:0,totalCost:0}],selected,{...opts,cases:1}).totalCost,0);
assert.throws(()=>ctx.planCaseSplit([{...lots[0],unitCost:null,totalCost:null}],selected,{...opts,cases:1}));
(async()=>{
 let stored=null;
 ctx.localStorage={setItem:(_key,value)=>stored=value};
 await ctx.commitInventoryCaseSplit(p);
 assert.equal(JSON.parse(stored).length,7);
 assert.equal(ctx.getAvailableInventoryLots().reduce((n,l)=>n+l.remainingQuantity,0),24);
 assert.ok(Math.abs(ctx.getAvailableInventoryLots().reduce((n,l)=>n+ctx.getRemainingInventoryCost(l),0)-350)<1e-8);
 await assert.rejects(()=>ctx.commitInventoryCaseSplit(p),/庫存已變動/);
 ctx.inventoryCache=structuredClone(raw);p=prepare();
 ctx.localStorage={setItem:()=>{throw Error('storage failure');}};
 await assert.rejects(()=>ctx.commitInventoryCaseSplit(p),/storage failure/);
 assert.equal(ctx.inventoryCache.length,3);
 ctx.isReadOnlyUser=true;await assert.rejects(()=>ctx.commitInventoryCaseSplit(p),/僅可查閱/);ctx.isReadOnlyUser=false;
 const docs=new Map(raw.map(r=>['inventoryRecords/'+r.id,structuredClone(r)]));
 let fail=false,conflict=false,settingsConflict=false;
 ctx.isConfigured=true;
 ctx.firebaseApi={doc:(_db,c,id)=>c+'/'+id,serverTimestamp:()=> 'time',
  getDoc:async key=>({exists:()=>docs.has(key),data:()=>docs.get(key)}),
  getDocs:async()=>({docs:[...docs].filter(([k])=>k.startsWith('inventoryRecords/')).map(([k,v])=>({id:k.split('/')[1],data:()=>structuredClone(v)}))}),
  runTransaction:async(_db,fn)=>{const writes=[];await fn({get:async key=>{
    if(conflict&&key==='inventoryRecords/a')return {exists:()=>true,data:()=>({...docs.get(key),stockRevision:99})};
    if(settingsConflict&&key==='systemSettings/inventoryProductOverrides')return {exists:()=>true,data:()=>({overrides:{x:{name:'X',type:'box'}}})};
    return {exists:()=>docs.has(key),data:()=>structuredClone(docs.get(key))};},
    set:(k,v)=>writes.push([k,v]),update:(k,v)=>writes.push([k,{...docs.get(k),...v}])});
    if(fail)throw Error('network failure');writes.forEach(([k,v])=>docs.set(k,structuredClone(v)));}};
 ctx.readableCollectionQuery=()=>'';
 ctx.loadInventoryRecords=async()=>{ctx.inventoryCache=[...docs].filter(([k])=>k.startsWith('inventoryRecords/')).map(([k,v])=>({id:k.split('/')[1],...v}));};
 fail=true;await assert.rejects(()=>ctx.commitInventoryCaseSplit(p),/network failure/);assert.equal(docs.size,3);fail=false;
 conflict=true;await assert.rejects(()=>ctx.commitInventoryCaseSplit(p),/來源庫存已變動/);conflict=false;
 settingsConflict=true;await assert.rejects(()=>ctx.commitInventoryCaseSplit(p),/分類已變動/);settingsConflict=false;
 await ctx.commitInventoryCaseSplit(p);assert.equal(docs.size,8);assert.equal(docs.get('inventoryRecords/a').stockRevision,1);
 ctx.inventoryCache=structuredClone(raw);await ctx.commitInventoryCaseSplit(p);assert.equal(docs.size,8);
 assert.equal(ctx.getAvailableInventoryLots().filter(l=>l.type==='sealedCase').length,0);
 await assert.rejects(()=>ctx.addInventoryRecord({action:'out',type:'sealedCase',sourceInventoryId:'a',quantity:1}),/不足/);
 console.log('PASS: FIFO, costs, provenance, validation, zero-cost, partial cases, atomic storage/cloud failure, read-only, concurrency, retry and sold-stock protection.');
})().catch(e=>{console.error(e);process.exitCode=1;});
