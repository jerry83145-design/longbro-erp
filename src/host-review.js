import {amountText, recipientKey} from './host-statement.js?v=20261226-calendar';
import {decodeDay,taipeiDay} from './host-calendar.js?v=20261226-calendar';

const money=n=>'NT$ '+amountText(n);
const conflict=()=>Error('帳號、銷售或登記內容已變動，請重新整理後核對。');
const revision=s=>s.exists()?s.data().updatedAt.seconds+'.'+s.data().updatedAt.nanoseconds:'';

export async function calendarRoster({api,db,active}) {
  const snap=await api.getDocsFromServer(api.collection(db,'hostCalendars'));
  if(!active())throw conflict();
  return snap.docs.map(d=>({email:d.id,...d.data()})).sort((a,b)=>a.name.localeCompare(b.name,'zh-TW'));
}
export function calendarStore(context) {
  const {api,db,active,reserved,uid}=context;
  const account=email=>api.doc(db,'hostCalendars',recipientKey(email));
  const check=()=>{if(!active())throw conflict();};
  async function load() {
    check();
    const roster=await calendarRoster(context);
    const days=(await Promise.all(roster.map(async person=>{
      const ref=account(person.email);
      const [entries,reviews]=await Promise.all(['days','approved'].map(k=>
        api.getDocsFromServer(api.collection(ref,k))));
      const published=new Map(reviews.docs.map(d=>[d.id,d]));
      return entries.docs.map(d=>{
        const day=decodeDay(d),prior=published.get(d.id);
        return {...person,...day,approved:prior?.data().items,review:prior?revision(prior):''};
      }).filter(d=>(d.enabled||d.approved)&&(d.invalid||d.codes.length||d.approved)&&d.date<=taipeiDay());
    }))).flat();
    check();
    return {roster,days:days.sort((a,b)=>b.date.localeCompare(a.date)||a.email.localeCompare(b.email))};
  }
  async function register(name,email,previous) {
    check();
    const address=recipientKey(email);
    name=name.trim();
    if(!name||name.length>40||reserved.some(e=>e.toLowerCase()===address))throw Error('請核對主播姓名，並使用主播個人的 Google 帳號。');
    const roster=await calendarRoster(context);
    if(!previous&&roster.some(r=>r.name===name||r.email===address))throw Error('姓名或信箱已登記，請先核對名單。');
    const ref=account(address);
    await api.runTransaction(db,async tx=>{
      const snap=await tx.get(ref);
      check();
      if(previous ? snap.data()?.enabled!==previous.enabled||snap.data()?.name!==name : snap.exists())throw conflict();
      tx.set(ref,{name,enabled:!previous?.enabled});
    });
  }
  async function review(day,remove=false) {
    check();
    const ref=account(day.email),doc=api.doc(ref,'approved',day.date);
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
      const report=decodeDay(await tx.get(api.doc(ref,'days',day.date)));
      const synced=await tx.get(api.doc(db,'salesSync',uid));
      check();
      if(!profile?.enabled||profile.name!==day.name||report.revision!==day.revision||
          synced.data()?.version!==version||JSON.stringify(report.codes)!==JSON.stringify(day.codes))throw conflict();
      tx.set(doc,{items:day.items.map(({sku,sales})=>({sku,sales})),updatedAt:api.serverTimestamp()});
    });
  }
  return {load,register,review};
}

function element(tag,text,cls=''){
  const el=document.createElement(tag);
  el.className=cls;el.textContent=text;return el;
}
function action(label,fn,secondary=true){
  const el=element('button',label,secondary?'secondary-button':'');
  el.type='button';el.onclick=fn;return el;
}
export function openCalendarReview(context,month,reconcile,assign) {
  const store=calendarStore(context);
  const dialog=document.createElement('dialog');
  dialog.className='order-check host-publisher calendar-review';
  dialog.setAttribute('aria-label','主播月曆對帳');
  dialog.innerHTML=`<header><small>銷售計算　／　<span data-period></span></small><h2>主播月曆對帳</h2>
    <p>依上播日與貨號核對。優先用整團完整檔，沒有完整檔時加總已儲存的每日銷售。兩種來源不會相加。</p></header>
    <details data-fold><summary>主播帳號管理</summary>
      <form data-register>
        <label>主播姓名<input name="person" required maxlength="40" placeholder="與獎金試算相同"></label>
        <label>Google 信箱<input name="email" required type="email" placeholder="本人登入用信箱"></label>
        <button>開通月曆</button>
      </form><div data-roster></div>
      <p>停用會暫停本人填寫及查看月曆銷售。若需撤回已發布的獎金，請到「發布主播試算」操作。</p>
    </details>
    <div class="review-controls"><strong data-count></strong><button type="button" data-reload class="secondary-button">重新整理</button></div>
    <p role="status" data-status></p><div data-list></div>
    <footer><button type="button" class="secondary-button" data-close>關閉</button></footer>`;
  const get=k=>dialog.querySelector('[data-'+k+']');
  get('period').textContent=month;
  const list=get('list'),roster=get('roster'),form=get('register'),status=get('status');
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
      const data=await store.load();
      if(!live())throw conflict();
      render(data);status.textContent=done;
    }catch(err){if(dialog.open)report(err);}
    finally{busy=false;dialog.removeAttribute('aria-busy');}
  }
  async function verify(day){
    const fresh=reconcile((await store.load()).days).find(d=>d.date===day.date&&d.email===day.email);
    if(!live()||JSON.stringify(fresh)!==JSON.stringify(day))throw conflict();
  }
  function render({roster:people,days}){
    roster.replaceChildren();list.replaceChildren();
    if(!people.length)get('fold').open=true;
    for(const p of people){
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
      card.append(info,element('small',day.email));
      if(day.invalid)card.append(element('p','貨號格式異常，請主播更正。','sales-warning'));
      for(const item of day.items){
        const line=element('div','','review-line');
        line.append(element('b',item.sku),element('span',item.issue||item.source+' · '+item.orders+' 筆',item.issue?'sales-warning':''),
          element('strong',item.issue?'待確認':money(item.sales)));
        card.append(line);
      }
      if(day.ready)card.append(element('p','當日銷售合計　'+money(day.total)));
      const changed=day.approved&&day.approved.some(a=>!day.items.some(i=>i.sku===a.sku&&i.sales===a.sales));
      if(changed)card.append(element('p','原發布數字與目前資料不同　'+day.approved.map(i=>i.sku+' '+money(i.sales)).join('、')+'。請更新或撤回。','sales-warning'));
      const controls=element('div','','review-controls');
      if(day.ready && day.items.some(i=>!i.assigned)){
        controls.append(action('帶入上播日與主播',()=>{
          if(!live()||busy||!confirm('將 '+label+' 的 '+day.codes.join('、')+' 帶入獎金試算草稿？不會新增收入或發布。'))return;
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
        if(!live()||busy||!confirm('將 '+label+' 的 '+day.codes.length+' 團銷售合計 '+money(day.total)+' 發布給 '+day.email+'？\n核對後將鎖定當日貨號，預估獎金仍由「發布主播試算」另行發布。'))return;
        run(async()=>{await verify(day);await store.review(day);},'已發布給 '+day.name+'。');
      },false));
      card.append(controls);list.append(card);
    }
  }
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
