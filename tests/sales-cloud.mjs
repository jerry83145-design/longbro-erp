import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {firestoreSales,syncSales} from '../src/sales-cloud.js';

const uid='test-admin',sales='longbroSalesCalculation:v1',bonus='longbro:bonusTrial:v1:'+uid;
const saved=[{id:'clean',name:'測試.xlsx',savedAt:'2026-12-23',savedOrders:[],orders:[],
  postings:[{date:'2026-12-22',codes:['A','B']},{date:'2026-12-23',codes:['A']}]},
  {id:'draft',name:'草稿.xlsx',orders:[{id:'001',original:0,items:[{row:2,sku:'A',override:'1500'}]}]}];
const trial={terms:{},dates:{},finals:[],receipts:{abc:{entries:{row:'1500'}}}};
const docs=new Map();
const api={
  doc:(_, ...tokens)=>tokens.join('/'),
  Bytes:{fromUint8Array:value=>({toUint8Array:()=>value})},
  serverTimestamp:()=>1,
  async runTransaction(_,fn){
    const pending=new Map();
    const result=await fn({
      async get(k){return {exists:()=>docs.has(k),data:()=>docs.get(k)};},
      set(k,v){pending.set(k,v);}
    });
    for(const [k,v] of pending)docs.set(k,v);
    return result;
  }
};
function device(id=uid){
  const values=new Map();
  const store={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  const active=()=>true;
  const remote=firestoreSales(api,{},id,active);
  return {store,uid:id,remote,active,canLoad:()=>true,onLoaded:()=>{}};
}
const change=(d,n)=>{const r=JSON.parse(d.store.getItem(sales));r[1].orders[0].items[0].override=n;d.store.setItem(sales,JSON.stringify(r));};
const a=device(),b=device();
a.store.setItem(sales,JSON.stringify(saved));a.store.setItem(bonus,JSON.stringify(trial));
assert.match((await syncSales(a)).message,/已同步至雲端/);
const head='salesSync/'+uid;
const version=docs.get(head).version;
assert.match((await syncSales(b)).message,/從雲端載入/);
assert.deepEqual(JSON.parse(b.store.getItem(sales)),saved);
assert.deepEqual(JSON.parse(b.store.getItem(bonus)),trial);
await syncSales(b);assert.equal(docs.get(head).version,version);
change(b,'1800');await syncSales(b);
await assert.rejects(syncSales({...a,canLoad:()=>false}),/正在編輯/);
await syncSales(a);
assert.equal(a.store.getItem(sales),b.store.getItem(sales));
await assert.rejects(a.remote.write(version,'stale'),/另一台/);
change(a,'2000');change(b,'3000');await syncSales(a);
assert.equal((await syncSales(b)).conflict,true);
assert.equal(JSON.parse(b.store.getItem(sales))[1].orders[0].items[0].override,'3000');
const newLocal=device();newLocal.store.setItem(sales,JSON.stringify(saved));
assert.equal((await syncSales(newLocal)).conflict,true);
assert.equal(newLocal.store.getItem(bonus),null);
const other=device('other');
await syncSales(other);assert.equal(other.store.getItem(sales),null);
const c=device();
await assert.rejects(syncSales({...c,active:()=>false}),/資料剛有變動/);
assert.equal(c.store.getItem(sales),null);
const slow=device();
await assert.rejects(syncSales({...slow,remote:{read:async()=>{
  slow.store.setItem(sales,JSON.stringify(saved));return a.remote.read();
}}}),/資料剛有變動/);
assert.deepEqual(JSON.parse(slow.store.getItem(sales)),saved);
const corrupt=device();corrupt.store.setItem(sales,'not json');
await assert.rejects(syncSales(corrupt),SyntaxError);
await assert.rejects(syncSales({...b,remote:{read:async()=>{throw Error('offline');}}}),/offline/);
assert.equal(JSON.parse(b.store.getItem(sales))[1].orders[0].items[0].override,'3000');
const huge=structuredClone(saved);huge[0].name=randomBytes(920000).toString('base64');
a.store.setItem(sales,JSON.stringify(huge));
await syncSales(a);assert.ok(docs.get(head).count>1);
const fresh=device();await syncSales(fresh);
assert.equal(fresh.store.getItem(sales),a.store.getItem(sales));
docs.get(head+'/parts/1').version='wrong revision';
await assert.rejects(syncSales(device()),/格式不完整/);
console.log('PASS: first migration, draft/receipt roundtrip, two devices, conflict, login isolation, offline, compressed multi-part data, partial writes.');
