const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const source=fs.readFileSync('src/app.js','utf8');
const context=vm.createContext({console,structuredClone,inventoryCache:[],inventoryProductOverrides:{},getRecordTimeValue:()=>0,
  getInventoryOpening:()=>({sealedCaseQty:0,boxQty:0,cardQty:0,supplyQty:0,totalCost:0})});
vm.runInContext(fs.readFileSync('src/inventory-product-manager.js','utf8').replace(/export /g,''),context);
vm.runInContext(fs.readFileSync('src/inventory-cost.js','utf8').replace(/export /g,''),context);
assert.equal(vm.runInContext('money(3260.1204)',context),'3,260');
assert.equal(vm.runInContext('money(81503.01)',context),'81,503');
assert.equal(vm.runInContext('money(3260.5)',context),'3,261');
assert.equal(vm.runInContext('money(6000)',context),'6,000');
assert.equal(vm.runInContext('number(0.125)',context),'0.125');
for(const name of ['getRemainingInventoryCost','isInventoryCostMissing','getAvailableInventoryLots','buildInventorySummary','buildInventoryTypeDetails','addInventoryTypeDetail']){
 const start=source.indexOf(`function ${name}(`),end=source.indexOf('\nfunction ',start+1);
 vm.runInContext(source.slice(start,end),context);
}
const records=[
 {id:'a',type:'box',name:'Hobby',action:'in',quantity:6,totalCost:600,unitCost:100,date:'2026-12-01'},
 {id:'b',type:'box',name:'Hobby Box',action:'in',quantity:3,totalCost:600,unitCost:200,date:'2026-12-02'},
 {id:'out',type:'box',name:'Hobby',action:'out',quantity:2,totalCost:200,sourceInventoryId:'a',date:'2026-12-03'},
 {id:'legacy',type:'box',name:'Hobby Box',action:'out',quantity:1,totalCost:200,date:'2026-12-04'},
 {id:'gift',type:'card',name:'Gift',action:'in',quantity:1,totalCost:0,unitCost:0,date:'2026-12-01'},
];
context.inventoryCache=structuredClone(records);
const before=JSON.stringify(context.inventoryCache);
const rows=context.buildInventoryTypeDetails('box');
let plan=context.planProductChange(context.inventoryCache,{},rows,'merge','Unified','box');
assert.equal(JSON.stringify(context.inventoryCache),before);
context.inventoryProductOverrides=plan.after;
assert.equal(context.buildInventoryTypeDetails('box').length,1);
assert.equal(context.buildInventoryTypeDetails('box')[0].quantity,6);
assert.equal(context.buildInventorySummary(context.inventoryCache).totalCost,800);
assert.equal(context.getAvailableInventoryLots().find(r=>r.id==='a').remainingQuantity,4);
assert.equal(context.getAvailableInventoryLots().find(r=>r.id==='b').remainingQuantity,2);
plan=context.planProductChange(context.inventoryCache,plan.after,context.buildInventoryTypeDetails('box'),'type','','sealedCase');
context.inventoryProductOverrides=plan.after;
assert.equal(context.buildInventorySummary(context.inventoryCache).sealedCaseQty,6);
assert.equal(context.buildInventorySummary(context.inventoryCache).totalCost,800);
plan=context.planProductChange(context.inventoryCache,plan.after,context.buildInventoryTypeDetails('sealedCase'),'type','','box');
context.inventoryProductOverrides=plan.after;
assert.equal(context.buildInventorySummary(context.inventoryCache).boxQty,6);
context.inventoryCache.push({id:'after',name:'Unified',type:'box',action:'out',quantity:1,sourceQuantityUsed:1,totalCost:100,sourceInventoryId:'a'});
assert.equal(context.buildInventorySummary(context.inventoryCache).boxQty,5);
assert.equal(context.buildInventorySummary(context.inventoryCache).totalCost,700);
assert.equal(JSON.stringify(context.inventoryCache.slice(0,records.length)),before);
assert.throws(()=>context.planProductChange(records,{},[rows[0]],'merge','X','box'));
assert.throws(()=>context.planProductChange(records,{},rows,'type','','supply'));
assert.throws(()=>context.planProductChange(records,{},[{...rows[0],locked:true}],'type','','card'));
assert.throws(()=>context.planProductChange([...records,{id:'collision',type:'box',name:'Existing',action:'in'}],{},rows,'merge','Existing','box'));
console.log('Inventory merge/classification tests passed: cost conservation, original data, FIFO, paired outbound, both directions and validation.');
(async()=>{
 const start=source.indexOf('async function commitInventoryProductChange(');
 vm.runInContext(source.slice(start,source.indexOf('\nfunction ',start+1)),context);
 Object.assign(context,{isReadOnlyUser:false,isConfigured:true,db:{},currentUser:{email:'test@example.invalid'},crypto:require('node:crypto'),
  readableCollectionQuery:()=>'',renderInventory:()=>{},renderLedgerInventorySync:()=>{}});
 const docs=new Map(context.inventoryCache.map(row=>['inventoryRecords/'+row.id,structuredClone(row)]));
 docs.set('systemSettings/inventoryProductOverrides',{overrides:structuredClone(context.inventoryProductOverrides)});
 let beforeTransaction=()=>{}, fail=false;
 context.firebaseApi={doc:(_db,collection,id)=>collection+'/'+id,serverTimestamp:()=> 'test',
  getDocs:async()=>({docs:[...docs].filter(([key])=>key.startsWith('inventoryRecords/')).map(([key,value])=>({id:value.id,data:()=>structuredClone(value)}))}),
  runTransaction:async(_db,fn)=>{beforeTransaction();const writes=[];await fn({get:async key=>({exists:()=>docs.has(key),data:()=>structuredClone(docs.get(key))}),set:(key,value)=>writes.push([key,value])});if(fail)throw Error('network failure');writes.forEach(([key,value])=>docs.set(key,structuredClone(value)));}};
 const prepare=()=>{
  const p=context.planProductChange(context.inventoryCache,context.inventoryProductOverrides,context.buildInventoryTypeDetails('box'),'type','','card');
  context.currentPlan=p;vm.runInContext('currentPlan.recordSnapshot=inventoryChangeFingerprint(inventoryCache)',context);return p;
 };
 let p=prepare();fail=true;
 await assert.rejects(()=>context.commitInventoryProductChange(p),/network failure/);
 assert.equal(context.buildInventorySummary(context.inventoryCache).boxQty,5);
 fail=false;
 beforeTransaction=()=>{docs.get('inventoryRecords/a').quantity=99;};
 await assert.rejects(()=>context.commitInventoryProductChange(p),/來源庫存已變動/);
 docs.get('inventoryRecords/a').quantity=6;beforeTransaction=()=>{};
 docs.get('systemSettings/inventoryProductOverrides').overrides.extra={name:'Conflict',type:'card'};
 await assert.rejects(()=>context.commitInventoryProductChange(p),/其他視窗/);
 delete docs.get('systemSettings/inventoryProductOverrides').overrides.extra;
 context.isReadOnlyUser=true;
 await assert.rejects(()=>context.commitInventoryProductChange(p),/僅可查閱/);
 context.isReadOnlyUser=false;
 await context.commitInventoryProductChange(p);
 assert.equal(context.buildInventorySummary(context.inventoryCache).cardQty,6);
 assert.equal(context.buildInventorySummary(context.inventoryCache).totalCost,700);
 assert.equal([...docs.keys()].filter(key=>key.includes('inventoryProductChange_')).length,1);
 assert.equal(docs.get('inventoryRecords/a').name,'Hobby');
 assert.equal(docs.get('inventoryRecords/out').sourceInventoryId,'a');
 console.log('Inventory transaction tests passed: atomic failure, concurrent edits, source changes, read-only, audit and successful commit.');
})().catch(error=>{console.error(error);process.exitCode=1;});
