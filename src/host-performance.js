import {calendarStore} from './host-review.js?v=20261226-performance';
import {renderGoal,taipeiDay} from './host-calendar.js?v=20261226-performance';
import {amountText,trialMonths} from './host-statement.js?v=20261226-calendar';

const money=value=>'NT$ '+amountText(value);
function node(tag,text='',cls=''){
  const el=document.createElement(tag);
  el.textContent=text;el.className=cls;return el;
}
function button(label,fn,cls='secondary-button'){
  const btn=node('button',label,cls);
  btn.type='button';btn.onclick=fn;return btn;
}
const problem=item=>!!(item.issue||item.changed);
const count=day=>day.invalid?1:day.items.filter(problem).length;
const stale=()=>Error('資料已變動，請重新核對。');
const errorMessage=e=>/[\u3400-\u9fff]/.test(e.message)?e.message:'無法取得最新登記，請確認連線後按「重新整理」。';

export function createPerformance(root,trial,options){
  if(!root)return null;
  const get=name=>root.querySelector('[data-performance-'+name+']');
  const badge=document.querySelector('[data-performance-badge]');
  const month=get('month'),content=get('content'),status=get('status');
  for(const m of trialMonths)month.add(new Option(m,m));
  const today=taipeiDay().slice(0,7);
  month.value=trialMonths.includes(today)?today:trialMonths[0];
  let context,store,stop,model,data,timer,editor,busy=false,onlyIssues=false,last=new Set();
  const live=()=>!!context?.active();
  const hide=()=>{content.replaceChildren();badge.hidden=true;badge.textContent='';model=null;};
  const changed=()=>{clearTimeout(timer);timer=setTimeout(render,90);};
  function refresh(){
    stop?.();hide();data=null;
    if(!live())return;
    status.textContent='正在核對最新登記…';
    stop=store.watch(result=>{data=result;status.textContent='';changed();},()=>{
      data=null;hide();status.textContent='等待雲端連線。未取得最新登記時暫停核對，請確認網路後重新整理。';
    });
  }
  function setContext(next){
    clearTimeout(timer);stop?.();stop=null;editor?.close();last.clear();hide();data=null;
    context=next;status.textContent='';get('body').hidden=!live();get('login').hidden=live();
    store=live()?calendarStore(context):null;
    if(store)refresh();
  }
  async function run(task,message,dialog=null){
    const session=context;
    if(busy||!live())return;
    busy=true;root.setAttribute('aria-busy','true');
    try{
      await task();
      if(context!==session||!live())return;
      dialog?.close();status.textContent='';options.notify(message);changed();
    }catch(e){
      if(context!==session||!live())return;
      if(dialog?.open)dialog.querySelector('[role=alert]').textContent=errorMessage(e);
      else {status.textContent=errorMessage(e);options.notify(status.textContent);}
    }finally{busy=false;root.removeAttribute('aria-busy');}
  }
  function edit(day,n){
    if(!live()||!model||day.approved||busy)return;
    const person=data.roster.find(p=>p.email===day.email);
    const item=day.items[n],dialog=node('dialog','','perf-edit order-check');
    editor=dialog;
    dialog.setAttribute('aria-label','修正上播登記');
    dialog.innerHTML=`<form>
      <h2>修正上播登記</h2>
      <p>只修改主播月曆。入帳日、銷售額和試算草稿會維持原值。</p>
      <label>上播日<input required type="date" name="date"></label>
      <label>主播<select name="host" required></select></label>
      <label>團號（貨號）<input name="sku" required maxlength="80" list="perf-suggestions" autocomplete="off"></label>
      <datalist id="perf-suggestions"></datalist><p data-hint></p>
      <label>小幫手<input name="helper" required maxlength="40"></label>
      <p role="alert"></p><div class="perf-actions"></div></form>`;
    const form=dialog.querySelector('form'),f=form.elements;
    f.date.min=trialMonths[0]+'-01';f.date.max=[taipeiDay(),trialMonths.at(-1)+'-28'].sort()[0];
    f.date.value=day.date;f.sku.value=item.sku;f.helper.value=item.helper;
    for(const host of person.hosts||[day.name])f.host.add(new Option(host,host));
    f.host.value=day.name;f.host.disabled=!person.hosts;
    const suggest=()=>{
      const list=dialog.querySelector('datalist');
      list.replaceChildren();
      for(const [code,files] of model?.index||[]){
        if(files.some(s=>s.dates.includes(f.date.value)&&s.known))list.append(new Option(code,code));
      }
      const values=Array.from(list.options,o=>o.value);
      dialog.querySelector('[data-hint]').textContent=values.length?
        '當日入帳團號　'+values.slice(0,10).join('、')+(values.length>10?' 等 '+values.length+' 團':''):'當日沒有可參考的入帳團號。';
    };
    f.date.onchange=suggest;suggest();
    const controls=dialog.querySelector('.perf-actions');
    controls.append(button('移除此團',()=>{
      if(confirm('移除 '+day.date+' '+day.name+' 的 '+item.sku+' 登記？原始銷售與試算草稿都會保留。'))
        run(()=>store.correct(day,n,null),'已移除這一團的登記。',dialog);
    },'secondary-button perf-danger'),button('取消',()=>dialog.close()),node('button','儲存修正'));
    form.onsubmit=event=>{
      event.preventDefault();
      const values={date:f.date.value,host:person.hosts?f.host.value:'',sku:f.sku.value.trim(),helper:f.helper.value.trim()};
      run(()=>store.correct(day,n,values),'已修正上播登記並重新比對。',dialog);
    };
    dialog.onclose=()=>{dialog.remove();if(editor===dialog)editor=null;};
    document.body.append(dialog);dialog.showModal();
  }
  async function verify(day,current){
    const latest=await store.load();
    if(!live()||!current.active())throw stale();
    const fresh=trial.performance(month.value,latest.days)?.reports.find(d=>d.email===day.email&&d.id===day.id);
    if(!fresh||JSON.stringify(fresh)!==JSON.stringify(day))throw stale();
  }
  function dayCard(day){
    const card=node('article','','perf-day'),head=node('div','','perf-head');
    const current=model;
    head.append(node('strong',day.date+'　'+day.name),node('span',day.approved?'已發布銷售':day.ready?'可核對':'待處理','perf-state'));
    if(day.approved)head.append(button('撤回本日銷售',()=>{
      if(confirm('撤回 '+day.date+' '+day.name+' 當日全部銷售額並解鎖登記？試算草稿、已發布的毛利與獎金仍保留。'))
        run(()=>store.review(day,true),'已撤回銷售，現在可以修正登記。');
    }));
    else if(day.ready&&day.items.some(i=>!i.assigned)){
      head.append(button('帶入試算',()=>{
        if(confirm('將 '+day.date+' '+day.name+' 的 '+day.codes.length+' 團和各團小幫手帶入試算草稿？不會新增收入或發布金額。'))
          run(async()=>{await verify(day,current);await current.assign(day);},'已帶入試算草稿。');
      }));
    }
    card.append(head);
    if(day.invalid)card.append(node('p','團號格式有誤，請主播重新填寫。','perf-danger'));
    day.items.forEach((item,n)=>{
      if(onlyIssues&&!problem(item))return;
      const row=node('div','','perf-line'+(problem(item)?' is-issue':''));
      const main=node('div'),info=node('div'),actions=node('div','','perf-actions');
      main.append(node('b',item.sku),node('small','小幫手　'+(item.helper||'待補')));
      const detail=item.sources.map(s=>(s.name||'未命名')+'（'+(s.dates.join('、')||'無入帳日')+'）').join('、');
      info.append(node('strong',item.issue|| (item.changed?'已發布銷售額有異動，請更新或撤回':item.reviewed?'已確認保留上播日':'日期與團號相符'),problem(item)?'perf-danger':''),
        node('small',detail?'入帳　'+detail:'銷售計算尚無對應的入帳紀錄'));
      if(Number.isFinite(item.sales))info.append(node('small',item.source+'　'+money(item.sales)+(item.assigned?' · 已帶入試算':'')));
      if(day.enabled&&!day.approved)actions.append(button('修正',()=>edit(day,n)));
      if(item.canAccept&&day.enabled&&!day.approved)actions.append(button('保留上播日',()=>{
        if(confirm(item.sku+'　'+item.checks.join('、')+'。\n'+detail+'\n確認保留 '+day.date+' 為上播日？入帳日不會變動，也不會發布金額。'))
          run(async()=>{await verify(day,current);await current.accept(item);},'已確認上播日。');
      },''));
      if(day.approved&&problem(item))actions.append(node('small','修正前請先撤回'));
      row.append(main,info,actions);card.append(row);
    });
    return card;
  }
  function render(){
    if(!live()||!data)return;
    model=trial.performance(month.value,data.days);
    if(!model){hide();status.textContent='請等待試算儲存完成後再重新整理。';return;}
    const {reports,trial:result}=model;
    const flags=new Set();
    for(const day of reports){
      if(day.invalid)flags.add(day.email+day.id+day.revision);
      for(const i of day.items.filter(problem))flags.add(i.checkKey+i.basis+i.issue+i.changed);
    }
    badge.hidden=!flags.size;badge.textContent=String(flags.size);
    if([...flags].some(k=>!last.has(k)))options.notify('主播業績有 '+flags.size+' 團待處理，請到「主播業績」核對。');
    last=flags;
    const days=reports.filter(d=>d.date.startsWith(month.value)).sort((a,b)=>count(b)-count(a)||b.date.localeCompare(a.date));
    const issues=days.reduce((sum,d)=>sum+count(d),0);
    const sales=result.rows.filter(r=>r.confirmed).reduce((sum,r)=>sum+Math.round(r.sales*100),0)/100;
    const hero=node('section','','perf-summary'),goal=node('div','','perf-goal');
    renderGoal(goal,result.gross);
    const totals=node('div');
    totals.append(node('small','已確認整團毛利'),node('b',money(result.gross)),node('span',result.confirmedCount+' 團 · 銷售 '+money(sales)));
    hero.append(totals,goal);
    const bar=node('div','','perf-head');
    bar.append(node('h2','上播對帳'),node('span',days.reduce((n,d)=>n+d.items.length,0)+' 團登記 · '+issues+' 團待處理',issues?'perf-danger':''));
    const filter=button(onlyIssues?'顯示全部':'只看待處理',()=>{onlyIssues=!onlyIssues;render();});
    filter.disabled=!issues&&!onlyIssues;bar.append(filter);
    const list=node('div','','perf-list');
    for(const day of days)if(!onlyIssues||count(day))list.append(dayCard(day));
    if(!list.children.length)list.append(node('p',!days.length?'這個月還沒有上播登記。可從「帳號管理與發布」開通月曆。':'這個月沒有待處理的衝突。'));
    const links=node('div','','perf-actions');
    for(const m of trialMonths.filter(m=>m!==month.value)){
      const n=reports.filter(d=>d.date.startsWith(m)).reduce((sum,d)=>sum+count(d),0);
      if(n)links.append(button(m+' 有 '+n+' 團待處理',()=>{month.value=m;render();}));
    }
    content.replaceChildren(hero,links,bar,list);
  }
  month.onchange=()=>{onlyIssues=false;render();};
  get('sales').onclick=options.sales;
  get('review').onclick=()=>{if(live()&&model?.active())options.review(month.value);else options.notify('請等候雲端與試算同步，或按重新整理。');};
  return {setContext,changed,refresh,show:render};
}
