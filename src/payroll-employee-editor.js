const escape = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function bindPayrollEmployeeEditor({ getRows, getMonth, getTerms, canEdit, save, remove, toast }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'employee-import-dialog payroll-employee-editor';
  document.body.append(dialog);
  dialog.addEventListener('cancel', event => event.preventDefault());
  let busy = false;
  function open(id = '') {
    if (!canEdit()) return;
    const existing = getRows().find(row => row.id === id);
    const row = existing ? { ...existing, ...getTerms(existing, getMonth()) } : {
      role: '員工', employmentType: 'fullTime', department: '營運', hireDate: '',
      baseSalary: 0, dutyAllowance: 0, mealAllowance: 3000, hourlyRate: 0,
      laborInsuredSalary: 30300, healthInsuredSalary: 30300, healthDependentCount: 0,
    };
    const input = (key, label, type = 'text', value = row[key] ?? '') => `<label>${label}<input name="${key}" type="${type}" value="${escape(value)}" ${['id','name','department','hireDate','effectiveMonth'].includes(key) ? 'required' : ''} ${type === 'number' ? 'min="0" max="999999" step="0.01"' : ''} ${key === 'id' && existing ? 'readonly' : ''}></label>`;
    dialog.innerHTML = `<h2>${existing ? '編輯員工' : '新增員工'}</h2><form>
      <div class="employee-import-scroll employee-import-fields">
      ${input('id','員工編號')}${input('name','姓名')}${input('department','部門')}
      <label>身分<select name="role"><option value="員工">員工</option><option value="雇主">雇主</option></select></label>
      ${input('hireDate','到職日','date')}${input('lastWorkingDate','最後在職日／離職停用','date')}
      ${input('effectiveMonth','薪資設定生效月份','month',getMonth())}
      <label>聘僱類型<select name="employmentType"><option value="fullTime">正職（月薪）</option><option value="partTime">PT（時薪）</option></select></label>
      <div data-full-time>${input('baseSalary','底薪','number')}</div>
      <div data-part-time>${input('hourlyRate','時薪','number')}</div>
      ${input('dutyAllowance','職務加給','number')}${input('mealAllowance','伙食津貼','number')}
      <div data-full-time>${input('laborInsuredSalary','勞保投保薪資','number')}</div>
      <div data-full-time>${input('healthInsuredSalary','健保投保薪資','number')}</div>
      ${input('healthDependentCount','健保眷屬人數','number')}${input('healthDependentStartDate','眷屬加保日','date')}
      </div><p data-status role="status"></p><footer>
      ${existing ? '<button type="button" class="secondary-button" data-remove>刪除誤建員工</button>' : ''}
      <button type="button" class="secondary-button" data-cancel>取消</button><button type="submit" class="primary-button">儲存員工</button>
      </footer></form>`;
    const form = dialog.querySelector('form');
    form.elements.role.value = row.role;
    form.elements.employmentType.value = row.employmentType || 'fullTime';
    const toggle = () => {
      const pt = form.elements.employmentType.value === 'partTime';
      form.querySelectorAll('[data-full-time]').forEach(el => { el.hidden = pt; });
      form.querySelectorAll('[data-part-time]').forEach(el => { el.hidden = !pt; });
    };
    form.elements.employmentType.onchange = toggle;
    toggle();
    const perform = async (action) => {
      if (busy || !canEdit()) return;
      busy = true;
      dialog.querySelectorAll('button').forEach(el => { el.disabled = true; });
      dialog.querySelector('[data-status]').textContent = '儲存中…';
      try { await action(); dialog.close(); toast('員工資料已儲存。'); }
      catch (error) { dialog.querySelector('[data-status]').textContent = error.message; }
      finally { busy = false; dialog.querySelectorAll('button').forEach(el => { el.disabled = false; }); }
    };
    form.onsubmit = event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      perform(() => save(values, existing?.id));
    };
    dialog.querySelector('[data-cancel]').onclick = () => { if (!busy) dialog.close(); };
    const deleteButton = dialog.querySelector('[data-remove]');
    if (deleteButton) deleteButton.onclick = () => {
      if (window.confirm('僅可刪除沒有任何薪資紀錄的誤建員工。有歷史紀錄請填最後在職日。確定刪除？')) perform(() => remove(id));
    };
    dialog.showModal();
  }
  document.querySelector('#addPayrollEmployeeButton').onclick = () => open();
  document.querySelector('#payrollEmployeeMaster').addEventListener('click', event => {
    const id = event.target.closest('[data-edit-employee]')?.dataset.editEmployee;
    if (id) open(id);
  });
}
