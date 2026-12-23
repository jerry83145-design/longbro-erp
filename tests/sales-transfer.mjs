import assert from 'node:assert/strict';
import {salesSnapshot,validateSnapshot,restoreSnapshot} from '../src/sales-transfer.js';
import {splitGroupCodes} from '../src/sales-calculation.js';

const saved='longbroSalesCalculation:v1',uid='unit-test',bonus='longbro:bonusTrial:v1:'+uid;
function memory(){
  const map=new Map();
  return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
}
const a=memory(),b=memory();
const order={id:'001',status:'成立',payment:'已付款',original:500,items:[{sku:'007',row:2,price:500,quantity:1,override:'490'}]};
const data=[{id:'file1',name:'12-06.xlsx',savedAt:'2026-12-06',orders:[{...order,original:800}],savedOrders:[order],modifiedSinceSave:true,postings:[
  {date:'2026-12-06',codes:['007','X']},{date:'2026-12-07',codes:['007']}]},{id:'draft',orders:[order]}];
a.setItem(saved,JSON.stringify(data));
a.setItem(bonus,JSON.stringify({terms:{},dates:{},finals:[],receipts:{'test':{entries:{a:'100'}}}}));
const portable=salesSnapshot(a,uid);
assert.deepEqual(splitGroupCodes(' 007、X，007, X;Y '),['007','X','Y']);
assert.equal(portable.sales.length,1);
assert.equal(portable.sales[0].orders,undefined);
assert.throws(()=>validateSnapshot(portable,'other'),/管理帳號/);
assert.equal(restoreSnapshot(b,uid,portable),true);
assert.deepEqual(salesSnapshot(b,uid),portable);
assert.equal(JSON.parse(b.getItem(saved))[0].orders[0].items[0].override,'490');
assert.equal(restoreSnapshot(b,uid,portable),false);
assert.equal(a.getItem(saved),JSON.stringify(data));
const changed=structuredClone(portable);changed.sales[0].postings[0].codes=['A'];
assert.throws(()=>restoreSnapshot(b,uid,changed),/未覆蓋/);
assert.deepEqual(salesSnapshot(b,uid),portable);
const invalid=structuredClone(changed);invalid.sales[0].savedOrders[0].items[0].row='bad';
assert.throws(()=>validateSnapshot(invalid,uid),/格式/);
const c=memory();
const write=c.setItem;c.setItem=(k,v)=>{if(k===bonus)throw Error('space');return write(k,v);};
assert.throws(()=>restoreSnapshot(c,uid,portable),/空間/);
assert.equal(c.getItem(saved),null);
console.log('Passed: snapshot round trip, owner mismatch, saved-only transfer, duplicate, conflicts, rollback.');
