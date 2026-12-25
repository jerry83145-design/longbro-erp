import {firebaseConfig} from './firebase-web.js';
import {amountText, trialMonths, watchOwnStatement} from './host-statement.js?v=20261224-1';

const byId=id=>document.getElementById(id);
const login=byId('login'), exit=byId('exit'), month=byId('month'), retry=byId('retry');
const note=byId('login-note'), notice=byId('notice'), rows=byId('rows'), published=byId('published');
for(const m of trialMonths) month.add(new Option(m.replace('-',' 年 ')+' 月',m));
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date()).slice(0,7);
month.value=trialMonths.includes(today)?today:(today<trialMonths[0]?trialMonths[0]:trialMonths.at(-1));

function clearStatement() {
  published.hidden=true;
  rows.replaceChildren();
  for (const key of ['amount','owner','updated','count','notice']) byId(key).textContent='';
  retry.hidden=true;
}
function display(state, data, time) {
  clearStatement();
  if(state==='empty') {
    notice.textContent='這個月份還沒有發布給此帳號的試算。\n請核對上方信箱和月份，或請管理者確認發布。';
    retry.hidden=false;
    return;
  }
  if(state!=='published'){
    notice.textContent=state==='waiting'?'正在確認最新發布狀態…':'暫時無法讀取。請確認網路連線及登入帳號，稍後重試。';
    retry.hidden=false;
    return;
  }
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
  let user=null, stop, epoch=0;
  function reset(){
    ++epoch;
    stop?.();stop=null;clearStatement();
  }
  function read(){
    reset();
    if(!user)return;
    const current=epoch;
    const valid=()=>current===epoch && !!user && user.uid===auth.currentUser?.uid;
    display('waiting');
    try{
      stop=watchOwnStatement(api,db,user,month.value,
        (...args)=>{if(valid())display(...args);},()=>{if(valid())display('error');});
    }catch{display('error');}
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
  month.onchange=retry.onclick=read;
  exit.onclick=async()=>{
    changeUser(null);login.disabled=true;
    try{await authApi.signOut(auth);}catch{location.reload();}
    finally{login.disabled=false;}
  };
  window.addEventListener('offline',()=>{if(user){reset();display('error');}});
  window.addEventListener('online',read);
  window.addEventListener('pagehide',()=>changeUser(null));
  window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
}
start().catch(()=>{
  note.textContent='無法連線登入服務，請檢查網路後重新整理。';
});
