import {amountText, recipientKey, trialMonths} from './host-statement.js?v=20261226-calendar';
import {calendarId,daysInMonth,decodeDay,marginSummary,parseCodes,taipeiDay} from './host-calendar.js?v=20261226-performance';

const money=n=>'NT$ '+amountText(n);
const conflict=()=>Error('帳號、銷售或登記內容已變動，請重新整理後核對。');
const revision=s=>s.exists()?s.data().updatedAt.seconds+'.'+s.data().updatedAt.nanoseconds:'';

export async function calendarRoster({api,db,active}) {
  const snap=await api.getDocsFromServer(api.collection(db,'hostCalendars'));
  if(!active())throw conflict();
  return snap.docs.map(d=>({email:d.id,...d.data()})).sort((a,b)=>a.name.localeCompare(b.name,'zh-TW'));
}
function entriesFor(person,entries,reviews){
  const published=new Map(reviews.docs.map(d=>[d.id,d]));
  const today=taipeiDay();
  return entries.docs.map(d=>{
    const day=decodeDay(d),prior=published.get(d.id);
    return {email:person.email,enabled:person.enabled,name:day.host||person.name,...day,
      approved:prior?.data().items,review:prior?revision(prior):''};
  }).filter(d=>(d.enabled||d.approved)&&(d.invalid||d.codes.length||d.approved)&&d.date<=today);
}
export function calendarStore(context) {
  const {api,db,active,reserved,uid}=context;
  const account=email=>api.doc(db,'hostCalendars',recipientKey(email));
  const check=()=>{if(!active())throw conflict();};
  async function load(month) {
    check();
    const roster=await calendarRoster(context);
    const days=(await Promise.all(roster.map(async person=>{
      const ref=account(person.email);
      if(person.hosts&&month){
        const snapshot=await api.getDocFromServer(api.doc(ref,'margins',month));
        person.published=snapshot.data()?.totals;
        person.marginRevision=revision(snapshot);
      }
      const [entries,reviews]=await Promise.all(['days','approved'].map(k=>
        api.getDocsFromServer(api.collection(ref,k))));
      return entriesFor(person,entries,reviews);
    }))).flat();
    check();
    return {roster,days:days.sort((a,b)=>b.date.localeCompare(a.date)||a.email.localeCompare(b.email))};
  }
  function watch(show,fail){
    let generation=0,stops=[],live=true;
    function reset(){generation++;for(const stop of stops)stop();stops=[];}
    function listen(ref,receive,current=null){
      const valid=()=>live&&(current===null||current===generation)&&active();
      return api.onSnapshot(ref,{includeMetadataChanges:true},snap=>{
        if(!valid()||snap.metadata.hasPendingWrites)return;
        if(snap.metadata.fromCache){fail();return;}
        receive(snap);
      },()=>{if(valid())fail();});
    }
    const off=listen(api.collection(db,'hostCalendars'),snap=>{
      reset();
      const roster=snap.docs.map(d=>({email:d.id,...d.data()}));
      const accounts=roster.map(person=>({person}));
      const render=()=>{
        if(accounts.every(a=>a.days&&a.approved))
          show({roster,days:accounts.flatMap(a=>entriesFor(a.person,a.days,a.approved))});
      };
      for(const entry of accounts)for(const key of ['days','approved']){
        stops.push(listen(api.collection(account(entry.person.email),key),s=>{entry[key]=s;render();},generation));
      }
      render();
    });
    return ()=>{live=false;off();reset();};
  }
  async function correct(day,n,edit){
    check();
    if(day.approved||!day.codes[n])throw conflict();
    const ref=account(day.email);
    const {date,host,sku,helper}=edit||{};
    if(edit){
      if(!daysInMonth(date.slice(0,7)).includes(date)||date>taipeiDay())throw Error('請選擇已上播的日期。');
      const parsed=parseCodes(sku);
      if(parsed.length!==1||parsed[0]!==sku||!helper||helper.length>40)throw Error('請輸入一個團號及小幫手姓名。');
    }
    await api.runTransaction(db,async tx=>{
      const profile=(await tx.get(ref)).data();
      if(!profile?.enabled||(!day.host&&profile.name!==day.name))throw conflict();
      if(edit&&(profile.hosts?!profile.hosts.includes(host):!!host))throw conflict();
      async function read(id){
        const slot=decodeDay(await tx.get(api.doc(ref,'days',id)));
        if((await tx.get(api.doc(ref,'approved',id))).exists())throw Error('該日銷售已發布，請先撤回再修正。');
        if(slot.invalid)throw conflict();
        return slot;
      }
      const from=await read(day.id);
      if(from.revision!==day.revision||from.codes[n]!==day.codes[n])throw conflict();
      from.codes.splice(n,1);from.helpers.splice(n,1);
      const target=edit?calendarId(date,host):day.id;
      const to=target===day.id?from:await read(target);
      if(edit){
        if(to.codes.includes(sku))throw Error('該主播在這天已有相同團號。請核對後移除重複登記。');
        const at=to===from?n:to.codes.length;
        to.codes.splice(at,0,sku);to.helpers.splice(at,0,helper);
      }
      check();
      for(const slot of new Set([from,to])){
        const codes=slot.codes.join('\n');
        parseCodes(codes);
        tx.set(api.doc(ref,'days',slot.id),{codes,helpers:slot.helpers,updatedAt:api.serverTimestamp()});
      }
    });
  }
  async function register(name,email,previous,hosts) {
    check();
    const address=recipientKey(email);
    name=name.trim();
    if(!name||name.length>40||reserved.some(e=>e.toLowerCase()===address))throw Error('請核對姓名，並使用與 ERP 管理或查帳不同的 Google 帳號。');
    if(hosts&&(!hosts.length||hosts.length>40||hosts.some(n=>!n||n.length>40||/[~\/\u0000-\u001f]/.test(n))))
      throw Error('請輸入 1 至 40 位主播，姓名不可超過 40 字或包含 ~ 或 /。');
    const roster=await calendarRoster(context);
    if(!previous&&roster.some(r=>(!hosts&&r.name===name)||r.email===address))throw Error('姓名或信箱已登記，請先核對名單。');
    if((hosts||previous?.hosts)&&!previous?.enabled&&roster.some(r=>r.hosts&&r.enabled&&r.email!==address))
      throw Error('已有共用帳號，請先停用舊帳號。');
    const ref=account(address);
    await api.runTransaction(db,async tx=>{
      const snap=await tx.get(ref);
      if(hosts&&!previous){
        for(const period of trialMonths){
          const routes=(await tx.get(api.doc(db,'hostBonus',period))).data()?.routes||[];
          if(routes.some(r=>r.email===address))throw Error('這個信箱已收過個人試算。請先撤回，或使用其他公司帳號。');
        }
      }
      check();
      if(previous ? snap.data()?.enabled!==previous.enabled||snap.data()?.name!==name : snap.exists())throw conflict();
      if(previous&&JSON.stringify(previous.hosts)!==JSON.stringify(snap.data()?.hosts))throw conflict();
      const names=hosts||previous?.hosts;
      const enabled=hosts?previous?.enabled??true:!previous?.enabled;
      tx.set(ref,names?{name,enabled,hosts:names}:{name,enabled});
    });
  }
  async function margins(person,month,totals){
    check();
    const ref=account(person.email),doc=api.doc(ref,'margins',month);
    const version=totals?await context.versionForPublish():null;
    const snapshot={};
    if(totals){
      const {dates}=marginSummary(totals,month);
      if(!version||!dates.length)throw Error('請先確認整團並同步雲端試算。');
      for(const date of dates)snapshot[date]=totals[date];
    }
    await api.runTransaction(db,async tx=>{
      const prior=await tx.get(doc);
      if(revision(prior)!==person.marginRevision)throw conflict();
      check();
      if(!totals){tx.delete(doc);return;}
      const profile=(await tx.get(ref)).data();
      const synced=await tx.get(api.doc(db,'salesSync',uid));
      if(!profile?.enabled||!profile.hosts||synced.data()?.version!==version)throw conflict();
      check();
      tx.set(doc,{totals:snapshot,updatedAt:api.serverTimestamp()});
    });
  }
  async function review(day,remove=false) {
    check();
    const ref=account(day.email),doc=api.doc(ref,'approved',day.id);
    // Withdrawal must still work when the ERP draft has unsynced changes.
    const version=remove?null:await context.versionForPublish();
    if(!remove&&(!version||!day.ready||!day.enabled||!day.items.length||
        day.items.some((i,n)=>i.sku!==day.codes[n]||!Number.isFinite(i.sales))))throw conflict();
    await api.runTransaction(db,async tx=>{
      const old=await tx.get(doc);
      if(revision(old)!==day.review)throw conflict();
      if(remove){
        check();
        if(!old.exists())throw conflict();
        tx.delete(doc);
        return;
      }
      const profile=(await tx.get(ref)).data();
      const report=decodeDay(await tx.get(api.doc(ref,'days',day.id)));
      const synced=await tx.get(api.doc(db,'salesSync',uid));
      check();
      if(!profile?.enabled||(report.host||profile.name)!==day.name||report.revision!==day.revision||
          synced.data()?.version!==version||JSON.stringify(report.codes)!==JSON.stringify(day.codes))throw conflict();
      tx.set(doc,{items:day.items.map(({sku,sales})=>({sku,sales})),updatedAt:api.serverTimestamp()});
    });
  }
  return {load,register,review,margins,watch,correct};
}

function element(tag,text,cls=''){
  const el=document.createElement(tag);
  el.className=cls;el.textContent=text;return el;
}
function action(label,fn,secondary=true){
  const el=element('button',label,secondary?'secondary-button':'');
  el.type='button';el.onclick=fn;return el;
}
export function openCalendarReview(context,month,reconcile,assign,totals={}) {
  const store=calendarStore(context);
  const dialog=document.createElement('dialog');
  dialog.className='order-check host-publisher calendar-review';
  dialog.setAttribute('aria-label','主播月曆對帳');
  dialog.innerHTML=`<header><small>銷售計算　／　<span data-period></span></small><h2>主播月曆對帳</h2>
    <p>依上播日與貨號核對。優先用整團完整檔，沒有完整檔時加總已儲存的每日銷售。兩種來源不會相加。</p></header>
    <details data-fold><summary>主播帳號管理</summary>
      <h3>公司共用帳號</h3>
      <p>所有使用者都能選主播、修改未核對的貨號及查看已發布的團隊數字。共用帳號不提供個人獎金。</p>
      <form data-team>
        <label>公司共用 Gmail<input name="account" required type="email" placeholder="公司專用 Google 帳號"></label>
        <label>主播名單<input name="names" required maxlength="1640" placeholder="用頓號或逗號分隔"></label>
        <button>開通共用月曆</button>
      </form>
      <h3>個人帳號</h3>
      <form data-register>
        <label>主播姓名<input name="person" required maxlength="40" placeholder="與獎金試算相同"></label>
        <label>Google 信箱<input name="email" required type="email" placeholder="本人登入用信箱"></label>
        <button>開通月曆</button>
      </form><div data-roster></div>
      <p>停用會暫停本人填寫及查看月曆銷售。若需撤回已發布的獎金，請到「發布主播試算」操作。</p>
    </details>
    <div data-margins></div>
    <div class="review-controls"><strong data-count></strong><button type="button" data-reload class="secondary-button">重新整理</button></div>
    <p role="status" data-status></p><div data-list></div>
    <footer><button type="button" class="secondary-button" data-close>關閉</button></footer>`;
  const get=k=>dialog.querySelector('[data-'+k+']');
  get('period').textContent=month;
  const list=get('list'),roster=get('roster'),form=get('register'),status=get('status'),team=get('team');
  let selectedTeam=null;
  let busy=false;
  const live=()=>dialog.open&&context.active();
  const report=err=>{status.textContent=/[\u3400-\u9fff]/.test(err.message)?err.message:'無法讀取或更新月曆，請檢查網路與登入權限。';status.scrollIntoView({block:'nearest'});};
  async function run(task,done=''){
    if(busy)return;
    if(!live())return report(conflict());
    busy=true;dialog.setAttribute('aria-busy','true');status.textContent='正在核對雲端資料…';
    try{
      if(task)await task();
      if(!dialog.open)return;
      const data=await store.load(month);
      if(!live())throw conflict();
      render(data);status.textContent=done;
    }catch(err){if(dialog.open)report(err);}
    finally{busy=false;dialog.removeAttribute('aria-busy');}
  }
  async function verify(day){
    const fresh=reconcile((await store.load()).days).find(d=>d.id===day.id&&d.email===day.email);
    if(!live()||JSON.stringify(fresh)!==JSON.stringify(day))throw conflict();
  }
  function render({roster:people,days}){
    roster.replaceChildren();list.replaceChildren();
    if(!people.length)get('fold').open=true;
    selectedTeam=people.find(p=>p.hosts&&p.enabled);
    team.elements.account.readOnly=!!selectedTeam;
    team.elements.account.value=selectedTeam?.email||'';
    team.elements.names.value=selectedTeam?.hosts.join('、')||'';
    team.querySelector('button').textContent=selectedTeam?'更新主播名單':'開通共用月曆';
    const marginPanel=get('margins');
    marginPanel.replaceChildren();
    for(const p of people){
      if(p.hosts&&(p.enabled||p.published))renderMargins(p,marginPanel);
      const title=p.enabled?'停用':'重新啟用';
      const row=element('div','','review-controls');
      row.append(element('span',p.name+'　'+p.email+(p.enabled?'':'（已停用）')),action(title,()=>{
        if(confirm(title+' '+p.name+'（'+p.email+'）的月曆？'))run(()=>store.register(p.name,p.email,p),'已'+title+'。');
      }));
      roster.append(row);
    }
    const rows=reconcile(days);
    get('count').textContent=rows.length+' 筆上播登記 · '+rows.filter(d=>!d.approved).length+' 筆待核對';
    if(!rows.length)list.append(element('p',people.length?'本月還沒有上播登記。主播送出後，按「重新整理」即可查看。':'本月還沒有上播登記。請先開通主播帳號，再提供主播專區網址。'));
    for(const day of rows){
      const card=element('article','','review-card');
      const label=day.name+'　'+day.date;
      const info=element('div','','review-controls');
      info.append(element('strong',label),element('b',day.approved?'已發布銷售':day.ready?'可核對':'待處理',day.ready?'':'sales-warning'));
      card.append(info,element('small',(day.host?'公司共用 · ':'')+day.email));
      if(day.invalid)card.append(element('p','貨號格式異常，請主播更正。','sales-warning'));
      for(const item of day.items){
        const line=element('div','','review-line');
        line.append(element('b',item.sku+(item.helper?' · '+item.helper:'')),element('span',item.issue||item.source+' · '+item.orders+' 筆',item.issue?'sales-warning':''),
          element('strong',item.issue?'待確認':money(item.sales)));
        card.append(line);
      }
      if(day.ready)card.append(element('p','當日銷售合計　'+money(day.total)));
      const changed=day.approved&&day.approved.some(a=>!day.items.some(i=>i.sku===a.sku&&i.sales===a.sales));
      if(changed)card.append(element('p','原發布數字與目前資料不同　'+day.approved.map(i=>i.sku+' '+money(i.sales)).join('、')+'。請更新或撤回。','sales-warning'));
      const controls=element('div','','review-controls');
      if(!day.ready)card.append(element('p','請到 ERP「主播業績」查看入帳紀錄及修正登記。'));
      if(day.ready && day.items.some(i=>!i.assigned)){
        controls.append(action('帶入上播日與主播',()=>{
          if(!live()||busy||!confirm('將 '+label+' 的 '+day.codes.join('、')+' 和各團小幫手帶入獎金試算草稿？不會新增收入或發布。'))return;
          run(async()=>{
            await verify(day);
            if(!await assign([day]))throw Error('草稿未更新，請關閉視窗後重新核對。');
            dialog.close();
          });
        }));
      }
      if(day.approved)controls.append(action('撤回本日銷售',()=>{
        if(confirm('撤回 '+label+' 的銷售額，讓本人重新編輯貨號？已發布獎金與試算草稿仍保留。'))run(()=>store.review(day,true),'已撤回銷售。');
      }));
      if(day.ready&&(!day.approved||changed))controls.append(action(changed?'更新本日銷售':'核對並發布銷售',()=>{
        if(!live()||busy||!confirm('將 '+label+' 的 '+day.codes.length+' 團銷售合計 '+money(day.total)+' 發布給 '+day.email+'？\n'+(day.host?'使用此共用帳號的所有人都能看到這些銷售額。':'核對後將鎖定當日貨號，預估獎金仍由「發布主播試算」另行發布。')))return;
        run(async()=>{await verify(day);await store.review(day);},'已發布給 '+day.name+'。');
      },false));
      card.append(controls);list.append(card);
    }
  }
  function renderMargins(p,panel){
    const box=element('section','','review-card');
    const {dates,total}=marginSummary(totals,month);
    box.append(element('strong',month+' 團隊合計毛利'),element('p',p.email+(p.enabled?'':'（已停用）')),
      element('p','只計已確認整團的銷售額減成本，按上播日加總。銷售與毛利分開發布，調整後請重新發布。'));
    if(dates.length){
      const preview=element('details','');
      preview.append(element('summary','本次試算　'+money(total)+' · '+dates.length+' 個上播日'));
      for(const d of dates)preview.append(element('p',d+'　'+money(totals[d])));
      box.append(preview);
    }else box.append(element('p','目前沒有已確認整團的毛利。'));
    const controls=element('div','','review-controls');
    if(p.published){
      const prior=marginSummary(p.published,month);
      const changed=prior.dates.length!==dates.length||dates.some(d=>p.published[d]!==totals[d]);
      box.append(element('p','已發布　'+money(prior.total)+(changed?' · 資料已異動，請更新或撤回。':''),changed?'sales-warning':''));
      controls.append(action('撤回合計毛利',()=>{
        if(confirm('撤回 '+p.email+' 的 '+month+' 每日與當月合計毛利？'))run(()=>store.margins(p,month,null),'已撤回合計毛利。');
      }));
    }
    if(p.enabled&&dates.length)controls.append(action(p.published?'更新合計毛利':'發布合計毛利',()=>{
      if(confirm('將 '+month+' 全部已確認整團的每日毛利和當月合計 '+money(total)+' 發布給 '+p.email+'？共用帳號的所有人都能查看。'))
        run(()=>store.margins(p,month,totals),'已發布團隊合計毛利。');
    },false));
    box.append(controls);panel.append(box);
  }
  team.onsubmit=e=>{
    e.preventDefault();
    const address=team.elements.account.value.trim();
    const names=[...new Set(team.elements.names.value.split(/[，、,;；]+/).map(x=>x.trim()).filter(Boolean))];
    if(!names.length)return report(Error('請填寫主播名單。'));
    if(!confirm((selectedTeam?'更新':'開通')+' '+address+' 的團隊月曆？\n主播名單　'+names.join('、')+'\n請確認這是公司共用帳號，所有使用者都能查看團隊資料。'))return;
    run(()=>store.register('團隊共用',address,selectedTeam,names),'已儲存共用月曆。請使用公司帳號重新登入。');
  };
  form.onsubmit=e=>{
    e.preventDefault();
    const person=form.elements.person.value.trim(),email=form.elements.email.value.trim();
    if(!person||!confirm('開通 '+person+'（'+email+'）的個人上播月曆？'))return;
    run(async()=>{await store.register(person,email);form.reset();},'已開通月曆，請主播使用該信箱登入。');
  };
  get('reload').onclick=()=>run();
  get('close').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);dialog.showModal();run();
}
