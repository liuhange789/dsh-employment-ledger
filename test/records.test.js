import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../lib/config.js';
import { importRecordsFile } from '../lib/records.js';
import { loadAll, saveContracts, saveRecords, listEmployees } from '../lib/store.js';
import { extractContract } from '../lib/contract.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(here, 'fixtures', name);

test('考勤表导入并归一化状态', async () => {
  const dataset = await importRecordsFile('attendance', fixture('attendance.csv'), DEFAULT_CONFIG);
  assert.equal(dataset.rowCount, 9);
  const zhang = dataset.records.filter((record) => record.employeeName === '张三');
  assert.equal(zhang.length, 8);
  assert.equal(zhang.filter((record) => record.status === 'absent').length, 4);
  assert.equal(zhang[0].hours, 8);
  assert.equal(zhang[0].source.row, 2);
  assert.equal(zhang[0].department, '机加工车间');
});

test('工资表导入并归一化发放状态', async () => {
  const dataset = await importRecordsFile('payroll', fixture('payroll.csv'), DEFAULT_CONFIG);
  assert.equal(dataset.rowCount, 6);
  const zhang = dataset.records.filter((record) => record.employeeName === '张三');
  assert.equal(zhang.length, 3);
  assert.equal(zhang[0].month, '2026-09');
  assert.equal(zhang[0].gross, 8000);
  assert.equal(zhang[0].net, 7200);
  assert.equal(zhang[2].status, 'unpaid');
});

test('社保表导入并归一化状态', async () => {
  const dataset = await importRecordsFile('social', fixture('social.csv'), DEFAULT_CONFIG);
  assert.equal(dataset.rowCount, 4);
  const zhang = dataset.records.filter((record) => record.employeeName === '张三');
  assert.equal(zhang[0].status, 'normal');
  assert.equal(zhang[1].status, 'gap');
  assert.equal(zhang[0].base, 5000);
});

test('表头缺少姓名/日期时给出明确错误', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-badcsv-'));
  const file = path.join(dir, 'attendance.csv');
  fs.writeFileSync(file, '部门,工时\n车间,8\n');
  await assert.rejects(() => importRecordsFile('attendance', file, DEFAULT_CONFIG), /未找到/);
});

test('存储层按员工归集并去重', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-store-'));
  const contract = await extractContract(fixture('contract-zhang.txt'), DEFAULT_CONFIG, {});
  saveContracts(dataDir, [contract]);
  saveContracts(dataDir, [contract]);
  const attendance = await importRecordsFile('attendance', fixture('attendance.csv'), DEFAULT_CONFIG);
  saveRecords(dataDir, 'attendance', attendance.records);
  saveRecords(dataDir, 'attendance', attendance.records);
  const data = loadAll(dataDir);
  assert.equal(data.contracts.length, 1);
  assert.equal(data.attendance.length, 9);
  const employees = listEmployees(dataDir);
  assert.ok(employees.some((employee) => employee.name === '张三' && employee.contracts === 1 && employee.attendance === 8));
});
