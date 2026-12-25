import {firebaseConfig} from './firebase-web.js';
import {amountText, trialMonths, watchOwnStatement, publishedTime} from './host-statement.js?v=20261226-calendar';
import {calendarId, daysInMonth, marginSummary, parseCodes, renderGoal, submitDay, taipeiDay, watchCalendar} from './host-calendar.js?v=20261226-performance';

const byId=id=>document.getElementById(id);
const login=byId('login'), exit=byId('exit'), month=byId('month'), retry=byId('retry');
const note=byId('login-note'), notice=byId('notice'), rows=byId('rows'), published=byId('published');
for(const m of trialMonths) month.add(new Option(m.replace('-',' 年 ')+' 月',m));
const today=taipeiDay().slice(0,7);
month.value=trialMonths.includes(today)?today:(today<trialMonths[0]?trialMonths[0]:trialMonths.at(-1));

let statement=null;
function clearStatement() {
  statement=null;
  published.hidden=true;
  rows.replaceChildren();
  for (const key of ['amount','owner','updated','count','notice']) byId(key).textContent='';
  retry.hidden=true;
}
function display(state, data, time) {
  clearStatement();
  if(state==='empty') {
    notice.textContent='這個月份還沒有發布獎金試算。已核對的銷售額可在上方月曆查看。';
    retry.hidden=false;
    return;
  }
  if(state!=='published'){
    notice.textContent=state==='waiting'?'正在確認最新發布狀態…':'暫時無法讀取。請確認網路連線及登入帳號，稍後重試。';
    retry.hidden=false;
    return;
  }
  statement=data;
  byId('amount').textContent=amountText(data.bonus);
  byId('count').textContent=data.items.length;
  byId('owner').textContent=data.name+'　／　主播';
  byId('updated').textContent=time?'發布時間　'+time+'（台灣時間）':'';
  for(const item of data.items.slice().sort((a,b)=>b.date.localeCompare(a.date))){
    const tr=document.createElement('tr');
    for(const value of [item.date.slice(5).replace('-','/'),item.sku,amountText(item.bonus)]){
      const td=document.createElement('td');
      td.textContent=value;tr.append(td);
    }
    rows.append(tr);
  }
  published.hidden=false;
}

const grid=byId('cal-grid'),editor=byId('codes'),save=byId('save-day'),panel=byId('calendar');
const entry=byId('day-entry'), dayItems=byId('day-items'), feedback=byId('day-note');
const setNote=(s='',tone='')=>{feedback.textContent=s;feedback.dataset.tone=tone;};
const money=n=>'NT$ '+amountText(n);
const sum=(items,key)=>items.reduce((n,i)=>n+Math.round(100*i[key]),0)/100;
let chosen='', name='', entries=new Map(), dirty=false, writing=false, revision='', calendarStatus='';
const picker=byId('team-host');
let team=null,host='',margins=null;
const helperBox=byId('helpers');
let helperValues=new Map();
function drawHelpers(record,reset=false){
  if(!helperBox)return;
  if(reset)helperValues=new Map((record?.codes||[]).map((sku,i)=>[sku,record.helpers[i]||'']));
  helperBox.replaceChildren();
  let codes;
  try{codes=parseCodes(editor.value);}catch(err){setNote(err.message,'error');return;}
  for(const sku of codes){
    const label=document.createElement('label'),field=document.createElement('input');
    label.textContent=sku;
    field.value=helperValues.get(sku)||'';field.maxLength=40;field.autocomplete='off';
    field.placeholder='小幫手姓名';field.setAttribute('aria-label',sku+' 小幫手');field.required=true;
    field.oninput=()=>{dirty=true;helperValues.set(sku,field.value);setNote('尚未儲存');};
    label.append(field);helperBox.append(label);
  }
  if(codes.length>1){
    const fill=document.createElement('button');fill.type='button';fill.textContent='將第一團小幫手套用到其餘空白欄位';
    fill.onclick=()=>{
      const first=helperValues.get(codes[0])?.trim();
      if(!first){helperBox.querySelector('input')?.focus();return;}
      for(const sku of codes)if(!helperValues.get(sku)?.trim())helperValues.set(sku,first);
      dirty=true;drawHelpers();setNote('尚未儲存');
    };
    helperBox.append(fill);
  }
}
function clearTeam(){
  team=margins=null;host='';
  byId('team-summary').hidden=byId('host-picker').hidden=true;
  byId('team-target')?.replaceChildren();
  picker.replaceChildren();
  for(const id of ['monthly-sales','monthly-margin','margin-time'])byId(id).textContent='';
  byId('portal-heading').textContent='上播月曆';
}
function clearCalendar(){
  clearTeam();
  helperValues.clear();helperBox?.replaceChildren();
  panel.hidden=true;entries.clear();name='';calendarStatus='';chosen='';revision='';
  grid.replaceChildren();dayItems.replaceChildren();editor.value='';setNote();
  byId('cal-name').textContent=byId('day-count').textContent=byId('cal-date').textContent='';
  entry.hidden=true;byId('day-refresh').hidden=true;
  dirty=writing=month.disabled=save.disabled=editor.disabled=false;
}
function dayRow(label,value,done=false){
  const line=document.createElement('div'),a=document.createElement('b'),b=document.createElement('span');
  line.className='cal-item'+(done?' done':'');
  a.textContent=label;b.textContent=value;line.append(a,b);dayItems.append(line);return line;
}
function drawTeam(dayEntries){
  const approved=dayEntries.flatMap(d=>d.approved||[]);
  const monthSales=[...entries.values()].filter(d=>d.date.startsWith(month.value)).flatMap(d=>d.approved||[]);
  const totals=margins?.totals||{},summary=marginSummary(totals,month.value);
  byId('team-summary').hidden=false;
  byId('monthly-sales').textContent=monthSales.length?money(sum(monthSales,'sales')):'尚未發布';
  byId('monthly-margin').textContent=summary.dates.length?money(summary.total):'尚未發布';
  if(byId('team-target'))renderGoal(byId('team-target'),summary.dates.length?summary.total:null);
  byId('margin-time').textContent=margins?'毛利更新　'+publishedTime(margins.updatedAt)+'（台灣時間）':'';
  for(const day of dayEntries){
    if(!day.codes.length)continue;
    dayRow(day.host,'').classList.add('team-label');
    for(const [i,sku] of day.codes.entries()){
      const item=day.approved?.find(i=>i.sku===sku);
      dayRow(sku+' · '+(day.helpers[i]||'待補小幫手'),item?money(item.sales):'待核對',!!item);
    }
  }
  dayRow('當日已發布銷售額',approved.length?money(sum(approved,'sales')):'尚未發布').classList.add('team-amount');
  dayRow('當日合計毛利',Object.hasOwn(totals,chosen)?money(totals[chosen]):'尚未發布').classList.add('team-amount');
}
picker.onchange=()=>{
  if(!allowChange()){picker.value=host;return;}
  host=picker.value;dirty=false;drawCalendar();
};
function allowChange(){
  return !writing && (!dirty || confirm('當日貨號還沒儲存，確定放棄修改？'));
}
function choose(date){
  if(date===chosen || !allowChange())return;
  chosen=date;dirty=false;setNote();drawCalendar();
  grid.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
}
function drawCalendar(){
  if(!chosen)return;
  const now=taipeiDay(),selected=entries.get(calendarId(chosen,host));
  const byDate=new Map();
  for(const day of entries.values()){
    if(!byDate.has(day.date))byDate.set(day.date,[]);
    byDate.get(day.date).push(day);
  }
  const bonuses=statement?.items||[];
  panel.hidden=false;
  byId('cal-name').textContent=team?'團隊上播日':name?name+' 的上播日':'選擇上播日';
  const todayButton=byId('go-today');
  todayButton.hidden=!trialMonths.includes(now.slice(0,7));
  todayButton.disabled=writing;
  grid.replaceChildren();
  for(const date of daysInMonth(chosen.slice(0,7))){
    const days=byDate.get(date)||[],btn=document.createElement('button');
    const count=days.reduce((n,d)=>n+d.codes.length,0);
    const done=days.some(d=>d.approved)||bonuses.some(i=>i.date===date)||Object.hasOwn(margins?.totals||{},date);
    btn.type='button';btn.textContent=String(Number(date.slice(-2)));btn.dataset.date=date;
    btn.setAttribute('aria-pressed',String(date===chosen));
    btn.setAttribute('aria-label',date+(count?' 已登記 '+count+' 團':'')+(done?' 已發布':''));
    if(date.endsWith('-01'))btn.style.gridColumnStart=String(new Date(date+'T00:00:00Z').getUTCDay()+1);
    if(date===now)btn.setAttribute('aria-current','date');
    btn.disabled=writing||date>now;
    const marks=document.createElement('small');
    if(days.some(d=>d.codes.length&&!d.approved))marks.append(document.createElement('i'));
    if(done){const i=document.createElement('i');i.className='done';marks.append(i);}
    btn.append(marks);btn.onclick=()=>choose(date);grid.append(btn);
  }
  const earned=bonuses.filter(i=>i.date===chosen),sales=selected?.approved||[];
  const codes=[...new Set([...(selected?.codes||[]),...earned.map(i=>i.sku)])];
  byId('cal-date').textContent=Number(chosen.slice(5,7))+' 月 '+Number(chosen.slice(-2))+' 日';
  const dayEntries=byDate.get(chosen)||[];
  const count=team?dayEntries.reduce((n,d)=>n+d.codes.length,0):codes.length;
  byId('day-count').textContent=count?count+' 團':'';
  dayItems.replaceChildren();
  if(team&&name)drawTeam(dayEntries);
  if(!team)for(const code of codes){
    const sale=sales.find(i=>i.sku===code),bonus=earned.find(i=>i.sku===code);
    const helper=selected?.helpers[selected.codes.indexOf(code)];
    dayRow(code+(helper?' · '+helper:''),[sale?'銷售 '+money(sale.sales):selected?.codes.includes(code)?'待核對':'',
      bonus?'預估獎金 '+money(bonus.bonus):sale?'獎金待試算':''].filter(Boolean).join(' · '),!!sale||!!bonus);
  }
  if(!team&&sales.length)dayRow('當日銷售合計',money(sum(sales,'sales')),true);
  if(!team&&earned.length)dayRow(earned.length===codes.length?'當日預估獎金':'已發布預估獎金',money(sum(earned,'bonus')),true);
  const locked=!!selected?.approved;
  byId('host-picker').hidden=!team||!name||chosen>now;
  picker.disabled=writing;
  entry.hidden=!name || locked || chosen>now || !!(team&&!host);
  if(!dirty&&!writing){
    editor.value=selected?.codes.join('\n')||'';revision=selected?.revision||'';
    drawHelpers(selected,true);
    setNote(calendarStatus||(chosen>now?'尚未到上播日。':team&&!host?'請先選擇主播，再登記當日貨號。':locked?'已核對。如需更正，請聯絡管理者撤回當日銷售。':
      selected?.invalid?'貨號格式有誤，請重新填寫。':selected?.codes.length?'已登記，待管理者核對銷售額。':''));
  }else if(dirty&&revision!==(selected?.revision||'')){
    setNote('這天已在其他裝置修改，請重新載入。','error');
  }
  byId('day-refresh').hidden=!(dirty&&revision!==(selected?.revision||'') || calendarStatus.startsWith('暫時'));
  save.disabled=editor.disabled=month.disabled=writing;
}

async function start(){
  const [appApi,authApi,api]=await Promise.all([
    import('https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js'),
    import('https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js')
  ]);
  // A separate, memory-only session never inherits the manager's ERP sign-in.
  const app=appApi.initializeApp(firebaseConfig,'host-bonus');
  const auth=authApi.initializeAuth(app,{persistence:authApi.inMemoryPersistence,
    popupRedirectResolver:authApi.browserPopupRedirectResolver});
  const db=api.getFirestore(app);
  const provider=new authApi.GoogleAuthProvider();
  provider.setCustomParameters({prompt:'select_account'});
  let user=null, stop, stopCalendar, epoch=0;
  function reset(){
    ++epoch;
    stop?.();stop=null;stopCalendar?.();stopCalendar=null;clearStatement();clearCalendar();
  }
  function read(preferred,restoreHost=''){
    reset();
    if(!user)return;
    const current=epoch;
    const valid=()=>current===epoch && !!user && user.uid===auth.currentUser?.uid;
    const now=taipeiDay();
    chosen=typeof preferred==='string' && preferred.startsWith(month.value)?preferred:
      now.startsWith(month.value)?now:month.value+'-01';
    calendarStatus='正在讀取月曆…';display('waiting');drawCalendar();
    function failCalendar(){
      if(!valid())return;
      stop?.();stop=null;clearStatement();clearTeam();
      entries.clear();name='';calendarStatus='暫時無法讀取月曆，請重新載入。';drawCalendar();
    }
    try{
      stopCalendar=watchCalendar(api,db,user.email,month.value,(person,days,hosts,report)=>{
        if(!valid())return;
        name=person||'';
        entries=new Map(days.map(d=>[d.id,d]));
        if(hosts){
          stop?.();stop=null;clearStatement();
          if(!name)clearTeam();
          team=hosts;margins=report;
          byId('portal-heading').textContent='團隊上播月曆';
          if(!host&&restoreHost){host=restoreHost;restoreHost='';}
          if(host&&!hosts.includes(host)){host='';dirty=false;editor.value='';}
          picker.replaceChildren(new Option('請選擇主播',''),...hosts.map(n=>new Option(n,n)));
          picker.value=host;
        }else if(!stop){
          byId('portal-heading').textContent='我的上播月曆';
          stop=watchOwnStatement(api,db,user,month.value,
            (...args)=>{if(valid()&&!team){display(...args);drawCalendar();}},
            ()=>{if(valid()&&!team){display('error');drawCalendar();}});
        }
        calendarStatus=name?'':hosts?'共用月曆已停用。':'請提供上方 Google 信箱給管理者開通月曆。';
        drawCalendar();
      },failCalendar);
    }catch{failCalendar();}
  }
  function changeUser(next) {
    reset();
    user=next?.emailVerified && next.email ? next : null;
    byId('email').textContent=user?.email||'';
    byId('signin').hidden=!!user;
    byId('account').hidden=exit.hidden=!user;
    note.textContent=next&&!user?'請使用已驗證的 Google 帳號。':'';
    login.disabled=false;
    if(user) read();
  }
  authApi.onAuthStateChanged(auth,changeUser);
  login.onclick=async()=>{
    login.disabled=true; note.textContent='請在彈出視窗選擇自己的帳號。';
    try{await authApi.signInWithPopup(auth,provider);}
    catch(error){
      note.textContent=error.code==='auth/popup-closed-by-user'?'已取消登入。':
        '登入未完成，請在 Chrome 或 Safari 中開啟這個網址，並允許 Google 登入視窗。';
    }finally {login.disabled=false;}
  };
  month.onchange=()=>{
    if(!allowChange()){month.value=chosen.slice(0,7);return;}
    read();
  };
  retry.onclick=byId('day-refresh').onclick=()=>{if(allowChange())read(chosen,host);};
  byId('go-today').onclick=()=>{
    if(!allowChange())return;
    month.value=taipeiDay().slice(0,7);read(taipeiDay());
  };
  editor.oninput=()=>{dirty=true;setNote('尚未儲存');drawHelpers();};
  entry.onsubmit=async e=>{
    e.preventDefault();
    if(!user||!name||writing||entry.hidden)return;
    const current=epoch,date=chosen,actor=host,slot=calendarId(date,actor);
    const valid=()=>current===epoch&&chosen===date&&actor===host&&user?.uid===auth.currentUser?.uid;
    try{
      const codes=parseCodes(editor.value);
      if(!codes.length){
        if(!entries.get(slot)?.codes.length)throw Error('請填寫貨號。');
        if(!confirm('確定清空 '+date+' '+actor+' 登記的貨號？'))return;
      }
      // Cross-day and cross-host checks are private to the ERP manager.
      writing=true;drawCalendar();setNote('正在儲存…');
      await submitDay(api,db,user.email,date,codes.join('\n'),revision,valid,actor,codes.map(sku=>helperValues.get(sku)||''));
      if(!valid())return;
      dirty=false;writing=false;drawCalendar();
      setNote(codes.length?'已儲存 '+codes.length+' 團，待管理者核對。':'已清空當日貨號。','ok');
    }catch(err){
      if(valid()){writing=false;drawCalendar();setNote(/[\u3400-\u9fff]/.test(err.message)?err.message:'未儲存，請核對權限或重新載入。','error');byId('day-refresh').hidden=false;}
    }
  };
  exit.onclick=async()=>{
    if(!allowChange())return;
    changeUser(null);login.disabled=true;
    try{await authApi.signOut(auth);}catch{location.reload();}
    finally{login.disabled=false;}
  };
  let offlineDraft;
  window.addEventListener('offline',()=>{
    if(!user)return;
    offlineDraft=dirty?{uid:user.uid,date:chosen,host,text:editor.value,revision,helpers:new Map(helperValues)}:null;
    reset();display('error');
    if(offlineDraft)notice.textContent='連線中斷，貨號尚未儲存。請保留此頁，連線恢復後再確認。';
  });
  window.addEventListener('online',()=>{
    const draft=offlineDraft;offlineDraft=null;
    if(!user||draft?.uid!==user.uid){read();return;}
    month.value=draft.date.slice(0,7);read(draft.date,draft.host);
    editor.value=draft.text;revision=draft.revision;dirty=true;helperValues=draft.helpers;drawHelpers();setNote('已恢復連線，請核對後再儲存。');
  });
  window.addEventListener('pagehide',()=>changeUser(null));
  window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
}
start().catch(()=>{
  note.textContent='無法連線登入服務，請檢查網路後重新整理。';
});
