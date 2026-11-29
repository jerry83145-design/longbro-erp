const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const month = { value: '2026-11' };
const context = vm.createContext({ console, window: {}, document: { querySelector: () => month },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
vm.runInContext(fs.readFileSync('src/payroll-30day.js', 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/export function /g, 'function '), context);
const employee = { id: 'TESTPT', name: 'Test', hireDate: '2026-11-01', employmentType: 'partTime', hourlyRate: 200,
  mealAllowance: 0, dutyAllowance: 0, workHours: 12.5, manualLabor: 100, manualHealth: 50,
  manualDependent: 20, manualCompany: 250, otherAllowance: 300, otherDeduction: 40, ptInsuranceConfirmed: true };
let result = context.calculatePayrollRow(employee);
assert.equal(result.baseSalary, 2500);
assert.equal(result.netPay, 2590);
assert.equal(result.companyBurdenTotal, 250);
assert.equal(context.calculatePayrollRow({ ...employee, hireDate: '2026-12-01' }).netPay, 0);
assert.equal(context.calculatePayrollRow({ ...employee, lastWorkingDate: '2026-10-20' }).netPay, 0);
assert.equal(context.calculatePayrollRow({ ...employee, workHours: 0, otherAllowance: 0, otherDeduction: 0,
  manualLabor: 0, manualHealth: 0, manualDependent: 0 }).netPay, 0);
const clean = context.cleanPayrollRowForStorage(result);
assert.equal(clean.workHours, 12.5);
assert.equal(clean.ptInsuranceConfirmed, true);
assert.equal(clean.manualCompany, 250);
context.testEmployee = { ...employee, payVersions: [{ effectiveMonth: '2026-11', revision: 'v1',
  employmentType: 'partTime', hourlyRate: 220, mealAllowance: 0, dutyAllowance: 0, baseSalary: 0 }] };
vm.runInContext('employeeMasterRows = normalizeEmployeeMasterRows([testEmployee]);', context);
result = context.completePayrollRows('2026-11', []).find(r => r.id === 'TESTPT');
assert.equal(result.hourlyRate, 220);
assert.equal(result.workHours, 0);
result.workHours = 10;
const saved = context.cleanPayrollRowForStorage(context.calculatePayrollRow(result));
assert.equal(context.completePayrollRows('2026-11', [saved]).find(r => r.id === 'TESTPT').netPay, 2200);
month.value = '2026-12';
const next = context.completePayrollRows('2026-12', []).find(r => r.id === 'TESTPT');
assert.equal(next.hourlyRate, 220);
assert.equal(next.workHours, 0);
assert.equal(Boolean(next.ptInsuranceConfirmed), false);
assert.equal(JSON.stringify(context.completePayrollRows('2026-11', [clean], {status:'paid'})), JSON.stringify([clean]));
vm.runInContext("employeeMasterRows = normalizeEmployeeMasterRows([{...testEmployee,deletedAt:'2026-11-29'}]);", context);
assert.equal(context.completePayrollRows('2026-12', [saved]).some(r => r.id === 'TESTPT'), false);
console.log('PT calculation, monthly terms, snapshot and deletion tests passed.');
