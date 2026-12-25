import {salesKey as STORE,storageFailure} from './sales-store.js?v=20261224-storage';
const money = value => Number(String(value).replace(/,/g, '').trim());
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function parseSalesSheet(sheet, XLSX) {
  const rows = XLSX.utils.sheet_to_json(sheet, {header:1,defval:'',blankrows:true});
  const heads = rows[0].map(x => String(x).trim());
  const required = ['訂單編號','訂單狀態','付款狀態','商品貨號','訂單總金額','商品價格','購買數量','商品名稱','商品規格','顧客姓名','團拆暱稱(會顯示在直播表單上)'];
  for (const key of required) if (!heads.includes(key)) throw new Error('缺少欄位：'+key);
  const at = (row,key) => row[heads.indexOf(key)] ?? '';
  const orders = []; const seen = new Set(); let current;
  rows.slice(1).forEach((row,index) => {
    const sourceRow = index+2;
    if (row.every(x=>x==='')) return;
    const id = String(at(row,'訂單編號')).trim();
    if (id) {
      if (seen.has(id)) throw new Error(`訂單 ${id} 重複出現，請先確認來源。`);
      seen.add(id);
      const raw=at(row,'訂單總金額');
      if (raw==='' || !Number.isFinite(money(raw))) throw new Error(`第 ${sourceRow} 列訂單金額缺漏或無效。`);
      current={id,status:String(at(row,'訂單狀態')).trim(),payment:String(at(row,'付款狀態')).trim(),customer:String(at(row,'顧客姓名')),nickname:String(at(row,'團拆暱稱(會顯示在直播表單上)')),original:money(raw),row:sourceRow,items:[],override:'',date:'',method:'',note:''};
      orders.push(current);
    } else {
      const col=heads.indexOf('訂單編號');
      const merged=(sheet['!merges']||[]).some(m=>m.s.c<=col && m.e.c>=col && m.s.r<sourceRow-1 && m.e.r>=sourceRow-1);
      if (!current || !merged) throw new Error(`第 ${sourceRow} 列沒有訂單編號，且不在合併範圍內。`);
    }
    const price=at(row,'商品價格'),quantity=at(row,'購買數量');
    if(price===''||quantity===''||!Number.isFinite(money(price))||!Number.isFinite(money(quantity)))throw Error(`第 ${sourceRow} 列商品價格或數量缺漏／無效。`);
    current.items.push({sku:String(at(row,'商品貨號')),name:String(at(row,'商品名稱')),spec:String(at(row,'商品規格')),price:money(price),quantity:money(quantity),override:'',row:sourceRow});
  });
  return orders;
}
// An ERP export omits cancelled orders. It can repair amounts in its original
// draft, but must never be treated as a new order list or replace a saved batch.
function recoverDraft(wb,XLSX,draft){
  if(!draft||draft.savedAt)throw Error('這是 ERP 匯出的 Excel。請先載入對應的未儲存草稿，再選取此檔案。');
  const summary=new Map(XLSX.utils.sheet_to_json(wb.Sheets['統計摘要'],{header:1,defval:''}));
  const lines=XLSX.utils.sheet_to_json(wb.Sheets['商品明細'],{defval:''});
  const byRow=new Map(lines.map(r=>[r['來源列號'],r]));
  const mismatch=()=>Error('備份與草稿的來源、訂單或金額不符，未變更任何資料。');
  const orders=structuredClone(draft.orders), kept=orders.filter(o=>!isCancelled(o));
  if(summary.get('來源檔案')!==(draft.sourceName||draft.name)||summary.get('來源工作表')!==draft.sheet||
    summary.get('保留訂單數')!==kept.length||summary.get('剔除已取消')!==orders.length-kept.length||
    !lines.length||byRow.size!==lines.length)throw mismatch();
  let changed=0;
  for(const order of kept)for(const item of order.items){
    const row=byRow.get(item.row);
    if(!row||row['訂單編號']!==order.id||row['訂單狀態']!==order.status||row['付款狀態']!==order.payment||
      row['商品貨號']!==item.sku||row['商品名稱']!==item.name||row['商品規格']!==item.spec||
      row['商品價格']!==item.price||row['數量']!==item.quantity||row['官網訂單總金額（不可按商品列加總）']!==order.original)throw mismatch();
    byRow.delete(item.row);
    const amount=row['本列修正後金額'];
    if(amount!==''&&!Number.isFinite(amount))throw mismatch();
    if(String(item.override??'')!==String(amount))changed++;
    item.override=String(amount);
    if(row['本列計算金額']!==(itemAmount(order,item)??'待補填'))throw mismatch();
  }
  const {total,pending}=salesTotals(orders);
  if(byRow.size||total!==summary.get('商品計算合計')||pending!==summary.get('待補填商品列'))throw mismatch();
  return {orders,changed,total,pending};
}
export async function readSalesFile(file,XLSX,draft){
  if(!XLSX)throw Error('Excel 元件尚未載入，請重新整理。');
  const wb=XLSX.read(await file.arrayBuffer(),{type:'array'});
  if(wb.Sheets['統計摘要']&&wb.Sheets['商品明細']&&wb.Sheets['訂單明細']){
    return {recovery:recoverDraft(wb,XLSX,draft)};
  }
  const sheet=wb.SheetNames.find(n=>{
    const h=XLSX.utils.sheet_to_json(wb.Sheets[n],{header:1})[0]||[];
    return h.includes('訂單編號')&&h.includes('付款狀態');
  });
  if(!sheet)throw Error('找不到訂單工作表。');
  return {name:file.name,sheet,orders:parseSalesSheet(wb.Sheets[sheet],XLSX)};
}
export const isCancelled = o => ['已取消','取消'].includes(o.status);
export const needsSalesReview = o => o.payment==='未付款'||o.original===0;
const normalizeSku=value=>String(value??'').trim()||'未提供貨號';
const skuKey=i=>normalizeSku(i.sku);
const orderCodes=o=>new Set(o.items.map(skuKey));
function sourceSubtotal(o){
  if(Object.hasOwn(o,'sourceSubtotal'))return o.sourceSubtotal;
  if(!o.items.every(i=>typeof i.price==='number'&&typeof i.quantity==='number'))return null;
  return o.items.reduce((n,i)=>n+i.price*i.quantity,0);
}
function orderDifference(o){
  const subtotal=sourceSubtotal(o);
  return subtotal===null?null:subtotal-o.original;
}
export function allocatedAmount(o,i){
  if(o.payment!=='已付款'||o.original===0)return null;
  if(Object.hasOwn(i,'sourceAmount'))return i.sourceAmount;
  const weights=o.items.map(x=>x.price*x.quantity);
  if(o.items.some(x=>typeof x.price!=='number'||typeof x.quantity!=='number')||weights.some(x=>!Number.isFinite(x)||x<0))return null;
  const sum=weights.reduce((a,b)=>a+b,0),index=o.items.indexOf(i);
  if(sum<=0||index<0)return null;
  const before=weights.slice(0,index).reduce((a,b)=>a+b,0);
  const cents=Math.round(o.original*100);
  return (Math.round(cents*(before+weights[index])/sum)-Math.round(cents*before/sum))/100;
}
export function itemAmount(o,i) {
  if(i.override!==undefined && i.override!=='')return Number(i.override);
  return allocatedAmount(o,i);
}
export const effectiveAmount = o => Math.round(o.items.reduce((n,i)=>n+(itemAmount(o,i)??0),0)*100)/100;

// Allocate against the original basket before removing any lines. Re-splitting
// a partial order must keep the original rounding, even on the last cent.
function selectOrder(o,codes){
  const items=o.items.filter(i=>codes.has(skuKey(i)));
  if(!items.length)return null;
  if(items.length===o.items.length)return o;
  const dropped=[...orderCodes(o)].filter(s=>!codes.has(s));
  const omittedSkus=(o.omittedSkus||[]).concat(dropped);
  return {...o,omittedSkus,sourceSubtotal:sourceSubtotal(o),
    items:items.map(i=>({...i,sourceAmount:allocatedAmount(o,i)}))};
}
export function selectSalesSkus(orders,codes){
  return orders.map(o=>selectOrder(o,codes)).filter(Boolean);
}
// Excluding a saved group is reversible. Neither its saved amounts nor a
// separate in-progress edit is overwritten when the selection changes.
export function activeSalesOrders(batch,snapshot=true){
  const orders=snapshot?(batch.savedOrders??batch.orders):batch.orders;
  if(!batch.excludedSkus?.length)return orders;
  const excluded=new Set(batch.excludedSkus);
  const codes=new Set(orders.flatMap(o=>o.items.map(skuKey)).filter(s=>!excluded.has(s)));
  return selectSalesSkus(orders,codes);
}

export function salesTotals(orders){
  const skus=new Map();let total=0,pending=0;
  for(const o of orders.filter(o=>!isCancelled(o)))for(const i of o.items){
    const a=itemAmount(o,i);const key=skuKey(i);
    const entry=skus.get(key)||{sku:key,names:[],amount:0,pending:0};
    if(i.name&&!entry.names.includes(i.name))entry.names.push(i.name);
    if(a===null){entry.pending++;pending++;}else{entry.amount=Math.round((entry.amount+a)*100)/100;total=Math.round((total+a)*100)/100;}skus.set(key,entry);
  }
  return {total,pending,skus:[...skus.values()].sort((a,b)=>a.sku.localeCompare(b.sku))};
}
function skuSummary(stats){
  return `<table class="sales-sku-table"><thead><tr><th>品名</th><th>貨號</th><th>金額</th><th>待補填列數</th></tr></thead><tbody>${stats.skus.map(s=>`<tr><td>${s.names.map(esc).join('<br>')||'未提供品名'}</td><td>${esc(s.sku)}</td><td>${s.amount.toLocaleString('zh-TW',{minimumFractionDigits:0,maximumFractionDigits:0})}</td><td>${s.pending}</td></tr>`).join('')}</tbody></table>`;
}
// Multiple rows for one SKU may be different teams or quantities.
const productFacts = i => [String(i.sku??'').trim(), i.name??'', i.spec??'', i.price, i.quantity];
function orderFacts(o) {
  const lines = o.items.map(productFacts);
  // Reordering rows alone does not change the contents of the download.
  return [o.status, o.payment, o.original, lines.map(v => JSON.stringify(v)).sort()];
}
// A raw download has no manual amounts. Only compare them when reconciling
// an existing draft, keeping an explicit zero distinct from an unfilled line.
function draftAmounts(order){
  return order.items.map(i=>JSON.stringify([...productFacts(i),
    i.override==null||i.override===''?null:Number(i.override),itemAmount(order,i)])).sort().join('\n');
}
export function diffReasons(old, incoming) {
  const fields = ['訂單狀態','付款狀態','訂單金額','商品明細'];
  const previous = orderFacts(old), next = orderFacts(incoming);
  const reasons=fields.filter((_,i) => JSON.stringify(previous[i]) !== JSON.stringify(next[i]));
  if(!reasons.length&&(old.omittedSkus||incoming.omittedSkus)){
    const allocations=o=>o.items.map(i=>JSON.stringify([...productFacts(i),allocatedAmount(o,i)])).sort();
    if(JSON.stringify(allocations(old))!==JSON.stringify(allocations(incoming)))reasons.push('商品分攤金額');
  }
  return reasons;
}
export function salesHistory(batches,exceptId){
  const history = new Map();
  for(const b of batches) {
    if (!b.savedAt || (exceptId != null && b.id === exceptId)) continue;
    for(const o of activeSalesOrders(b)) {
      const key = String(o.id).trim();
      if (!history.has(key)) history.set(key, []);
      history.get(key).push({b,o});
    }
  }
  return history;
}
// A new download may redistribute an unchanged order total. Never combine
// shares from different allocations, or substitute a manual receipt here.
function splitAmountsChanged(order,matches){
  if(order.payment!=='已付款'||!order.original)return false;
  const shares=new Map(),subtotal=sourceSubtotal(order);
  for(const part of [order,...matches.map(m=>m.o)]){
    if(sourceSubtotal(part)!==subtotal)return true;
    const amounts=new Map();
    for(const i of part.items){
      const value=allocatedAmount(part,i),code=skuKey(i);
      if(value===null)return true;
      amounts.set(code,(amounts.get(code)||0)+Math.round(value*100));
    }
    for(const [code,value] of amounts){
      if(shares.has(code)&&shares.get(code)!==value)return true;
      shares.set(code,value);
    }
  }
  const sum=[...shares.values()].reduce((a,b)=>a+b,0),total=Math.round(order.original*100);
  const complete=shares.size===orderCodes(order).size+(order.omittedSkus?.length||0);
  return complete?sum!==total:Math.abs(sum)>Math.abs(total);
}
// Only an intentional split can release part of an order ID. A changed
// download (different SKU set, payment, status or total) still needs review.
export function matchSalesOrder(o,history){
  const matches=history.get(String(o.id).trim())||[];
  if(!matches.length)return {fresh:o,links:[]};
  const whole=reason=>({links:matches.map(m=>({...m,incoming:o})),duplicate:matches.length>1,reason});
  if(!o.omittedSkus&&!matches.some(m=>m.o.omittedSkus))return whole();
  const basket=order=>JSON.stringify([...orderCodes(order),...(order.omittedSkus||[])].sort());
  if(matches.some(m=>basket(m.o)!==basket(o)))return whole('貨號組合有變動');
  if(matches.some(m=>m.o.original!==o.original||m.o.payment!==o.payment||m.o.status!==o.status))
    return whole('跨團訂單有變動');
  if(splitAmountsChanged(o,matches))return whole('商品分攤金額有變動');
  const wanted=orderCodes(o),remaining=new Set(wanted),links=[];
  let duplicate=false;
  for(const m of matches){
    const common=new Set([...orderCodes(m.o)].filter(code=>wanted.has(code)));
    if(!common.size)continue;
    for(const code of common)if(!remaining.delete(code))duplicate=true;
    links.push({...m,o:selectOrder(m.o,common),incoming:selectOrder(o,common)});
  }
  return {fresh:selectOrder(o,remaining),links,duplicate};
}
export function reviewSalesOrders(orders,batches,exceptId){
  return compareSalesHistory(orders,salesHistory(batches,exceptId),exceptId!=null);
}
function compareSalesHistory(orders,history,compareDraft=false){
  const fresh = [], repeated = [], changed = [];
  for(const o of orders) {
    const id = String(o.id).trim();
    const {fresh:part,links,duplicate,reason}=matchSalesOrder(o,history);
    if(part)fresh.push(part);
    if(!links.length)continue;
    const reasons = new Set();
    const refs = links.map(({b,o:old,incoming}) => {
      const differences=diffReasons(old,incoming);
      differences.forEach(f=>reasons.add(f));
      if(compareDraft&&!differences.length&&draftAmounts(old)!==draftAmounts(incoming))reasons.add('商品列計算或修正金額');
      return {batchId:b.id,name:b.name,row:old.row,amount:old.original,status:old.status,payment:old.payment,
        adjusted:old.items.some(i=>i.override!=null && i.override!=='')};
    });
    if(duplicate)reasons.add('有多筆舊紀錄');
    if(reason)reasons.add(reason);
    const entry = {id, row:o.row, amount:o.original, status:o.status, payment:o.payment,
      skus:[...new Set(links.flatMap(m=>m.incoming.items.map(skuKey)))], reasons:[...reasons], refs};
    (reasons.size ? changed : repeated).push(entry);
  }
  return {fresh,repeated,changed};
}

// A previous change notice belongs to the saved group it was compared
// against, not a later import that happens to use the same order ID.
export function activeSalesChanges(batch,batches){
  const changes=batch.review?.changed||[];
  return changes.filter(entry=>!entry.skus?.length||!entry.refs?.length||entry.refs.some(ref=>{
    const prior=batches.find(b=>b.id===ref.batchId);
    return !entry.skus.every(s=>prior?.excludedSkus?.includes(normalizeSku(s)));
  }));
}

function salesSkuGroups(orders){
  const groups=new Map();
  for(const order of orders){
    for(const code of orderCodes(order)){
      if(!groups.has(code))groups.set(code,{code,names:new Set(),lines:[],amount:0,pending:0,cancelled:0});
      const group=groups.get(code),part=selectOrder(order,new Set([code]));
      for(const i of part.items)if(i.name)group.names.add(i.name);
      const cancelled=isCancelled(part),{total,pending}=salesTotals([part]);
      group.lines.push({id:part.id,status:part.status,payment:part.payment,cancelled,total,pending,
        quantity:part.items.reduce((n,i)=>n+i.quantity,0)});
      group.amount+=Math.round(total*100);
      group.pending+=pending;
      if(cancelled)group.cancelled++;
    }
  }
  return [...groups.values()];
}

function chooseSalesSkus(orders,name,batches,batch){
  const groups=salesSkuGroups(orders);
  if(!groups.length)throw Error('這份檔案沒有可選的商品。');
  const history=salesHistory(batches,batch?.id),excluded=new Set(batch?.excludedSkus||[]);
  const cash=n=>n.toLocaleString('zh-TW',{maximumFractionDigits:2})+' 元';
  const dialog=document.createElement('dialog');
  dialog.className='order-check sales-sku-picker';
  dialog.setAttribute('aria-labelledby','sku-picker-title');
  const options=groups.map(({code,names,lines,amount,pending,cancelled},index)=>`
    <div class="sku-pick">
      <input type="checkbox" data-sales-sku="${index}" aria-label="${esc(code)}" ${excluded.has(code)?'':'checked'}>
      <details>
        <summary>
          <span><b>${esc(code)}</b><small>${esc([...names].join('、')||'未提供品名')}</small></span>
          <span>${lines.length-cancelled} 筆${cancelled?'<small>已取消 '+cancelled+' 筆</small>':''}</span>
          <span>${cash(amount/100)}${pending?'<small class="sales-warning">待補 '+pending+' 列</small>':''}<small data-sku-new class="sales-warning"></small></span>
        </summary>
        <div class="sku-order-lines">${lines.map(l=>`<div>
          <b>${esc(l.id)}</b><span>${esc(l.status)}／${esc(l.payment)}</span>
          <span>數量 ${esc(l.quantity)}</span><span>${l.cancelled?'不計入':cash(l.total)+(l.pending?'（待補 '+l.pending+' 列）':'')}</span>
        </div>`).join('')}</div>
      </details>
    </div>`).join('');
  dialog.innerHTML=`<form method="dialog">
    <header><h2 id="sku-picker-title">${batch?'調整計入貨號':'選擇匯入貨號'}</h2>
      <p>${esc(name)}</p>
      <div class="sku-tools"><span data-sku-count></span>
        <button type="button" class="secondary-button" data-sku-all>全部勾選</button>
        <button type="button" class="secondary-button" data-sku-none>全部取消</button>
      </div>
    </header>
    <div class="sku-pick-list">${options}</div>
    <footer><div aria-live="polite"><div data-sku-summary></div><small class="sales-warning" data-sku-note></small></div>
      <button value="cancel" class="secondary-button" autofocus>${batch?'取消':'取消匯入'}</button>
      <button value="apply" data-sales-sku-apply>${batch?'儲存變更':'確認匯入'}</button>
    </footer></form>`;
  const checks=[...dialog.querySelectorAll('[data-sales-sku]')],apply=dialog.querySelector('[data-sales-sku-apply]');
  const selected=()=>new Set(checks.filter(c=>c.checked).map(c=>groups[c.dataset.salesSku].code));
  let result;
  function refresh(){
    const codes=selected(),kept=selectSalesSkus(orders,codes);
    const review=batch?null:compareSalesHistory(kept,history);
    const counted=review?review.fresh:kept,{total,pending,skus}=salesTotals(counted);
    const count=counted.filter(o=>!isCancelled(o)).length;
    dialog.querySelector('[data-sku-count]').textContent=`已勾選 ${codes.size} / ${groups.length} 團`;
    dialog.querySelector('[data-sku-summary]').textContent=`${batch?'調整後':'本次新增'} ${count} 筆　合計 ${cash(total)}`;
    const notes=[];
    if(pending)notes.push('待補 '+pending+' 列');
    if(review){
      const skipped=new Set([...review.repeated,...review.changed].flatMap(row=>row.skus));
      const added=new Map(skus.map(s=>[s.sku,s.amount]));
      dialog.querySelectorAll('[data-sku-new]').forEach((note,index)=>{
        const code=groups[index].code;
        note.textContent=skipped.has(code)?'本次新增 '+cash(added.get(code)??0):'';
      });
      if(review.repeated.length)notes.push('重複 '+review.repeated.length+' 筆');
      if(review.changed.length)notes.push('待確認 '+review.changed.length+' 筆');
      apply.disabled=!codes.size;
      result=review;
    }else{
      const removed=groups.map(g=>g.code).filter(s=>!codes.has(s));
      const restored=[...codes].filter(s=>excluded.has(s));
      const check=compareSalesHistory(selectSalesSkus(orders,new Set(restored)),history);
      const conflicts=[...check.repeated,...check.changed];
      if(conflicts.length)notes.push('其他紀錄已有相同訂單，無法恢復：'+[...new Set(conflicts.flatMap(r=>r.skus))].join('、'));
      const dropped=removed.filter(s=>!excluded.has(s));
      apply.disabled=!!conflicts.length||(!dropped.length&&!restored.length);
      result={removed,dropped,restored,total};
    }
    dialog.querySelector('[data-sku-note]').textContent=notes.join(' · ');
  }
  dialog.onchange=refresh;
  const toggle=checked=>{for(const input of checks)input.checked=checked;refresh();};
  dialog.querySelector('[data-sku-all]').onclick=()=>toggle(true);
  dialog.querySelector('[data-sku-none]').onclick=()=>toggle(false);
  refresh();
  return new Promise(resolve=>{
    dialog.onclose=()=>{
      dialog.remove();
      resolve(dialog.returnValue==='apply'&&!apply.disabled?result:null);
    };
    document.body.append(dialog);dialog.showModal();
  });
}

function reviewDraft(batch,review,batches){
  const dialog=document.createElement('dialog');
  dialog.className='order-check sales-save-review';
  dialog.setAttribute('aria-labelledby','draft-review-title');
  const byId=new Map(batch.orders.map(o=>[String(o.id).trim(),o]));
  const sources=new Map();
  const sourceFor=id=>{
    if(!sources.has(id)){
      const source=batches.find(b=>b.id===id);
      const date=new Date(source.savedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'});
      sources.set(id,{source,date,orders:new Map(activeSalesOrders(source).map(o=>[String(o.id).trim(),o]))});
    }
    return sources.get(id);
  };
  const number=n=>Number(n).toLocaleString('zh-TW');
  const stats=salesTotals(review.fresh);
  const groups=[['fresh','新訂單'],['repeated','完全重複'],['changed','有差異']];
  const links=[];
  function amounts(order,showItems){
    const pending=order.items.filter(i=>itemAmount(order,i)===null).length;
    const calculated=isCancelled(order)?'已取消，不計入':
      '計算 '+number(effectiveAmount(order))+(pending?'（待補 '+pending+' 列）':'');
    const items=showItems?order.items.map(i=>{
      const amount=itemAmount(order,i);
      const manual=i.override!=null&&i.override!=='';
      return '<small>'+esc([i.sku,i.name,i.spec].filter(Boolean).join(' · '))+' × '+esc(i.quantity)+
        '　'+(manual?'手填 ':'')+(amount===null?'待補填':number(amount))+'</small>';
    }).join(''):'';
    return esc(order.status)+'／'+esc(order.payment)+'　官網 '+number(order.original)+'　'+calculated+items;
  }
  function renderEntry(entry,group){
    const changed=group==='changed',id=String(entry.id).trim(),order=group==='fresh'?entry:selectOrder(byId.get(id),new Set(entry.skus));
    const skus=[...new Set(order.items.map(i=>i.sku))].join('、');
    const reasons=changed?'<strong>'+esc(entry.reasons.join('、'))+'</strong>':'';
    const refs=(entry.refs||[]).map(ref=>{
      const {source,date,orders}=sourceFor(ref.batchId);
      const index=links.push({source,id})-1;
      const name=[source.name,source.sourceName!==source.name?source.sourceName:'',source.sheet].filter(Boolean).join(' / ');
      const edit=changed&&!isCancelled(orders.get(id))?'<button type="button" class="secondary-button" data-origin="'+index+'" data-edit-origin>修改原紀錄</button>':'';
      return '<div class="draft-origin"><div><b>原紀錄　'+esc(name)+'</b>　第 '+esc(ref.row??'？')+' 列 · 儲存於 '+esc(date)+(source.modifiedSinceSave?'（另有修改草稿）':'')+
        '<div>'+amounts(orders.get(id),changed)+'</div></div><div class="draft-links"><button type="button" class="secondary-button" data-origin="'+index+'">查看原紀錄</button>'+edit+'</div></div>';
    }).join('');
    return '<article class="order-diff"><b>'+esc(id)+'</b>　'+esc(skus)+reasons+
      '<div>本次　第 '+esc(order.row??'？')+' 列　'+amounts(order,changed)+'</div>'+refs+'</article>';
  }
  const fresh=review.fresh.length,cancelled=review.fresh.filter(isCancelled).length;
  const summary=fresh?'只新增 '+fresh+' 筆'+(cancelled?'（含取消 '+cancelled+' 筆）':'')+'，合計 '+number(stats.total)+' 元'+(stats.pending?'，待補 '+stats.pending+' 列':'')+'。原草稿和舊紀錄不變。':
    '沒有新訂單，不重複儲存。原草稿和舊紀錄不變。';
  const created=batch.created?' · 建立於 '+esc(batch.created):'';
  dialog.innerHTML='<form method="dialog"><header><h2 id="draft-review-title">儲存前核對訂單</h2><p>'+esc(batch.name)+created+'</p>'+
    '<div class="order-counts">'+groups.map(([key,label])=>'<button type="button" data-review-group="'+key+'" '+
      (review[key].length?'':'disabled')+'>'+label+'<b>'+review[key].length+'</b></button>').join('')+'</div>'+
    '<input type="search" aria-label="搜尋核對清單" placeholder="搜尋訂單編號、貨號或原紀錄"></header>'+
    '<div class="draft-comparison"></div><footer><span>'+summary+'</span>'+
    '<button value="cancel" autofocus class="secondary-button">返回草稿</button>'+
    (fresh?'<button data-save-fresh value="new">只儲存新訂單</button>':'<button value="done">完成，不新增</button>')+'</footer></form>';
  const list=dialog.querySelector('.draft-comparison'),search=dialog.querySelector('input');
  const tabs=dialog.querySelectorAll('[data-review-group]');
  function filter(){
    const term=search.value.trim().toLowerCase();
    for(const row of list.querySelectorAll('article'))row.hidden=!row.textContent.toLowerCase().includes(term);
    list.querySelector('p').hidden=!!list.querySelector('article:not([hidden])');
    list.scrollTop=0;
  }
  function show(key){
    for(const tab of tabs)tab.setAttribute('aria-pressed',String(tab.dataset.reviewGroup===key));
    links.length=0;
    list.innerHTML=review[key].map(row=>renderEntry(row,key)).join('')+'<p>沒有符合的訂單。</p>';
    filter();
  }
  for(const tab of tabs)tab.onclick=()=>show(tab.dataset.reviewGroup);
  search.oninput=filter;
  search.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
  let origin;
  list.onclick=e=>{
    const link=e.target.closest('[data-origin]');
    if(link){origin={...links[Number(link.dataset.origin)],edit:link.hasAttribute('data-edit-origin')};dialog.close('origin');}
  };
  show(review.changed.length?'changed':'repeated');
  return new Promise(resolve=>{
    dialog.onclose=()=>{
      dialog.remove();
      resolve({origin,saveFresh:fresh>0&&dialog.returnValue==='new',done:!fresh&&dialog.returnValue==='done'});
    };
    document.body.append(dialog);dialog.showModal();
  });
}
export function salesReviewDetails(entry) {
  const line = (name,row,status,payment,amount) =>
    esc(name)+'（第 '+esc(row??'？')+' 列）　'+esc(status)+'／'+esc(payment)+'　'+esc(Number(amount).toLocaleString('zh-TW'));
  const old = entry.refs.map(ref => '<div>'+line(ref.name,ref.row,ref.status,ref.payment,ref.amount)+
    (ref.adjusted ? '　已手動補填' : '')+'</div>').join('');
  return '<article class="order-diff"><b>'+esc(entry.id)+'</b>　'+esc(entry.skus.join('、'))+
    '<strong>'+esc(entry.reasons.join('、') || '內容相同')+'</strong><div>'+
    line('本次',entry.row,entry.status,entry.payment,entry.amount)+'</div>'+old+'</article>';
}
function checkImport(review, fileName) {
  const {fresh,repeated,changed}=review;
  if(!repeated.length&&!changed.length) return Promise.resolve(true);
  const dialog=document.createElement('dialog');
  dialog.className='order-check sales-import-review';
  dialog.setAttribute('aria-labelledby','order-check-title');
  const group=(label,rows,open)=>rows.length
    ? '<details '+(open?'open':'')+'><summary>'+label+'（'+rows.length+'）</summary>'+rows.map(salesReviewDetails).join('')+'</details>' : '';
  const canImport=fresh.length || changed.length;
  const action=fresh.length?'帶入 '+fresh.length+' 筆新單'+(changed.length?'，保留待確認清單':''):'只保留待確認清單';
  dialog.innerHTML='<form method="dialog"><header><small>銷售計算　／　匯入核對</small><h2 id="order-check-title">這份檔案有算過的訂單</h2><p>'+esc(fileName)+'</p></header>'+
    '<div class="order-counts">'+[['新增',fresh],['重複',repeated],['待確認',changed]].map(([label,items])=>'<div>'+label+'<b>'+items.length+'</b></div>').join('')+'</div>'+
    '<p>依訂單編號與貨號核對。同單跨團只新增尚未計入的貨號，舊單和手動補填金額維持原樣。</p>'+
    (changed.length?'<p class="sales-warning">狀態、金額或商品有變動的訂單另列待確認。請核對原始檔後再計獎。</p>':'')+
    group('待確認',changed,true)+group('內容相同',repeated,false)+
    '<footer><button type="submit" class="secondary-button" value="cancel" autofocus>'+(canImport?'取消匯入':'全部重複，關閉')+'</button>'+
    (canImport?'<button type="submit" value="new" data-confirm-fresh>'+action+'</button>':'')+'</footer></form>';
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{const approved=dialog.returnValue==='new';dialog.remove();resolve(approved);},{once:true});
    document.body.append(dialog);dialog.showModal();
  });
}
function importNote(batch,batches) {
  const review=batch?.review;
  if(!review) return '';
  const changed=activeSalesChanges(batch,batches);
  return '<details class="order-note"><summary>匯入核對　已略過 '+review.repeated.length+' 筆重複，待確認 '+changed.length+
    ' 筆（未計入此檔）</summary>'+changed.map(salesReviewDetails).join('')+
    (review.changed.length>changed.length?'<p>原紀錄已排除 '+(review.changed.length-changed.length)+' 筆，未自動補入本檔。</p>':'')+
    (review.repeated.length ? '<p>已略過的訂單編號　'+review.repeated.map(row=>esc(row.id)).join('、')+'</p>' : '')+'</details>';
}
export const splitGroupCodes=value=>[...new Set(String(value||'').split(/[、,，;；\n]+/).map(s=>s.trim()).filter(Boolean))];
const validDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
function groupCodes(batch){
  const codes=new Set();
  for(const o of activeSalesOrders(batch))if(!isCancelled(o))for(const i of o.items){
    const sku=String(i.sku??'').trim();
    if(sku&&sku!=='未提供貨號')codes.add(sku);
  }
  return [...codes];
}
function postingRow(entry={}){
  return `<div class="sales-posting-row">
    <label>實際入帳日<input type="date" data-posting-day value="${esc(entry.date)}"></label>
    <label>當日入帳團號<input data-posting-codes autocomplete="off" placeholder="可填多個，用逗號分開" value="${esc((entry.codes||[]).join('、'))}"></label>
    <button type="button" data-posting-remove class="secondary-button" aria-label="移除此行標記">移除</button>
  </div>`;
}
function postingEditor(batch,draft){
  const rows=draft??batch.postings??[];
  const codes=groupCodes(batch);
  return `<div class="sales-postings" data-posting-id="${esc(batch.id)}">
    <details ${!rows.length||draft?'open':''} data-posting-editor>
    <summary>${batch.postings?.length?batch.postings.map(r=>`<span>${esc(r.date)}　${esc(r.codes.join('、'))}</span>`).join('')+'<small>編輯入帳標記</small>':'標記實際入帳'}</summary>
    <div data-posting-list>${rows.length?rows.map(postingRow).join(''):postingRow()}</div>
    <div class="sales-posting-tools">
      <details><summary>從 ${codes.length} 個貨號選取</summary><div class="posting-picks">
        ${codes.map(s=>`<button type="button" class="secondary-button" data-pick-code="${esc(s)}">${esc(s)}</button>`).join('')||'本份無可選貨號，可直接填寫。'}
      </div></details>
      <button type="button" class="secondary-button" data-posting-add>＋ 另一天</button>
      <button type="button" data-posting-save>儲存入帳標記</button>
    </div>
    </details>
    <small role="status" data-posting-message></small>
  </div>`;
}
function readPostings(box){
  return [...box.querySelectorAll('.sales-posting-row')].map(row=>({
    date:row.querySelector('[data-posting-day]').value,
    codes:splitGroupCodes(row.querySelector('[data-posting-codes]').value)
  }));
}
function postingNotice(box,batch,lead){
  const rows=readPostings(box), known=new Set(groupCodes(batch));
  const unmatched=[...new Set(rows.flatMap(r=>r.codes).filter(s=>!known.has(s)))];
  const message=box.querySelector('[data-posting-message]');
  message.textContent=[lead,unmatched.length?'本份查無 '+unmatched.join('、')+'，請核對。未自動改貨號。':''].filter(Boolean).join('　');
  message.classList.toggle('sales-warning',!!unmatched.length);
  const index=Number(box.dataset.activeRow)||0;
  for(const button of box.querySelectorAll('[data-pick-code]')){
    button.setAttribute('aria-pressed',String(rows[index]?.codes.includes(button.dataset.pickCode)??false));
  }
}

function readBatches(raw){
  const records=JSON.parse(raw??'[]');
  if(!Array.isArray(records))throw Error('銷售紀錄格式錯誤');
  for(const batch of records){
    if(batch.savedAt&&!batch.savedOrders)batch.savedOrders=structuredClone(batch.orders);
  }
  return records;
}

export function initSalesCalculation({onBatchesChange,onChange,getStore=()=>localStorage}={}) {
  const root=document.querySelector('#salesView'); if(!root)return;
  let batches=[]; let active='';
  const status=root.querySelector('[data-sales-status]');
  let lastStored, pendingWrites=0, session=0;
  const failures=new Map();
  const version=store=>store?.salesVersion??store?.getItem(STORE);
  let editorOpen=false, viewedId='';
  const detail=root.querySelector('[data-sales-record-detail]');
  detail.id='sales-record-detail';
  function syncDetailButtons(){
    root.querySelectorAll('[data-sales-record-view]').forEach(button=>{
      const open=button.dataset.salesRecordView===viewedId;
      button.textContent=open?'收起明細':'查看明細';
      button.setAttribute('aria-expanded',String(open));
      button.setAttribute('aria-controls',detail.id);
    });
  }
  function closeDetail(){viewedId='';detail.hidden=true;syncDetailButtons();}
  const current=()=>batches.find(b=>b.id===active);
  function showSavedState(){
    const label=root.querySelector('[data-sales-saved-at]');
    const batch=current();
    label.classList.toggle('sales-warning',failures.has(active));
    if(!batch)label.textContent='';
    else if(failures.has(active))label.textContent=failures.get(active);
    else if(pendingWrites)label.textContent='正在寫入本機…';
    else if(batch.savedAt)label.textContent='最後手動儲存：'+new Date(batch.savedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})+(batch.modifiedSinceSave?'（另有本機草稿，未更新正式紀錄）':'');
    else label.textContent='草稿已存於本機，尚未列入已儲存紀錄。';
  }
  async function save(batch,{remove=false,auto=false,keepEdits=true}={}){
    const store=getStore(), token=session;
    pendingWrites++;
    if(!auto)root.inert=true;
    status.textContent='正在寫入本機…';
    showSavedState();
    try {
      if(!store||window.longbroReadOnlyMode)throw Error('請先使用管理帳號登入。');
      const unchanged=()=>token===session&&getStore()===store&&version(store)===lastStored;
      if(!unchanged())throw Error('其他分頁已更改銷售紀錄。請先匯出本頁內容，再重新載入核對。');
      if(store.saveBatch){
        // Keep a separate saved copy only when a draft differs from it.
        const same=batch.savedAt&&JSON.stringify(batch.savedOrders)===JSON.stringify(batch.orders);
        const row=same?{...batch,savedOrders:undefined}:batch;
        await store.saveBatch(batch.id,remove?null:JSON.stringify(row),unchanged);
      }else{
        store.setItem(STORE,JSON.stringify(batches));
      }
      if(token!==session)return false;
      lastStored=version(store);
      failures.delete(batch.id);
      status.textContent=auto?'草稿已存於本機。':'已儲存於本機。';
    }catch(error){
      if(token===session){
        status.textContent='保存失敗：'+storageFailure(error);
        if(keepEdits)failures.set(batch.id,'本次變更尚未儲存。請先匯出 Excel 備份，或重試儲存。');
      }
      return false;
    }finally{
      if(token===session){
        pendingWrites--;
        if(!auto)root.inert=false;
        showSavedState();
      }
    }
    try {onChange?.();}catch{root.querySelector('[data-cloud-status]').textContent='本機已儲存，未啟動雲端同步。請按「立即同步」重試。';}
    return true;
  }
  window.addEventListener('beforeunload',event=>{
    if(pendingWrites||failures.size){event.preventDefault();event.returnValue=true;}
  });
  const postingDrafts=new Map();
  const recordList=root.querySelector('[data-sales-records]');
  function postingChanged(box,batch){
    postingDrafts.set(batch.id,readPostings(box));
    postingNotice(box,batch,'尚未儲存');
  }
  recordList.addEventListener('focusin',event=>{
    const row=event.target.closest('.sales-posting-row');
    if(!row)return;
    const box=row.closest('[data-posting-id]');
    box.dataset.activeRow=[...box.querySelectorAll('.sales-posting-row')].indexOf(row);
    const selected=row.querySelector('[data-posting-codes]');
    for(const b of box.querySelectorAll('[data-pick-code]')){
      b.setAttribute('aria-pressed',String(splitGroupCodes(selected.value).includes(b.dataset.pickCode)));
    }
  });
  recordList.addEventListener('input',event=>{
    const box=event.target.closest('[data-posting-id]');if(!box)return;
    const b=batches.find(b=>b.id===box.dataset.postingId);
    if(b)postingChanged(box,b);
  });
  recordList.addEventListener('click',async event=>{
    const button=event.target.closest('button'),box=button?.closest('[data-posting-id]');
    if(!box||window.longbroReadOnlyMode)return;
    const batch=batches.find(b=>b.id===box.dataset.postingId);
    if(!batch)return;
    const list=box.querySelector('[data-posting-list]');
    const data=button.dataset;
    if(data.postingAdd!=null){
      list.insertAdjacentHTML('beforeend',postingRow());
      list.lastElementChild.querySelector('input').focus();
    }else if(data.postingRemove!=null){
      const target=button.closest('.sales-posting-row');
      if([...target.querySelectorAll('input')].some(f=>f.value)&&!window.confirm('移除這行入帳標記？儲存後才生效，原訂單不變。'))return;
      target.remove();
      if(!list.children.length)list.innerHTML=postingRow();
      box.dataset.activeRow=0;
    }else if(data.pickCode!=null){
      const row=list.children[Number(box.dataset.activeRow)||0]||list.firstElementChild;
      const field=row.querySelector('[data-posting-codes]'),codes=new Set(splitGroupCodes(field.value));
      if(codes.has(data.pickCode))codes.delete(data.pickCode);else codes.add(data.pickCode);
      field.value=[...codes].join('、');
    }else if(data.postingSave!=null){
      const entries=readPostings(box).filter(r=>r.date||r.codes.length);
      if(entries.some(r=>!validDate(r.date)||!r.codes.length)){
        postingNotice(box,batch,'每行都要填入帳日和團號。');return;
      }
      if(new Set(entries.map(r=>r.date)).size!==entries.length){
        postingNotice(box,batch,'同一天請把團號填在同一行。');return;
      }
      const previous=batch.postings;
      batch.postings=entries;
      if(!await save(batch,{keepEdits:false})){
        batch.postings=previous;postingNotice(box,batch,status.textContent);return;
      }
      postingDrafts.delete(batch.id);
      box.insertAdjacentHTML('afterend',postingEditor(batch));
      postingNotice(box.nextElementSibling,batch,'已儲存入帳標記，未新增收入。');
      box.remove();
      onBatchesChange?.(batches);
      return;
    }else return;
    postingChanged(box,batch);
  });
  const editorOrders=()=>current()?activeSalesOrders(current(),false):[];
  const filtered=()=>editorOrders().filter(o=>!isCancelled(o));
  function render(){
    root.querySelector('[data-sales-editor]').hidden=!editorOpen||!current();
    root.querySelector('[data-sales-history]').innerHTML='<option value="">選擇紀錄</option>'+batches.map(b=>`<option value="${esc(b.id)}" ${b.id===active?'selected':''}>${b.savedAt?'已儲存':'草稿'}｜${esc(b.name)} — ${esc(b.created)}</option>`).join('');
    const rows=filtered(), stats=salesTotals(rows), total=stats.total;
    const cancelled=editorOrders().filter(isCancelled).length;
    const legacy=rows.some(o=>o.items.some(i=>typeof i.price!=='number'));
    const differences=rows.filter(o=>o.payment==='已付款'&&Math.abs(orderDifference(o))>0.005);
    const expanded=root.querySelector('[data-sales-skus]')?.open||false;
    root.querySelector('[data-sales-summary]').innerHTML=`<div class="sales-total"><span>該表商品合計${stats.pending?'（待補填未計入）':''}</span><strong>${total.toLocaleString('zh-TW')}</strong></div><p>保留訂單 ${rows.length} 筆　已取消 ${cancelled} 筆　未付款 ${rows.filter(o=>o.payment==='未付款').length} 筆　待補填商品 ${stats.pending} 列</p>${legacy?'<p class="sales-warning">舊版紀錄缺少商品價格與顧客資料，請重新匯入原始 Excel。舊版訂單修正金額保留在備註提示，需按商品列重新分配。</p>':''}<details data-sales-skus ${expanded?'open':''}><summary>展開各貨號金額（${stats.skus.length} 種）</summary>${skuSummary(stats)}</details><p>已付款商品原價加總與官網訂單金額不同：${differences.length} 筆${differences.length?'（請核對下方差額）':''}</p>`;
    if(current()?.review) root.querySelector('[data-sales-summary]').insertAdjacentHTML('afterbegin',importNote(current(),batches));
    const unpaidOnly=root.querySelector('[data-sales-unpaid]').checked;
    root.querySelector('[data-sales-items]').innerHTML=rows.filter(o=>!unpaidOnly||needsSalesReview(o)).flatMap(o=>o.items.map(i=>{
      const amount=itemAmount(o,i),diff=orderDifference(o);
      const field=(label,value)=>`<div class="sales-item-field"><span>${label}</span><div>${esc(value)}</div></div>`;
      return `<article class="sales-item-card ${o.original===0?'sales-zero':''}">
        <header><strong>${esc(i.sku)} · ${esc(i.spec)}</strong><span>${esc(o.status)}／${esc(o.payment)}</span></header>
        <div class="sales-item-name">${esc(i.name)}</div>
        <div class="sales-item-grid">
          ${field('訂單編號',o.id)}${field('顧客姓名',o.customer??'待重新匯入')}${field('團拆暱稱',o.nickname??'待重新匯入')}
          ${field('商品價格',i.price===undefined?'待重新匯入':i.price.toLocaleString('zh-TW'))}${field('數量',i.quantity)}${field('官網分攤金額（本列）',allocatedAmount(o,i)===null?'待補填':allocatedAmount(o,i).toLocaleString('zh-TW'))}
        </div>
        <div class="sales-item-calculation">
          <label>本列修正後金額<input aria-label="${esc(o.id)} 商品列 ${i.row} 修正後金額" data-order="${esc(o.id)}" data-item="${i.row}" data-field="override" type="number" step="0.01" value="${esc(i.override??'')}" placeholder="${allocatedAmount(o,i)!==null?'未填採官網分攤金額':'請填本列商品總額'}"></label>
          ${field('本列計算金額',amount===null?'待補填':amount.toLocaleString('zh-TW'))}${field('原價與官網差額（整張）',diff===null?'待重新匯入':diff.toLocaleString('zh-TW'))}
        </div>
        <small>來源列 ${i.row}　官網整張訂單總額：${o.original.toLocaleString('zh-TW')}（僅供核對，不逐列加總）${o.original===0?'　原始零元':''}</small>${o.override!==''?`<p>舊版訂單修正：${esc(o.override)}（待按商品分配）</p>`:''}
      </article>`;
    })).join('')||'<p>目前沒有符合條件的訂單。</p>';
    root.querySelector('[data-sales-export]').disabled=!current();root.querySelector('[data-sales-copy]').disabled=!current();root.querySelector('[data-sales-save]').disabled=!current()||!editorOpen;
    showSavedState();
    root.querySelector('[data-sales-editor-title]').textContent=editorOpen&&current()?.savedAt?'銷售計算控台｜修改紀錄':'銷售計算控台';
    root.querySelector('[data-sales-save]').textContent=current()?.savedAt?'儲存修改':'儲存紀錄';
    root.querySelector('[data-sales-records]').innerHTML=batches.filter(b=>b.savedAt).slice().reverse().map(b=>{
      const s=salesTotals(activeSalesOrders(b));
      return `<article class="sales-item-card"><header><strong>${esc(b.name)}</strong><span>${esc(new Date(b.savedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}))}</span></header><p>已儲存合計：<strong>${s.total.toLocaleString('zh-TW')}</strong>　貨號 ${s.skus.length} 種　待補填 ${s.pending} 列${b.modifiedSinceSave?'　另有未儲存修改':''}</p><div class="sales-record-actions"><button type="button" class="secondary-button" data-sales-record-view="${esc(b.id)}">查看明細</button><button type="button" data-sales-record-edit="${esc(b.id)}">修改</button><button type="button" class="secondary-button" data-sales-record-delete="${esc(b.id)}">刪除</button><button type="button" class="secondary-button" data-sales-record-rename="${esc(b.id)}">修改名稱</button></div></article>`;
    }).join('')||'<p>尚無已儲存紀錄。填寫完成後按上方「儲存紀錄」。</p>';
    for(const button of root.querySelectorAll('[data-sales-record-view]')){
      const batch=batches.find(b=>b.id===button.dataset.salesRecordView);
      if(batch?.review) button.parentElement.insertAdjacentHTML('beforebegin',importNote(batch,batches));
      if(batch?.savedOrders.length){
        button.insertAdjacentHTML('afterend',`<button type="button" class="secondary-button" data-sales-record-skus="${esc(batch.id)}">調整貨號</button>`);
        if(batch.excludedSkus?.length)button.parentElement.insertAdjacentHTML('beforebegin',
          '<p class="sales-warning">已排除：'+esc(batch.excludedSkus.join('、'))+'</p>');
      }
      if(batch?.sourceDraftId&&batches.some(b=>b.id===batch.sourceDraftId&&!b.savedAt)){
        button.parentElement.insertAdjacentHTML('beforeend','<button type="button" class="secondary-button" data-sales-record-edit="'+esc(batch.sourceDraftId)+'">查看原草稿</button>');
      }
      if(batch){
        button.parentElement.insertAdjacentHTML('beforebegin',postingEditor(batch,postingDrafts.get(batch.id)));
        postingNotice(button.parentElement.previousElementSibling,batch,postingDrafts.has(batch.id)?'尚未儲存':'');
      }
    }
    const detailButton=[...root.querySelectorAll('[data-sales-record-view]')].find(button=>button.dataset.salesRecordView===viewedId);
    if(detailButton)detailButton.closest('article').after(detail);
    else root.querySelector('.sales-record-panel').append(detail);
    syncDetailButtons();
    onBatchesChange?.(batches);
  }
  root.querySelector('[data-sales-file]').addEventListener('change',async event=>{
    const file=event.target.files[0],token=session;if(!file||!getStore()||window.longbroReadOnlyMode)return;
    try {
      const draft=editorOpen&&current();
      const {sheet:sheetName,orders,recovery}=await readSalesFile(file,window.XLSX,draft);
      if(token!==session)return;
      if(recovery){
        if(!editorOpen||current()!==draft||draft.savedAt)throw Error('草稿已變動，請重新核對。');
        if(!recovery.changed){status.textContent='草稿金額與備份相同，未重複匯入。';return;}
        const before=salesTotals(draft.orders).total.toLocaleString('zh-TW');
        if(!window.confirm('從「'+file.name+'」還原 '+recovery.changed+' 列修正金額到「'+draft.name+'」？\n合計：'+before+' → '+recovery.total.toLocaleString('zh-TW')+'，待補填 '+recovery.pending+' 列。\n只更新這份草稿，不新增訂單或變更已儲存紀錄。')){
          status.textContent='未還原，原有草稿不變。';return;
        }
        draft.orders=recovery.orders;draft.modifiedSinceSave=true;
        const stored=await save(draft);
        if(token!==session)return;
        render();
        if(stored)status.textContent='已還原草稿金額，請核對後按「儲存紀錄」。';
        return;
      }
      const review=await chooseSalesSkus(orders,file.name,batches);
      if(token!==session||window.longbroReadOnlyMode)return;
      if(!review||!await checkImport(review,file.name)){
        status.textContent='未匯入新資料，原有紀錄不變。';return;
      }
      if(token!==session||window.longbroReadOnlyMode)return;
      const id=crypto.randomUUID();
      const batch={id,name:file.name,sheet:sheetName,created:new Date().toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}),orders:review.fresh};
      if(review.repeated.length||review.changed.length) {
        batch.review={changed:review.changed,repeated:review.repeated.map(({id,row,refs})=>({id,row,prior:refs[0].batchId}))};
      }
      batches.push(batch);
      active=id;editorOpen=true;closeDetail();
      const stored=await save(batch);
      if(token!==session)return;
      render();
      if(stored&&batch.review)status.textContent='已帶入 '+batch.orders.length+' 筆新訂單。核對後請按「儲存紀錄」。';
    }catch(error){status.textContent=error.message;}finally{event.target.value='';}
  });
  root.querySelector('[data-sales-history]').addEventListener('change',e=>{active=e.target.value;editorOpen=Boolean(active);closeDetail();render();});
  root.querySelector('[data-sales-unpaid]').addEventListener('change',render);
  root.addEventListener('change',e=>{
    const field=e.target.dataset.field;if(!field)return;
    const o=current()?.orders.find(o=>o.id===e.target.dataset.order);if(!o)return;
    const value=e.target.value;
    if(field==='override' && (e.target.validity.badInput || (value!==''&&!Number.isFinite(Number(value))))){status.textContent='請輸入有效金額。';return;}
    if(field==='override'){
      const item=o.items.find(i=>String(i.row)===e.target.dataset.item);if(!item)return;item.override=value;
    }else o[field]=value;
    current().modifiedSinceSave=true;save(current(),{auto:true});render();
  });
  function openEditor(batch,orderId){
    active=batch.id;editorOpen=true;closeDetail();
    const order=orderId&&batch.orders.find(o=>String(o.id).trim()===orderId);
    if(order&&!needsSalesReview(order))root.querySelector('[data-sales-unpaid]').checked=false;
    render();
    status.textContent=batch.savedAt?'已載入紀錄供修改，完成後按「儲存修改」。':'已載入原草稿。';
    const field=order&&[...root.querySelectorAll('[data-sales-items] [data-order]')].find(f=>f.dataset.order.trim()===orderId);
    if(field){
      field.closest('article').classList.add('matched-order');
      field.focus({preventScroll:true});
      field.scrollIntoView({block:'center'});
    }else root.querySelector('[data-sales-editor-title]').scrollIntoView({behavior:'smooth',block:'start'});
  }
  function openOrigin({source,id,edit}){
    if(edit){openEditor(source,id);return;}
    const view=[...recordList.querySelectorAll('[data-sales-record-view]')].find(b=>b.dataset.salesRecordView===source.id);
    if(!view)return;
    closeDetail();view.click();
    for(const row of detail.querySelectorAll('[data-detail-order]'))row.classList.toggle('matched-order',row.dataset.detailOrder.trim()===id);
    const target=detail.querySelector('.matched-order')||detail.querySelector('.panel-heading');
    const back=document.createElement('button');
    back.type='button';back.textContent='返回草稿核對';
    back.onclick=()=>root.querySelector('[data-sales-save]').click();
    target.prepend(back);
    target.scrollIntoView({block:'center'});
    status.textContent='已開啟原紀錄，草稿未變更。';
  }
  root.querySelector('[data-sales-save]').addEventListener('click',async()=>{
    const draft=current(),token=session;
    if(!draft||!editorOpen||window.longbroReadOnlyMode)return;
    let batch=draft;
    if(!draft.savedAt){
      const comparison=reviewSalesOrders(draft.orders,batches,draft.id);
      if(comparison.repeated.length||comparison.changed.length){
        const {origin,saveFresh,done}=await reviewDraft(draft,comparison,batches);
        if(token!==session||draft!==current()||draft.savedAt||window.longbroReadOnlyMode)return;
        if(origin){openOrigin(origin);return;}
        if(done){
          if(failures.has(draft.id)&&!await save(draft))return;
          active='';editorOpen=false;closeDetail();render();
          status.textContent='核對完成，沒有新增訂單。原草稿及舊紀錄均保留。';
          return;
        }
        if(!saveFresh){status.textContent='未新增紀錄，原草稿保留。';return;}
        if(failures.has(draft.id)&&!await save(draft))return;
        // Keep the original draft intact, including any corrections to old orders.
        batch={id:crypto.randomUUID(),name:draft.name+'（新訂單）',sourceName:draft.sourceName||draft.name,
          sheet:draft.sheet,created:new Date().toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}),
          orders:structuredClone(comparison.fresh),review:draft.review,sourceDraftId:draft.id};
        batches.push(batch);
      }
    }
    const previous={savedAt:batch.savedAt,modifiedSinceSave:batch.modifiedSinceSave,savedOrders:batch.savedOrders};
    batch.savedAt=new Date().toISOString();batch.modifiedSinceSave=false;batch.savedOrders=structuredClone(batch.orders);
    if(!await save(batch,{keepEdits:batch===draft})){
      if(token!==session)return;
      if(batch!==draft)batches=batches.filter(b=>b!==batch);
      else Object.assign(batch,previous);
      render();return;
    }
    active=batch.id;
    const pending=salesTotals(filtered()).pending;
    editorOpen=false;closeDetail();render();
    const outcome=batch===draft?'紀錄已儲存，已列在下方「已儲存紀錄」。':'已另存 '+batch.orders.length+' 筆新訂單，原草稿及舊紀錄均保留。';
    status.textContent=outcome+(pending?'仍有 '+pending+' 列待補填，已保留目前內容。':'');
    root.querySelector('.sales-record-panel').scrollIntoView({behavior:'smooth',block:'start'});
  });
  root.addEventListener('click',async event=>{
    const adjust=event.target.closest('[data-sales-record-skus]');
    if(adjust){
      const batch=batches.find(b=>b.id===adjust.dataset.salesRecordSkus),token=session;
      if(!batch?.savedAt||window.longbroReadOnlyMode)return;
      const selection=await chooseSalesSkus(batch.savedOrders,batch.name,batches,batch);
      if(!selection||token!==session||window.longbroReadOnlyMode)return;
      const {removed,dropped,restored,total}=selection;
      const manual=selectSalesSkus(batch.savedOrders,new Set(dropped)).filter(o=>!isCancelled(o))
        .flatMap(o=>o.items).filter(i=>i.override!=null&&i.override!=='').length;
      const before=salesTotals(activeSalesOrders(batch)).total;
      const message=['確認調整「'+batch.name+'」？',dropped.length?'排除：'+dropped.join('、'):'',
        restored.length?'恢復：'+restored.join('、'):'',
        '合計：'+before.toLocaleString('zh-TW')+' → '+total.toLocaleString('zh-TW')+' 元',
        manual?manual+' 列手填金額會留在原紀錄，重新匯入需再核對。':'',
        '保留原始訂單，不會變更已入帳的收入。'];
      if(!window.confirm(message.filter(Boolean).join('\n')))return;
      const previous=batch.excludedSkus;
      batch.excludedSkus=removed;
      if(!await save(batch,{keepEdits:false})){
        batch.excludedSkus=previous;
        if(token===session)window.alert(status.textContent);
        return;
      }
      closeDetail();render();
      status.textContent='已更新計入貨號，合計 '+total.toLocaleString('zh-TW')+' 元。';
      return;
    }
    const rename=event.target.closest('[data-sales-record-rename]');
    if(rename){
      const batch=batches.find(b=>b.id===rename.dataset.salesRecordRename);if(!batch)return;
      const input=window.prompt('請輸入紀錄名稱',batch.name);if(input===null)return;
      const name=input.trim();if(!name){status.textContent='紀錄名稱不能空白。';return;}
      const previousName=batch.name,previousSource=batch.sourceName;
      batch.sourceName=batch.sourceName||batch.name;batch.name=name;
      if(!await save(batch,{keepEdits:false})){batch.name=previousName;batch.sourceName=previousSource;render();return;}
      closeDetail();render();status.textContent='紀錄名稱已更新。';return;
    }
    const remove=event.target.closest('[data-sales-record-delete]');
    if(remove){
      const id=remove.dataset.salesRecordDelete,batch=batches.find(b=>b.id===id);if(!batch)return;
      if(!window.confirm(`確定刪除「${batch.name}」？\n這會刪除該筆已儲存紀錄及其草稿，無法復原。`))return;
      const previous=batches,previousActive=active;
      batches=batches.filter(b=>b.id!==id);
      if(active===id)active=batches.at(-1)?.id||'';
      const token=session;
      if(!await save(batch,{remove:true,keepEdits:false})){
        if(session===token){batches=previous;active=previousActive;render();}
        return;
      }
      postingDrafts.delete(id);
      closeDetail();render();
      status.textContent='紀錄已刪除。';return;
    }
    const edit=event.target.closest('[data-sales-record-edit]');
    if(edit){
      const batch=batches.find(b=>b.id===edit.dataset.salesRecordEdit);
      if(batch)openEditor(batch);
      return;
    }
    if(event.target.closest('[data-sales-detail-close]')){closeDetail();return;}
    const view=event.target.closest('[data-sales-record-view]');if(!view)return;
    if(viewedId===view.dataset.salesRecordView){closeDetail();return;}
    const batch=batches.find(b=>b.id===view.dataset.salesRecordView);if(!batch)return;
    const visibleOrders=activeSalesOrders(batch),s=salesTotals(visibleOrders);
    viewedId=batch.id;
    const line=(label,value)=>`<div class="sales-item-field"><span>${label}</span><div>${esc(value)}</div></div>`;
    detail.innerHTML=`<div class="panel-heading"><h3>${esc(batch.name)}｜已儲存明細</h3><button class="secondary-button" type="button" data-sales-detail-close>收起明細</button></div><p>合計 ${s.total.toLocaleString('zh-TW')}　待補填 ${s.pending} 列</p>${skuSummary(s)}<div class="sales-item-list">${visibleOrders.filter(o=>!isCancelled(o)).flatMap(o=>o.items.map(i=>`<article class="sales-item-card" data-detail-order="${esc(o.id)}"><header><strong>${esc(i.sku)} · ${esc(i.spec)}</strong><span>${esc(o.payment)}</span></header><p>${esc(i.name)}</p><div class="sales-item-grid">${line('訂單編號',o.id)}${line('顧客姓名',o.customer??'待重新匯入')}${line('團拆暱稱',o.nickname??'待重新匯入')}${line('商品價格',i.price??'待重新匯入')}${line('數量',i.quantity)}${line('官網分攤金額（本列）',allocatedAmount(o,i)??'待補填')}${line('官網總額（整張，僅供核對）',o.original)}${line('本列修正後金額',i.override??'')}${line('本列計算金額',itemAmount(o,i)??'待補填')}${line('來源列',i.row)}</div></article>`)).join('')}</div>`;
    view.closest('article').after(detail);detail.hidden=false;syncDetailButtons();
  });
  root.querySelector('[data-sales-copy]').addEventListener('click',async()=>{
    try{await navigator.clipboard.writeText(String(salesTotals(filtered()).total));status.textContent='已複製計算總額。';}catch{status.textContent='複製失敗，請手動複製上方總額。';}
  });
  root.querySelector('[data-sales-export]').addEventListener('click',()=>{
    try{
      const X=window.XLSX;if(!X)throw Error('Excel 元件尚未載入。');const wb=X.utils.book_new();
      const rows=filtered();
      const stats=salesTotals(rows);
      const head=['訂單編號','訂單狀態','付款狀態','商品貨號','商品名稱','商品規格','商品價格','數量','顧客姓名','團拆暱稱','官網訂單總金額（不可按商品列加總）','本列修正後金額','本列計算金額','收款日期','收款方式','原因／備註','來源列號'];
      const detail=(o,i)=>[o.id,o.status,o.payment,i.sku,i.name,i.spec,i.price??'',i.quantity,o.customer??'',o.nickname??'',o.original,i.override===''||i.override===undefined?'':Number(i.override),itemAmount(o,i)??'待補填',o.date,o.method,o.note,i.row];
      const add=(name,data)=>{const s=X.utils.aoa_to_sheet(data);s['!cols']=data[0].map(()=>({wch:24}));for(const cell of Object.values(s))if(cell?.t==='n')cell.z='#,##0;[Red](#,##0);-';X.utils.book_append_sheet(wb,s,name);};
      add('統計摘要',[['項目','內容'],['紀錄名稱',current().name],['商品計算合計',stats.total],['待補填商品列',stats.pending],['保留訂單數',rows.length],['剔除已取消',editorOrders().filter(isCancelled).length],['來源檔案',current().sourceName||current().name],['來源工作表',current().sheet],['金額規則','商品列修正優先；已付款按價格×數量比例分攤官網總額；未付款或官網零元待補填']]);
      add('貨號統計',[['品名','貨號','商品合計','待補填列數'],...stats.skus.map(s=>[s.names.join('；'),s.sku,s.amount,s.pending])]);
      if(current().postings?.length){
        const known=new Set(groupCodes(current()));
        add('入帳標記',[['實際入帳日','團號','貨號核對','來源檔案','來源工作表'],...current().postings.flatMap(r=>r.codes.map(code=>[r.date,code,known.has(code)?'本份有此貨號':'待核對',current().sourceName||current().name,current().sheet]))]);
      }
      add('訂單明細',[['訂單編號','付款狀態','官網訂單總金額','商品計算合計','待補填列數','商品原價與官網金額差額','舊版訂單修正金額（未分配）'],...rows.map(o=>[o.id,o.payment,o.original,effectiveAmount(o),o.items.filter(i=>itemAmount(o,i)===null).length,orderDifference(o)??'待重新匯入',o.override])]);
      add('待補填明細',[head,...rows.filter(needsSalesReview).flatMap(o=>o.items.map(i=>detail(o,i)))]);
      add('商品明細',[head,...rows.flatMap(o=>o.items.map(i=>detail(o,i)))]);
      X.writeFile(wb,`銷售計算_${Date.now()}.xlsx`);status.textContent='已匯出，未新增收入紀錄。';
    }catch(error){status.textContent='匯出失敗：'+error.message;}
  });
  function reloadSaved(initial=false){
    document.querySelector('dialog.sales-save-review[open],dialog.sales-sku-picker[open],dialog.sales-import-review[open]')?.close();
    const store=getStore();
    const records=readBatches(store?.getItem(STORE));
    session++;pendingWrites=0;root.inert=false;
    lastStored=version(store);batches=records;postingDrafts.clear();failures.clear();
    active=batches.at(-1)?.id||'';
    editorOpen=!!active&&(initial||!current().savedAt||!!current().modifiedSinceSave);
    closeDetail();detail.replaceChildren();
    status.textContent=initial||!store?'':'已重新載入本機銷售紀錄。';
    render();
  }
  reloadSaved(true);
  return {
    hasPostingDrafts:()=>postingDrafts.size>0,
    hasConcurrentEdit:()=>!!pendingWrites||!!failures.size||version(getStore())!==lastStored,
    reloadSaved
  };
}
