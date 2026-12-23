// The old browser keys remain untouched. Sales, bonus data and the cloud
// acknowledgement share one owner-scoped transaction, not a localStorage quota.
export const salesKey = 'longbroSalesCalculation:v1';
export const trialKey = uid => 'longbro:bonusTrial:v1:' + uid;
export const trackingKey = uid => 'longbro:salesSync:v1:' + uid;

export function storageFailure(error) {
  if (error?.name === 'QuotaExceededError') return '裝置儲存空間不足。請先匯出 Excel 備份，勿清除網站資料。';
  if (error?.name === 'SecurityError' || error?.name === 'NotAllowedError') return '瀏覽器不允許網站儲存資料，請檢查網站權限。';
  if (error instanceof SyntaxError) return '本機資料格式不完整，已停止讀寫，請保留原資料。';
  if (error?.message && /[\u3400-\u9fff]/.test(error.message)) return error.message;
  return '本機資料庫未完成操作（' + (error?.name || '未知錯誤') + '），請重試或先匯出備份。';
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) throw Error('瀏覽器不支援本機資料庫，請確認網站儲存權限。');
    const request = indexedDB.open('longbro-sales', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('catalog');
      request.result.createObjectStore('batches');
    };
    request.onblocked = () => reject(Error('本機資料庫被其他分頁占用，請先備份並關閉其他 ERP 分頁。'));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new DOMException('本機資料庫未完成寫入。', 'AbortError'));
  });
}

function decodeSales(raw) {
  const rows = JSON.parse(raw ?? '[]');
  const map = new Map();
  if (!Array.isArray(rows)) throw new SyntaxError();
  for (const batch of rows) {
    if (!batch?.id || typeof batch.id !== 'string' || map.has(batch.id) || !Array.isArray(batch.orders)) throw new SyntaxError();
    map.set(batch.id, JSON.stringify(batch));
  }
  return map;
}

const concurrent = () => Error('其他分頁已變更銷售資料，未覆蓋。請先匯出本頁內容，再重新載入核對。');

export async function openSalesStore(uid) {
  if (!uid) throw Error('請先登入管理帳號。');
  const bonusKey = trialKey(uid), markerKey = trackingKey(uid);
  const db = await openDatabase();
  try {
    const read = db.transaction(['catalog','batches']);
    const catalog = read.objectStore('catalog');
    const meta = catalog.get(uid);
    const legacyOwner = catalog.get(['legacy-owner']);
    const data = read.objectStore('batches').getAll(IDBKeyRange.bound([uid], [uid, []]));
    await transactionDone(read);

    let state = meta.result;
    let rows = new Map();
    let salesVersion = 0;
    let pending = Promise.resolve();
    let closed = false;
    const legacy = () => [
      legacyOwner.result && legacyOwner.result !== uid ? null : localStorage.getItem(salesKey),
      localStorage.getItem(bonusKey), localStorage.getItem(markerKey)
    ];
    const original = legacy();
    const checkLegacy = () => {
      if (closed) throw Error('登入狀態已變動。');
      if (legacy().some((v,i) => v !== original[i])) throw concurrent();
    };
    if (state) {
      const saved = new Map(data.result.map(row => [row.id,row.json]));
      if (saved.size !== state.ids.length || state.ids.some(id => !saved.has(id))) throw new SyntaxError();
      rows = new Map(state.ids.map(id => [id, saved.get(id)]));
    } else {
      if (data.result.length) throw new SyntaxError();
      rows = decodeSales(original[0]);
      JSON.parse(original[1] ?? 'null');
      JSON.parse(original[2] ?? 'null');
      state = {revision:0, bonus:original[1], marker:original[2], ids:[]};
      await publish(rows, state, () => true, !legacyOwner.result && original[0] !== null);
    }

    // The revision is checked inside the same transaction as the writes.
    // A second window cannot publish stale rows over a newer catalog.
    async function publish(nextRows, nextState, guard, claimLegacy = false) {
      checkLegacy();
      const tx = db.transaction(['catalog','batches'], 'readwrite');
      const done = transactionDone(tx);
      const heads = tx.objectStore('catalog'), records = tx.objectStore('batches');
      const next = {...nextState, revision:state.revision+1, ids:[...nextRows.keys()]};
      let failure;
      if (claimLegacy) heads.add(uid, ['legacy-owner']);
      const request = heads.get(uid);
      request.onsuccess = () => {
        try {
          checkLegacy();
          if ((request.result?.revision ?? 0) !== state.revision || !guard()) throw concurrent();
          if (state.revision && nextRows !== rows) {
            for (const id of rows.keys()) if (!nextRows.has(id)) records.delete([uid,id]);
          }
          if (!state.revision || nextRows !== rows) {
            for (const [id,json] of nextRows) {
              if (!state.revision || rows.get(id) !== json) records.put({id,json},[uid,id]);
            }
          }
          heads.put(next,uid);
        } catch (error) { failure = error; tx.abort(); }
      };
      try { await done; } catch (error) { throw failure || error; }
      if (nextRows !== rows) salesVersion++;
      state = next;
      rows = nextRows;
    }
    function enqueue(task) {
      const result = pending.then(task);
      pending = result.catch(() => {});
      return result;
    }
    return {
      uid,
      get salesVersion() { return salesVersion; },
      getItem(key) {
        if (key === salesKey) return '[' + [...rows.values()].join(',') + ']';
        if (key === bonusKey) return state.bonus;
        if (key === markerKey) return state.marker;
        throw Error('此資料不屬於目前帳號。');
      },
      async assertCurrent() {
        await pending;
        checkLegacy();
        const tx = db.transaction('catalog');
        const head = tx.objectStore('catalog').get(uid);
        await transactionDone(tx);
        if (head.result?.revision !== state.revision) throw concurrent();
      },
      saveBatch(id, json, guard) {
        return enqueue(() => {
          const next = new Map(rows);
          if (json === null) next.delete(id);
          else next.set(id,json);
          return publish(next,state,guard);
        });
      },
      write(entries, guard = () => true) {
        return enqueue(() => {
          let nextRows = rows;
          const next = {...state};
          for (const [key,value] of entries) {
            if (key === salesKey) nextRows = decodeSales(value);
            else if (key === bonusKey) next.bonus = value;
            else if (key === markerKey) next.marker = value;
            else throw Error('此資料不屬於目前帳號。');
          }
          return publish(nextRows,next,guard);
        });
      },
      close() { closed = true; db.close(); }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

// Standalone views and unit tests can still supply a Storage-compatible store.
export function writeEntries(store, entries, guard = () => true) {
  if (store.write) return store.write(entries, guard);
  if (!guard()) throw concurrent();
  const previous = entries.map(([key]) => [key,store.getItem(key)]);
  const apply = ([key,value]) => value == null ? store.removeItem(key) : store.setItem(key,value);
  let written = 0;
  try {
    for (const entry of entries) { apply(entry); written++; }
  } catch (error) {
    for (const entry of previous.slice(0,written).reverse()) apply(entry);
    throw error;
  }
}
