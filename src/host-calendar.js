import { recipientKey, trialMonths, amountText } from './host-statement.js?v=20261226-calendar';

export function grossGoal(gross) {
  const target=500000;
  if(!Number.isFinite(gross))return {target,percent:null,delta:null,caption:'尚未發布本月毛利'};
  const delta=(Math.round(gross*100)-target*100)/100;
  return {target,delta,percent:gross*100/target,caption:delta===0?'剛好達標':
    (delta>0?'超標 ':'距目標還差 ')+'NT$ '+amountText(Math.abs(delta))};
}

export function renderGoal(root,gross) {
  const goal=grossGoal(gross);
  const line=document.createElement('div'),label=document.createElement('span'),value=document.createElement('strong');
  label.textContent='月毛利目標 NT$ '+amountText(goal.target);
  value.textContent=goal.percent==null?'待發布':'達成率 '+amountText(goal.percent)+'%';
  line.append(label,value);
  const bar=document.createElement('progress');
  bar.max=100;bar.value=Math.max(0,Math.min(100,goal.percent||0));
  bar.setAttribute('aria-label','月毛利達成率');bar.setAttribute('aria-valuetext',value.textContent);
  const caption=document.createElement('b');
  caption.textContent=goal.caption;
  root.replaceChildren(line,bar,caption);
}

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
  const [date,host]=snap.id.split('~');
  const slot={date,host,id:snap.id};
  if (!snap.exists()) return {...slot,codes:[],helpers:[],revision:''};
  const data=snap.data();
  const revision=data.updatedAt.seconds+'.'+data.updatedAt.nanoseconds;
  try {
    const codes=parseCodes(data.codes);
    const helpers=codes.map((_,i)=>{
      const value=data.helpers?.[i];
      return typeof value==='string'&&value.length<=40?value.trim():'';
    });
    return {...slot,codes,helpers,revision};
  } catch {
    return {...slot,codes:[],helpers:[],revision,invalid:true};
  }
}

export const calendarId=(date,host)=>host?date+'~'+host:date;

export function marginSummary(totals,month){
  const valid=new Set(daysInMonth(month));
  let cents=0;
  const dates=Object.keys(totals).sort();
  for(const date of dates){
    const n=totals[date];
    if(!valid.has(date)||!Number.isFinite(n)||!Number.isSafeInteger(Math.round(n*100)))
      throw Error('毛利合計資料不完整，請重新核對。');
    cents+=Math.round(n*100);
  }
  return {dates,total:cents/100};
}

// Separate slots allow two presenters to save the same date independently.
export async function submitDay(api,db,email,date,raw,revision,active,host='',helpers=[]) {
  if (!daysInMonth(date.slice(0,7)).includes(date) || date>taipeiDay()) throw Error('請選擇已上播的日期。');
  const codes=parseCodes(raw);
  if(helpers.length!==codes.length||helpers.some(h=>typeof h!=='string'||!h.trim()||h.length>40))
    throw Error('請逐團填入小幫手姓名。');
  const ref=api.doc(db,'hostCalendars',recipientKey(email),'days',calendarId(date,host));
  return api.runTransaction(db,async tx=>{
    const current=decodeDay(await tx.get(ref));
    if (!active()) throw Error('帳號或日期已變更。');
    if (current.revision!==revision) throw Error('另一台裝置已修改這天的貨號，請重新載入後核對。');
    tx.set(ref,{codes:codes.join('\n'),helpers:helpers.map(h=>h.trim()),updatedAt:api.serverTimestamp()});
  });
}

export function watchCalendar(api,db,email,month,show,fail) {
  const ref=api.doc(db,'hostCalendars',recipientKey(email));
  let alive=true, stops=[];
  const cancel=()=>{for(const off of stops) off();stops=[];};
  const stopAccount=api.onSnapshot(ref,{includeMetadataChanges:true},snap=>{
    if (!alive || snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
    cancel();
    const profile=snap.data();
    const hosts=profile?.hosts;
    if (!profile?.enabled) {show(null,[],hosts);return;}
    const name=profile.name;
    const values={};
    function render(){
      if(!values.days||!values.approved||(hosts&&!values.margins))return;
      const reviewed=new Map(values.approved.map(d=>[d.id,d.data().items]));
      show(name,values.days.map(d=>({...decodeDay(d),approved:reviewed.get(d.id)})),hosts,values.margins?.data());
    }
    const failed=()=>{if(alive){cancel();fail();}};
    if(hosts)stops.push(api.onSnapshot(api.doc(ref,'margins',month),{includeMetadataChanges:true},doc=>{
      if(!alive || doc.metadata.fromCache || doc.metadata.hasPendingWrites)return;
      values.margins=doc;render();
    },failed));
    for(const key of ['days','approved']){
      stops.push(api.onSnapshot(api.collection(ref,key),{includeMetadataChanges:true},list=>{
        if(!alive || list.metadata.fromCache || list.metadata.hasPendingWrites)return;
        values[key]=list.docs;
        render();
      },failed));
    }
  },()=>{if(alive)fail();});
  return ()=>{alive=false;stopAccount();cancel();};
}
