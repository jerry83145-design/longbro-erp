// The browser keeps uncommitted sales separately. Only saved snapshots are portable.
import {salesKey,trialKey as bonusKey,writeEntries,storageFailure} from './sales-store.js?v=20261224-storage';
const describe=data=>data.sales.length+' 份銷售紀錄、'+data.sales.reduce((n,b)=>n+(b.postings?.length||0),0)+' 行入帳標記'+(data.bonus?'，含獎金試算草稿':'');
const nonempty=data=>data.sales.length>0||data.bonus!=null;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export function salesSnapshot(store,uid,includeBonus=true){
  const raw=store.getItem(salesKey);
  const records=JSON.parse(raw??'[]');
  const sales=records.filter(b=>b.savedAt).map(b=>{
    const {orders,savedOrders,modifiedSinceSave,...rest}=b;
    return {...rest,savedOrders:savedOrders??orders};
  });
  const draft=includeBonus?JSON.parse(store.getItem(bonusKey(uid))??'null'):null;
  return {format:'parahood-sales-1',uid,sales,bonus:draft};
}
const validCodes=codes=>Array.isArray(codes)&&codes.every(s=>typeof s==='string'&&s.trim());
export function validOrders(orders){
  return Array.isArray(orders)&&orders.every(o=>typeof o.id==='string'&&Number.isFinite(o.original)&&
    (o.omittedSkus==null||validCodes(o.omittedSkus))&&(o.sourceSubtotal==null||Number.isFinite(o.sourceSubtotal))&&
    Array.isArray(o.items)&&o.items.every(i=>Number.isSafeInteger(i.row)&&i.row>0&&typeof i.sku==='string'&&
      (o.omittedSkus?.length?i.sourceAmount===null||Number.isFinite(i.sourceAmount):!Object.hasOwn(i,'sourceAmount'))));
}
export function validateSnapshot(source,uid){
  if(!source||source.format!=='parahood-sales-1'||!uid||source.uid!==uid)
    throw Error('無法匯入，請確認這是同一管理帳號的銷售備份。');
  const {sales,bonus}=source;
  if(!Array.isArray(sales)||new Set(sales.map(b=>b.id)).size!==sales.length||
    sales.some(b=>!b.savedAt||typeof b.id!=='string'||typeof b.name!=='string'||!validOrders(b.savedOrders)||
      (b.excludedSkus!=null&&!validCodes(b.excludedSkus))||
      (b.postings!=null&&(!Array.isArray(b.postings)||b.postings.some(r=>typeof r.date!=='string'||!Array.isArray(r.codes)||r.codes.some(c=>typeof c!=='string'))))||
      (b.review&&(!Array.isArray(b.review.changed)||!Array.isArray(b.review.repeated)))))
    throw Error('銷售資料格式不完整，已停止匯入。');
  if(bonus!=null&&(!bonus.dates||!bonus.terms||!Array.isArray(bonus.finals??[])||
    (bonus.finals??[]).some(f=>!Array.isArray(f.skus)||!validOrders(f.orders))))
    throw Error('獎金試算資料不完整，已停止匯入。');
  return source;
}

// Never replace edits made after the preview. A transfer leaves the other
// modules, unsaved orders and the original source files alone.
export function restoreSnapshot(store,uid,data,{replaceKnown=false,includeBonus=true,guard=()=>true}={}){
  validateSnapshot(data,uid);
  const current=salesSnapshot(store,uid,includeBonus);
  if(same(current,data))return false;
  if(!replaceKnown&&nonempty(current))throw Error('這台電腦已有不同紀錄，未覆蓋或合併。請先備份兩邊資料。');
  const priorSales=store.getItem(salesKey);
  const priorBonus=store.getItem(bonusKey(uid));
  const records=JSON.parse(priorSales??'[]');
  if(records.some(b=>!b.savedAt||b.modifiedSinceSave))throw Error('這台電腦有未儲存的銷售草稿，請先按「儲存紀錄」。');
  const decoded=data.sales.map(b=>({...b,orders:b.savedOrders,modifiedSinceSave:false}));
  const entries=[[salesKey,JSON.stringify(decoded)]];
  if(includeBonus)entries.push([bonusKey(uid),data.bonus?JSON.stringify(data.bonus):null]);
  const unchanged=()=>guard()&&priorSales===store.getItem(salesKey)&&priorBonus===store.getItem(bonusKey(uid));
  try{
    const write=writeEntries(store,entries,unchanged);
    return write?write.then(()=>true):true;
  }catch(error){
    if(error instanceof DOMException||store.write)throw error;
    throw Error('此瀏覽器儲存空間不足，無法套用資料。');
  }
}
function downloadSnapshot(data){
  const blob=new Blob([JSON.stringify(data)],{type:'application/json'});
  const href=URL.createObjectURL(blob),link=document.createElement('a');
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date()).replaceAll('-','');
  link.href=href;link.download=day+'_Parahood_銷售與獎金備份_'+Date.now()+'.json';
  link.click();setTimeout(()=>URL.revokeObjectURL(href),30000);
}
export function initSalesTransfer(root,{onLoaded,canLoad,onChange,getStore=()=>localStorage}){
  const status=root.querySelector('[data-transfer-status]');
  const picker=root.querySelector('[data-transfer-file]');
  let owner='';
  function setOwner(uid){
    owner=uid;
    root.hidden=!uid;
    picker.value='';
    status.textContent='整批備份包含已儲存銷售與獎金資料，請妥善保管。';
  }
  root.querySelector('[data-transfer-export]').addEventListener('click',()=>{
    if(!owner)return;
    try{
      const snapshot=validateSnapshot(salesSnapshot(getStore(),owner),owner);
      if(!nonempty(snapshot))throw Error('目前沒有已儲存的紀錄。');
      downloadSnapshot(snapshot);
      status.textContent='已匯出 '+describe(snapshot)+'。未儲存的銷售修改不包含在內。';
    }catch(err){status.textContent=err.message;}
  });
  picker.addEventListener('change',async()=>{
    const file=picker.files[0],uid=owner;picker.value='';
    if(!file||!uid)return;
    try{
      const source=JSON.parse(await file.text());
      if(uid!==owner)return;
      const data=validateSnapshot(source,uid);
      if(!nonempty(data))throw Error('這份備份沒有資料。');
      if(!canLoad())throw Error('請先儲存入帳標記並關閉編輯視窗。');
      if(!window.confirm('從「'+file.name+'」匯入 '+describe(data)+'？僅能匯入到沒有其他紀錄的瀏覽器。'))return;
      const applied=await restoreSnapshot(getStore(),uid,data,{guard:()=>owner===uid&&canLoad()});
      if(uid!==owner)return;
      if(applied){onLoaded(uid);onChange?.();}
      status.textContent=applied?'已在本機還原 '+describe(data)+'。':'本機內容相同，沒有重複匯入。';
    }catch(err){if(uid===owner)status.textContent=err instanceof SyntaxError?'請選擇銷售與獎金備份 JSON 檔。':storageFailure(err);}
  });
  return {setOwner};
}
