import path from 'node:path';
import {
  hashId,
  normalizeDate,
  normalizeMonth,
  parseAmount,
  parseHours,
  readTabularFile,
} from './util.js';

const ATTENDANCE_STATUS = [
  { status: 'absent', pattern: /旷工|缺勤|未出勤|未打卡|absent|×/i },
  { status: 'leave', pattern: /请假|事假|病假|婚假|产假|休假|leave/i },
  { status: 'late', pattern: /迟到|late/i },
  { status: 'early', pattern: /早退|early/i },
  { status: 'rest', pattern: /休息|周末|休|rest/i },
  { status: 'business', pattern: /出差|外出|business/i },
  { status: 'present', pattern: /出勤|正常|上班|present|√|✓/i },
];

const PAYROLL_STATUS = [
  { status: 'unpaid', pattern: /未发|待发|欠发|未发放|unpaid/i },
  { status: 'partial', pattern: /部分|差额|partial/i },
  { status: 'paid', pattern: /已发|已发放|正常|发放|paid/i },
];

const SOCIAL_STATUS = [
  { status: 'gap', pattern: /断缴|中断|停缴/i },
  { status: 'unpaid', pattern: /未缴|欠缴|未缴纳/i },
  { status: 'supplement', pattern: /补缴|补交/i },
  { status: 'normal', pattern: /正常|已缴|缴纳|正常缴纳/i },
];

function normalizeStatus(value, table, fallback = 'unknown') {
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  for (const rule of table) {
    if (rule.pattern.test(text)) return rule.status;
  }
  return fallback;
}

function headerMatches(header, alias) {
  const left = String(header ?? '').replace(/[（(].*?[）)]/g, '').replace(/[\s_\-/\\]/g, '');
  const right = String(alias ?? '').replace(/[\s_\-/\\]/g, '');
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

function mapHeaders(headerRow, aliases) {
  const columns = {};
  const used = new Set();
  headerRow.forEach((header, index) => {
    for (const [field, words] of Object.entries(aliases)) {
      if (used.has(field)) continue;
      if ((words || []).some((word) => headerMatches(header, word))) {
        columns[field] = index;
        used.add(field);
        break;
      }
    }
  });
  return columns;
}

function findHeaderRow(rows, aliases, requiredFields) {
  const limit = Math.min(rows.length, 20);
  let best = null;
  for (let i = 0; i < limit; i += 1) {
    const columns = mapHeaders(rows[i], aliases);
    const score = Object.keys(columns).length;
    const hasRequired = requiredFields.every((field) => columns[field] !== undefined);
    if (!best || (hasRequired && !best.hasRequired) || (hasRequired === best.hasRequired && score > best.score)) {
      best = { index: i, columns, score, hasRequired };
    }
  }
  return best && best.score >= 2 && best.hasRequired ? best : null;
}

function cell(row, columns, field) {
  const index = columns[field];
  return index === undefined ? '' : row[index];
}

function buildSource(meta, rowNumber) {
  return {
    file: meta.file,
    fileName: path.basename(meta.file),
    sheetName: meta.sheetName || '',
    row: rowNumber,
  };
}

function parseAttendanceRows(rows, meta, config) {
  const aliases = config.aliases.attendance;
  const header = findHeaderRow(rows, aliases, ['employee', 'date']);
  if (!header) throw new Error('考勤表未找到「姓名/员工」与「日期」两列表头');
  const records = [];
  for (let i = header.index + 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || row.every((value) => String(value ?? '').trim() === '')) continue;
    const name = String(cell(row, header.columns, 'employee') ?? '').trim().replace(/\s+/g, '');
    const date = normalizeDate(cell(row, header.columns, 'date'));
    if (!name || !date) continue;
    const hours = parseHours(cell(row, header.columns, 'hours'));
    const rawStatus = cell(row, header.columns, 'status');
    let status = normalizeStatus(rawStatus, ATTENDANCE_STATUS, '');
    if (!status) status = hours && hours > 0 ? 'present' : 'unknown';
    const source = buildSource(meta, i + 1);
    records.push({
      id: `AT-${hashId([name, date, status, source.file, source.row].join('|'))}`,
      kind: 'attendance',
      employeeName: name,
      employeeKey: name.replace(/[\s·,，.。:：]/g, '').toLowerCase(),
      date,
      status,
      rawStatus: String(rawStatus ?? '').trim(),
      hours,
      shift: String(cell(row, header.columns, 'shift') ?? '').trim(),
      department: String(cell(row, header.columns, 'department') ?? '').trim(),
      source,
    });
  }
  return records;
}

function parsePayrollRows(rows, meta, config) {
  const aliases = config.aliases.payroll;
  const header = findHeaderRow(rows, aliases, ['employee']);
  if (!header) throw new Error('工资表未找到「姓名/员工」列');
  const records = [];
  for (let i = header.index + 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || row.every((value) => String(value ?? '').trim() === '')) continue;
    const name = String(cell(row, header.columns, 'employee') ?? '').trim().replace(/\s+/g, '');
    const paidDate = normalizeDate(cell(row, header.columns, 'paidDate'));
    const month = normalizeMonth(cell(row, header.columns, 'month')) || normalizeMonth(paidDate);
    if (!name || !month) continue;
    const rawStatus = cell(row, header.columns, 'status');
    let status = normalizeStatus(rawStatus, PAYROLL_STATUS, '');
    if (!status) status = paidDate ? 'paid' : 'unknown';
    const source = buildSource(meta, i + 1);
    records.push({
      id: `PAY-${hashId([name, month, source.file, source.row].join('|'))}`,
      kind: 'payroll',
      employeeName: name,
      employeeKey: name.replace(/[\s·,，.。:：]/g, '').toLowerCase(),
      month,
      gross: parseAmount(cell(row, header.columns, 'gross')),
      net: parseAmount(cell(row, header.columns, 'net')),
      paidDate,
      status,
      rawStatus: String(rawStatus ?? '').trim(),
      source,
    });
  }
  return records;
}

function parseSocialRows(rows, meta, config) {
  const aliases = config.aliases.social;
  const header = findHeaderRow(rows, aliases, ['employee']);
  if (!header) throw new Error('社保表未找到「姓名/员工」列');
  const records = [];
  for (let i = header.index + 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || row.every((value) => String(value ?? '').trim() === '')) continue;
    const name = String(cell(row, header.columns, 'employee') ?? '').trim().replace(/\s+/g, '');
    const paidDate = normalizeDate(cell(row, header.columns, 'paidDate'));
    const month = normalizeMonth(cell(row, header.columns, 'month')) || normalizeMonth(paidDate);
    if (!name || !month) continue;
    const rawStatus = cell(row, header.columns, 'status');
    const status = normalizeStatus(rawStatus, SOCIAL_STATUS, 'unknown');
    const source = buildSource(meta, i + 1);
    records.push({
      id: `SOC-${hashId([name, month, source.file, source.row].join('|'))}`,
      kind: 'social',
      employeeName: name,
      employeeKey: name.replace(/[\s·,，.。:：]/g, '').toLowerCase(),
      month,
      status,
      rawStatus: String(rawStatus ?? '').trim(),
      base: parseAmount(cell(row, header.columns, 'base')),
      paidDate,
      source,
    });
  }
  return records;
}

export async function importRecordsFile(type, file, config) {
  if (!['attendance', 'payroll', 'social'].includes(type)) throw new Error(`不支持的记录类型: ${type}`);
  const parsed = await readTabularFile(file);
  const meta = { file: parsed.file, sheetName: parsed.sheetName };
  let records;
  if (type === 'attendance') records = parseAttendanceRows(parsed.rows, meta, config);
  else if (type === 'payroll') records = parsePayrollRows(parsed.rows, meta, config);
  else records = parseSocialRows(parsed.rows, meta, config);
  return {
    type,
    file: parsed.file,
    fileName: path.basename(parsed.file),
    sheetName: parsed.sheetName || '',
    importedAt: new Date().toISOString(),
    rowCount: records.length,
    records,
  };
}

export { normalizeStatus, ATTENDANCE_STATUS, PAYROLL_STATUS, SOCIAL_STATUS };
