import { lineEndpointConfig } from "./line-endpoint-config.js";
import { bindEmployeeImport } from "./employee-import.js?v=20261006-employee-import";
import { bindPayrollEmployeeEditor } from "./payroll-employee-editor.js?v=20261129";

const payrollEmployeeMasterSpreadsheetId = "16JZXXikxsVGf1angzAXxZqWJXuA5Gtw3MRuXCZw8oyU";
const payrollEmployeeMasterSheetName = "員工資料建檔";

const payrollEmployees = [
  { id: "PH005", name: "董秉澤", role: "員工", department: "營運", baseSalary: 27000, dutyAllowance: 0, mealAllowance: 3000, hireDate: "2026-07-01", laborInsuredSalary: 30300, healthInsuredSalary: 30300 },
  { id: "PH003", name: "林煒昕", role: "員工", department: "營運", baseSalary: 37000, dutyAllowance: 0, mealAllowance: 3000, hireDate: "2026-06-15", laborInsuredSalary: 40100, healthInsuredSalary: 40100 },
  { id: "PH002", name: "徐振睿", role: "員工", department: "營運", baseSalary: 27000, dutyAllowance: 0, mealAllowance: 3000, hireDate: "2026-06-15", laborInsuredSalary: 30300, healthInsuredSalary: 30300 },
  { id: "PH004", name: "張晟睿", role: "雇主", department: "管理", baseSalary: 57000, dutyAllowance: 0, mealAllowance: 3000, hireDate: "2026-07-01", laborInsuredSalary: 45800, healthInsuredSalary: 60800 },
];

const employeeLaborPersonal = [[30300, 758], [40100, 1002]];
const employeeHealthPersonal = [[30300, 470], [40100, 622]];
const employeeLaborCompany = [[30300, 2651], [40100, 3508]];
const employeeHealthCompany = [[30300, 1466], [40100, 1939]];
const ownerLaborCompany = [[45800, 1053]];
const ownerHealthCompany = [[60800, 3143]];
const fixedMealAllowance = 3000;
const payrollBaselineVersion = "2026-11-fixed-pay-v1";
const payrollBaselineFromMonth = "2026-11";
const payrollBaselineSalaries = {
  PH005: { baseSalary: 32000, dutyAllowance: 5000, mealAllowance: 3000 },
  PH003: { baseSalary: 37000, dutyAllowance: 0, mealAllowance: 3000 },
  PH002: { baseSalary: 37000, dutyAllowance: 0, mealAllowance: 3000 },
  PH004: { baseSalary: 82000, dutyAllowance: 15000, mealAllowance: 3000 },
};

function applyPayrollBaseline(month, row, paid = false) {
  if (paid || month < payrollBaselineFromMonth || !payrollBaselineSalaries[row.id] ||
      row.salaryBaselineVersion === payrollBaselineVersion) return row;
  return { ...row, ...payrollBaselineSalaries[row.id], salaryBaselineVersion: payrollBaselineVersion };
}

function getEmployeeLastWorkingDate(row) {
  return normalizeDateInput(row?.lastWorkingDate ?? (row?.id === "PH006" ? "2026-10-20" : ""));
}
const payrollMoneyMax = 999999;
const defaultPayrollEmployeeTemplate = {
  role: "員工",
  department: "營運",
  baseSalary: 0,
  dutyAllowance: 0,
  mealAllowance: fixedMealAllowance,
  hireDate: "",
  laborInsuredSalary: 30300,
  healthInsuredSalary: 30300,
};

let payrollRows = [];
let selectedPayrollId = "";
let payrollInitialized = false;
let employeeMasterRows = [];
let payrollStatus = getDefaultPayrollStatus();
let payrollCloudContext = null;
let payrollCloudLoadToken = 0;
let employeeRegistryLoaded = false;
const payrollReadOnlyMessage = "此帳號僅可查閱與匯出，不能新增、刪除、修改、匯入或同步資料。";

function isPayrollReadOnly() {
  return Boolean(window.longbroReadOnlyMode);
}

function blockPayrollReadOnly() {
  if (!isPayrollReadOnly()) return false;
  showPayrollToast(payrollReadOnlyMessage);
  return true;
}

function blockPaidPayrollMonth() {
  if (!isPayrollMonthPaid()) return false;
  showPayrollToast("此月份已標記為已發薪，請先解除發薪狀態再修改。");
  renderPayrollTable();
  return true;
}

export function initPayrollPage() {
  const monthInput = document.querySelector("#payrollMonthInput");
  const table = document.querySelector("#payrollTable");
  if (!monthInput || !table) return;

  if (!payrollInitialized) {
    monthInput.value = getCurrentMonth();
    employeeMasterRows = loadEmployeeMasterRows();
    payrollRows = loadPayrollRows(monthInput.value);
    payrollStatus = loadPayrollStatus(monthInput.value);
    syncSelectedPayrollId();
    bindPayrollEvents();
    payrollInitialized = true;
  }

  renderPayroll();
  refreshPayrollRowsFromCloud();
}

export function setPayrollCloudContext(context) {
  payrollCloudContext = context;
  window.longbroReadOnlyMode = Boolean(context?.isReadOnlyUser);
  refreshPayrollRowsFromCloud();
}

function bindPayrollEvents() {
  const monthInput = document.querySelector("#payrollMonthInput");
  const table = document.querySelector("#payrollTable");
  const masterTable = document.querySelector("#payrollEmployeeMaster");
  const syncMasterButton = document.querySelector("#syncPayrollEmployeeMasterButton");
  const saveMasterButton = document.querySelector("#savePayrollEmployeeMasterButton");

  monthInput?.addEventListener("change", () => {
    payrollRows = loadPayrollRows(monthInput.value);
    payrollStatus = loadPayrollStatus(monthInput.value);
    syncSelectedPayrollId();
    renderPayroll();
    refreshPayrollRowsFromCloud();
  });

  document.querySelector("#payrollCalculateButton")?.addEventListener("click", () => {
    if (blockPayrollReadOnly()) return;
    if (blockPaidPayrollMonth()) return;
    payrollRows = readPayrollInputs().map(calculatePayrollRow);
    savePayrollRows(getPayrollMonth(), payrollRows);
    renderPayroll();
    showPayrollToast("薪資已重新計算。");
  });

  document.querySelector("#payrollPrintSelectedButton")?.addEventListener("click", () => {
    const row = getVisiblePayrollRows().find((item) => item.id === selectedPayrollId);
    if (row) exportPayrollSlips([row], getPayrollMonth());
  });

  document.querySelector("#payrollPrintAllButton")?.addEventListener("click", () => {
    exportPayrollSlips(getVisiblePayrollRows(), getPayrollMonth());
  });

  document.querySelector("#payrollStatusPanel")?.addEventListener("click", (event) => {
    const action = event.target.closest("[data-payroll-status-action]")?.dataset.payrollStatusAction;
    if (!action) return;
    if (blockPayrollReadOnly()) return;
    if (action === "paid") {
      payrollRows = readPayrollInputs().map(calculatePayrollRow);
      if (getVisiblePayrollRows().some(row => row.employmentType === 'partTime' && !row.ptInsuranceConfirmed)) {
        showPayrollToast('請先確認每位 PT 當月人工保費金額，再標記已發薪。');
        return;
      }
      payrollStatus = {
        status: "paid",
        paidAt: new Date().toISOString(),
        paidBy: payrollCloudContext?.currentUser?.email || "",
      };
      savePayrollRows(getPayrollMonth(), payrollRows);
      savePayrollStatus(getPayrollMonth(), payrollStatus);
      renderPayroll();
      showPayrollToast("此月份已標記為已發薪，會列入薪資成本報表。");
    }
    if (action === "draft") {
      payrollStatus = getDefaultPayrollStatus();
      savePayrollStatus(getPayrollMonth(), payrollStatus);
      renderPayroll();
      showPayrollToast("已解除發薪狀態，此月份暫不列入薪資成本報表。");
    }
  });

  table?.addEventListener("input", (event) => {
    if (!event.target.matches("[data-payroll-field]")) return;
    if (blockPayrollReadOnly()) return;
    if (blockPaidPayrollMonth()) return;
    payrollRows = readPayrollInputs().map(calculatePayrollRow);
    savePayrollRows(getPayrollMonth(), payrollRows);
    renderPayrollSummary();
    renderPayrollPreview();
    for (const row of getVisiblePayrollRows()) {
      const element = table.querySelector(`[data-payroll-id="${CSS.escape(row.id)}"][data-payroll-field="baseSalary"]`);
      if (row.employmentType === 'partTime' && element) element.value = row.baseSalary;
      const tr = element?.closest('tr');
      if (tr) {
        tr.querySelector('[data-payroll-total]').textContent = formatCurrency(row.monthlySalaryTotal);
        tr.querySelector('[data-payroll-net]').textContent = formatCurrency(row.netPay);
      }
    }
  });

  table?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-payroll-preview]");
    if (!button) return;
    selectedPayrollId = button.dataset.payrollPreview;
    renderPayroll();
  });

  masterTable?.addEventListener("input", (event) => {
    if (!event.target.matches("[data-employee-master-field]")) return;
    if (blockPayrollReadOnly()) return;
    employeeMasterRows = readEmployeeMasterInputs();
    saveEmployeeMasterRows(employeeMasterRows);
    payrollRows = getCalculatedRows();
    renderPayrollSummary();
    renderPayrollTable();
    renderPayrollPreview();
    renderEmployeeMasterTable();
  });

  syncMasterButton?.addEventListener("click", syncPayrollEmployeeMasterFromGoogle);
  saveMasterButton?.addEventListener("click", savePayrollEmployeeMasterToGoogle);
  bindEmployeeImport({
    getRows: getEmployeeMasterRows,
    canEdit: () => !blockPayrollReadOnly() && !blockPaidPayrollMonth(),
    toast: showPayrollToast,
    saveRows: async (rows) => {
      if (blockPayrollReadOnly()) throw new Error(payrollReadOnlyMessage);
      if (isPayrollMonthPaid()) throw new Error("請切換至未發薪月份再建檔");
      if (!canWritePayrollCloud()) throw new Error("請先登入並確認雲端連線");
      const capability = await requestPayrollEndpointJsonp({
        action: "readPayrollEmployeeMaster", secret: lineEndpointConfig.sharedSecret,
        spreadsheetId: payrollEmployeeMasterSpreadsheetId, sheetName: payrollEmployeeMasterSheetName,
      });
      if (capability.employeeSchemaVersion !== 2) throw new Error("Google 串接尚未升級，請先更新 Apps Script 部署");
      // Small batches keep the existing JSONP endpoint below URL size limits.
      payrollRows = readPayrollInputs().map(calculatePayrollRow);
      let syncedCount = 0;
      try {
        for (let index = 0; index < rows.length; index += 5) {
          const batch = rows.slice(index, index + 5);
          const result = await requestPayrollEndpointJsonp({
            action: "updatePayrollEmployeeMaster", secret: lineEndpointConfig.sharedSecret,
            spreadsheetId: payrollEmployeeMasterSpreadsheetId, sheetName: payrollEmployeeMasterSheetName,
            employees: batch,
          });
          if (result.employeeSchemaVersion !== 2 || result.updatedCount !== batch.length) throw new Error("Google 回傳筆數不符，請重新同步確認");
          const byId = new Map(getEmployeeMasterRows().map((row) => [row.id, row]));
          batch.forEach((row) => byId.set(row.id, { ...(byId.get(row.id) || {}), ...row }));
          employeeMasterRows = normalizeEmployeeMasterRows([...byId.values()]);
          saveEmployeeMasterRowsLocalOnly(employeeMasterRows);
          syncedCount += batch.length;
          await saveEmployeeMasterRowsToCloud(employeeMasterRows);
        }
      } catch (error) {
        throw new Error(`已同步 ${syncedCount}/${rows.length} 位員工；${error.message}`);
      }
      payrollRows = loadPayrollRows(getPayrollMonth());
      syncSelectedPayrollId();
      renderPayroll();
    },
  });
  bindPayrollEmployeeEditor({
    getRows: () => getEmployeeMasterRows().filter(row => !row.deletedAt),
    getMonth: getPayrollMonth,
    getTerms: (row, month) => {
      const terms = getEmployeePayTerms(row, month);
      return terms.revision && terms.revision !== 'original' ? terms : applyPayrollBaseline(month, { ...row, ...terms });
    },
    canEdit: () => !blockPayrollReadOnly() && !blockPaidPayrollMonth(),
    save: saveEmployeeFromEditor,
    remove: removeEmployeeFromEditor,
    toast: showPayrollToast,
  });
}

function getEmployeePayTerms(employee, month) {
  const versions = (employee.payVersions || []).filter(item => item.effectiveMonth <= month)
    .sort((a, b) => a.effectiveMonth.localeCompare(b.effectiveMonth));
  return versions.at(-1) || employee;
}

async function persistEmployeeRegistry(rows) {
  if (!canWritePayrollCloud()) throw new Error('請先登入並確認雲端連線，資料尚未儲存。');
  const { firebaseApi, db, currentUser } = payrollCloudContext;
  await firebaseApi.setDoc(firebaseApi.doc(db, 'systemSettings', 'payrollEmployeeRegistry'), {
    rows: normalizeEmployeeMasterRows(rows), updatedAt: firebaseApi.serverTimestamp(), updatedBy: currentUser.email,
  });
  employeeRegistryLoaded = true;
  employeeMasterRows = normalizeEmployeeMasterRows(rows);
  saveEmployeeMasterRowsLocalOnly(employeeMasterRows);
  payrollRows = completePayrollRows(getPayrollMonth(), payrollRows);
  renderPayroll();
}

async function saveEmployeeFromEditor(values, editingId) {
  if (blockPayrollReadOnly() || blockPaidPayrollMonth()) throw new Error('目前不能修改員工資料。');
  if (!canWritePayrollCloud()) throw new Error('請先登入並確認雲端連線。');
  const id = String(values.id || '').trim();
  const current = getEmployeeMasterRows();
  const previous = current.find(row => row.id === editingId);
  if (!/^[A-Za-z0-9_-]+$/.test(id) || !values.name.trim() || !values.department.trim()) throw new Error('請填寫有效編號、姓名及部門。');
  if (!editingId && current.some(row => row.id === id)) throw new Error('員工編號已存在，請使用其他編號。');
  if (editingId && id !== editingId) throw new Error('既有員工編號不可修改。');
  if (editingId && !previous) throw new Error('員工資料已變更，請重新整理。');
  const dateValid = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  if (!dateValid(values.hireDate) || (values.lastWorkingDate && (!dateValid(values.lastWorkingDate) || values.lastWorkingDate < values.hireDate))) throw new Error('請確認到職日及最後在職日。');
  if (!/^\d{4}-\d{2}$/.test(values.effectiveMonth) || values.effectiveMonth !== getPayrollMonth()) throw new Error('請先切換至要生效的未發薪月份，再修改薪資設定。');
  const numeric = {};
  for (const field of ['baseSalary','dutyAllowance','mealAllowance','hourlyRate','laborInsuredSalary','healthInsuredSalary','healthDependentCount']) {
    const number = Number(values[field]);
    if (!Number.isFinite(number) || number < 0 || number > payrollMoneyMax) throw new Error('金額不可為負數或無效數字。');
    numeric[field] = number;
  }
  if (!Number.isInteger(numeric.healthDependentCount) || numeric.healthDependentCount > 3) throw new Error('眷屬人數須為 0 至 3。');
  if (numeric.healthDependentCount && !dateValid(values.healthDependentStartDate)) throw new Error('請填有效的眷屬加保日。');
  const existingCloud = await loadPayrollDataFromCloud(values.effectiveMonth);
  if (normalizePayrollStatus(existingCloud?.payrollStatus).status === 'paid') throw new Error('雲端此月份已發薪，不能修改。請重新整理。');
  const originalTerms = previous ? applyPayrollBaseline(values.effectiveMonth, { ...previous }) : {};
  const versions = [...(previous?.payVersions || (previous ? [{ ...pickPayTerms(originalTerms), effectiveMonth: '0000-01', revision: 'original' }] : []))]
    .filter(row => row.effectiveMonth !== values.effectiveMonth);
  versions.push({ ...pickPayTerms({ ...numeric, employmentType: values.employmentType }), effectiveMonth: values.effectiveMonth, revision: `${Date.now()}` });
  const employee = normalizePayrollEmployeeDefinition({
    ...(previous || {}), ...(previous ? {} : numeric), id, name: values.name.trim(), department: values.department.trim(),
    role: values.role === '雇主' ? '雇主' : '員工', hireDate: values.hireDate, lastWorkingDate: values.lastWorkingDate,
    healthDependentCount: numeric.healthDependentCount, healthDependentStartDate: values.healthDependentStartDate,
    employmentType: previous?.employmentType || values.employmentType, payVersions: versions,
  });
  await persistEmployeeRegistry(previous ? current.map(row => row.id === id ? employee : row) : [...current, employee]);
}

function pickPayTerms(row) {
  return { employmentType: row.employmentType === 'partTime' ? 'partTime' : 'fullTime',
    baseSalary: Number(row.baseSalary || 0), dutyAllowance: Number(row.dutyAllowance || 0), mealAllowance: Number(row.mealAllowance ?? fixedMealAllowance),
    hourlyRate: Number(row.hourlyRate || 0), laborInsuredSalary: Number(row.laborInsuredSalary || 0), healthInsuredSalary: Number(row.healthInsuredSalary || 0) };
}

async function removeEmployeeFromEditor(id) {
  if (blockPayrollReadOnly() || blockPaidPayrollMonth()) throw new Error('目前不能刪除員工資料。');
  if (!canWritePayrollCloud()) throw new Error('無法檢查雲端歷史，不能刪除。');
  const { firebaseApi, db } = payrollCloudContext;
  const snapshot = await firebaseApi.getDocs(firebaseApi.collection(db, 'systemSettings'));
  const hasCloudHistory = snapshot.docs.some(doc => doc.id.startsWith('payrollRows_') && (doc.data().rows || []).some(row => row.id === id));
  let hasLocalHistory = false;
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key?.startsWith('longbroPayrollRows:')) {
      try { if (JSON.parse(localStorage.getItem(key))?.some(row => row.id === id)) hasLocalHistory = true; } catch { /* Ignore unrelated storage. */ }
    }
  }
  if (hasCloudHistory || hasLocalHistory || payrollEmployees.some(row => row.id === id)) throw new Error('員工已有薪資紀錄，請設定最後在職日，保留歷史資料。');
  await persistEmployeeRegistry(getEmployeeMasterRows().map(row => row.id === id ? { ...row, deletedAt: new Date().toISOString() } : row));
}

function renderPayroll() {
  syncSelectedPayrollId();
  renderPayrollStatusPanel();
  renderPayrollSummary();
  renderPayrollTable();
  renderPayrollPreview();
  renderEmployeeMasterTable();
}

function renderPayrollStatusPanel() {
  const panel = document.querySelector("#payrollStatusPanel");
  if (!panel) return;
  const isPaid = isPayrollMonthPaid();
  const paidDate = payrollStatus.paidAt ? payrollStatus.paidAt.slice(0, 10) : "";
  panel.innerHTML = `
    <span class="payroll-status-badge ${isPaid ? "is-paid" : "is-draft"}">${isPaid ? `已發薪${paidDate ? `：${escapePayrollHtml(paidDate)}` : ""}` : "草稿"}</span>
    ${
      isPaid
        ? '<button class="secondary-button" type="button" data-payroll-status-action="draft">解除發薪</button>'
        : '<button class="secondary-button" type="button" data-payroll-status-action="paid">標記為已發薪</button>'
    }
  `;
}

function renderPayrollSummary() {
  const summary = document.querySelector("#payrollSummary");
  if (!summary) return;
  const rows = getVisiblePayrollRows();
  const gross = rows.reduce((sum, row) => sum + row.regularPay, 0);
  const deductions = rows.reduce(
    (sum, row) => sum + row.personalBurdenTotal + row.otherDeduction + Math.round(row.personalLeaveDeduction) + Math.round(row.sickLeaveDeduction),
    0,
  );
  const net = rows.reduce((sum, row) => sum + row.netPay, 0);

  summary.innerHTML = `
    <article><span>人數</span><strong>${rows.length}</strong></article>
    <article><span>應領固定薪資</span><strong>${formatCurrency(gross)}</strong></article>
    <article><span>本人扣款</span><strong>${formatCurrency(deductions)}</strong></article>
    <article><span>實領合計</span><strong>${formatCurrency(net)}</strong></article>
  `;
}

function renderPayrollTable() {
  const table = document.querySelector("#payrollTable");
  if (!table) return;
  table.innerHTML = `
    <table class="payroll-table">
      <thead>
        <tr>
          <th>員工編號</th>
          <th>姓名</th>
          <th>身分</th>
          <th>PT 工時／人工保費</th>
          <th>底薪</th>
          <th>職務加給</th>
          <th>伙食津貼</th>
          <th>月薪總額</th>
          <th>到職日期</th>
          <th>在職天數</th>
          <th>事假天數</th>
          <th>病假天數</th>
          <th>其他加成</th>
          <th>其他扣款</th>
          <th>健保眷屬</th>
          <th>眷屬健保費</th>
          <th>實領薪資</th>
          <th>薪資單</th>
        </tr>
      </thead>
      <tbody>${getVisiblePayrollRows().map(renderPayrollTableRow).join("")}</tbody>
    </table>
  `;
}

function renderPayrollTableRow(row) {
  const disabledAttr = isPayrollMonthPaid() || isPayrollReadOnly() ? " disabled" : "";
  return `
    <tr class="${row.id === selectedPayrollId ? "active" : ""}">
      <td>${escapePayrollHtml(row.id)}</td>
      <td>${escapePayrollHtml(row.name)}</td>
      <td>${escapePayrollHtml(row.role)} / ${row.employmentType === 'partTime' ? 'PT' : '正職'}</td>
      <td>${renderPartTimeInputs(row, disabledAttr)}</td>
      <td><input data-payroll-field="baseSalary" data-payroll-id="${escapePayrollHtml(row.id)}" type="number" min="0" max="${payrollMoneyMax}" step="1" value="${row.baseSalary}"${row.employmentType === 'partTime' ? ' disabled' : disabledAttr} /></td>
      <td><input data-payroll-field="dutyAllowance" data-payroll-id="${escapePayrollHtml(row.id)}" type="number" min="0" max="${payrollMoneyMax}" step="1" value="${row.dutyAllowance || 0}"${disabledAttr} /></td>
      <td><input data-payroll-field="mealAllowance" data-payroll-id="${escapePayrollHtml(row.id)}" type="number" min="0" max="${payrollMoneyMax}" step="1" value="${row.mealAllowance ?? fixedMealAllowance}"${disabledAttr} /></td>
      <td><strong data-payroll-total>${formatCurrency(row.monthlySalaryTotal)}</strong></td>
      <td>${escapePayrollHtml(row.hireDate)}</td>
      <td>${row.employedDays}</td>
      <td><input data-payroll-field="personalLeaveDays" data-payroll-id="${escapePayrollHtml(row.id)}" type="number" min="0" step="0.5" value="${row.personalLeaveDays || 0}"${row.employmentType === 'partTime' ? ' disabled' : disabledAttr} /></td>
      <td><input data-payroll-field="sickLeaveDays" data-payroll-id="${escapePayrollHtml(row.id)}" type="number" min="0" step="0.5" value="${row.sickLeaveDays || 0}"${row.employmentType === 'partTime' ? ' disabled' : disabledAttr} /></td>
      <td><input data-payroll-field="otherAllowance" data-payroll-id="${escapePayrollHtml(row.id)}" type="number" min="0" max="${payrollMoneyMax}" step="1" value="${row.otherAllowance || 0}"${disabledAttr} /></td>
      <td><input data-payroll-field="otherDeduction" data-payroll-id="${escapePayrollHtml(row.id)}" type="number" min="0" max="${payrollMoneyMax}" step="1" value="${row.otherDeduction || 0}"${disabledAttr} /></td>
      <td>${row.billableDependentCount}</td>
      <td>${formatCurrency(row.dependentHealthPersonal)}</td>
      <td><strong data-payroll-net>${formatCurrency(row.netPay)}</strong></td>
      <td><button class="secondary-button compact-button" type="button" data-payroll-preview="${escapePayrollHtml(row.id)}">預覽</button></td>
    </tr>
  `;
}

function renderPartTimeInputs(row, disabledAttr) {
  if (row.employmentType !== 'partTime') return '-';
  const fields = [['hourlyRate','時薪'],['workHours','當月計薪工時'],['manualLabor','本人勞保費'],['manualHealth','本人健保費'],['manualDependent','眷屬健保費'],['manualCompany','公司負擔保費']];
  return `<div class="payroll-pt-inputs">${fields.map(([field, label]) => `<label>${label}<input type="number" min="0" max="999999" step="0.01" data-payroll-id="${escapePayrollHtml(row.id)}" data-payroll-field="${field}" value="${Number(row[field] || 0)}"${disabledAttr}></label>`).join('')}
    <label><input type="checkbox" data-payroll-id="${escapePayrollHtml(row.id)}" data-payroll-field="ptInsuranceConfirmed" ${row.ptInsuranceConfirmed ? 'checked' : ''}${disabledAttr}>當月保費已確認</label></div>`;
}

function renderPayrollPreview() {
  const preview = document.querySelector("#payrollPreview");
  if (!preview) return;
  const row = getVisiblePayrollRows().find((item) => item.id === selectedPayrollId);
  if (!row) {
    preview.className = "payroll-preview empty-state";
    preview.textContent = "請先選擇一位員工預覽薪資單。";
    return;
  }
  preview.className = "payroll-preview";
  preview.innerHTML = buildPayslipHtml(row, getPayrollMonth(), false);
}

function renderEmployeeMasterTable() {
  const container = document.querySelector("#payrollEmployeeMaster");
  if (!container) return;
  const rows = getEmployeeMasterRows().filter(row => !row.deletedAt);
  container.innerHTML = `
    <table class="payroll-master-table">
      <thead>
        <tr>
          <th>員工編號</th>
          <th>姓名</th>
          <th>健保眷屬人數</th>
          <th>最後在職日</th>
          <th>眷屬加保日期</th>
          <th>計費說明</th>
          <th>聘僱類型</th>
          <th>員工管理</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map(renderEmployeeMasterRow).join("")}
      </tbody>
    </table>
  `;
}

function renderEmployeeMasterRow(row) {
  const payrollRow = getCalculatedRows().find((item) => item.id === row.id);
  const billableCount = payrollRow?.billableDependentCount || 0;
  const cappedText = Number(row.healthDependentCount || 0) > 3 ? "，最多以 3 人計" : "";
  const activeText = billableCount
    ? `本月計 ${billableCount} 位眷屬${cappedText}`
    : "本月未計眷屬";
  return `
    <tr>
      <td>${escapePayrollHtml(row.id)}</td>
      <td>${escapePayrollHtml(row.name)}</td>
      <td>${Number(row.healthDependentCount || 0)}</td>
      <td>${escapePayrollHtml(getEmployeeLastWorkingDate(row) || '在職')}</td>
      <td>${escapePayrollHtml(row.healthDependentStartDate || '-')}</td>
      <td>${escapePayrollHtml(activeText)}</td>
      <td>${getEmployeePayTerms(row, getPayrollMonth()).employmentType === 'partTime' ? 'PT' : '正職'}</td>
      <td><button type="button" class="secondary-button compact-button" data-edit-employee="${escapePayrollHtml(row.id)}" ${isPayrollReadOnly() ? 'disabled' : ''}>編輯／離職</button></td>
    </tr>
  `;
}

function readPayrollInputs() {
  return getCalculatedRows().map((row) => {
    const findValue = (field) => document.querySelector(`[data-payroll-id="${CSS.escape(row.id)}"][data-payroll-field="${field}"]`)?.value;
    const moneyValue = (field, fallback = 0) => Math.min(payrollMoneyMax, Math.max(0, Number(findValue(field) ?? fallback ?? 0)));
    return {
      ...row,
      baseSalary: moneyValue("baseSalary", row.baseSalary),
      dutyAllowance: moneyValue("dutyAllowance"),
      mealAllowance: moneyValue("mealAllowance", row.mealAllowance ?? fixedMealAllowance),
      hireDate: findValue("hireDate") || row.hireDate,
      personalLeaveDays: Number(findValue("personalLeaveDays") || 0),
      sickLeaveDays: Number(findValue("sickLeaveDays") || 0),
      otherAllowance: moneyValue("otherAllowance"),
      otherDeduction: moneyValue("otherDeduction"),
      hourlyRate: moneyValue('hourlyRate', row.hourlyRate),
      workHours: moneyValue('workHours', row.workHours),
      manualLabor: moneyValue('manualLabor', row.manualLabor),
      manualHealth: moneyValue('manualHealth', row.manualHealth),
      manualDependent: moneyValue('manualDependent', row.manualDependent),
      manualCompany: moneyValue('manualCompany', row.manualCompany),
      ptInsuranceConfirmed: document.querySelector(`[data-payroll-id="${CSS.escape(row.id)}"][data-payroll-field="ptInsuranceConfirmed"]`)?.checked ?? row.ptInsuranceConfirmed ?? false,
    };
  });
}

function loadPayrollRows(month) {
  const saved = localStorage.getItem(getPayrollStorageKey(month));
  if (saved) {
    try {
      const rows = JSON.parse(saved);
      if (Array.isArray(rows) && rows.length) return completePayrollRows(month, rows);
    } catch {
      localStorage.removeItem(getPayrollStorageKey(month));
    }
  }

  return completePayrollRows(month, []);
}

function completePayrollRows(month, savedRows, status = loadPayrollStatus(month)) {
  // Paid months are immutable snapshots, including employees who later leave.
  if (normalizePayrollStatus(status).status === "paid" && savedRows?.length) {
    return savedRows.map((row) => ({ ...row }));
  }
  const usedIds = new Set();
  const rows = getPayrollEmployeeDefinitions().map((employee) => {
    const saved = Array.isArray(savedRows) ? savedRows.find((item) => item.id === employee.id) : null;
    usedIds.add(employee.id);
    let result = applyPayrollBaseline(month, mergePayrollEmployee({
      ...employee,
      ...(saved || {}),
      personalLeaveDays: saved?.personalLeaveDays ?? saved?.leaveDays ?? (employee.id === "PH005" && month === "2026-07" ? 10 : 0),
      sickLeaveDays: saved?.sickLeaveDays ?? 0,
      otherAllowance: saved?.otherAllowance ?? 0,
      otherDeduction: saved?.otherDeduction ?? 0,
    }));
    const terms = getEmployeePayTerms(employee, month);
    if (terms.revision && terms.revision !== 'original' && saved?.payTermsRevision !== terms.revision) {
      result = { ...result, ...pickPayTerms(terms), payTermsRevision: terms.revision, salaryBaselineVersion: payrollBaselineVersion };
    }
    return { ...result, name: employee.name, department: employee.department, role: employee.role, hireDate: employee.hireDate };
  });

  (Array.isArray(savedRows) ? savedRows : []).forEach((saved) => {
    if (!saved?.id || usedIds.has(saved.id) || getEmployeeMasterRows().some(row => row.id === saved.id && row.deletedAt)) return;
    usedIds.add(saved.id);
    rows.push(mergePayrollEmployee(saved));
  });

  return rows.map(calculatePayrollRow);
}

function getPayrollEmployeeDefinitions() {
  const rows = Array.isArray(employeeMasterRows) && employeeMasterRows.length ? employeeMasterRows : loadEmployeeMasterRows();
  const byId = new Map();
  payrollEmployees.forEach((employee) => {
    byId.set(employee.id, normalizePayrollEmployeeDefinition(employee));
  });
  rows.forEach((row) => {
    const id = String(row?.id || "").trim();
    if (!id) return;
    const base = byId.get(id) || {};
    byId.set(id, normalizePayrollEmployeeDefinition({ ...base, ...row }));
  });
  return Array.from(byId.values()).filter(row => !row.deletedAt);
}

function normalizePayrollEmployeeDefinition(row) {
  const id = String(row?.id || "").trim();
  return {
    ...defaultPayrollEmployeeTemplate,
    ...row,
    id,
    name: String(row?.name || id || "未命名員工").trim(),
    role: row?.role || defaultPayrollEmployeeTemplate.role,
    department: row?.department || defaultPayrollEmployeeTemplate.department,
    baseSalary: Number(row?.baseSalary ?? defaultPayrollEmployeeTemplate.baseSalary),
    dutyAllowance: Number(row?.dutyAllowance ?? defaultPayrollEmployeeTemplate.dutyAllowance),
    mealAllowance: Number(row?.mealAllowance ?? defaultPayrollEmployeeTemplate.mealAllowance),
    hireDate: normalizeDateInput(row?.hireDate || ""),
    lastWorkingDate: getEmployeeLastWorkingDate(row),
    laborInsuredSalary: Number(row?.laborInsuredSalary ?? defaultPayrollEmployeeTemplate.laborInsuredSalary),
    healthInsuredSalary: Number(row?.healthInsuredSalary ?? defaultPayrollEmployeeTemplate.healthInsuredSalary),
    healthDependentCount: Math.max(0, Number(row?.healthDependentCount || 0)),
    healthDependentStartDate: normalizeDateInput(row?.healthDependentStartDate || ""),
    employmentType: row?.employmentType === 'partTime' ? 'partTime' : 'fullTime',
    hourlyRate: Number(row?.hourlyRate || 0),
    payVersions: Array.isArray(row?.payVersions) ? row.payVersions : [],
    deletedAt: row?.deletedAt || '',
  };
}

function getDefaultPayrollStatus() {
  return { status: "draft", paidAt: "", paidBy: "" };
}

function normalizePayrollStatus(status) {
  if (!status || typeof status !== "object") return getDefaultPayrollStatus();
  const isPaid = status.status === "paid" || Boolean(status.paidAt);
  return {
    status: isPaid ? "paid" : "draft",
    paidAt: isPaid ? String(status.paidAt || "") : "",
    paidBy: isPaid ? String(status.paidBy || "") : "",
  };
}

function loadPayrollStatus(month) {
  const saved = localStorage.getItem(getPayrollStatusStorageKey(month));
  if (!saved) return getDefaultPayrollStatus();
  try {
    return normalizePayrollStatus(JSON.parse(saved));
  } catch {
    localStorage.removeItem(getPayrollStatusStorageKey(month));
    return getDefaultPayrollStatus();
  }
}

function savePayrollStatus(month, status) {
  payrollStatus = normalizePayrollStatus(status);
  savePayrollStatusLocalOnly(month, payrollStatus);
  savePayrollDataToCloud(month, getCalculatedRows(), getEmployeeMasterRows(), payrollStatus).catch((error) => {
    console.warn("Payroll status cloud save failed", error);
    showPayrollToast("薪資狀態已先存本機，雲端同步稍後再試。");
  });
}

function isPayrollMonthPaid() {
  return normalizePayrollStatus(payrollStatus).status === "paid";
}

function getEmployeeMasterRows() {
  if (!employeeMasterRows.length) employeeMasterRows = loadEmployeeMasterRows();
  return employeeMasterRows;
}

function loadEmployeeMasterRows() {
  const saved = localStorage.getItem("longbroEmployeeMasterRows");
  let savedRows = [];
  if (saved) {
    try {
      savedRows = JSON.parse(saved);
    } catch {
      localStorage.removeItem("longbroEmployeeMasterRows");
    }
  }

  return normalizeEmployeeMasterRows(savedRows);
}

function readEmployeeMasterInputs() {
  return getEmployeeMasterRows().map((row) => {
    const findValue = (field) => document.querySelector(`[data-employee-id="${CSS.escape(row.id)}"][data-employee-master-field="${field}"]`)?.value;
    return {
      ...row,
      healthDependentCount: Math.max(0, Number(findValue("healthDependentCount") ?? row.healthDependentCount ?? 0)),
      healthDependentStartDate: findValue("healthDependentStartDate") ?? row.healthDependentStartDate ?? "",
      lastWorkingDate: findValue("lastWorkingDate") ?? getEmployeeLastWorkingDate(row),
    };
  });
}

function saveEmployeeMasterRows(rows) {
  localStorage.setItem("longbroEmployeeMasterRows", JSON.stringify(rows));
  saveEmployeeMasterRowsToCloud(rows).catch((error) => {
    console.warn("Payroll employee master cloud save failed", error);
    showPayrollToast("員工主檔已先存本機，雲端同步稍後再試。");
  });
}

async function syncPayrollEmployeeMasterFromGoogle() {
  if (blockPayrollReadOnly()) return;
  const button = document.querySelector("#syncPayrollEmployeeMasterButton");
  const originalText = button?.textContent || "從 Google 讀取";
  if (!lineEndpointConfig.endpointUrl || !lineEndpointConfig.sharedSecret) {
    showPayrollToast("Google 同步端點尚未設定。");
    return;
  }

  try {
    if (button) {
      button.disabled = true;
      button.textContent = "同步中...";
    }
    const result = await requestPayrollEndpointJsonp({
      action: "readPayrollEmployeeMaster",
      secret: lineEndpointConfig.sharedSecret,
      spreadsheetId: payrollEmployeeMasterSpreadsheetId,
      sheetName: payrollEmployeeMasterSheetName,
    });
    const importedRows = Array.isArray(result.employees) ? result.employees : [];
    if (!importedRows.length) throw new Error("Google 員工資料沒有讀到可同步資料");

    const currentRows = getEmployeeMasterRows();
    const rowsById = new Map();
    currentRows.forEach((row) => rowsById.set(row.id, row));
    importedRows.forEach((row) => {
      const currentRow = rowsById.get(row.id) || {};
      rowsById.set(row.id, {
        ...currentRow,
        ...row,
        name: row.name || currentRow.name || row.id,
        healthDependentCount: Math.max(0, Number(row.healthDependentCount ?? currentRow.healthDependentCount ?? 0)),
        healthDependentStartDate: normalizeDateInput(row.healthDependentStartDate ?? currentRow.healthDependentStartDate ?? ""),
      });
    });
    employeeMasterRows = normalizeEmployeeMasterRows(Array.from(rowsById.values()));

    saveEmployeeMasterRows(employeeMasterRows);
    payrollRows = loadPayrollRows(getPayrollMonth());
    savePayrollRows(getPayrollMonth(), payrollRows);
    renderPayroll();
    showPayrollToast(`已同步 ${importedRows.length} 筆 Google 員工資料。`);
  } catch (error) {
    showPayrollToast(`同步失敗：${error.message || error}`);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

async function savePayrollEmployeeMasterToGoogle() {
  if (blockPayrollReadOnly()) return;
  const button = document.querySelector("#savePayrollEmployeeMasterButton");
  const originalText = button?.textContent || "儲存到 Google";
  if (!lineEndpointConfig.endpointUrl || !lineEndpointConfig.sharedSecret) {
    showPayrollToast("Google 同步端點尚未設定。");
    return;
  }

  try {
    employeeMasterRows = readEmployeeMasterInputs();
    saveEmployeeMasterRows(employeeMasterRows);
    payrollRows = loadPayrollRows(getPayrollMonth());
    savePayrollRows(getPayrollMonth(), payrollRows);
    renderPayrollSummary();
    renderPayrollTable();
    renderPayrollPreview();

    if (button) {
      button.disabled = true;
      button.textContent = "儲存中...";
    }

    const result = await requestPayrollEndpointJsonp({
      action: "updatePayrollEmployeeMaster",
      secret: lineEndpointConfig.sharedSecret,
      spreadsheetId: payrollEmployeeMasterSpreadsheetId,
      sheetName: payrollEmployeeMasterSheetName,
      employees: employeeMasterRows,
    });

    showPayrollToast(`已儲存 ${result.updatedCount || 0} 筆員工眷屬資料到 Google。`);
  } catch (error) {
    showPayrollToast(`儲存失敗：${error.message || error}`);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

function requestPayrollEndpointJsonp(payload) {
  return new Promise((resolve, reject) => {
    const callbackName = `payrollMasterCallback_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = document.createElement("script");
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("Google 員工資料同步逾時"));
    }, 45000);

    const cleanup = () => {
      window.clearTimeout(timer);
      delete window[callbackName];
      script.remove();
    };

    window[callbackName] = (result) => {
      cleanup();
      if (!result?.ok) {
        reject(new Error(result?.error || "Google 員工資料同步失敗"));
        return;
      }
      resolve(result);
    };

    const url = new URL(lineEndpointConfig.endpointUrl);
    Object.entries(payload).forEach(([key, value]) => {
      if (value === undefined || value === null) return;
      url.searchParams.set(key, Array.isArray(value) || typeof value === "object" ? JSON.stringify(value) : String(value));
    });
    url.searchParams.set("callback", callbackName);

    script.onerror = () => {
      cleanup();
      reject(new Error("無法連到 Google 員工資料同步端點"));
    };
    script.src = url.toString();
    document.body.appendChild(script);
  });
}

function mergePayrollEmployee(saved) {
  const employee = payrollEmployees.find((item) => item.id === saved.id) || {};
  return {
    ...employee,
    ...saved,
    hireDate: saved.hireDate || employee.hireDate || "",
    baseSalary: Number(saved.baseSalary ?? employee.baseSalary ?? 0),
    dutyAllowance: Number(saved.dutyAllowance ?? employee.dutyAllowance ?? 0),
    mealAllowance: Number(saved.mealAllowance ?? employee.mealAllowance ?? fixedMealAllowance),
    personalLeaveDays: Number(saved.personalLeaveDays ?? saved.leaveDays ?? 0),
    sickLeaveDays: Number(saved.sickLeaveDays ?? 0),
  };
}

function savePayrollRows(month, rows) {
  localStorage.setItem(getPayrollStorageKey(month), JSON.stringify(rows));
  savePayrollRowsToCloud(month, rows).catch((error) => {
    console.warn("Payroll cloud save failed", error);
    showPayrollToast("薪資已先存本機，雲端同步稍後再試。");
  });
}

function canUsePayrollCloud() {
  return Boolean(payrollCloudContext?.firebaseApi && payrollCloudContext?.db && payrollCloudContext?.currentUser);
}

function canWritePayrollCloud() {
  return canUsePayrollCloud() && !payrollCloudContext.isReadOnlyUser;
}

function getPayrollCloudDocId(month) {
  return `payrollRows_${String(month || getCurrentMonth()).replace("-", "_")}`;
}

function hasPayrollRowsLocal(month) {
  const saved = localStorage.getItem(getPayrollStorageKey(month));
  if (!saved) return false;
  try {
    const rows = JSON.parse(saved);
    return Array.isArray(rows) && rows.length > 0;
  } catch {
    return false;
  }
}

async function refreshPayrollRowsFromCloud() {
  if (!payrollInitialized || !canUsePayrollCloud()) return;
  const token = ++payrollCloudLoadToken;
  const month = getPayrollMonth();
  try {
    const { firebaseApi, db } = payrollCloudContext;
    const registry = await firebaseApi.getDoc(firebaseApi.doc(db, 'systemSettings', 'payrollEmployeeRegistry'));
    if (token !== payrollCloudLoadToken || month !== getPayrollMonth()) return;
    if (registry.exists()) {
      employeeMasterRows = normalizeEmployeeMasterRows(registry.data().rows || []);
      employeeRegistryLoaded = true;
      saveEmployeeMasterRowsLocalOnly(employeeMasterRows);
      payrollRows = completePayrollRows(month, payrollRows);
      renderPayroll();
    }
  } catch (error) {
    showPayrollToast('員工主檔讀取失敗，請重新整理後再試。');
    return;
  }
  if (canWritePayrollCloud()) {
    const hasLocalRows = hasPayrollRowsLocal(month);
    let cloudData;
    try { cloudData = await loadPayrollDataFromCloud(month); }
    catch (error) {
      showPayrollToast('薪資雲端讀取失敗，暫停同步以保護歷史資料。');
      return;
    }
    const cloudRows = Array.isArray(cloudData?.rows) ? cloudData.rows : null;
    const cloudMasterRows = Array.isArray(cloudData?.employeeMasterRows) ? cloudData.employeeMasterRows : null;
    const cloudStatus = normalizePayrollStatus(cloudData?.payrollStatus);
    if (token !== payrollCloudLoadToken || month !== getPayrollMonth()) return;
    if ((!hasLocalRows || cloudStatus.status === 'paid') && cloudRows?.length) {
      if (!employeeRegistryLoaded && cloudMasterRows?.length) {
        employeeMasterRows = normalizeEmployeeMasterRows(cloudMasterRows);
        saveEmployeeMasterRowsLocalOnly(employeeMasterRows);
      }
      payrollStatus = cloudStatus;
      payrollRows = completePayrollRows(month, cloudRows, cloudStatus);
      savePayrollRowsLocalOnly(month, payrollRows);
      savePayrollStatusLocalOnly(month, payrollStatus);
      syncSelectedPayrollId();
      renderPayroll();
      return;
    }
    if (!hasLocalRows) return;
    await savePayrollDataToCloud(month, getCalculatedRows(), getEmployeeMasterRows()).catch((error) => {
      console.warn("Payroll owner cloud refresh failed", error);
    });
    return;
  }
  const cloudData = await loadPayrollDataFromCloud(month).catch((error) => {
    console.warn("Payroll cloud load failed", error);
    if (payrollCloudContext?.isReadOnlyUser) showPayrollToast("薪資雲端資料讀取失敗，請重新整理後再試。");
    return null;
  });
  const rows = Array.isArray(cloudData?.rows) ? cloudData.rows : null;
  const masterRows = Array.isArray(cloudData?.employeeMasterRows) ? cloudData.employeeMasterRows : null;
  const status = normalizePayrollStatus(cloudData?.payrollStatus);
  if (token !== payrollCloudLoadToken || !rows?.length || month !== getPayrollMonth()) return;

  if (!employeeRegistryLoaded && masterRows?.length) {
    employeeMasterRows = normalizeEmployeeMasterRows(masterRows);
    saveEmployeeMasterRowsLocalOnly(employeeMasterRows);
  }
  payrollStatus = status;
  payrollRows = completePayrollRows(month, rows, status);
  savePayrollRowsLocalOnly(month, payrollRows);
  savePayrollStatusLocalOnly(month, payrollStatus);
  syncSelectedPayrollId();
  renderPayroll();
}

async function loadPayrollDataFromCloud(month) {
  const { firebaseApi, db } = payrollCloudContext || {};
  const reference = firebaseApi.doc(db, "systemSettings", getPayrollCloudDocId(month));
  const snapshot = await firebaseApi.getDoc(reference);
  if (!snapshot.exists()) return null;
  return snapshot.data() || null;
}

async function savePayrollRowsToCloud(month, rows) {
  return savePayrollDataToCloud(month, rows, getEmployeeMasterRows(), payrollStatus);
}

async function saveEmployeeMasterRowsToCloud(rows) {
  await persistEmployeeRegistry(rows);
  return savePayrollDataToCloud(getPayrollMonth(), getCalculatedRows(), rows, payrollStatus);
}

async function savePayrollDataToCloud(month, rows, masterRows, status = payrollStatus) {
  if (!canWritePayrollCloud()) return;
  const { firebaseApi, db, currentUser } = payrollCloudContext;
  const reference = firebaseApi.doc(db, "systemSettings", getPayrollCloudDocId(month));
  await firebaseApi.setDoc(
    reference,
    {
      month,
      rows: rows.map(cleanPayrollRowForStorage),
      employeeMasterRows: normalizeEmployeeMasterRows(masterRows),
      payrollStatus: normalizePayrollStatus(status),
      updatedAt: firebaseApi.serverTimestamp(),
      updatedBy: currentUser.email,
      userId: currentUser.uid,
    },
    { merge: true },
  );
}

function savePayrollRowsLocalOnly(month, rows) {
  localStorage.setItem(getPayrollStorageKey(month), JSON.stringify(rows));
}

function saveEmployeeMasterRowsLocalOnly(rows) {
  localStorage.setItem("longbroEmployeeMasterRows", JSON.stringify(rows));
}

function savePayrollStatusLocalOnly(month, status) {
  localStorage.setItem(getPayrollStatusStorageKey(month), JSON.stringify(normalizePayrollStatus(status)));
}

function normalizeEmployeeMasterRows(rows) {
  const byId = new Map();
  payrollEmployees.forEach((employee) => {
    const normalized = normalizePayrollEmployeeDefinition(employee);
    byId.set(normalized.id, normalized);
  });
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const normalized = normalizePayrollEmployeeDefinition({
      ...(byId.get(String(row?.id || "").trim()) || {}),
      ...row,
    });
    if (normalized.id) byId.set(normalized.id, normalized);
  });
  return Array.from(byId.values()).map((row) => ({
    employmentType: row.employmentType,
    hourlyRate: row.hourlyRate,
    payVersions: row.payVersions,
    deletedAt: row.deletedAt,
    id: row.id,
    name: row.name,
    role: row.role,
    department: row.department,
    baseSalary: Number(row.baseSalary || 0),
    dutyAllowance: Number(row.dutyAllowance || 0),
    mealAllowance: Number(row.mealAllowance ?? fixedMealAllowance),
    hireDate: row.hireDate || "",
    lastWorkingDate: getEmployeeLastWorkingDate(row),
    laborInsuredSalary: Number(row.laborInsuredSalary || 0),
    healthInsuredSalary: Number(row.healthInsuredSalary || 0),
    healthDependentCount: Math.max(0, Number(row.healthDependentCount || 0)),
    healthDependentStartDate: normalizeDateInput(row.healthDependentStartDate || ""),
  }));
}

function cleanPayrollRowForStorage(row) {
  return {
    employmentType: row.employmentType || 'fullTime', hourlyRate: Number(row.hourlyRate || 0), workHours: Number(row.workHours || 0),
    manualLabor: Number(row.manualLabor || 0), manualHealth: Number(row.manualHealth || 0), manualDependent: Number(row.manualDependent || 0), manualCompany: Number(row.manualCompany || 0),
    ptInsuranceConfirmed: Boolean(row.ptInsuranceConfirmed), payTermsRevision: row.payTermsRevision || '',
    salaryBaselineVersion: row.salaryBaselineVersion || "",
    id: row.id,
    name: row.name,
    role: row.role,
    department: row.department,
    baseSalary: Number(row.baseSalary || 0),
    dutyAllowance: Number(row.dutyAllowance || 0),
    mealAllowance: Number(row.mealAllowance ?? fixedMealAllowance),
    hireDate: row.hireDate || "",
    laborInsuredSalary: Number(row.laborInsuredSalary || 0),
    healthInsuredSalary: Number(row.healthInsuredSalary || 0),
    personalLeaveDays: Number(row.personalLeaveDays || 0),
    sickLeaveDays: Number(row.sickLeaveDays || 0),
    otherAllowance: Number(row.otherAllowance || 0),
    otherDeduction: Number(row.otherDeduction || 0),
    employedDays: Number(row.employedDays || 0),
    monthlySalaryTotal: Number(row.monthlySalaryTotal || 0),
    regularPay: Number(row.regularPay || 0),
    personalLeaveDeduction: Number(row.personalLeaveDeduction || 0),
    sickLeaveDeduction: Number(row.sickLeaveDeduction || 0),
    laborPersonal: Number(row.laborPersonal || 0),
    healthPersonal: Number(row.healthPersonal || 0),
    dependentHealthPersonal: Number(row.dependentHealthPersonal || 0),
    personalBurdenTotal: Number(row.personalBurdenTotal || 0),
    companyLabor: Number(row.companyLabor || 0),
    companyHealth: Number(row.companyHealth || 0),
    companyBurdenTotal: Number(row.companyBurdenTotal || 0),
    billableDependentCount: Number(row.billableDependentCount || 0),
    netPay: Number(row.netPay || 0),
  };
}

function getCalculatedRows() {
  if (isPayrollMonthPaid()) return payrollRows;
  payrollRows = payrollRows.map(calculatePayrollRow);
  return payrollRows;
}

function getVisiblePayrollRows(rows = getCalculatedRows()) {
  return rows.filter((row) => {
    if (Number(row.employedDays || 0) <= 0) return false;
    if (isPayrollMonthPaid()) return true;
    const master = getEmployeeMasterRows().find((item) => item.id === row.id) || row;
    const lastWorkingDate = getEmployeeLastWorkingDate(master);
    return !lastWorkingDate || lastWorkingDate >= `${getPayrollMonth()}-01`;
  });
}

function syncSelectedPayrollId() {
  const rows = getVisiblePayrollRows();
  selectedPayrollId = rows.find((row) => row.id === selectedPayrollId)?.id || rows[0]?.id || "";
}

function calculatePayrollRow(row) {
  const month = getPayrollMonth();
  const master = getEmployeeMasterRows().find((item) => item.id === row.id) || row;
  const lastWorkingDate = getEmployeeLastWorkingDate(master);
  // Keep the final month's existing settlement; exclude subsequent months only.
  const employedDays = lastWorkingDate && lastWorkingDate < `${month}-01`
    ? 0 : calculateEmployedDays(month, row.hireDate);
  const isEmployedInMonth = employedDays > 0;
  if (row.employmentType === 'partTime') return calculatePartTimePayroll(row, employedDays);
  const baseSalary = Number(row.baseSalary || 0);
  const dutyAllowance = Number(row.dutyAllowance || 0);
  const mealAllowance = Number(row.mealAllowance || 0);
  const monthlySalaryTotal = baseSalary + dutyAllowance + mealAllowance;
  const dailyWage = monthlySalaryTotal / 30;
  const hourlyWage = monthlySalaryTotal / 240;
  const personalLeaveDays = Number(row.personalLeaveDays ?? row.leaveDays ?? 0);
  const sickLeaveDays = Number(row.sickLeaveDays || 0);
  const regularPayBeforeLeave = dailyWage * employedDays;
  const personalLeaveDeduction = dailyWage * personalLeaveDays;
  const sickLeaveDeduction = dailyWage * sickLeaveDays * 0.5;
  const grossPay = Math.round(Math.max(0, regularPayBeforeLeave - personalLeaveDeduction - sickLeaveDeduction));
  const laborPersonalBase = row.role === "雇主" ? 0 : lookupPremium(employeeLaborPersonal, row.laborInsuredSalary);
  const healthPersonalBase = row.role === "雇主" ? 0 : lookupPremium(employeeHealthPersonal, row.healthInsuredSalary);
  const employeeMaster = getEmployeeMasterRows().find((item) => item.id === row.id);
  const healthDependentCount = Number(employeeMaster?.healthDependentCount || 0);
  const billableDependentCount = isEmployedInMonth && isHealthDependentBillable(month, employeeMaster?.healthDependentStartDate)
    ? Math.min(healthDependentCount, 3)
    : 0;
  const laborPersonal = isEmployedInMonth && row.role !== "雇主" ? Math.round(laborPersonalBase / 30 * employedDays) : 0;
  const healthPersonal = isEmployedInMonth && row.role !== "雇主" ? healthPersonalBase : 0;
  const dependentHealthPersonal = isEmployedInMonth && row.role !== "雇主" ? healthPersonalBase * billableDependentCount : 0;
  const companyLaborTable = row.role === "雇主" ? ownerLaborCompany : employeeLaborCompany;
  const companyHealthTable = row.role === "雇主" ? ownerHealthCompany : employeeHealthCompany;
  const companyLabor = isEmployedInMonth ? Math.round(lookupPremium(companyLaborTable, row.laborInsuredSalary) / 30 * employedDays) : 0;
  const companyHealth = isEmployedInMonth ? lookupPremium(companyHealthTable, row.healthInsuredSalary) : 0;
  const otherAllowance = isEmployedInMonth ? Number(row.otherAllowance || 0) : 0;
  const otherDeduction = isEmployedInMonth ? Number(row.otherDeduction || 0) : 0;
  const personalBurdenTotal = laborPersonal + healthPersonal + dependentHealthPersonal;
  const netPay = grossPay + otherAllowance - otherDeduction - personalBurdenTotal;

  return {
    ...row,
    baseSalary,
    dutyAllowance,
    mealAllowance,
    monthlySalaryTotal,
    dailyWage,
    hourlyWage,
    employedDays,
    personalLeaveDays,
    sickLeaveDays,
    personalLeaveDeduction,
    sickLeaveDeduction,
    regularPay: grossPay,
    grossPay,
    laborPersonal,
    healthPersonal,
    dependentHealthPersonal,
    healthPersonalBase,
    healthDependentCount,
    billableDependentCount,
    healthDependentStartDate: employeeMaster?.healthDependentStartDate || "",
    personalBurdenTotal,
    companyLabor,
    companyHealth,
    companyBurdenTotal: companyLabor + companyHealth,
    otherAllowance,
    otherDeduction,
    netPay,
  };
}

function calculatePartTimePayroll(row, employedDays) {
  const active = employedDays > 0;
  const hourlyRate = Math.max(0, Number(row.hourlyRate || 0));
  const workHours = Math.max(0, Number(row.workHours || 0));
  const baseSalary = active ? Math.round(hourlyRate * workHours) : 0;
  const dutyAllowance = active ? Number(row.dutyAllowance || 0) : 0;
  const mealAllowance = active ? Number(row.mealAllowance || 0) : 0;
  const regularPay = baseSalary + dutyAllowance + mealAllowance;
  const otherAllowance = active ? Number(row.otherAllowance || 0) : 0;
  const otherDeduction = active ? Number(row.otherDeduction || 0) : 0;
  const laborPersonal = active ? Number(row.manualLabor || 0) : 0;
  const healthPersonal = active ? Number(row.manualHealth || 0) : 0;
  const dependentHealthPersonal = active ? Number(row.manualDependent || 0) : 0;
  const companyBurdenTotal = active ? Number(row.manualCompany || 0) : 0;
  const personalBurdenTotal = laborPersonal + healthPersonal + dependentHealthPersonal;
  return { ...row, hourlyRate, workHours, baseSalary, dutyAllowance, mealAllowance, employedDays,
    monthlySalaryTotal: regularPay, regularPay, grossPay: regularPay, dailyWage: 0, hourlyWage: hourlyRate,
    personalLeaveDays: 0, sickLeaveDays: 0, personalLeaveDeduction: 0, sickLeaveDeduction: 0,
    laborPersonal, healthPersonal, dependentHealthPersonal, personalBurdenTotal,
    companyLabor: companyBurdenTotal, companyHealth: 0, companyBurdenTotal,
    billableDependentCount: 0, otherAllowance, otherDeduction,
    netPay: Math.round(regularPay + otherAllowance - otherDeduction - personalBurdenTotal) };
}

function calculateEmployedDays(month, hireDate) {
  if (!month || !hireDate) return 30;
  const monthStart = new Date(`${month}-01T00:00:00`);
  const monthEnd = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0);
  const hire = new Date(`${hireDate}T00:00:00`);
  if (hire > monthEnd) return 0;
  if (hire <= monthStart) return 30;
  return Math.min(30, monthEnd.getDate() - hire.getDate() + 1);
}

function isHealthDependentBillable(month, startDate) {
  if (!month || !startDate) return false;
  const monthStart = new Date(`${month}-01T00:00:00`);
  const monthEnd = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0);
  const start = new Date(`${startDate}T00:00:00`);
  return start <= monthEnd;
}

function normalizeDateInput(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const text = String(value).trim();
  if (!text) return "";
  const slashMatch = text.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (slashMatch) {
    const [, year, month, day] = slashMatch;
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }
  const compactMatch = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactMatch) {
    const [, year, month, day] = compactMatch;
    return `${year}-${month}-${day}`;
  }
  const rocMatch = text.match(/^(\d{2,3})[/-]?(\d{2})[/-]?(\d{2})$/);
  if (rocMatch) {
    const [, rocYear, month, day] = rocMatch;
    return `${Number(rocYear) + 1911}-${month}-${day}`;
  }
  const date = new Date(text);
  if (!Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10);
  return "";
}

function lookupPremium(table, insuredSalary) {
  const exact = table.find(([salary]) => Number(salary) === Number(insuredSalary));
  if (exact) return Number(exact[1]);
  const sorted = [...table].sort((a, b) => a[0] - b[0]);
  const next = sorted.find(([salary]) => Number(salary) >= Number(insuredSalary));
  return Number((next || sorted[sorted.length - 1] || [0, 0])[1]);
}

function buildPayslipHtml(row, month, printMode) {
  const pt = row.employmentType === 'partTime';
  const allowanceRows = [
    [pt ? `時薪 ${row.hourlyRate} × ${row.workHours} 小時` : "本薪", pt ? row.baseSalary : Math.round(row.baseSalary / 30 * row.employedDays)],
    ["職務加給", pt ? row.dutyAllowance : Math.round(row.dutyAllowance / 30 * row.employedDays)],
    ["伙食津貼", pt ? row.mealAllowance : Math.round(row.mealAllowance / 30 * row.employedDays)],
    ["其他加成", row.otherAllowance],
  ].filter(([, amount]) => amount || printMode);
  const deductionRows = [
    ["事假扣薪", Math.round(row.personalLeaveDeduction)],
    ["病假扣薪", Math.round(row.sickLeaveDeduction)],
    ["勞保費", row.laborPersonal],
    ["健保費", row.healthPersonal],
    ["眷屬健保費", row.dependentHealthPersonal],
    ["其他扣款", row.otherDeduction],
  ].filter(([, amount]) => amount || printMode);
  const maxRows = Math.max(8, allowanceRows.length, deductionRows.length);
  const lines = Array.from({ length: maxRows }, (_, index) => {
    const allowance = allowanceRows[index] || ["", ""];
    const deduction = deductionRows[index] || ["", ""];
    return `
      <tr>
        <td>${escapePayrollHtml(allowance[0])}</td>
        <td class="money">${formatSlipAmount(allowance[1])}</td>
        <td>${escapePayrollHtml(deduction[0])}</td>
        <td class="money">${formatSlipAmount(deduction[1])}</td>
      </tr>
    `;
  }).join("");

  return `
    <article class="payslip-card">
      <h3>隆博股份有限公司 ${formatPayrollMonthLabel(month)}薪資單</h3>
      <div class="payslip-meta">
        <span>薪資年月：${escapePayrollHtml(month)}</span>
        <span>員工編號：${escapePayrollHtml(row.id)}</span>
      </div>
      <table class="payslip-table">
        <tbody>
          <tr><th>姓名：</th><td>${escapePayrollHtml(row.name)}</td><th>部門：</th><td>${escapePayrollHtml(row.department || "")}</td></tr>
          <tr><th>加項</th><th>金額</th><th>減項</th><th>金額</th></tr>
          ${lines}
          <tr><th>小計</th><td class="money">${formatCurrency(row.regularPay + Math.round(row.personalLeaveDeduction) + Math.round(row.sickLeaveDeduction) + row.otherAllowance)}</td><th>小計</th><td class="money">${formatCurrency(Math.round(row.personalLeaveDeduction) + Math.round(row.sickLeaveDeduction) + row.personalBurdenTotal + row.otherDeduction)}</td></tr>
          <tr class="net-row"><th>實領</th><td class="money" colspan="3">${formatCurrency(row.netPay)}</td></tr>
        </tbody>
      </table>
      <p class="payslip-note">${pt ? `PT 時薪 ${row.hourlyRate}，當月計薪工時 ${row.workHours}，人工保費${row.ptInsuranceConfirmed ? '已確認' : '待確認'}。` : `月本薪 ${formatCurrency(row.baseSalary)}，伙食津貼 ${formatCurrency(row.mealAllowance)}，合計總額 ${formatCurrency(row.monthlySalaryTotal)}。到職日 ${escapePayrollHtml(row.hireDate)}，本月在職 ${row.employedDays} 天，事假 ${row.personalLeaveDays || 0} 天，病假 ${row.sickLeaveDays || 0} 天。健保眷屬 ${row.healthDependentCount || 0} 人，眷屬加保日 ${escapePayrollHtml(row.healthDependentStartDate || '未填')}，本月計費眷屬 ${row.billableDependentCount || 0} 人。`}</p>
    </article>
  `;
}

async function exportPayrollSlips(rows, month) {
  if (!rows.length) return;
  if (!("showDirectoryPicker" in window)) {
    printPayrollSlips(rows, month);
    return;
  }

  try {
    await savePayrollSlipsToFolder(rows, month);
  } catch (error) {
    if (error?.name === "AbortError") return;
    console.warn(error);
    showPayrollToast("無法直接存入資料夾，已改用列印視窗。");
    printPayrollSlips(rows, month);
  }
}

async function savePayrollSlipsToFolder(rows, month) {
  const rootHandle = await window.showDirectoryPicker({
    id: "longbro-payroll-slips",
    mode: "readwrite",
  });
  await createPayrollMonthFolders(rootHandle);
  const monthFolderName = formatPayrollMonthFolder(month);
  const monthHandle = await rootHandle.getDirectoryHandle(monthFolderName, { create: true });

  for (const row of rows) {
    const fileHandle = await monthHandle.getFileHandle(buildPayrollSlipFileName(month, row), { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(buildPayrollDocumentHtml([row], month));
    await writable.close();
  }

  showPayrollToast(`已儲存 ${rows.length} 份薪資單到 ${monthFolderName} 資料夾。`);
}

async function createPayrollMonthFolders(rootHandle) {
  for (let year = 2026; year <= 2027; year += 1) {
    for (let month = 1; month <= 12; month += 1) {
      const folderName = `${year}${String(month).padStart(2, "0")}`;
      if (folderName >= "202607" && folderName <= "202712") {
        await rootHandle.getDirectoryHandle(folderName, { create: true });
      }
    }
  }
}

function buildPayrollSlipFileName(month, row) {
  return `隆博股份有限公司 ${formatPayrollMonthLabel(month)}薪資單_${sanitizePayrollFileName(row.name)}.html`;
}

function sanitizePayrollFileName(value) {
  return String(value || "未命名").replace(/[\\/:*?"<>|]/g, "").trim() || "未命名";
}

function formatPayrollMonthFolder(month) {
  return String(month || getCurrentMonth()).replace("-", "");
}

function buildPayrollDocumentHtml(rows, month) {
  return `
    <!doctype html>
    <html lang="zh-Hant">
      <head>
        <meta charset="UTF-8" />
        <title>隆博股份有限公司 ${formatPayrollMonthLabel(month)}薪資單</title>
        <style>
          body { margin: 0; padding: 24px; color: #111; font-family: "Microsoft JhengHei", "PingFang TC", sans-serif; }
          .payslip-card { width: 760px; margin: 0 auto 28px; page-break-after: always; }
          .payslip-card:last-child { page-break-after: auto; }
          h3 { margin: 0; border: 2px solid #111; border-bottom: 0; padding: 10px; text-align: center; font-size: 30px; font-weight: 500; }
          .payslip-meta { display: flex; justify-content: center; gap: 28px; border: 2px solid #111; border-bottom: 0; padding: 8px; font-size: 18px; }
          table { width: 100%; border-collapse: collapse; table-layout: fixed; }
          th, td { border: 2px solid #111; padding: 8px 12px; font-size: 20px; text-align: center; height: 38px; }
          th { font-weight: 700; }
          .money { text-align: right; }
          .net-row th, .net-row td { font-size: 26px; font-weight: 800; }
          .payslip-note { margin: 8px 0 0; font-size: 13px; color: #444; }
          @media print { body { padding: 0; } .payslip-card { width: 100%; max-width: 760px; } }
        </style>
      </head>
      <body>${rows.map((row) => buildPayslipHtml(row, month, true)).join("")}</body>
    </html>
  `;
}

function printPayrollSlips(rows, month) {
  const printWindow = window.open("", "_blank", "width=900,height=720");
  if (!printWindow) {
    showPayrollToast("瀏覽器封鎖了列印視窗，請允許彈出視窗後再試一次。");
    return;
  }

  printWindow.document.write(`
    <!doctype html>
    <html lang="zh-Hant">
      <head>
        <meta charset="UTF-8" />
        <title>隆博股份有限公司 ${formatPayrollMonthLabel(month)}薪資單</title>
        <style>
          body { margin: 0; padding: 24px; color: #111; font-family: "Microsoft JhengHei", "PingFang TC", sans-serif; }
          .payslip-card { width: 760px; margin: 0 auto 28px; page-break-after: always; }
          .payslip-card:last-child { page-break-after: auto; }
          h3 { margin: 0; border: 2px solid #111; border-bottom: 0; padding: 10px; text-align: center; font-size: 30px; font-weight: 500; }
          .payslip-meta { display: flex; justify-content: center; gap: 28px; border: 2px solid #111; border-bottom: 0; padding: 8px; font-size: 18px; }
          table { width: 100%; border-collapse: collapse; table-layout: fixed; }
          th, td { border: 2px solid #111; padding: 8px 12px; font-size: 20px; text-align: center; height: 38px; }
          th { font-weight: 700; }
          .money { text-align: right; }
          .net-row th, .net-row td { font-size: 26px; font-weight: 800; }
          .payslip-note { margin: 8px 0 0; font-size: 13px; color: #444; }
          @media print { body { padding: 0; } .payslip-card { width: 100%; max-width: 760px; } }
        </style>
      </head>
      <body>${rows.map((row) => buildPayslipHtml(row, month, true)).join("")}</body>
    </html>
  `);
  printWindow.document.close();
  printWindow.focus();
  window.setTimeout(() => printWindow.print(), 300);
}

function getPayrollMonth() {
  return document.querySelector("#payrollMonthInput")?.value || getCurrentMonth();
}

function getCurrentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function getPayrollStorageKey(month) {
  return `longbroPayrollRows:${month}`;
}

function getPayrollStatusStorageKey(month) {
  return `longbroPayrollStatus:${month}`;
}

function formatPayrollMonthLabel(month) {
  const [, rawMonth] = String(month || "").split("-");
  return `${Number(rawMonth || 0) || ""}月`;
}

function formatCurrency(value) {
  return Number(value || 0).toLocaleString("zh-TW", { maximumFractionDigits: 0 });
}

function formatSlipAmount(value) {
  return value === "" ? "" : formatCurrency(value);
}

function escapePayrollHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function showPayrollToast(message) {
  const toast = document.querySelector("#toast");
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(showPayrollToast.timer);
  showPayrollToast.timer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2600);
}
