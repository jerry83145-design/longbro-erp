import { amountText, makeStatement, recipientKey, trialMonths } from './host-statement.js?v=20261224-1';
import { calendarRoster } from './host-review.js?v=20261226-performance';

// The directory is a manager-only document. One name ↔ one recipient per month.
// A transaction changes both the directory and the isolated view, or neither.
export function publicationStore({api, db, uid, active, versionForPublish, reserved}, month) {
  if (!trialMonths.includes(month)) throw Error('試算月份不在試行期間內。');
  const directory = api.doc(db, 'hostBonus', month);
  const current = () => { if (!active()) throw Error('資料或帳號已變更，請重新開啟發布視窗。'); };
  const decode = snap => snap.exists() ? snap.data() : {revision:null, routes:[]};
  async function write(previous, email, statement, name) {
    current();
    const address = recipientKey(email);
    if (reserved.some(value=>value.toLowerCase()===address)) throw Error('請使用主播個人的 Google 帳號，不能使用 ERP 管理或查帳帳號。');
    const view = api.doc(db, 'hostBonus', month, 'views', address);
    const version = statement ? await versionForPublish() : null;
    if(statement){
      const roster=await calendarRoster({api,db,active});
      if(roster.some(r=>r.email===address&&r.hosts))throw Error('團隊共用帳號不能接收個人獎金。');
      if(roster.some(r=>!r.hosts&&(r.email===address || r.name===name)&&
         (!r.enabled||r.email!==address||r.name!==name)))throw Error('與主播月曆的姓名或信箱不符，或帳號已停用。');
    }
    current();
    return api.runTransaction(db, async tx => {
      const latest = decode(await tx.get(directory));
      if (latest.revision !== previous.revision) throw Error('發布名單已變更，請關閉視窗後重新核對。');
      const pair = latest.routes.find(r => r.email === address && r.name === name);
      const routes = latest.routes.filter(r => r !== pair);
      if (statement) {
        const profile=(await tx.get(api.doc(db,'hostCalendars',address))).data();
        if(profile&&(profile.hosts||!profile.enabled||profile.name!==name))throw Error('請使用個人帳號，並核對主播月曆姓名。');
        if (routes.some(r => r.email === address || r.name === name))
          throw Error('該主播或信箱已有其他綁定。請先核對並撤回原本的發布。');
        const source = await tx.get(api.doc(db,'salesSync',uid));
        if (!version || !source.exists() || source.data().version !== version)
          throw Error('雲端試算已有變動，請先立即同步，再重新確認。');
        current();
        routes.push({name, email:address});
        tx.set(view, {...statement, updatedAt:api.serverTimestamp()});
      } else {
        if (!pair) throw Error('查無這次要撤回的發布紀錄。');
        current();
        tx.delete(view);
      }
      const updated = {routes, revision:crypto.randomUUID()};
      tx.set(directory, updated);
      return updated;
    });
  }
  return {
    async read() { current(); const data = decode(await api.getDocFromServer(directory)); current(); return data; },
    publish(previous,email,preview) {
      const statement = makeStatement(preview, month);
      return write(previous, email, statement, statement.name);
    },
    withdraw(previous,{name,email}) { return write(previous,email,null,name); }
  };
}

export function openPublisher(context, month, previews) {
  const store = publicationStore(context, month);
  const hosts = previews.filter(person=>person.role==='主播');
  const dialog = document.createElement('dialog');
  dialog.className='order-check host-publisher';
  dialog.setAttribute('aria-label','發布主播試算');
  dialog.innerHTML = `<header><small>個人查閱　／　<span data-month></span></small><h2>發布主播試算</h2></header>
    <p>每人只看得到自己的上播日、貨號與預估獎金。請確認同名主播已區分，且信箱為本人使用。改過試算後，請重新發布。</p>
    <form data-publish-form>
      <label>本月已核對的主播<select required data-host><option value="">選擇主播</option></select></label>
      <label>主播的 Google 帳號<input required type="email" autocomplete="off" placeholder="本人登入用的電子郵件" data-address></label>
      <div data-summary></div>
      <button data-share disabled>發布給本人</button>
    </form>
    <h3>本月已發布</h3><div data-recipients></div>
    <p role="status" data-result>正在核對已發布的名單…</p>
    <footer><button class="secondary-button" data-close>關閉</button></footer>`;
  const el = key => dialog.querySelector('[data-'+key+']');
  const select = el('host'), email = el('address'), status = el('result'), share = el('share');
  const list = el('recipients'), summary = el('summary');
  const live = ()=>dialog.open && context.active();
  let directory, busy=false, roster=[];
  el('month').textContent=month;
  hosts.forEach((p,i)=>select.add(new Option(p.name, String(i))));
  function toggle() {
    const p = select.value === '' ? null : hosts[Number(select.value)];
    const pair=directory?.routes.find(r=>r.name===p?.name);
    const profile=roster.find(r=>!r.hosts&&r.name===p?.name);
    select.disabled = busy || !directory || !hosts.length;
    email.disabled = !p || busy;
    email.readOnly = !!pair || !!profile;
    email.value = pair?.email || profile?.email || '';
    share.textContent = pair ? '更新本人試算' : '發布給本人';
    share.disabled = busy || !p || !Number.isFinite(p.bonus) || profile?.enabled===false;
    summary.textContent = !hosts.length ? '請先填入主播姓名並確認整團。' : !p ? '' :
      profile?.enabled===false ? '主播月曆已停用，請先核對帳號。' :
      share.disabled && !Number.isFinite(p.bonus) ? '金額待確認，無法發布。' :
      p.items.length+' 團 · 預估 '+amountText(p.bonus)+' 元';
  }
  function render() {
    toggle();
    list.replaceChildren();
    if (!directory) return;
    if (!directory.routes.length) list.textContent='尚未發布。';
    for (const entry of directory.routes) {
      const row=document.createElement('div'), label=document.createElement('span'), button=document.createElement('button');
      label.textContent=entry.name+'　'+entry.email;
      button.className='secondary-button';button.textContent='撤回';button.disabled=busy;
      button.onclick=()=> {
        if (!busy && live() && window.confirm('撤回 '+month+' '+entry.name+'（'+entry.email+'）的個人試算？原始試算和銷售資料會保留。'))
          execute(()=>store.withdraw(directory,entry),'已撤回。');
      };
      row.append(label,button);list.append(row);
    }
  }
  function fail(error) {
    status.textContent=/[\u3400-\u9fff]/.test(error?.message||'') ? error.message : '未能完成，請確認網路和發布權限，再重新開啟核對。';
  }
  async function execute(action,done) {
    if (busy || !live()) return;
    busy=true;render();status.textContent='正在更新…';
    try {
      const updated=await action();
      if (!live()) return;
      directory=updated;status.textContent=done;
    } catch (error) { if(live())fail(error); }
    finally { busy=false; if(live())render(); }
  }
  select.onchange=()=>{toggle();status.textContent='';};
  el('publish-form').onsubmit=e=>{
    e.preventDefault();
    if (!live() || share.disabled || busy) return;
    try {
      const address=recipientKey(email.value);
      if(roster.some(r=>r.hosts&&r.email===address))throw Error('不能將個人獎金發布到團隊共用帳號。');
      const p=makeStatement(hosts[Number(select.value)],month);
      if (!window.confirm('確認將 '+month+' 主播「'+p.name+'」的 '+p.items.length+' 團明細與預估獎金 '+amountText(p.bonus)+' 元發布給 '+address+'？請核對信箱。'))return;
      execute(()=>store.publish(directory,address,p),'已發布給 '+p.name+'。請由本人登入主播入口查看。');
    } catch(error) { fail(error); }
  };
  el('close').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);dialog.showModal();render();
  Promise.all([store.read(),calendarRoster(context)]).then(([data,people])=>{
    if(live()){directory=data;roster=people;status.textContent='';render();}
  }).catch(error=>{if(live())fail(error);});
}
