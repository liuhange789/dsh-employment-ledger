import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../lib/config.js';
import { extractContract, parseFieldsFromText } from '../lib/contract.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(here, 'fixtures', name);

test('TXT 合同解析姓名、身份证掩码、岗位与起止日期', async () => {
  const contract = await extractContract(fixture('contract-zhang.txt'), DEFAULT_CONFIG, {});
  assert.equal(contract.name, '张三');
  assert.equal(contract.company, '宁波恒力机械有限公司');
  assert.equal(contract.position, 'CNC操作工');
  assert.equal(contract.department, '机加工车间');
  assert.equal(contract.contractNo, 'HT-2026-001');
  assert.equal(contract.startDate, '2026-01-01');
  assert.equal(contract.endDate, '2026-12-31');
  assert.equal(contract.idNumberMasked, '****1234');
  assert.deepEqual(contract.warnings, []);
  assert.equal(contract.source.page, 1);
  assert.equal(contract.source.type, 'text');
});

test('合同期限“3年”自动计算到期日', async () => {
  const contract = await extractContract(fixture('contract-wang.txt'), DEFAULT_CONFIG, {});
  assert.equal(contract.startDate, '2026-01-01');
  assert.equal(contract.endDate, '2028-12-31');
});

test('JSON 合同元数据保留页码', async () => {
  const contract = await extractContract(fixture('contract-zhao.json'), DEFAULT_CONFIG, {});
  assert.equal(contract.name, '赵七');
  assert.equal(contract.position, '叉车工');
  assert.equal(contract.source.page, 2);
  assert.deepEqual(contract.source.pages, [2, 3]);
  assert.equal(contract.source.type, 'json');
});

test('姓名识别不到时支持 nameOverrides', async () => {
  const contract = await extractContract(fixture('contract-zhang.txt'), DEFAULT_CONFIG, {
    nameOverrides: { 'contract-zhang.txt': '张三丰' },
  });
  assert.equal(contract.name, '张三丰');
});

test('带文字层的 PDF 合同可解析', async () => {
  const contract = await extractContract(fixture('contract-sun.pdf'), DEFAULT_CONFIG, {});
  assert.equal(contract.name, '孙八');
  assert.equal(contract.startDate, '2026-01-01');
  assert.equal(contract.endDate, '2026-12-31');
  assert.equal(contract.contractNo, 'HT-2026-088');
  assert.equal(contract.source.type, 'pdf');
  assert.equal(contract.source.page, 1);
});

test('合同图片走本地 OCR', { timeout: 120000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-ocr-'));
  const contract = await extractContract(fixture('contract-chen.png'), DEFAULT_CONFIG, { dataDir });
  assert.equal(contract.name, '陈六');
  assert.equal(contract.startDate, '2026-01-01');
  assert.equal(contract.endDate, '2026-12-31');
  assert.equal(contract.source.type, 'image');
  assert.ok(contract.confidence > 0);
});

test('parseFieldsFromText 多标签同行不会串值', () => {
  const fields = parseFieldsFromText('姓名:李雷 岗位:电工 合同编号:HT-1', DEFAULT_CONFIG.aliases.contract);
  assert.equal(fields.name, '李雷');
  assert.equal(fields.position, '电工');
  assert.equal(fields.contractNo, 'HT-1');
});

test('不支持的合同格式明确报错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ledger-bad-'));
  const file = path.join(dir, 'contract.docx');
  fs.writeFileSync(file, 'x');
  await assert.rejects(() => extractContract(file, DEFAULT_CONFIG, {}), /不支持的合同格式/);
});
