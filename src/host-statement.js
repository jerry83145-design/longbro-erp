// Shared by the publication preview and the standalone viewer. No ERP imports.
export const trialMonths = ['2026-12', '2027-01', '2027-02'];

export function recipientKey(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(email))
    throw Error('請輸入完整的 Google 帳號電子郵件。');
  return email;
}

export function amountText(n) {
  return n.toLocaleString('zh-TW', { maximumFractionDigits: 2 });
}

export function publishedTime(time) {
  if (!time?.toDate) return '';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone:'Asia/Taipei', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23'
  }).format(time.toDate());
}

function validAmount(n) {
  return Number.isFinite(n) && Number.isSafeInteger(Math.round(n * 100));
}

// Reconstruct every field explicitly. Never serialize the trial, orders, margins or roster.
export function makeStatement(preview, month) {
  const invalid = () => Error('請先核對主播、月份和每團獎金，待確認的金額無法發布。');
  if (!trialMonths.includes(month) || preview?.month !== month || preview.role !== '主播' ||
      !validAmount(preview.bonus) || typeof preview.name !== 'string' ||
      !preview.name.trim() || preview.name.length > 40 ||
      !Array.isArray(preview.items) || !preview.items.length) throw invalid();
  const items = preview.items.map(({date, sku, bonus}) => {
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) ||
        date.slice(0,7) !== month || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0,10) !== date ||
        typeof sku !== 'string' || !sku.trim() || !validAmount(bonus)) throw invalid();
    return { date, sku, bonus: Number(bonus.toFixed(2)) };
  });
  return {month, role:'主播', name:preview.name.trim(), bonus:Number(preview.bonus.toFixed(2)), items};
}

export function watchOwnStatement(api, db, user, month, show, fail) {
  if (!user?.emailVerified || !trialMonths.includes(month)) throw Error('請使用已驗證的 Google 帳號。');
  const ref = api.doc(db, 'hostBonus', month, 'views', recipientKey(user.email));
  let active = true;
  const stop = api.onSnapshot(ref, {includeMetadataChanges:true}, snap => {
    if (!active) return;
    if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return show('waiting');
    if (!snap.exists()) return show('empty');
    try {
      const doc = snap.data();
      show('published', makeStatement(doc, month), publishedTime(doc.updatedAt));
    } catch { fail(); }
  }, () => { if (active) fail(); });
  return () => { active = false; stop(); };
}
