import { recipientKey, trialMonths } from './host-statement.js?v=20261226-calendar';

export function taipeiDay() {
  return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date());
}

export function daysInMonth(month) {
  if (!trialMonths.includes(month)) throw Error('月份不在試行期間內。');
  const [year,m]=month.split('-').map(Number);
  const count=new Date(Date.UTC(year,m,0)).getUTCDate();
  return Array.from({length:count},(_,index)=>month+'-'+String(index+1).padStart(2,'0'));
}

// Keep leading zeroes, hyphens and case. A typo must never select a similar group.
export function parseCodes(raw) {
  if (typeof raw!=='string' || raw.length>1600) throw Error('請縮短貨號清單。');
  const values=raw.split(/[\s,，、;；]+/u).filter(Boolean);
  if (values.some(v=>v.length>80 || /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(v) || v==='未提供貨號'))
    throw Error('貨號過長或格式有誤，請核對後再送出。');
  const codes=[...new Set(values)];
  if (codes.length>50) throw Error('一天最多可登記 50 個貨號。');
  return codes;
}

export function decodeDay(snap) {
  if (!snap.exists()) return {date:snap.id, codes:[], revision:''};
  const data=snap.data();
  const revision=data.updatedAt.seconds+'.'+data.updatedAt.nanoseconds;
  try {
    return {date:snap.id, codes:parseCodes(data.codes), revision};
  } catch {
    return {date:snap.id, codes:[], revision, invalid:true};
  }
}

// One document per account and day. Do not let an older tab overwrite another edit.
export async function submitDay(api,db,email,date,raw,revision,active) {
  if (!daysInMonth(date.slice(0,7)).includes(date) || date>taipeiDay()) throw Error('請選擇已上播的日期。');
  const codes=parseCodes(raw);
  const ref=api.doc(db,'hostCalendars',recipientKey(email),'days',date);
  return api.runTransaction(db,async tx=>{
    const current=decodeDay(await tx.get(ref));
    if (!active()) throw Error('帳號或日期已變更。');
    if (current.revision!==revision) throw Error('另一台裝置已修改這天的貨號，請重新載入後核對。');
    tx.set(ref,{codes:codes.join('\n'),updatedAt:api.serverTimestamp()});
  });
}

export function watchCalendar(api,db,email,show,fail) {
  const ref=api.doc(db,'hostCalendars',recipientKey(email));
  let alive=true, stops=[];
  const cancel=()=>{for(const off of stops) off();stops=[];};
  const stopAccount=api.onSnapshot(ref,{includeMetadataChanges:true},snap=>{
    if (!alive || snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
    cancel();
    if (!snap.data()?.enabled) {show(null,[]);return;}
    const name=snap.data().name;
    const values={};
    for(const key of ['days','approved']){
      stops.push(api.onSnapshot(api.collection(ref,key),{includeMetadataChanges:true},list=>{
        if(!alive || list.metadata.fromCache || list.metadata.hasPendingWrites)return;
        values[key]=list.docs;
        if(values.days && values.approved){
          const reviewed=new Map(values.approved.map(d=>[d.id,d.data().items]));
          show(name,values.days.map(d=>({...decodeDay(d),approved:reviewed.get(d.id)})));
        }
      },()=>{if(alive){cancel();fail();}}));
    }
  },()=>{if(alive)fail();});
  return ()=>{alive=false;stopAccount();cancel();};
}
