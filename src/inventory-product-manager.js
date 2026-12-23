export const productTypes = { sealedCase: '完整箱', box: '散盒', card: '散卡' };
export const productKey = row => JSON.stringify([row.type || '', String(row.name || '').trim()]);
export function productIdentity(row, overrides = {}) {
  const target = overrides[productKey(row)];
  return target && productTypes[target.type] ? { name: target.name, type: target.type } : { name: row.name, type: row.type };
}
export const overrideFingerprint = map => JSON.stringify(Object.keys(map).sort().map(key => [key, map[key].name, map[key].type]));
export const inventoryChangeFingerprint = records => JSON.stringify(records.map(row => ['id','name','type','quantity','totalCost','unitCost','action','sourceInventoryId','sourceQuantityUsed','splitTotalUnits','splitSoldUnits','date','deletedAt','stockRevision','source','reference','note','linkedLedgerId'].map(key=>row[key]??null)).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
export function planProductChange(records, overrides, selected, operation, name, type) {
  if (!selected.length || selected.some(row => !productTypes[row.type] || row.locked)) throw Error('請勾選可修改的貨品；期初彙總不能合併。');
  if (!['merge','type'].includes(operation)) throw Error('請選擇操作。');
  if (operation === 'merge' && (selected.length < 2 || new Set(selected.map(row => row.type)).size !== 1)) throw Error('請勾選至少兩個相同類型的品項。');
  name = String(name || '').trim();
  if (operation === 'merge' && (!name || name.length > 200)) throw Error('請填寫 1 至 200 字的統一品名。');
  if (operation === 'type' && !productTypes[type]) throw Error('請選擇完整箱、散盒或散卡。');
  const keys = new Set(selected.map(productKey));
  const after = structuredClone(overrides);
  const changes = selected.map(row => ({ before: {name:row.name,type:row.type}, after: {
    name: operation === 'merge' ? name : row.name, type: operation === 'merge' ? row.type : type },
    quantity:row.quantity, totalCost:row.totalCost }));
  if (changes.every(row => productKey(row.before) === productKey(row.after))) throw Error('沒有需要變更的內容。');
  const targets = new Set(changes.map(row => productKey(row.after)));
  if (operation === 'merge' && records.some(row => row.action !== 'out' && targets.has(productKey(productIdentity(row, overrides))) && !keys.has(productKey(productIdentity(row, overrides))))) {
    throw Error('目的名稱與類型已有其他品項。請一併勾選該品項再合併，避免未勾選資料被一起合併。');
  }
  const byKey = new Map(changes.map(row => [productKey(row.before),row.after]));
  const affectedIds = [];
  for (const row of records) {
    const target = byKey.get(productKey(productIdentity(row, overrides)));
    if (target) { after[productKey(row)] = target; affectedIds.push(row.id); }
  }
  for (const key of Object.keys(overrides)) {
    const target = byKey.get(productKey(overrides[key]));
    if (target) after[key] = target;
  }
  for (const row of records) if (row.sourceInventoryId && affectedIds.includes(row.sourceInventoryId) && !affectedIds.includes(row.id)) affectedIds.push(row.id);
  if (!affectedIds.length) throw Error('找不到來源資料，請重新開啟明細。');
  return { before: structuredClone(overrides), after, changes, affectedIds, operation };
}

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const number = value => Number(value || 0).toLocaleString('zh-TW',{maximumFractionDigits:4});
const money = value => Number(value || 0).toLocaleString('zh-TW',{maximumFractionDigits:0});
export function openInventoryProductManager({type,getRows,plan,commit,history,splitPlan,readOnly=false}) {
  const dialog = document.createElement('dialog');
  dialog.className='inventory-product-manager';
  const selected=new Set(); let rows=[], preview=null, busy=false;
  dialog.innerHTML=`<header><h2>庫存明細</h2><div class="inventory-manager-search"><label>搜尋品名或來源<input type="search" data-search></label><button type="button" data-close aria-label="關閉">×</button></div></header>
    <div class="inventory-manager-toolbar"><label>庫存類型<select data-type>${Object.entries(productTypes).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select></label><span data-summary></span></div>
    <div class="inventory-manager-scroll"><table><thead><tr><th>選</th><th>品名／來源</th><th>數量</th><th>庫存成本</th><th>平均成本</th><th>最近入帳</th><th>明細</th></tr></thead><tbody></tbody></table></div>
    <section data-preview hidden></section><p role="status" data-status></p>
    <footer><span data-selected></span><label>操作<select data-operation><option value="merge">合併品項</option><option value="type">更正類型</option></select></label><label data-name-label>統一品名<input data-name maxlength="200" list="inventory-merge-names"><datalist id="inventory-merge-names"></datalist></label><label data-target-label hidden>改為<select data-target>${Object.entries(productTypes).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select></label><button type="button" data-submit>預覽變動</button><button type="button" data-close class="secondary-button">關閉</button></footer>`;
  document.body.append(dialog);
  const $=selector=>dialog.querySelector(selector);
  if (splitPlan) {
    $('[data-operation]').insertAdjacentHTML('beforeend','<option value="split">拆箱轉散盒</option>');
    $('[data-target-label]').insertAdjacentHTML('afterend',`<label data-split hidden>拆箱數<input data-cases type="number" min="1" step="1" value="1"></label><label data-split hidden>每箱盒數<input data-boxes type="number" min="1" step="1"></label><label data-split hidden>拆箱日期<input data-split-date type="date"></label>`);
    $('[data-split-date]').value=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    dialog.querySelectorAll('[data-split] input').forEach(input=>input.oninput=()=>resetPreview());
  }
  $('[data-type]').value=type;
  const setStatus=text=>{$('[data-status]').textContent=text;};
  function resetPreview(){preview=null;dialog.classList.remove('has-preview');$('[data-preview]').hidden=true;$('[data-preview]').innerHTML='';}
  function render(){
    rows=getRows($('[data-type]').value);
    const query=$('[data-search]').value.trim().toLocaleLowerCase();
    const visible=rows.filter(row=>`${row.name} ${[...row.sources].join(' ')} ${[...row.references].join(' ')}`.toLocaleLowerCase().includes(query));
    const units={sealedCase:'箱',box:'盒',card:'張'},unit=units[$('[data-type]').value];
    $('tbody').innerHTML=visible.map(row=>`<tr><td><input type="checkbox" data-select="${esc(productKey(row))}" aria-label="選取 ${esc(row.name)}" ${selected.has(productKey(row))?'checked':''} ${readOnly||row.locked?'disabled':''}></td><td><strong>${esc(row.name)}</strong><small>${esc([...row.sources].join('、'))}</small><small>${esc([...row.references].join('、'))}</small></td><td>${number(row.quantity)} ${unit}</td><td>NT$ ${money(row.totalCost)}</td><td>NT$ ${money(row.quantity?row.totalCost/row.quantity:0)}</td><td>${esc(row.latestDate||'期初')}</td><td><button type="button" class="secondary-button" data-history="${esc(row.name)}">出入帳明細</button></td></tr>`).join('')||'<tr><td colspan="7">沒有符合的庫存</td></tr>';
    $('[data-summary]').textContent=`目前 ${number(rows.reduce((n,r)=>n+r.quantity,0))} ${unit} · 成本 NT$ ${money(rows.reduce((n,r)=>n+r.totalCost,0))} · 待成本確認 ${number(rows.reduce((n,r)=>n+(r.pendingCount||0),0))} 筆 · 顯示 ${visible.length} 項`;
    $('[data-selected]').textContent=`已勾選 ${selected.size} 項`;
    $('[data-submit]').disabled=readOnly||!selected.size;
    $('datalist').innerHTML=($('[data-operation]').value==='split'?getRows('box'):rows.filter(row=>selected.has(productKey(row)))).map(row=>`<option value="${esc(row.name)}"></option>`).join('');
  }
  function syncOperation(){
    const operation=$('[data-operation]').value;
    $('[data-name-label]').hidden=operation==='type';
    $('[data-name-label]').firstChild.textContent=operation==='split'?'轉入散盒品名':'統一品名';
    $('[data-target-label]').hidden=operation!=='type';
    dialog.querySelectorAll('[data-split]').forEach(el=>el.hidden=operation!=='split');
    resetPreview();render();
  }
  $('[data-search]').oninput=render;
  $('[data-type]').onchange=()=>{selected.clear();resetPreview();render();};
  $('[data-operation]').onchange=syncOperation;
  $('[data-name]').oninput=resetPreview;
  $('[data-target]').onchange=resetPreview;
  dialog.addEventListener('change',event=>{if(!event.target.matches('[data-select]'))return;const key=event.target.dataset.select;event.target.checked?selected.add(key):selected.delete(key);resetPreview();render();});
  dialog.addEventListener('cancel',event=>event.preventDefault());
  dialog.addEventListener('click',async event=>{
    if(busy)return;
    if(event.target.closest('[data-close]')){dialog.close();dialog.remove();return;}
    const historyButton=event.target.closest('[data-history]');
    if(historyButton){const overlay=history(historyButton.dataset.history,$('[data-type]').value);if(overlay)dialog.append(overlay);return;}
    if(event.target.closest('[data-back]')){resetPreview();return;}
    if(event.target.closest('[data-submit]')){
      try {
        if ($('[data-operation]').value==='split') {
          preview=splitPlan(rows.filter(row=>selected.has(productKey(row))),{name:$('[data-name]').value,cases:Number($('[data-cases]').value),boxesPerCase:Number($('[data-boxes]').value),date:$('[data-split-date]').value});
          $('[data-preview]').innerHTML=`<div data-preview-body><h3>確認拆箱轉散盒</h3><p>${esc(preview.date)} · 扣除 ${number(preview.cases)} 箱 → ${esc(preview.name)} 增加 ${number(preview.boxes)} 盒（每箱 ${number(preview.boxesPerCase)} 盒）</p><ul>${preview.parts.map(p=>`<li>${esc(p.sourceName)} · ${esc(p.source)} · 扣 ${number(p.cases)} 箱／入 ${number(p.boxes)} 盒 · 成本 NT$ ${money(p.totalCost)}</li>`).join('')}</ul><p>移轉成本 NT$ ${money(preview.totalCost)}；總成本不變。依入庫日期先進先出，新增成對出入庫紀錄，保留原進貨來源。</p></div><div data-confirm-actions><button type="button" data-confirm>確認拆箱</button><button type="button" data-back class="secondary-button">返回修改</button></div>`;
          $('[data-preview]').hidden=false;dialog.classList.add('has-preview');setStatus('');return;
        }
        preview=plan(rows.filter(row=>selected.has(productKey(row))),$('[data-operation]').value,$('[data-name]').value,$('[data-target]').value);
        const destinations=(preview.destinations||[]).map(row=>`<li>目的類型已有 ${esc(row.name)}（${productTypes[row.type]}）：${number(row.quantity)}，成本 NT$ ${money(row.totalCost)}；將一併彙總顯示，原本批次保留。</li>`).join('');
        $('[data-preview]').innerHTML=`<div data-preview-body><h3>確認庫存變動</h3><ul>${preview.changes.map(row=>`<li>${esc(row.before.name)}（${productTypes[row.before.type]}） → ${esc(row.after.name)}（${productTypes[row.after.type]}） · 數量 ${number(row.quantity)} · 成本 NT$ ${money(row.totalCost)}</li>`).join('')}${destinations}</ul><p>影響 ${preview.changes.length} 個品項、${preview.affectedIds.length} 筆來源紀錄的顯示分類。數量與總成本不變，不做拆箱換算；原始資料與歷史配對保留。</p></div><div data-confirm-actions><button type="button" data-confirm>確認變更</button><button type="button" data-back class="secondary-button">返回修改</button></div>`;
        $('[data-preview]').hidden=false;dialog.classList.add('has-preview');setStatus('');
      }catch(error){resetPreview();setStatus(error.message);}
    }
    if(event.target.closest('[data-confirm]')&&preview){
      busy=true;const controls=[...dialog.querySelectorAll('input,select,button')];controls.forEach(el=>el.disabled=true);setStatus('儲存中…');
      try {
        await commit(preview);
        selected.clear();
        dialog.querySelectorAll('footer label:not([hidden]) input').forEach(input => { input.value = ''; });
        resetPreview();
        setStatus('變更已儲存。');
      }
      catch(error){setStatus(`未完成：${error.message}。選取與設定已保留。`);}
      finally{busy=false;controls.forEach(el=>el.disabled=false);render();}
    }
  });
  syncOperation();render();dialog.showModal();
}
