import { itemAmount, isCancelled, needsSalesReview, salesTotals, diffReasons, readSalesFile,
  activeSalesOrders, activeSalesChanges, salesHistory, matchSalesOrder } from './sales-calculation.js?v=20261225-sales-sku';
import {trialKey as uidKey,writeEntries,storageFailure} from './sales-store.js?v=20261224-storage';

const months = ['2026-12','2027-01','2027-02'];
const rates = {主播:9.5,行銷:3,顧問:2,小幫手:1.5};
const key = (...parts) => JSON.stringify(parts);
const esc = value => String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const amount = value => value==null ? '待確認' : value.toLocaleString('zh-TW',{maximumFractionDigits:2});
const validDay = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && date>='2026-12-01' && date<='2027-02-28'
  && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date;
const skuText = item => String(item.sku??'').trim();
const cents = n => Math.round(n*100);
const readAmount = value => {
  const raw=String(value??'').trim();
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw))return null;
  const valueInCents=cents(Number(raw.replaceAll(',','')));
  return Number.isSafeInteger(valueInCents)?valueInCents:null;
};

// A check is tied to the exact order lines and allocation, never a new receipt.
// Two different sets of orders with the same total must be checked separately.
function checkGroup(row,entry,held) {
  const cost=readAmount(entry.cost);
  const check=String(entry.check??'').trim();
  const expected=check?readAmount(check):null;
  row.orderCount=new Set(row.lines.map(l=>l.id)).size;
  row.matchedCount=new Set(row.lines.filter(l=>l.matched).map(l=>l.id)).size;
  row.host=String(entry.host||'').trim();
  row.helper=String(entry.helper||'').trim();
  if(cost!==null)row.gross=(cents(row.sales)-cost)/100;
  if(expected!==null)row.difference=(cents(row.sales)-expected)/100;
  if(held)row.issue='有關聯訂單待確認';
  else if(check&&expected===null)row.issue='請檢查核對金額';
  else if(row.difference)row.issue='整團金額不符';
  else if(cost===null)row.issue='待補整團成本';
  if(row.issue)return;
  const lines=row.lines.map(l=>{
    const fields=[l.id,l.row,cents(l.amount),l.name,l.spec,l.quantity,l.price];
    if(l.origin!=='官網分攤')fields.push(l.origin);
    return key(...fields);
  }).sort();
  row.signature=key(row.ref,lines,cost,expected,row.host,row.helper);
  row.confirmed=entry.confirmed===row.signature;
  if(!row.confirmed)row.issue=entry.confirmed?'資料已變動，請重新核對':'尚未確認整團';
  else if(row.gross<0)row.issue='負毛利待核對';
  else if(!row.host||!row.helper)row.issue='人員未齊，未指定的份額保留';
}

// Use the same saved snapshot and per-item allocation as the sales page.
// This is a reference total, not evidence of a bank deposit.
export function salesSourceSummary(batch) {
  const stats=salesTotals(activeSalesOrders(batch));
  const skus=stats.skus.map(row=>({
    sku:String(row.sku).trim() || '未提供貨號', amount:row.amount, pending:row.pending
  }));
  return {total:stats.total, pending:stats.pending, skus};
}

function sourceCard(batch,stats,changes) {
  const amounts=stats.skus.map(({sku,amount:value,pending})=>{
    const missing=sku==='未提供貨號';
    const warning=missing?'缺貨號，待確認':pending?'待補 '+pending+' 列':'';
    return '<span class="bonus-source-item"><b>'+esc(sku)+'</b> '+amount(value)+' 元'+
      (warning?' <small class="sales-warning">'+warning+'</small>':'')+'</span>';
  }).join('');
  return '<div class="bonus-source-card">'+
    '<span class="bonus-source-body"><span class="bonus-source-name"><b>'+esc(batch.name)+'</b>'+
    '<span>訂單合計 '+amount(stats.total)+' 元</span></span>'+
    '<span class="bonus-source-items">'+(amounts||'沒有可列示的商品')+'</span>'+
    (stats.pending?'<small class="sales-warning">合計未含待補金額的 '+stats.pending+' 列。</small>':'')+
    (changes?'<small class="sales-warning">另有 '+changes+' 筆舊單變動待確認。</small>':'')+
    (batch.modifiedSinceSave?'<small>僅顯示上次手動儲存的內容。</small>':'')+
    '</span></div>';
}

const orderSkus = o => [...new Set(o.items.map(skuText))];
const hasSku = (order,skus) => order.items.some(i=>skus.has(skuText(i)));
const allSkus = file => [...new Set(file.orders.flatMap(orderSkus))];
const readableSku = s => s && s!=='未提供貨號';
const lineFacts = i => key(skuText(i),i.name??'',i.spec??'',i.price,i.quantity);
const manuallyFilled = i => i?.override!=null && String(i.override).trim()!=='';

// Match by the exported product fields. File row numbers move when the
// download window changes, so use them for traceability only.
function matchingDailyLine(order,item,old) {
  if(!old)return null;
  const facts=lineFacts(item);
  const candidates=old.items.filter(i=>lineFacts(i)===facts);
  if(candidates.length===1)return candidates[0];
  const index=order.items.filter(i=>lineFacts(i)===facts).indexOf(item);
  return candidates[index]??null;
}

// Each SKU has one active full export. Daily sales stay read-only. Keep all
// lines of a selected order for correct allocation and cross-date detection.
export function useFinalFile(config,file,skus) {
  const selected=new Set(skus);
  const finals=[];
  for(const old of config.finals||[]){
    const keep=old.skus.filter(s=>!selected.has(s));
    if(!keep.length)continue;
    const mask=new Set(keep);
    finals.push({...old,skus:keep,orders:old.orders.filter(o=>hasSku(o,mask))});
  }
  const orders=file.orders.filter(o=>hasSku(o,selected)).map(o=>({
    id:o.id,status:o.status,payment:o.payment,original:o.original,row:o.row,
    items:o.items.map(({sku,name,spec,price,quantity,row})=>({sku,name,spec,price,quantity,row}))
  }));
  if(!orders.length)throw Error('完整檔沒有選取的貨號。');
  finals.push({name:file.name,sheet:file.sheet,orders,skus:[...selected]});
  return {...config,finals};
}

// A manual receipt replaces one otherwise unpriced line. Its identity does not
// depend on the download date or Excel row, and the complete order must match.
const receiptBasis = o => key(o.status,o.payment,o.original,o.items.map(lineFacts).sort());
function receiptFor(config,order,bySku){
  const ref=key(String(order.id).trim());
  const record=config.receipts?.[ref], basis=receiptBasis(order);
  if(record&&record.basis!==basis)return {ref,stale:true};
  if(!needsSalesReview(order))return null;
  const occurrences=new Map();
  const lines=order.items.map(i=>{
    const facts=lineFacts(i), n=occurrences.get(facts)||0;
    occurrences.set(facts,n+1);
    const {o:old,b:dailyBatch}=bySku.get(skuText(i))||{};
    const lineRef=key(facts,n), dailyItem=matchingDailyLine(order,i,old);
    const manual=record?.entries?.[lineRef]??'';
    const daily=manuallyFilled(dailyItem)?String(dailyItem.override):'';
    const dailyAmount=daily===''?null:readAmount(daily);
    const entered=manual===''?null:readAmount(manual);
    const conflict=(manual!==''&&entered===null)||(daily!==''&&(dailyAmount===null||(manual!==''&&dailyAmount!==entered)));
    const effective=conflict?null:(entered??dailyAmount);
    return {id:order.id,ref,basis,lineRef,sku:skuText(i),name:i.name,spec:i.spec,quantity:i.quantity,
      row:i.row,original:order.original,payment:order.payment,daily,manual,conflict,
      dailySource:daily&&dailyBatch?{file:dailyBatch.sourceName||dailyBatch.name,sheet:dailyBatch.sheet,row:dailyItem.row}:null,
      amount:effective===null?null:effective/100};
  });
  return {ref,basis,lines};
}

export function setReceiptAmounts(config,changes){
  const next=structuredClone(config);
  next.receipts??={};
  for(const {line,raw} of changes){
    const text=String(raw??'').trim(), value=readAmount(text);
    if(text&&value===null)throw Error('請輸入非負金額，最多兩位小數。');
    const record=next.receipts[line.ref]??={basis:line.basis,entries:{}};
    if(record.basis!==line.basis)throw Error('訂單內容已變動，請重新核對。');
    if(text)record.entries[line.lineRef]=String(value/100);
    else delete record.entries[line.lineRef];
    if(!Object.keys(record.entries).length)delete next.receipts[line.ref];
  }
  return next;
}

function compareOrder(older,current) {
  const reasons=diffReasons(older,current);
  const codes=o=>orderSkus(o).sort().join('、');
  if(codes(older)!==codes(current))return '貨號不符，原為 '+codes(older)+'，完整檔為 '+codes(current);
  if(reasons.length)return reasons.join('、')+'有變動';
  if(!needsSalesReview(current)&&older.items.some(manuallyFilled)){
    const amounts=o=>o.items.map(i=>key(skuText(i),i.name,i.spec,i.price,i.quantity,itemAmount(o,i))).sort();
    if(key(amounts(older))!==key(amounts(current)))return '每日手動補填與完整檔分攤金額不同';
  }
  return '';
}

function dailyMatch(order,history){
  const {links,duplicate,reason}=matchSalesOrder(order,history);
  const bySku=new Map();
  let issue=duplicate?'每日紀錄有多筆相同訂單':reason;
  for(const link of links){
    issue=issue||compareOrder(link.o,link.incoming);
    for(const sku of orderSkus(link.o))bySku.set(sku,link);
  }
  return {bySku,issue};
}

export function trialBySku(batches, config, month) {
  const finals=config.finals||[];
  const daily=salesHistory(batches), changed=new Map(), live=new Map(), owners=new Map();
  const pending=[], slots=new Map(), groups=new Map(), receipts=[], staleReceipts=[], postingDays=new Map();
  for(const b of batches.filter(b=>b.savedAt)){
    for(const entry of b.postings||[])for(const code of entry.codes){
      if(b.excludedSkus?.includes(code))continue;
      if(!postingDays.has(code))postingDays.set(code,new Set());
      postingDays.get(code).add(entry.date);
    }
    for(const diff of activeSalesChanges(b,batches))changed.set(String(diff.id).trim(),diff);
  }
  for(const file of finals){
    for(const sku of file.skus)owners.set(sku,file);
    for(const order of file.orders){
      const id=String(order.id).trim();
      const rec=live.get(id)||{order,file,conflict:'',sources:new Map(),codes:new Set()};
      for(const sku of orderSkus(order))rec.codes.add(sku);
      rec.sources.set(file,order);
      if(rec.order!==order){
        rec.conflict=rec.conflict||compareOrder(rec.order,order);
        const amounts=o=>o.items.map(i=>key(skuText(i),i.name,i.spec,i.price,i.quantity,itemAmount(o,i))).sort();
        if(!rec.conflict&&key(amounts(order))!==key(amounts(rec.order)))rec.conflict='完整檔的分攤金額不同';
      }
      live.set(id,rec);
    }
  }
  function hold(order,file,skus,reason){
    pending.push({id:order.id,skus:[...new Set(skus)],reason,file:file.sourceName||file.name,sheet:file.sheet,row:order.row});
  }
  // A full export missing an old non-cancelled order must not silently
  // reduce the group. Missing orders never become extra sales.
  const exportedIds=new Map(finals.map(f=>[f,new Set(f.orders.map(o=>String(o.id).trim()))]));
  for(const [id,matches] of daily){
    for(const {b,o:order} of matches){
      if(isCancelled(order))continue;
      const missing=orderSkus(order).filter(s=>owners.has(s)&&!exportedIds.get(owners.get(s)).has(id));
      if(missing.length&&!live.has(id))hold(order,b,missing,'每日有這筆，完整檔未找到，請核對貨號及下載範圍');
    }
  }
  for(const [id,{order:o,file,conflict,sources,codes}] of live){
    const skus=orderSkus(o),{bySku,issue}=dailyMatch(o,daily);
    const related=[...codes,...bySku.keys()];
    const pause=reason=>hold(o,file,related,reason);
    const receipt=receiptFor(config,o,bySku);
    if(receipt?.stale){
      staleReceipts.push({ref:receipt.ref,id:o.id});
      pause('這筆曾手填實收，完整檔內容已變動，請先核對');continue;
    }
    let reason=conflict||(!id?'缺訂單編號':issue);
    if(changed.has(id))reason=reason||'每日匯入曾有舊單變動';
    if(reason){pause(reason);continue;}
    if(isCancelled(o))continue;
    if(!skus.length||skus.some(s=>!readableSku(s))){pause('缺貨號');continue;}
    if(skus.some(s=>owners.has(s)&&!exportedIds.get(owners.get(s)).has(id))){
      pause('同單在兩份完整檔的明細不一致');continue;
    }
    if(receipt)for(const line of receipt.lines){
      receipts.push({...line,file:file.name,sheet:file.sheet,included:owners.has(line.sku)});
    }
    const days=new Set();
    for(const sku of skus){
      const ref=key(sku), date=config.dates[ref]||'';
      days.add(date);
      if(!slots.has(ref))slots.set(ref,{ref,sku,date,postings:[...(postingDays.get(sku)||[])].sort(),batch:owners.get(sku)?.name||'同單其他團，僅供判斷跨日'});
    }
    if([...days].some(date=>!validDay(date))){pause('請補各貨號的試行期上播日');continue;}
    if(days.size!==1){pause('同單跨日開團，整筆暫不計獎');continue;}
    const [date]=days;
    if(!date.startsWith(month))continue;
    if(receipt?.lines.some(l=>l.conflict)){pause('代下實收與每日手填不符，請核對');continue;}
    if(receipt?.lines.some(l=>l.amount===null)){pause('待補代下實收');continue;}
    const values=receipt?receipt.lines.map(l=>l.amount):o.items.map(i=>itemAmount(o,i));
    if(values.some(v=>!Number.isFinite(v))){pause('完整檔付款狀態或商品金額待確認');continue;}
    for(const sku of skus){
      const ref=key(date,sku), source=owners.get(sku);
      if(!source)continue;
      const row=groups.get(ref)||{ref,date,sku,sales:0,lines:[]};
      const sourceOrder=sources.get(source);
      const sourceReceipt=sourceOrder===o?receipt:receiptFor(config,sourceOrder,bySku);
      for(const [index,i] of sourceOrder.items.entries()){
        if(skuText(i)!==sku)continue;
        const line=sourceReceipt?.lines[index];
        const value=line?line.amount:itemAmount(sourceOrder,i);
        const origin=line?(line.manual!==''?'開團手填':'每日手填'):'官網分攤';
        row.sales+=cents(value);
        row.lines.push({id,file:source.name,sheet:source.sheet,row:i.row,amount:value,matched:bySku.has(sku),
          name:i.name,spec:i.spec,quantity:i.quantity,price:i.price,origin});
      }
      groups.set(ref,row);
    }
  }
  const rows=[...groups.values()].sort((a,b)=>a.ref.localeCompare(b.ref));
  const heldSkus=new Set(pending.flatMap(p=>p.skus));
  const assigned=new Map();
  let grossCents=0;
  for(const row of rows){
    row.sales/=100;
    const entry=config.terms[row.ref]||{};
    checkGroup(row,entry,heldSkus.has(row.sku));
    if(!row.confirmed)continue;
    grossCents+=cents(row.gross);
    for(const [role,name] of [['主播',row.host],['小幫手',row.helper]]){
      if(!name)continue;
      const id=key(role,name);
      const person=assigned.get(id)||{role,name,gross:0,items:[]};
      person.gross+=cents(row.gross);
      person.items.push({sku:row.sku,date:row.date,gross:row.gross});
      assigned.set(id,person);
    }
  }
  const gross=grossCents/100, excess=Math.max(0,gross-500000);
  const pools=Object.fromEntries(Object.entries(rates).map(([role,rate])=>[role,excess*rate/100]));
  const people=[...assigned.values()];
  for(const p of people){
    p.gross/=100;
    p.share=gross>0?p.gross/gross:null;
    p.bonus=p.gross<0 && excess>0 ? null : (p.share||0)*pools[p.role];
    for(const i of p.items)i.bonus=gross>0?i.gross/gross*pools[p.role]:0;
  }
  return {month,slots:[...slots.values()],rows,pending,gross,excess,pools,people,receipts,staleReceipts,
    confirmedCount:rows.filter(r=>r.confirmed).length,
    hasIssues:pending.length>0||rows.some(r=>r.issue),total:Object.values(pools).reduce((a,b)=>a+b,0)};
}

// Work from a private copy. A host submission must never add revenue, set a
// confirmed flag, replace a prior assignment, or become an order source.
export function assignCalendarDays(config,days) {
  const next={...config,dates:{...config.dates},terms:{...config.terms}};
  for(const {date,name,codes,helpers} of days)for(const [i,sku] of codes.entries()){
    const id=key(sku),ref=key(date,sku),term=next.terms[ref]||{};
    const helper=helpers?.[i]?.trim()||'';
    if(!validDay(date)||!name||!readableSku(sku)||(next.dates[id]&&next.dates[id]!==date)||
       (term.host&&term.host!==name)||(helper&&term.helper&&term.helper!==helper))
      throw Error('上播日、主播或小幫手與既有資料不符。');
    if(next.dates[id]!==date||term.host!==name||(helper&&helper!==term.helper)){
      next.dates[id]=date;
      next.terms[ref]={...term,host:name,helper:helper||term.helper||'',confirmed:null};
    }
  }
  return next;
}

export function reconcileCalendar(batches,config,month,days) {
  const claims=new Map(),daily=new Map(),changed=new Set();
  const finalSkus=new Set(config.finals.flatMap(f=>f.skus));
  for(const day of days)for(const sku of day.codes){
    const entries=claims.get(sku)||[];
    entries.push(day);claims.set(sku,entries);
  }
  for(const batch of batches.filter(b=>b.savedAt))
    for(const change of activeSalesChanges(batch,batches))changed.add(String(change.id).trim());
  const history=salesHistory(batches);
  for(const [id,parts] of history){
    const seen=new Set(),related=new Set();
    const match=parts.length>1?matchSalesOrder(parts[0].o,history):null;
    for(const {o} of parts){
      for(const sku of [...orderSkus(o),...(o.omittedSkus||[])])related.add(sku);
    }
    for(const {o} of parts){
      for(const sku of orderSkus(o)){
        if(!claims.has(sku))continue;
        const row=daily.get(sku)||{total:0,issue:'',count:0,baskets:[]};
        daily.set(sku,row);
        if(!id || seen.has(sku) || changed.has(id) || match?.duplicate || match?.reason)
          row.issue='訂單重複、缺編號或有舊單變動';
        seen.add(sku);
        if(isCancelled(o))continue;
        row.count++;row.baskets.push(related);
        for(const i of o.items.filter(i=>skuText(i)===sku)){
          const n=itemAmount(o,i);
          if(!Number.isFinite(n))row.issue='待補代下實收或確認付款';
          else row.total+=cents(n);
        }
      }
    }
  }
  const proposed=[];
  const rows=days.map(day=>{
    const {date,name,codes}=day;
    const items=codes.map(sku=>{
      const ref=key(date,sku),oldDay=config.dates[key(sku)],oldHost=config.terms[ref]?.host;
      const record=daily.get(sku),final=finalSkus.has(sku);
      let issue='';
      if(claims.get(sku).length>1)issue='重複登記　'+claims.get(sku).map(d=>d.name+' '+d.date.slice(5)).join('、');
      else if(oldDay&&oldDay!==date)issue='已指定 '+oldDay+' 上播';
      else if(oldHost&&oldHost!==name)issue='已指定主播 '+oldHost;
      else if(!record&&!final)issue='找不到貨號，請核對或等候匯入';
      else if(!day.enabled)issue='帳號已停用';
      else proposed.push({date,name,codes:[sku]});
      return {sku,issue,source:final?'整團完整檔':'已存每日銷售',assigned:oldDay===date&&oldHost===name};
    });
    return {...day,items};
  });
  const candidate=assignCalendarDays(config,proposed);
  const trial=trialBySku(batches,candidate,month);
  for(const day of rows.filter(d=>d.date.startsWith(month))){
    for(const item of day.items){
      const {sku}=item,record=daily.get(sku);
      if(item.issue)continue;
      if(finalSkus.has(sku)){
        const r=trial.rows.find(x=>x.sku===sku&&x.date===day.date);
        const hold=trial.pending.find(p=>p.skus.includes(sku));
        if(hold)item.issue=hold.reason;
        else if(!r)item.issue='完整檔無有效訂單';
        else if(['請檢查核對金額','整團金額不符'].includes(r.issue))item.issue=r.issue;
        else {item.sales=r.sales;item.orders=r.orderCount;}
      }else if(record.issue||!record.count)item.issue=record.issue||'已取消或無有效訂單';
      else {
        for(const basket of record.baskets){
          const dates=new Set([...basket].map(s=>candidate.dates[key(s)]));
          if(dates.size>1)item.issue=dates.has(undefined)||dates.has('')?'同單其他貨號待確認上播日':'同單跨日開團，待確認';
        }
        if(!item.issue){item.sales=record.total/100;item.orders=record.count;}
      }
    }
    day.ready=!!day.items.length&&day.items.every(i=>!i.issue&&Number.isFinite(i.sales));
    day.total=day.ready?day.items.reduce((n,i)=>n+cents(i.sales),0)/100:null;
  }
  return rows.filter(day=>day.date.startsWith(month));
}

// Posting dates document actual receipts. They may corroborate a broadcast
// date, but must never replace it or silently resolve overlapping sources.
export function receiptIndex(batches){
  const index=new Map();
  for(const b of batches.filter(b=>b.savedAt)){
    const known=new Set(activeSalesOrders(b).filter(o=>!isCancelled(o)).flatMap(orderSkus).filter(readableSku));
    const dates=new Map();
    for(const entry of b.postings||[])for(const sku of new Set(entry.codes)){
      if(b.excludedSkus?.includes(sku))continue;
      if(!dates.has(sku))dates.set(sku,[]);
      dates.get(sku).push(entry.date);
    }
    for(const sku of new Set([...known,...dates.keys()])){
      if(!index.has(sku))index.set(sku,[]);
      index.get(sku).push({id:b.id,name:b.name,dates:(dates.get(sku)||[]).sort(),known:known.has(sku)});
    }
  }
  return index;
}

export function auditCalendar(batches,config,month,days,index=receiptIndex(batches)){
  const rows=reconcileCalendar(batches,config,month,days);
  for(const day of rows){
    for(const [n,item] of day.items.entries()){
      const sku=item.sku,helper=day.helpers?.[n]||'';
      const sources=index.get(sku)||[];
      const dates=sources.flatMap(s=>s.dates).sort();
      const term=config.terms[key(day.date,sku)]||{};
      const reason=[];
      if(!helper)reason.push('待補小幫手');
      else if(term.helper&&term.helper!==helper)reason.push('試算小幫手為 '+term.helper);
      if(item.issue)reason.push(item.issue);
      const checks=[];
      if(sources.length>1||dates.length>1)checks.push('同貨號有多筆銷售紀錄或入帳標記');
      if(sources.some(s=>!s.known))checks.push('入帳標記與檔案貨號不符');
      if(!dates.length||sources.some(s=>!s.dates.length))checks.push('待補入帳日');
      if(dates.some(d=>d!==day.date))checks.push('上播日與入帳日不同');
      const checkKey=key(day.email,day.id,sku);
      const basis=key(day.revision,day.date,day.name,helper,sources,item.sales);
      const reviewed=!!checks.length&&config.calendarChecks?.[checkKey]?.basis===basis;
      item.assigned=item.assigned&&!!helper&&term.helper===helper;
      Object.assign(item,{sources,dates,helper,checkKey,basis,reviewed,checks,
        canAccept:!reason.length&&!!checks.length&&!reviewed&&Number.isFinite(item.sales),
        issue:[...reason,...(reviewed?[]:checks)].join(' · ')});
      if(day.approved&&!day.approved.some(old=>old.sku===sku&&old.sales===item.sales))
        item.changed=true;
    }
    day.ready=day.ready&&!day.invalid&&day.items.every(i=>!i.issue);
  }
  return rows;
}

// Use each confirmed group once, including losses and unassigned groups.
// Group by broadcast day before sending anything to the shared calendar.
export function teamMargins(result){
  const totals=new Map();
  for(const row of result.rows)if(row.confirmed){
    totals.set(row.date,(totals.get(row.date)||0)+cents(row.gross));
  }
  if([...totals.values()].reduce((a,b)=>a+b,0)!==cents(result.gross))throw Error('合計毛利與月試算不符。');
  return Object.fromEntries([...totals].map(([date,n])=>[date,n/100]));
}

export function personalPreview(result,index){
  const p=result.people[index];
  if(!p)return null;
  return {month:result.month,role:p.role,name:p.name,bonus:p.bonus,
    items:p.items.map(({date,sku,bonus})=>({date,sku,bonus}))};
}

function showPersonal(result,index) {
  const data=personalPreview(result,index);if(!data)return;
  const dialog=document.createElement('dialog');dialog.className='order-check bonus-preview';
  dialog.setAttribute('aria-label','個人獎金預覽');
  dialog.innerHTML=`<form method="dialog"><header><small>個人明細預覽　／　目前試算</small>
    <h2>${esc(data.name)} 的獎金試算</h2><p>${esc(data.month)}　${data.role}</p></header>
    <div class="bonus-headline">預估獎金<b>${amount(data.bonus)} 元</b></div>
    <p>依目前已核對的資料試算，金額會隨當月業績變動。</p>
    <div class="bonus-ledger">${data.items.map(i=>`<div><time>${i.date}</time><span>${esc(i.sku)}</span><b>${amount(i.bonus)} 元</b></div>`).join('')}</div>
    <footer><button>關閉預覽</button></footer></form>`;
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);dialog.showModal();
}

function dateFields(slots) {
  return slots.map((slot,i)=>`<label class="bonus-slot"><span><b>${esc(slot.sku)}</b><small>${esc(slot.batch)}</small>
    ${slot.postings.length?`<small>入帳紀錄　${esc(slot.postings.join('、'))}</small>`:''}</span>
    <input aria-label="${esc(slot.sku)} 上播日期" data-bonus-input="day-${i}" data-day="${i}" type="date" min="2026-12-01" max="2027-02-28" value="${esc(slot.date)}"></label>`).join('');
}
function receiptPanel(result){
  const {receipts,staleReceipts}=result;
  const missing=receipts.filter(l=>l.amount===null).length;
  const total=receipts.reduce((n,l)=>n+cents(l.amount??0),0)/100;
  return (receipts.length?`<section class="bonus-receipts">
    <div><b>代下補實收</b>　${receipts.length} 列　<span class="${missing?'sales-warning':''}">${missing?'待補或待核對 '+missing+' 列':'已填齊'}</span>
    <small>所有完整檔已填 ${amount(total)} 元，確認整團後才計獎。</small></div>
    <button type="button" data-open-receipts>${missing?'補填實收':'查看或修改實收'}</button></section>`:'')+
    staleReceipts.map((s,i)=>`<div class="order-note bonus-receipts">
    <span>訂單 ${esc(s.id)} 與手填時不同，已停用舊金額。</span>
    <button type="button" class="secondary-button" data-reset-receipt="${i}">核對舊實收</button></div>`).join('');
}

function editReceipts(lines,commit){
  const dialog=document.createElement('dialog');
  dialog.className='order-check bonus-cash';
  dialog.setAttribute('aria-label','代下補實收');
  dialog.innerHTML=`<form method="dialog">
    <header><small>開團完整檔　／　0 元或未付款</small><h2>代下補實收</h2>
    <p>每列填這項商品累計收到的總額。分次收款請先加總，整張訂單金額只供對照。留白會繼續待補。</p>
    <input data-receipt-filter type="search" aria-label="查找代下訂單" placeholder="搜尋訂單編號、貨號或規格"></header>
    <div class="cash-list">${lines.map((l,i)=>`<article class="cash-line">
      <div><b>${esc(l.sku)}　${esc(l.spec)} × ${esc(l.quantity)}</b>
        <small>${esc(l.name)}${l.included?'':' · 同單其他團，未選取計獎'}</small>
        <div>訂單 ${esc(l.id)}　${esc(l.payment)}　官網整單 ${amount(l.original)} 元</div>
        <small>${esc(l.file)}　${esc(l.sheet)} 第 ${esc(l.row)} 列</small>
        ${l.dailySource?`<small>每日已填 ${esc(l.daily)} 元　${esc(l.dailySource.file)} 第 ${esc(l.dailySource.row)} 列</small>`:''}
        ${l.conflict?'<small class="sales-warning">與每日紀錄不符。清空這欄可採用每日已填金額。</small>':''}
      </div>
      <label>本列累計實收
        <input type="text" inputmode="decimal" autocomplete="off" aria-label="${esc(l.id)} ${esc(l.sku)} 第 ${esc(l.row)} 列實收" data-receipt="${i}" value="${esc(l.manual)}"
          ${l.daily!==''&&l.manual===''?'readonly':''} placeholder="${l.daily!==''?'採每日 '+esc(l.daily)+' 元':'待補金額'}">
        <small data-effective></small>
      </label></article>`).join('')}</div>
    <footer><span role="status" data-receipt-status></span>
      <button type="button" class="secondary-button" data-cash-close>取消</button>
      <button type="submit" data-cash-save>儲存實收</button></footer></form>`;
  const fields=[...dialog.querySelectorAll('[data-receipt]')];
  const status=dialog.querySelector('[data-receipt-status]');
  const update=()=>{
    let sum=0,missing=0,errors=0;
    fields.forEach((field,i)=>{
      const raw=field.value.trim(), l=lines[i];
      const value=readAmount(raw||l.daily);
      const invalid=(raw!==''||l.daily!=='')&&value===null;
      const conflict=raw!==''&&l.daily!==''&&value!==readAmount(l.daily);
      const hint=field.parentElement.querySelector('[data-effective]');
      field.setAttribute('aria-invalid',String(invalid||conflict));
      hint.classList.toggle('sales-warning',invalid||conflict);
      if(invalid||conflict){
        errors++;
        hint.textContent=invalid?'請填非負數，最多兩位小數':'與每日金額不同，請先核對';
      }else if(value===null){missing++;hint.textContent='待補，暫不計入';}
      else{sum+=value;hint.textContent='採用 '+amount(value/100)+' 元';}
    });
    dialog.querySelector('[data-cash-save]').disabled=errors>0;
    status.textContent='全部已填 '+amount(sum/100)+' 元　'+(errors?errors+' 列需修正':'待補 '+missing+' 列');
  };
  dialog.querySelector('[data-receipt-filter]').addEventListener('input',e=>{
    const needle=e.target.value.trim().toLowerCase();
    fields.forEach((input,i)=>{
      const l=lines[i];
      input.closest('article').hidden=![l.id,l.sku,l.spec,l.name].join(' ').toLowerCase().includes(needle);
    });
  });
  for(const field of fields)field.addEventListener('input',update);
  dialog.querySelector('[data-cash-close]').addEventListener('click',()=>dialog.close());
  dialog.querySelector('form').addEventListener('submit',async event=>{
    event.preventDefault();
    const changes=fields.map((f,i)=>({line:lines[i],raw:f.value.trim()})).filter(c=>c.raw!==c.line.manual);
    if(changes.some(c=>c.raw!==''&&readAmount(c.raw)===0)&&!window.confirm('確認有商品實收為 0 元？尚未確定金額請留白。'))return;
    if(changes.some(c=>c.raw==='')&&!window.confirm('已清空部分手填金額。這些商品會改用每日已填金額，或回到待補。確定儲存？'))return;
    try{
      if(!changes.length||await commit(changes))dialog.close();
      else status.textContent='儲存失敗，請保留輸入內容並核對其他分頁。';
    }catch(error){status.textContent=error.message;}
  });
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);update();dialog.showModal();
  const first=fields.find((f,i)=>lines[i].amount===null&&!f.readOnly);
  if(first){first.focus({preventScroll:true});first.closest('article').scrollIntoView({block:'nearest'});}
}

function chooseGroups(file,config,batches){
  const codes=allSkus(file);
  if(!codes.some(readableSku))throw Error('完整檔缺少可用的貨號，請核對原始訂單。');
  const history=salesHistory(batches);
  const matches=new Map(file.orders.map(o=>[o,dailyMatch(o,history)]));
  const known=new Set((config.finals||[]).flatMap(f=>f.skus));
  const options=codes.map((sku,i)=>{
    const orders=file.orders.filter(o=>orderSkus(o).includes(sku));
    const names=new Set(orders.flatMap(o=>o.items.filter(t=>skuText(t)===sku).map(t=>t.name)));
    const repeated=orders.filter(o=>matches.get(o).bySku.has(sku));
    const changed=orders.filter(o=>matches.get(o).issue);
    let manualCount=0;
    const items=orders.filter(o=>!isCancelled(o)).flatMap(o=>{
      const {bySku,issue}=matches.get(o);
      if(issue)return [null];
      const rec=receiptFor(config,o,bySku);
      if(rec?.stale)return [null];
      return o.items.flatMap((t,j)=>{
        if(skuText(t)!==sku)return [];
        if(rec)manualCount++;
        return [rec?rec.lines[j].amount:itemAmount(o,t)];
      });
    });
    const total=items.every(Number.isFinite)?amount(items.reduce((n,a)=>n+cents(a),0)/100)+' 元':'有金額待核對';
    return `<label class="bonus-choice">
      <input type="checkbox" data-pick="${i}" ${readableSku(sku)?'':'disabled'}>
      <span><b>${esc(sku)||'缺貨號'}　·　${total}</b>
      <small>${esc([...names].join('、'))}</small>
      <small>共 ${orders.length} 筆　每日已存 ${repeated.length} 筆　僅完整檔 ${orders.length-repeated.length} 筆</small>
      ${manualCount?`<small>0 元或未付款共 ${manualCount} 列，帶入後可補實收。</small>`:''}
      ${changed.length?`<small class="sales-warning">${changed.length} 筆有差異。${esc(matches.get(changed[0]).issue)}</small>`:''}
      ${names.size>1?'<small class="sales-warning">同貨號有不同品名，請檢查是否誤植。</small>':''}
      ${known.has(sku)?'<small class="sales-warning">已帶入過，勾選會更新這團的試算來源，不會累加。</small>':''}
      </span></label>`;
  }).join('');
  const dialog=document.createElement('dialog');
  dialog.className='order-check bonus-picker';
  dialog.setAttribute('aria-label','選擇完整檔貨號');
  dialog.innerHTML=`<form method="dialog"><header><small>開團完整檔　／　${esc(file.name)}</small>
    <h2>這次核對哪一團？</h2><p>請對照貨號和品名，勾選已下載完整的團。每日出現過的訂單也會列入完整檔，只計算一次。</p></header>
    ${options}<footer><button value="cancel" class="secondary-button" autofocus>取消</button>
    <button value="apply" data-apply-file disabled>帶入整團核對</button></footer></form>`;
  const picked=()=>[...dialog.querySelectorAll('[data-pick]:checked')].map(input=>codes[input.dataset.pick]);
  dialog.addEventListener('change',()=>{dialog.querySelector('[data-apply-file]').disabled=!picked().length;});
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{const selection=dialog.returnValue==='apply'?picked():[];dialog.remove();resolve(selection);},{once:true});
    document.body.append(dialog);dialog.showModal();
  });
}

export function initBonusTrial(root,{onChange,getStore=()=>localStorage,publishHosts,reviewCalendar,onTrialUpdate}={}) {
  let batches=[], uid='', config, month=months[0], snapshot, result;
  let pending=0,committed;
  const summaries=new WeakMap();
  const summaryFor=batch=>{
    const orders=batch.savedOrders??batch.orders;
    const cached=summaries.get(orders);
    if(cached&&cached.excluded===batch.excludedSkus)return cached.stats;
    const stats=salesSourceSummary(batch);
    summaries.set(orders,{excluded:batch.excludedSkus,stats});
    return stats;
  };
  const content=root.querySelector('[data-bonus-content]');
  const message=root.querySelector('[data-bonus-status]');
  const monthSelect=root.querySelector('[data-bonus-month]');
  const defaults=()=>({finals:[],dates:{},terms:{}});
  function setOwner(next) {
    if(uid===next)return;
    for(const dialog of document.querySelectorAll('dialog.bonus-preview,dialog.bonus-picker,dialog.bonus-cash,dialog.host-publisher')){
      dialog.close();dialog.remove();
    }
    uid=next;root.hidden=true;root.open=false;content.replaceChildren();message.textContent='';
    committed=config=null;result=null;pending=0;
    if(!uid)return;
    root.hidden=false;
    try{
      snapshot=getStore().getItem(uidKey(uid));
      const initial=snapshot?JSON.parse(snapshot):defaults();
      initial.finals??=[];
      if(!Array.isArray(initial.finals)||!initial.dates||!initial.terms)throw Error();
      committed=config=initial;
      message.textContent='管理者試算草稿，未寫入帳務或薪資。';
    }catch{message.textContent='讀不到本機試算草稿，請保留瀏覽器資料。';}
  }
  function render(){
    if(!uid||!config||!root.open)return;
    const focused=document.activeElement?.dataset?.bonusInput;
    const sources=batches.filter(b=>b.savedAt).slice().reverse();
    const open=content.querySelector('[data-sources]')?.open;
    const previousScroll=content.querySelector('.bonus-sources')?.scrollTop||0;
    const previousFilter=content.querySelector('[data-source-filter]')?.value||'';
    result=trialBySku(batches,config,month);
    const {slots,rows,people,pools,pending,gross,excess,total}=result;
    const chosen=config.finals.length;
    const groupDates=dateFields(slots);
    const roster=[...new Set(Object.values(config.terms).flatMap(x=>[x.host,x.helper]).filter(Boolean))];
    const detail=rows.map((row,i)=>{
      const entry=config.terms[row.ref]||{};
      const field=(name,label,placeholder)=>`<label>${label}<input type="text" aria-label="${esc(row.sku)} ${label}" data-bonus-input="${name}-${i}" data-term="${name}" data-row="${i}" ${placeholder?`inputmode="decimal" placeholder="${placeholder}"`:'list="bonus-roster" maxlength="40"'} value="${esc(entry[name])}"></label>`;
      return `<article class="bonus-row">
        <div><b>${esc(row.sku)}</b><small>${row.date}</small></div>
        <div>整團銷售額<b>${amount(row.sales)}</b><small>共 ${row.orderCount} 筆 · 每日已存 ${row.matchedCount} 筆</small></div>
        ${field('cost','整團成本','請填總成本')}${field('host','主播')}${field('helper','小幫手')}
        <div>整團毛利<b>${amount(row.gross)}</b></div>
        <div class="bonus-check ${row.confirmed?'is-checked':''}">
          ${field('check','核對整團總額','選填，含代下實收')}
          <div>${row.difference!=null?`<span>${row.difference===0?'金額相符':'訂單累計比核對額'+(row.difference>0?'多 ':'少 ')+amount(Math.abs(row.difference))+' 元'}</span>`:''}
          ${row.confirmed?'<strong>已核對，已納入試算</strong>':''}
          ${row.issue?`<small class="sales-warning">${row.issue}</small>`:''}</div>
          <button type="button" data-check-group="${i}" ${row.confirmed?'class="secondary-button"':row.signature?'':'disabled'}>${row.confirmed?'取消核對':'確認整團'}</button>
        </div>
        <details><summary>查看 ${row.lines.length} 筆商品來源</summary>${row.lines.map(x=>`<p>${esc(x.file)}　${esc(x.sheet)} 第 ${esc(x.row)} 列　訂單 ${esc(x.id)}　${x.origin} ${amount(x.amount)} 元</p>`).join('')}</details></article>`;
    }).join('');
    content.innerHTML=`<div class="bonus-upload">
      <div><b>開團完整檔</b><p>開團後帶入完整訂單，代下的 0 元或未付款商品可另填實收。每日銷售紀錄維持原樣。</p></div>
      <label>選擇完整檔<input type="file" data-final-file accept=".xlsx,.xls,.csv"></label></div>
    ${receiptPanel(result)}
    ${chosen?`<details class="bonus-files"><summary>已帶入的完整檔（${chosen} 份）</summary>${config.finals.map((f,i)=>`<p>${esc(f.name)}　${esc(f.sheet)}　·　${esc(f.skus.join('、'))}
      <button type="button" class="secondary-button" data-withdraw="${i}">撤回這份試算來源</button></p>`).join('')}</details>`:''}
    <details data-sources ${open?'open':''}><summary>查詢每日銷售紀錄（${sources.length} 份）</summary>
      ${sources.length?`<p>系統依訂單編號核對所有已儲存紀錄，收入備註可留白。每日金額不會再加進整團銷售額。</p>
      <label class="bonus-source-find">查找銷售紀錄<input type="search" data-source-filter placeholder="貨號或檔名" value="${esc(previousFilter)}"><small data-source-count aria-live="polite"></small></label>`:''}
      <div class="bonus-sources">${sources.map(b=>sourceCard(b,summaryFor(b),activeSalesChanges(b,batches).length)).join('')||'尚無每日紀錄可供比對。'}</div></details>
    ${chosen?`<div class="bonus-totals">${[['已核對毛利（'+result.confirmedCount+' 團）',gross],['超過 50 萬部分',excess],['四職位預估獎金',total]].map(([t,v])=>`<div>${t}<b>${amount(v)}</b></div>`).join('')}</div>
    ${result.hasIssues?'<p class="sales-warning">本月僅計入已核對的團。關聯訂單待確認時，該團暫不計獎。負毛利按原額試算，發放前需核對。</p>':''}
    ${pending.length?`<details class="order-note"><summary>待確認訂單（${pending.length} 筆，含未歸月）</summary>${pending.map(p=>`<div class="order-diff"><b>${esc(p.id)}</b>　${esc(p.skus.join('、'))}<strong>${esc(p.reason)}</strong><div>${esc(p.file)}　${esc(p.sheet)} 第 ${esc(p.row)} 列</div></div>`).join('')}</details>`:''}
    <h3>1　確認各貨號上播日</h3><div class="bonus-days">${groupDates||'目前沒有可分配的貨號。'}</div>
    <h3>2　${month} 整團核對</h3>
    <p>整團銷售額包含代下實收，每個貨號只扣一次成本。按「確認整團」才納入月獎金。</p>
    <datalist id="bonus-roster">${roster.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>
    ${detail||'<p>這個月尚無可計算的貨號。請核對上播日與所選月份。</p>'}
    <h3>3　職位與個人試算</h3>
    <div class="bonus-pools">${Object.keys(rates).map(role=>`<div>${role} ${rates[role]}%<b>${amount(pools[role])}</b></div>`).join('')}</div>
    ${people.map((p,i)=>`<article class="bonus-person"><span>${esc(p.name)}<small>${p.role}</small></span><span>歸屬毛利<b>${amount(p.gross)}</b></span><span>比重<b>${p.share==null?'—':(p.share*100).toFixed(2)+'%'}</b></span><span>預估獎金<b>${amount(p.bonus)}</b></span><button type="button" class="secondary-button" data-preview="${i}">預覽個人明細</button></article>`).join('')}`:''}`;
    const filter=content.querySelector('[data-source-filter]');
    if(filter){
      const cards=content.querySelectorAll('.bonus-source-card');
      const applyFilter=()=>{
        const value=filter.value.trim().toLowerCase();
        let visible=0;
        sources.forEach((batch,i)=>{
          const match=!value||batch.name.toLowerCase().includes(value)||
            summaryFor(batch).skus.some(row=>row.sku.toLowerCase().includes(value));
          cards[i].hidden=!match;
          if(match)visible++;
        });
        content.querySelector('[data-source-count]').textContent='顯示 '+visible+' / '+sources.length+' 份';
      };
      filter.addEventListener('input',applyFilter);
      applyFilter();
      content.querySelector('.bonus-sources').scrollTop=previousScroll;
    }
    if(focused)content.querySelector('[data-bonus-input="'+focused+'"]')?.focus({preventScroll:true});
  }
  function openReview(period){
    if(!uid||!config||pending||!reviewCalendar){
      message.textContent='請先確認管理者已登入，並等待試算儲存完成。';return;
    }
    const base=config,owner=uid,source=batches;
    const active=()=>owner===uid&&source===batches&&!pending&&base===config&&config===committed;
    reviewCalendar(period,active,days=>auditCalendar(batches,config,period,days),
      days=>active()&&saveDraft(assignCalendarDays(config,days)),teamMargins(trialBySku(batches,config,period)));
  }
  root.querySelector('[data-host-calendar]')?.addEventListener('click',()=>openReview(month));
  root.querySelector('[data-host-admin]')?.addEventListener('click',()=>{
    if(!uid||!result||pending||!publishHosts){
      message.textContent='請先確認管理者已登入，並等待試算儲存完成。';return;
    }
    const current=result;
    publishHosts(month,current.people.map((_,i)=>personalPreview(current,i)),
      ()=>result===current&&!pending&&config===committed);
  });
  root.querySelector('[data-host-copy]')?.addEventListener('click',async()=>{
    const url=new URL('./bonus.html',window.location.href).href;
    const status=root.querySelector('[data-copy-status]');
    try{await navigator.clipboard.writeText(url);status.textContent='已複製主播網址';}
    catch{status.textContent=url;}
  });
  root.addEventListener('toggle',render);
  monthSelect.addEventListener('change',()=>{month=monthSelect.value;render();});
  content.addEventListener('click',e=>{
    if(uid&&config&&result&&e.target.closest('[data-open-receipts]')){
      const initial=config;
      editReceipts(result.receipts,changes=>initial===config&&saveDraft(setReceiptAmounts(config,changes)));
      return;
    }
    const reset=e.target.closest('[data-reset-receipt]');
    if(uid&&config&&result&&reset){
      const {ref,id}=result.staleReceipts[reset.dataset.resetReceipt];
      const old=config.receipts[ref];
      const total=Object.values(old.entries).reduce((sum,s)=>sum+(readAmount(s)||0),0)/100;
      if(!window.confirm('訂單 '+id+' 原手填共 '+amount(total)+' 元。確認停用這批舊實收，依新完整檔重新核對？每日紀錄不變。'))return;
      const next=structuredClone(config);
      (next.pastReceipts??=[]).push({ref,...old});
      delete next.receipts[ref];saveDraft(next);return;
    }
    const withdraw=e.target.closest('[data-withdraw]');
    if(uid&&config&&withdraw){
      const i=Number(withdraw.dataset.withdraw), file=config.finals[i];
      if(!file||!window.confirm('撤回「'+file.name+'」的 '+file.skus.join('、')+'？這些團會退出試算，原始檔與每日銷售不變。'))return;
      const next=structuredClone(config);
      next.finals.splice(i,1);
      for(const sku of file.skus){
        const entry=next.terms[key(next.dates[key(sku)],sku)];
        if(entry)entry.confirmed=null;
      }
      saveDraft(next);return;
    }
    const button=e.target.closest('[data-preview]');
    if(uid&&result&&button)showPersonal(result,Number(button.dataset.preview));
    const check=e.target.closest('[data-check-group]');
    if(!uid||!config||!check||!result)return;
    const row=result.rows[check.dataset.checkGroup];
    if(!row?.signature)return;
    const next=structuredClone(config);
    next.terms[row.ref].confirmed=row.confirmed?null:row.signature;
    saveDraft(next);
  });
  async function importFinal(file){
    const initial=config;
    if(!initial||!file)return;
    try{
      const data=await readSalesFile(file,window.XLSX);
      if(initial!==config)return;
      const skus=await chooseGroups(data,config,batches);
      if(initial!==config||!skus.length)return;
      saveDraft(useFinalFile(config,data,skus));
    }catch(error){if(initial===config)message.textContent=error.message;}
  }
  content.addEventListener('change',e=>{
    if(!config||!uid)return;
    const field=e.target, data=field.dataset;
    if(data.finalFile!=null){
      const file=field.files[0];field.value='';importFinal(file);return;
    }
    const next=structuredClone(config);
    if(data.day!=null){
      next.dates[result.slots[data.day].ref]=field.value;
    }else if(data.term!=null){
      const ref=result.rows[data.row].ref;
      next.terms[ref]={...next.terms[ref],[data.term]:field.value.trim()};
    }else return;
    saveDraft(next);
  });
  async function saveDraft(next){
    const store=getStore(),owner=uid,storage=uidKey(uid);
    const active=()=>uid===owner&&getStore()===store;
    pending++;
    config=next;
    try{
      const nextString=JSON.stringify(next);
      const write=writeEntries(store,[[storage,nextString]],()=>active()&&store.getItem(storage)===snapshot);
      if(write)await write;
      if(!active())return false;
      snapshot=nextString;committed=next;
    }catch(error){
      if(active()&&config===next){
        config=committed;
        message.textContent='本次修改未儲存：'+storageFailure(error);
        render();
      }
      return false;
    }finally{if(active())pending--;}
    if(config===next){
      message.textContent='已儲存試算草稿，未寫入帳務或薪資。';
      render();
    }
    onChange?.();
    onTrialUpdate?.();
    return true;
  }
  function performance(period,days){
    if(!uid||!config||pending||committed!==config)return null;
    const owner=uid,base=config,source=batches,index=receiptIndex(batches);
    const active=()=>owner===uid&&base===config&&source===batches&&!pending&&config===committed;
    const reports=months.filter(m=>days.some(day=>day.date.startsWith(m)))
      .flatMap(m=>auditCalendar(batches,config,m,days,index));
    const trial=trialBySku(batches,config,period);
    return {reports,trial,index,active,async accept(item){
      if(!active()||!item.canAccept)throw Error('請重新核對最新資料。');
      const checks={...config.calendarChecks,[item.checkKey]:{basis:item.basis,at:new Date().toISOString()}};
      if(!await saveDraft({...config,calendarChecks:checks}))throw Error('未能儲存日期核對結果。');
    },async assign(day){
      if(!active()||!day.ready)throw Error('請先核對當日全部貨號。');
      if(!await saveDraft(assignCalendarDays(config,[day])))throw Error('未能更新試算草稿。');
    }};
  }
  return {setOwner,openReview,performance,hasPending:()=>pending>0,
    update(next){batches=next;render();onTrialUpdate?.();}};
}
