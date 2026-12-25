import assert from 'node:assert/strict';
import {test} from 'node:test';
import {activeSalesOrders,activeSalesChanges,reviewSalesOrders,selectSalesSkus,salesTotals} from '../src/sales-calculation.js';
import {salesSourceSummary,trialBySku,useFinalFile} from '../src/sales-bonus.js';
import {validateSnapshot} from '../src/sales-transfer.js';

const line=(sku,row,price=100)=>({sku,row,price,quantity:1,name:'Test '+sku.trim(),spec:String(row),override:''});
const order=(id,items,original)=>({id,items,original,row:items[0].row,status:'已成立',payment:'已付款'});
const saved=(id,orders,excludedSkus=[])=>({id,name:id,sheet:'Sheet',savedAt:'2026-12-23',orders,excludedSkus});
const select=(orders,...codes)=>selectSalesSkus(orders,new Set(codes));
const mixed=order('0001',[line('A',2),line(' B ',3),line('A',4)],100);
const deferred=order('0002',[line('B',5)],100);
const all=[mixed,deferred];

test('one SKU includes every matching line, not other groups or their order IDs',()=>{
  const first=select(all,'A');
  assert.deepEqual(first.map(o=>o.id),['0001']);
  assert.deepEqual(first[0].items.map(i=>i.row),[2,4]);
  assert.equal(salesTotals(first).total,66.66);
  assert.equal(first[0].original,100);
  assert.equal(first[0].sourceSubtotal,300);
  assert.deepEqual(select(all),[]);
  assert.deepEqual(select(all,'A','B'),all);
  const history=[saved('first',first)];
  const next=reviewSalesOrders(all,history);
  assert.equal(next.changed.length,0);
  assert.deepEqual(next.repeated.map(r=>r.skus),[['A']]);
  assert.deepEqual(next.fresh,select(all,'B'));
  assert.equal(salesTotals(next.fresh).total,133.34);
  assert.equal(reviewSalesOrders(next.fresh,history,'draft').repeated.length,0);
  history.push(saved('next',next.fresh));
  const again=reviewSalesOrders(all,history);
  assert.deepEqual(again.fresh,[]);
  assert.equal(again.repeated.length,2);
  assert.equal(again.changed.length,0);
  assert.equal(reviewSalesOrders(select(all,'B'),history).repeated.length,2);
  assert.equal(reviewSalesOrders([mixed],[...history,history[0]]).changed.length,1);
  assert.equal(mixed.items.length,3);
  assert.equal(salesTotals(all).total,200);
});

test('partial orders keep their cent allocation, including after another exclusion',()=>{
  const original=order('3',[line('A',1),line('C',2),line('B',3)],100);
  const partial=select([original],'B','C');
  const justC=activeSalesOrders(saved('day',partial,['B']));
  assert.equal(salesTotals(justC).total,33.34);
  const first=saved('first',justC);
  for(const change of [{original:90},{status:'已取消'},{payment:'未付款'},
    {items:[line('C',2),line('D',3)]}]){
    const result=reviewSalesOrders([{...original,...change}],[first]);
    assert.equal(result.fresh.length,0);
    assert.equal(result.changed.length,1);
  }
  const restored=order('3',[line('C',2),line('A',1),line('B',3)],100);
  assert.match(reviewSalesOrders([restored],[first]).changed[0].reasons.join(),/分攤金額/);
  const source={format:'parahood-sales-1',uid:'owner',sales:[{...first,savedOrders:structuredClone(justC)}]};
  assert.ok(validateSnapshot(JSON.parse(JSON.stringify(source)),'owner'));
  delete source.sales[0].savedOrders[0].items[0].sourceAmount;
  assert.throws(()=>validateSnapshot(source,'owner'),/格式不完整/);
});

test('reallocated discounts cannot inflate or reduce a split order across days',()=>{
  const first=saved('first',select([mixed],'A'));
  for(const price of [20,180]){
    const revised=order(mixed.id,[line('A',2,200-price),line('B',3,price),line('A',4)],100);
    for(const incoming of [[revised],select([revised],'B')]){
      const review=reviewSalesOrders(incoming,[first]);
      assert.deepEqual(review.fresh,[]);
      assert.match(review.changed[0].reasons.join(),/分攤金額/);
    }
  }
});

test('releasing a saved SKU preserves manual fills, ignores stale warnings and respects cancellations',()=>{
  const old={...deferred,payment:'未付款',items:[{...line('B',5),override:'28'}]};
  const cancelled={...deferred,status:'已取消'};
  const batch={...saved('first',[old]),savedOrders:structuredClone([old])};
  batch.orders[0].override='draft';
  const review=reviewSalesOrders([cancelled],[batch]);
  const notice={...saved('notice',[]),review};
  assert.equal(activeSalesChanges(notice,[batch]).length,1);
  assert.equal(salesSourceSummary(batch).total,28);
  batch.excludedSkus=['B'];
  assert.equal(salesSourceSummary(batch).total,0);
  assert.equal(activeSalesOrders(batch,false).length,0);
  assert.equal(activeSalesChanges(notice,[batch]).length,0);
  const next=reviewSalesOrders([cancelled],[batch,notice]);
  assert.equal(next.changed.length,0);
  assert.equal(salesTotals(next.fresh).total,0);
  assert.equal(reviewSalesOrders([old],[batch,saved('new',[cancelled])],'first').changed.length,1);
  assert.equal(batch.savedOrders[0].items[0].override,'28');
  batch.excludedSkus=[];
  assert.equal(salesSourceSummary(batch).total,28);
  assert.equal(activeSalesChanges(notice,[batch]).length,1);
});

test('bonus comparison uses the correct saved file per SKU, without changing cross-day holds',()=>{
  const unpaid={...mixed,payment:'未付款'};
  const first=saved('first',select([unpaid],'A')),second=saved('second',select([unpaid],'B'));
  first.orders[0].items[0].override='0';
  first.orders[0].items[1].override='31';
  assert.equal(salesTotals(second.orders).pending,1);
  second.orders[0].items[0].override='45';
  const day='2026-12-24',cfg=useFinalFile({terms:{},dates:{}},{name:'Full',orders:[unpaid]},['A','B']);
  for(const sku of ['A','B'])cfg.dates[JSON.stringify([sku])]=day;
  const trial=()=>trialBySku([first,second],cfg,'2026-12');
  const result=trial();
  assert.deepEqual(result.pending,[]);
  assert.deepEqual(result.rows.map(r=>[r.sku,r.sales,r.matchedCount]),[['A',31,1],['B',45,1]]);
  assert.deepEqual(result.receipts.map(l=>l.dailySource.file),['first','second','first']);
  cfg.dates[JSON.stringify(['B'])]='2026-12-25';
  assert.match(trial().pending[0].reason,/跨日/);
});
