import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(here, 'fixtures', name);

function createContext() {
  const tools = [];
  return { tools, ctx: { tools: { register(tool) { tools.push(tool); } } } };
}

test('插件注册 6 个工具', () => {
  const { ctx, tools } = createContext();
  apply(ctx, {});
  assert.deepEqual(tools.map((tool) => tool.name), [
    'ledger_import_contracts',
    'ledger_import_records',
    'ledger_list',
    'ledger_check',
    'ledger_evidence_pack',
    'ledger_config',
  ]);
});

test('合同/记录导入 → 检查 → 证据包 全链路', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-e2e-'));
  const { ctx, tools } = createContext();
  apply(ctx, { dataDir });
  const call = (name, args) => tools.find((tool) => tool.name === name).execute(args);

  const contracts = await call('ledger_import_contracts', {
    files: ['contract-zhang.txt', 'contract-li.txt', 'contract-wang.txt', 'contract-zhao.json'].map(fixture),
  });
  assert.equal(contracts.ok, true, JSON.stringify(contracts.error));
  assert.equal(contracts.result.imported, 4);
  assert.equal(contracts.errors.length, 0);

  for (const type of ['attendance', 'payroll', 'social']) {
    const imported = await call('ledger_import_records', { type, files: [fixture(`${type}.csv`)] });
    assert.equal(imported.ok, true, `${type}: ${JSON.stringify(imported.error)}`);
    assert.ok(imported.result.imported > 0);
  }

  const list = await call('ledger_list', {});
  assert.equal(list.ok, true);
  assert.equal(list.employees.length, 4);

  const all = await call('ledger_check', { asOf: '2026-12-07' });
  assert.equal(all.ok, true);
  assert.equal(all.summary.employees, 4);
  assert.ok(all.summary.errors >= 4);
  assert.match(all.disclaimer, /参考建议，不构成专业意见/);

  const zhang = await call('ledger_check', { employee: '张三', asOf: '2026-12-07' });
  assert.equal(zhang.ok, true);
  assert.equal(zhang.employee.name, '张三');
  assert.ok(zhang.employee.compliance.some((item) => item.code === 'contract_expiring'));
  assert.ok(zhang.employee.compliance.some((item) => item.code === 'continuous_absence'));
  assert.ok(zhang.employee.compliance.some((item) => item.code === 'social_gap'));
  assert.match(zhang.disclaimer, /参考建议，不构成专业意见/);

  const pack = await call('ledger_evidence_pack', { employee: '张三', asOf: '2026-12-07', outDir: path.join(dataDir, 'evidence') });
  assert.equal(pack.ok, true);
  assert.equal(pack.files.length, 1);
  assert.ok(fs.existsSync(pack.files[0].markdownFile));
  assert.ok(fs.existsSync(pack.files[0].htmlFile));
  const markdown = fs.readFileSync(pack.files[0].markdownFile, 'utf8');
  assert.match(markdown, /用工证据包 · 张三/);
  assert.match(markdown, /attendance\.csv 第2行/);

  const config = await call('ledger_config', { action: 'set', patch: { contract: { expiringDays: 60 } } });
  assert.equal(config.ok, true);
  assert.equal(config.config.contract.expiringDays, 60);
});

test('缺少员工或不存在时返回结构化错误', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-errors-'));
  const { ctx, tools } = createContext();
  apply(ctx, { dataDir });
  const call = (name, args) => tools.find((tool) => tool.name === name).execute(args);
  await call('ledger_import_contracts', { files: [fixture('contract-zhang.txt')] });
  const missing = await call('ledger_check', { employee: '不存在的人' });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'EMPLOYEE_NOT_FOUND');
  const noTarget = await call('ledger_evidence_pack', {});
  assert.equal(noTarget.ok, false);
  assert.equal(noTarget.error.code, 'EMPLOYEE_REQUIRED');
});

test('合同文件不存在时返回结构化错误', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-missing-'));
  const { ctx, tools } = createContext();
  apply(ctx, { dataDir });
  const result = await tools.find((tool) => tool.name === 'ledger_import_contracts').execute({ files: [path.join(dataDir, 'nope.pdf')] });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NO_CONTRACT_FILES');
});
