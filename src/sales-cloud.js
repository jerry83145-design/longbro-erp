import {validOrders,validateSnapshot} from './sales-transfer.js?v=20261225-sales-sku';
import {salesKey as SALES,trialKey,trackingKey,writeEntries,storageFailure} from './sales-store.js?v=20261224-storage';

const chunkSize=700000, maxParts=12;
const textEncoder=new TextEncoder();
const badData=()=>Error('資料格式不完整，已保留本機及雲端版本。');
const currentData=(store,uid)=>({
  format:'parahood-sync-1',uid,
  records:JSON.parse(store.getItem(SALES)??'[]'),
  bonus:JSON.parse(store.getItem(trialKey(uid))??'null')
});
const empty=data=>!data.records.length&&data.bonus==null;
const describe=data=>`${data.records.filter(b=>b.savedAt).length} 份銷售、${data.records.filter(b=>!b.savedAt||b.modifiedSinceSave).length} 份草稿${data.bonus?'，含獎金試算':''}`;

function validate(data,uid){
  if(!uid||data?.format!=='parahood-sync-1'||data.uid!==uid||!Array.isArray(data.records)
    ||new Set(data.records.map(b=>b.id)).size!==data.records.length)throw badData();
  for(const b of data.records){
    if(!b.id||typeof b.id!=='string'||typeof b.name!=='string'||!validOrders(b.orders))throw badData();
  }
  validateSnapshot({format:'parahood-sales-1',uid,bonus:data.bonus,
    sales:data.records.filter(b=>b.savedAt).map(b=>({...b,savedOrders:b.savedOrders??b.orders}))},uid);
  return data;
}
async function fingerprint(json){
  const bytes=await crypto.subtle.digest('SHA-256',textEncoder.encode(json));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function syncedSalesVersion(store,uid){
  await store.assertCurrent?.();
  const json=JSON.stringify(validate(currentData(store,uid),uid));
  const hash=await fingerprint(json);
  const base=JSON.parse(store.getItem(trackingKey(uid))||'null');
  if(!base?.version || base.hash!==hash || JSON.stringify(currentData(store,uid))!==json)
    throw Error('本機修改尚未完成同步。請先按「立即同步」，完成後再發布。');
  return base.version;
}
async function convert(bytes,stream){
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
async function pack(json){
  let bytes=textEncoder.encode(json),encoding='json';
  if(bytes.length>32000&&typeof CompressionStream!=='undefined'&&typeof DecompressionStream!=='undefined'){
    bytes=await convert(bytes,new CompressionStream('gzip'));encoding='gzip';
  }
  const count=Math.ceil(bytes.length/chunkSize);
  if(count>maxParts)throw Error('資料過大，尚未同步。請先匯出備份。');
  const parts=Array.from({length:count},(_,i)=>bytes.slice(i*chunkSize,(i+1)*chunkSize));
  return {parts,encoding};
}
async function unpack(head,parts){
  const bytes=new Uint8Array(await new Blob(parts).arrayBuffer());
  if(head.encoding==='gzip'&&typeof DecompressionStream==='undefined')throw Error('請使用新版瀏覽器讀取雲端資料。');
  const payload=head.encoding==='gzip'?await convert(bytes,new DecompressionStream('gzip')):bytes;
  return new TextDecoder('utf-8',{fatal:true}).decode(payload);
}

// Each revision is published atomically. Reading a revision never mixes
// chunks from two devices, even while another device is uploading.
export function firestoreSales(api,db,uid,isActive){
  const ref=api.doc(db,'salesSync',uid);
  const part=i=>api.doc(db,'salesSync',uid,'parts',String(i));
  const guard=()=>{if(!isActive())throw Error('登入狀態已變動。');};
  return {
    async read(knownVersion){
      guard();
      const record=await api.runTransaction(db,async tx=>{
        guard();
        const snap=await tx.get(ref);
        if(!snap.exists())return {version:null};
        const head=snap.data();
        if(typeof head.version!=='string'||head.version.length!==36||
          !Number.isInteger(head.count)||head.count<1||head.count>maxParts||
          !['json','gzip'].includes(head.encoding))throw badData();
        if(knownVersion===head.version)return {version:head.version};
        const docs=await Promise.all(Array.from({length:head.count},(_,i)=>tx.get(part(i))));
        const parts=docs.map(d=>{
          if(!d.exists()||d.data().version!==head.version)throw badData();
          return d.data().payload.toUint8Array();
        });
        return {...head,parts};
      });
      guard();
      return {version:record.version,json:record.parts?await unpack(record,record.parts):undefined};
    },
    async write(expected,json){
      const {parts,encoding}=await pack(json);
      const version=crypto.randomUUID();
      await api.runTransaction(db,async tx=>{
        guard();
        const snap=await tx.get(ref);
        if((snap.exists()?snap.data().version:null)!==expected)throw Error('另一台電腦已先儲存，請重新同步核對。');
        guard();
        tx.set(ref,{version,count:parts.length,encoding,updatedAt:api.serverTimestamp()});
        parts.forEach((p,i)=>tx.set(part(i),{version,payload:api.Bytes.fromUint8Array(p)}));
      });
      return version;
    },
    watch(check,fail){
      return api.onSnapshot(ref,s=>{
        if(!s.metadata.fromCache&&!s.metadata.hasPendingWrites)check(s.exists()?s.data().version:null);
      },fail);
    }
  };
}

function applyCloud(store,uid,data,version,hash,guard){
  return writeEntries(store,[
    [SALES,JSON.stringify(data.records)],
    [trialKey(uid),data.bonus==null?null:JSON.stringify(data.bonus)],
    [trackingKey(uid),JSON.stringify({version,hash})]
  ],guard);
}

// Track a device's last acknowledged revision and its corresponding local
// contents. Never infer which conflicting accounting record is correct.
export async function syncSales({store,uid,remote,active,canLoad,onLoaded}){
  await store.assertCurrent?.();
  const local=validate(currentData(store,uid),uid);
  const json=JSON.stringify(local),hash=await fingerprint(json);
  const markerKey=trackingKey(uid);
  const marker=store.getItem(markerKey);
  const base=marker?JSON.parse(marker):null;
  const cloud=await remote.read(base?.version);
  await store.assertCurrent?.();
  const check=()=>{
    if(!active()||marker!==store.getItem(markerKey)||JSON.stringify(currentData(store,uid))!==json)
      throw Error('資料剛有變動，請重新同步。');
  };
  check();
  const ack=(version,digest)=>writeEntries(store,[[markerKey,JSON.stringify({version,hash:digest})]],
    ()=>active()&&marker===store.getItem(markerKey));
  if(!cloud.version&&empty(local))return {message:'目前沒有銷售或獎金資料。若舊資料在另一台電腦，請先在原瀏覽器登入。'};
  if(!cloud.version&&base)throw Error('找不到原雲端版本，已保留本機資料，請先核對。');
  if(cloud.version&&cloud.version!==base?.version){
    const other=validate(JSON.parse(cloud.json),uid);
    const digest=await fingerprint(cloud.json);
    check();
    if(hash===digest){
      await ack(cloud.version,hash);return {message:'雲端與本機相同 · '+describe(local)};
    }
    if(base?hash!==base.hash:!empty(local)){
      return {conflict:true,local,other,version:cloud.version,message:'兩台電腦的紀錄不同，已暫停同步，沒有覆蓋或合併。'};
    }
    if(!canLoad())throw Error('雲端有新版本。請先儲存正在編輯的內容，再按「立即同步」。');
    await applyCloud(store,uid,other,cloud.version,digest,()=>{check();return canLoad();});
    if(active())onLoaded(uid);
    return {message:'已從雲端載入 · '+describe(other)};
  }
  if(base?.hash===hash)return {message:'已同步 · '+describe(local)};
  if(empty(local))throw Error('本機是空的，未清空雲端。請先核對原電腦資料。');
  const version=await remote.write(cloud.version,json);
  if(!active())return {};
  if(marker===store.getItem(markerKey))await ack(version,hash);
  if(JSON.stringify(currentData(store,uid))!==json)return {again:true,message:'本機有新修改，繼續同步中。'};
  return {message:'已同步至雲端 · '+describe(local)};
}

export function initSalesCloud(root,{onLoaded,canLoad,getStore=()=>localStorage}){
  const status=root.querySelector('[data-cloud-status]');
  const button=root.querySelector('[data-cloud-now]');
  const resolve=root.querySelector('[data-cloud-resolve]');
  let session=null;
  function report(s,message){
    if(session===s)status.textContent=message;
  }
  function failure(s,err){
    if(err instanceof DOMException){report(s,'同步未完成：'+storageFailure(err));return;}
    const denied=String(err?.code).includes('permission-denied');
    const known=err instanceof Error&&/[\u3400-\u9fff]/.test(err.message);
    report(s,denied?'雲端未授權。資料仍在本機，請確認管理帳號與同步權限。':
      known?err.message:'暫時無法同步。已保留本機資料，請檢查連線後重試。');
  }
  function schedule(s,delay=850){
    if(!s||session!==s)return;
    clearTimeout(s.timer);
    s.timer=setTimeout(()=>sync(s),delay);
  }
  async function sync(s){
    if(!s||!s.active())return;
    if(s.busy){s.again=true;return;}
    s.busy=true;button.disabled=true;resolve.hidden=true;
    clearTimeout(s.timer);
    report(s,'正在核對本機及雲端資料…');
    try{
      const result=await syncSales(s);
      if(!s.active())return;
      s.conflict=result.conflict?result:null;
      resolve.hidden=!s.conflict;
      report(s,result.message);
      if(result.again)s.again=true;
    }catch(err){failure(s,err);}
    finally{
      s.busy=false;
      if(session===s){
        button.disabled=false;
        if(s.again){s.again=false;schedule(s,350);}
      }
    }
  }
  function setOwner(user,api,db,auth){
    const previous=session;
    session=null;
    if(previous){clearTimeout(previous.timer);previous.stop?.();}
    status.textContent='';resolve.hidden=true;button.disabled=true;
    if(!user?.uid)return;
    const uid=user.uid;
    const s={uid,store:getStore(),onLoaded,canLoad,active:()=>session===s&&auth.currentUser?.uid===uid};
    session=s;
    s.remote=firestoreSales(api,db,uid,s.active);
    s.stop=s.remote.watch(version=>{
      if(!s.active())return;
      let base;
      try{base=JSON.parse(s.store.getItem(trackingKey(uid))||'null');}catch{report(s,'讀不到同步版本，請先備份。');return;}
      if(version&&version!==base?.version)schedule(s,450);
    },err=>failure(s,err));
    sync(s);
  }
  function changed(){
    if(!session)return;
    report(session,'已存本機，等待同步。');schedule(session);
  }
  button.addEventListener('click',()=>sync(session));
  resolve.addEventListener('click',()=>{
    const s=session, conflict=s?.conflict;
    if(!conflict||!s.active())return;
    const dialog=document.createElement('dialog');
    dialog.className='order-check sales-conflict';
    dialog.innerHTML=`<form method="dialog"><h2>兩邊都有資料變動</h2>
      <p>本機　${describe(conflict.local)}</p><p>雲端　${describe(conflict.other)}</p>
      <p>已暫停自動同步。可先分別下載兩份完整資料，再決定保留哪一版。選擇版本會替換另一邊的銷售和獎金資料。</p>
      <button type="button" data-copy-both class="secondary-button">下載兩版核對資料</button>
      <footer><button value="cancel" class="secondary-button" autofocus>先不變更</button>
      <button value="remote">保留雲端版</button><button value="local">保留本機版</button></footer></form>`;
    dialog.querySelector('[data-copy-both]').onclick=()=>{
      if(!s.active())return;
      const url=URL.createObjectURL(new Blob([JSON.stringify({local:conflict.local,cloud:conflict.other})],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download='Parahood_同步差異_'+Date.now()+'.json';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    };
    dialog.onclose=async()=>{
      dialog.remove();
      const choice=dialog.returnValue;
      if(!['local','remote'].includes(choice)||!s.active()||s.busy)return;
      if(!window.confirm('確認以'+(choice==='local'?'本機資料取代雲端':'雲端資料取代本機')+'？包含所有銷售、草稿、入帳標記及獎金試算。'))return;
      s.busy=true;button.disabled=true;resolve.hidden=true;
      try{
        const local=JSON.stringify(conflict.local),cloud=JSON.stringify(conflict.other);
        const hash=await fingerprint(choice==='local'?local:cloud);
        const now=await s.remote.read(conflict.version);
        await s.store.assertCurrent?.();
        const safe=()=>s.active()&&canLoad()&&now.version===conflict.version&&JSON.stringify(currentData(s.store,s.uid))===local;
        if(!safe())throw Error('資料或編輯狀態已變動，請重新同步。');
        let version=conflict.version;
        if(choice==='remote'){
          await applyCloud(s.store,s.uid,conflict.other,version,hash,safe);
          if(s.active())onLoaded(s.uid);
        }else{
          version=await s.remote.write(version,local);
          if(s.active())await writeEntries(s.store,[[trackingKey(s.uid),JSON.stringify({version,hash})]],s.active);
        }
        if(!s.active())return;
        s.conflict=null;report(s,'已依選擇同步。');
      }catch(err){failure(s,err);}
      finally{if(s.active()){s.busy=false;button.disabled=false;resolve.hidden=!s.conflict;schedule(s,500);}}
    };
    document.body.append(dialog);dialog.showModal();
  });
  window.addEventListener('online',()=>schedule(session,200));
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='visible')schedule(session,500);
    else if(session?.timer)sync(session);
  });
  return {setOwner,changed};
}
