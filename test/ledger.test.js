import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../lib/config.js';
import { extractContract } from '../lib/contract.js';
import { importRecordsFile } from '../lib/records.js';
import { saveContracts, saveRecords } from '../lib/store.js';
import { buildLedger, evidenceHtml, evidenceMarkdown, exportEvidencePack, sourceLabel } from '../lib/ledger.js';
import { DISCLAIMER } from '../lib/util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(here, 'fixtures', name);
const AS_OF = '2026-12-07';

async function seedLedger() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-build-'));
  const contracts = await Promise.all(
    ['contract-zhang.txt', 'contract-li.txt', 'contract-wang.txt', 'contract-zhao.json'].map((name) =>
      extractContract(fixture(name), DEFAULT_CONFIG, {}),
    ),
  );
  saveContracts(dataDir, contracts);
  for (const type of ['attendance', 'payroll', 'social']) {
    const dataset = await importRecordsFile(type, fixture(`${type}.csv`), DEFAULT_CONFIG);
    saveRecords(dataDir, type, dataset.records);
  }
  const data = {
    contracts: JSON.parse(fs.readFileSync(path.join(dataDir, 'contracts.json'), 'utf8')),
    attendance: JSON.parse(fs.readFileSync(path.join(dataDir, 'attendance.json'), 'utf8')),
    payroll: JSON.parse(fs.readFileSync(path.join(dataDir, 'payroll.json'), 'utf8')),
    social: JSON.parse(fs.readFileSync(path.join(dataDir, 'social.json'), 'utf8')),
  };
  return { dataDir, ledger: buildLedger(data, DEFAULT_CONFIG, AS_OF) };
}

test('台账按员工归集合同、考勤、工资、社保', async () => {
  const { ledger } = await seedLedger();
  assert.equal(ledger.summary.employees, 4);
  assert.equal(ledger.summary.contracts, 4);
  assert.equal(ledger.summary.attendanceRecords, 9);
  assert.equal(ledger.summary.payrollRecords, 6);
  assert.equal(ledger.summary.socialRecords, 4);
  const zhang = ledger.employees.find((employee) => employee.name === '张三');
  assert.equal(zhang.contracts.length, 1);
  assert.equal(zhang.attendanceRecords.length, 8);
  assert.equal(zhang.payrollRecords.length, 3);
  assert.equal(zhang.socialRecords.length, 2);
});

test('合同到期前 30 天提醒，过期合同标红', async () => {
  const { ledger } = await seedLedger();
  const zhang = ledger.employees.find((employee) => employee.name === '张三');
  const li = ledger.employees.find((employee) => employee.name === '李四');
  assert.ok(zhang.compliance.some((item) => item.code === 'contract_expiring' && item.details.days === 24));
  assert.ok(li.compliance.some((item) => item.code === 'contract_expired'));
  const wang = ledger.employees.find((employee) => employee.name === '王五');
  assert.ok(!wang.compliance.some((item) => item.code.includes('contract_') && item.code !== 'contract_missing'));
});

test('连续缺勤超过阈值标记并给出区间', async () => {
  const { ledger } = await seedLedger();
  const zhang = ledger.employees.find((employee) => employee.name === '张三');
  const issue = zhang.compliance.find((item) => item.code === 'continuous_absence');
  assert.equal(issue.details.maxDays, 4);
  assert.deepEqual(issue.details.longest, { start: '2026-11-04', end: '2026-11-07', days: 4 });
});

test('社保断缴/缺月按工资月份逐个标记', async () => {
  const { ledger } = await seedLedger();
  const zhang = ledger.employees.find((employee) => employee.name === '张三');
  const issue = zhang.compliance.find((item) => item.code === 'social_gap');
  assert.deepEqual(issue.details.months.map((month) => month.month), ['2026-10', '2026-11']);
  assert.match(issue.details.months[0].reason, /断缴/);
  assert.match(issue.details.months[1].reason, /缺失/);

  const li = ledger.employees.find((employee) => employee.name === '李四');
  assert.ok(li.compliance.some((item) => item.code === 'social_gap' && item.details.months[0].month === '2026-10'));
});

test('工资未发、合同-only 员工不被误报缺考勤', async () => {
  const { ledger } = await seedLedger();
  const zhang = ledger.employees.find((employee) => employee.name === '张三');
  assert.ok(zhang.compliance.some((item) => item.code === 'payroll_unpaid' && item.details.months.includes('2026-11')));
  const zhao = ledger.employees.find((employee) => employee.name === '赵七');
  assert.equal(zhao.compliance.length, 0);
});

test('所有合规输出都带免责声明', async () => {
  const { ledger } = await seedLedger();
  assert.equal(ledger.disclaimer, DISCLAIMER);
  for (const employee of ledger.employees) {
    for (const issue of employee.compliance) assert.ok(issue.message);
  }
});

test('证据包时间线按时间排序并标注来源页码/行号', async () => {
  const { ledger } = await seedLedger();
  const zhang = ledger.employees.find((employee) => employee.name === '张三');
  const dates = zhang.timeline.map((event) => event.date);
  assert.deepEqual(dates, [...dates].sort());
  assert.ok(zhang.timeline.some((event) => event.type === '合同' && event.source.page === 1));
  assert.ok(zhang.timeline.some((event) => event.type === '考勤' && event.source.row === 2));
  assert.ok(zhang.timeline.some((event) => event.type === '工资' && event.source.row === 2));
  assert.ok(zhang.timeline.some((event) => event.type === '社保' && event.source.row === 2));
  assert.match(sourceLabel(zhang.contracts[0].source), /contract-zhang\.txt 第1页/);
});

test('Markdown 与 HTML 证据包包含时间线、来源与免责声明', async () => {
  const { ledger } = await seedLedger();
  const zhang = ledger.employees.find((employee) => employee.name === '张三');
  const markdown = evidenceMarkdown(zhang, { asOf: AS_OF });
  assert.match(markdown, /^# 用工证据包 · 张三/m);
  assert.match(markdown, /## 证据时间线/);
  assert.match(markdown, /contract-zhang\.txt 第1页/);
  assert.match(markdown, /参考建议，不构成专业意见/);
  const html = evidenceHtml(zhang, { asOf: AS_OF });
  assert.match(html, /<!doctype html>/);
  assert.match(html, /@page \{ size: A4/);
  assert.match(html, /参考建议，不构成专业意见/);
});

test('导出证据包生成 Markdown 与可打印 HTML 文件', async () => {
  const { dataDir, ledger } = await seedLedger();
  const zhang = ledger.employees.find((employee) => employee.name === '张三');
  const exported = exportEvidencePack(dataDir, zhang, path.join(dataDir, 'evidence'), AS_OF);
  assert.ok(fs.existsSync(exported.markdownFile));
  assert.ok(fs.existsSync(exported.htmlFile));
  assert.ok(exported.bytes.markdown > 500);
  assert.match(path.basename(exported.markdownFile), /用工证据包-张三-2026-12-07\.md/);
});
