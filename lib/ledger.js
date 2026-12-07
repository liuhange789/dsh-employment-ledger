import fs from 'node:fs';
import path from 'node:path';
import {
  DISCLAIMER,
  addYearsMinusOneDay,
  dateDiffDays,
  ensureDir,
  escapeHtml,
  localDateStamp,
  monthRange,
  parseAmount,
  safeFileStem,
} from './util.js';

export const ATTENDANCE_LABELS = {
  present: '出勤',
  absent: '缺勤',
  leave: '请假',
  late: '迟到',
  early: '早退',
  rest: '休息',
  business: '出差',
  unknown: '未知',
};
export const PAYROLL_LABELS = { paid: '已发', unpaid: '未发', partial: '部分发放', unknown: '未知' };
export const SOCIAL_LABELS = { normal: '正常', gap: '断缴', unpaid: '未缴', supplement: '补缴', unknown: '未知' };

function normKey(name) {
  return String(name || '').replace(/[\s·,，.。:：]/g, '').toLowerCase();
}

function employeeShell(key, name) {
  return {
    key,
    name: name || '未识别姓名',
    idNumberMasked: '',
    position: '',
    department: '',
    contracts: [],
    attendanceRecords: [],
    payrollRecords: [],
    socialRecords: [],
    compliance: [],
    timeline: [],
  };
}

function isWorkday(date, workdays) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return workdays.includes(day === 0 ? 7 : day);
}

function dateRange(start, end) {
  if (!start || !end) return [];
  const dates = [];
  const left = Date.parse(`${start}T00:00:00Z`);
  const right = Date.parse(`${end}T00:00:00Z`);
  if (Number.isNaN(left) || Number.isNaN(right) || left > right) return [];
  for (let cursor = left; cursor <= right; cursor += 86400000) {
    const date = new Date(cursor);
    dates.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`);
  }
  return dates;
}

function attendanceAnalysis(records, config) {
  const workdays = config.attendance.workdays;
  const mode = config.attendance.mode;
  const dates = records.map((record) => record.date).filter(Boolean).sort();
  const period = config.attendance.period?.start && config.attendance.period?.end
    ? { start: config.attendance.period.start, end: config.attendance.period.end }
    : dates.length
      ? { start: dates[0], end: dates[dates.length - 1] }
      : null;
  const byDate = new Map();
  for (const record of records) {
    if (!byDate.has(record.date)) byDate.set(record.date, []);
    byDate.get(record.date).push(record);
  }
  const statusFor = (date) => {
    const dayRecords = byDate.get(date) || [];
    if (dayRecords.some((record) => record.status === 'absent')) return 'absent';
    const first = dayRecords[0];
    return first ? first.status : '';
  };
  const absent = new Set();
  for (const record of records) if (record.status === 'absent') absent.add(record.date);
  if (mode === 'daily' && period) {
    for (const date of dateRange(period.start, period.end)) {
      if (!isWorkday(date, workdays)) continue;
      const status = statusFor(date);
      if (!status) absent.add(date);
    }
  }
  const absentDates = [...absent].sort();
  const runs = [];
  let current = null;
  if (absentDates.length) {
    const first = absentDates[0];
    const last = absentDates[absentDates.length - 1];
    for (const date of dateRange(first, last)) {
      if (!isWorkday(date, workdays)) continue;
      if (absent.has(date)) {
        if (!current) current = { start: date, end: date, days: 1 };
        else {
          current.end = date;
          current.days += 1;
        }
      } else if (current) {
        runs.push(current);
        current = null;
      }
    }
    if (current) runs.push(current);
  }
  return {
    period,
    absentDates,
    runs,
    maxConsecutiveAbsence: runs.reduce((max, run) => Math.max(max, run.days), 0),
    statusCounts: records.reduce((acc, record) => {
      acc[record.status] = (acc[record.status] || 0) + 1;
      return acc;
    }, {}),
  };
}

function socialGapMonths(payrollRecords, socialRecords, config, attendancePeriod) {
  let months = [...new Set(payrollRecords.map((record) => record.month).filter(Boolean))].sort();
  if (!months.length && attendancePeriod?.start && attendancePeriod?.end) {
    months = monthRange(attendancePeriod.start, attendancePeriod.end);
  }
  if (!months.length) return { months: [], gaps: [], missingAll: false };
  const byMonth = new Map(socialRecords.map((record) => [record.month, record]));
  const gaps = [];
  for (const month of months) {
    const record = byMonth.get(month);
    if (!record) {
      gaps.push({ month, reason: '缺失社保记录' });
      continue;
    }
    if (record.status === 'gap' || record.status === 'unpaid') {
      gaps.push({ month, reason: `${SOCIAL_LABELS[record.status] || record.status}` });
    }
  }
  return { months, gaps, missingAll: socialRecords.length === 0 };
}

function addCompliance(employee, code, severity, message, details = {}) {
  employee.compliance.push({ code, severity, message, details });
}

function latestContract(contracts) {
  return [...contracts].sort((a, b) => String(b.endDate || '').localeCompare(String(a.endDate || '')))[0] || null;
}

function analyzeEmployee(employee, config, asOf) {
  const contracts = [...employee.contracts].sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
  const attendance = attendanceAnalysis(employee.attendanceRecords, config);
  const payrollMonths = [...new Set(employee.payrollRecords.map((record) => record.month).filter(Boolean))].sort();
  const social = socialGapMonths(employee.payrollRecords, employee.socialRecords, config, attendance.period);

  if (!contracts.length && (employee.attendanceRecords.length || employee.payrollRecords.length)) {
    addCompliance(employee, 'contract_missing', 'error', '有考勤/工资记录，但没有导入劳动合同');
  }
  for (const contract of contracts) {
    if (!contract.startDate || !contract.endDate) {
      addCompliance(employee, 'contract_date_missing', 'warn', '合同缺少起始或到期日期，无法判断续签', {
        contractId: contract.id,
        source: contract.source,
      });
      continue;
    }
    const days = dateDiffDays(contract.endDate, asOf);
    if (days === null) continue;
    if (days < 0) {
      addCompliance(employee, 'contract_expired', 'error', `合同已于 ${contract.endDate} 到期（${Math.abs(days)} 天前）`, {
        contractId: contract.id,
        endDate: contract.endDate,
        days,
        source: contract.source,
      });
    } else if (days <= config.contract.expiringDays) {
      addCompliance(employee, 'contract_expiring', 'warn', `合同将在 ${days} 天后到期（${contract.endDate}），请提前续签`, {
        contractId: contract.id,
        endDate: contract.endDate,
        days,
        source: contract.source,
      });
    }
  }
  const activeContracts = contracts.filter(
    (contract) => contract.startDate && contract.endDate && contract.startDate <= asOf && contract.endDate >= asOf,
  );
  if (activeContracts.length > 1) {
    addCompliance(employee, 'contract_duplicate_active', 'warn', `存在 ${activeContracts.length} 份在有效期内的合同，请核对是否重复`, {
      contractIds: activeContracts.map((contract) => contract.id),
    });
  }

  if (attendance.maxConsecutiveAbsence >= config.attendance.absenceThresholdDays) {
    const longest = attendance.runs.reduce((max, run) => (run.days > (max?.days || 0) ? run : max), null);
    addCompliance(
      employee,
      'continuous_absence',
      'error',
      `连续缺勤 ${attendance.maxConsecutiveAbsence} 天（阈值 ${config.attendance.absenceThresholdDays} 天）`,
      { maxDays: attendance.maxConsecutiveAbsence, runs: attendance.runs.slice(0, 5), longest },
    );
  }

  if (social.gaps.length) {
    addCompliance(
      employee,
      social.missingAll ? 'social_data_missing' : 'social_gap',
      'error',
      social.missingAll
        ? `有 ${social.months.length} 个工资月份，但没有社保缴纳记录`
        : `社保存在 ${social.gaps.length} 个异常月份：${social.gaps.map((gap) => `${gap.month}（${gap.reason}）`).join('、')}`,
      { months: social.gaps, checkedMonths: social.months },
    );
  }

  const unpaidMonths = employee.payrollRecords.filter((record) => record.status === 'unpaid').map((record) => record.month);
  if (unpaidMonths.length) {
    addCompliance(employee, 'payroll_unpaid', 'warn', `工资未发月份：${unpaidMonths.join('、')}`, { months: unpaidMonths });
  }
  if (!employee.attendanceRecords.length && employee.payrollRecords.length) {
    addCompliance(employee, 'attendance_no_data', 'warn', '没有导入考勤记录，无法核对出勤与连续缺勤');
  }
  if (!employee.payrollRecords.length && employee.attendanceRecords.length) {
    addCompliance(employee, 'payroll_no_data', 'warn', '没有导入工资记录，无法核对工资与社保月份');
  }

  employee.contracts = contracts;
  employee.attendance = attendance;
  employee.payrollMonths = payrollMonths;
  employee.social = social;
  employee.timeline = buildTimeline(employee);
  return employee;
}

function contractEvent(contract, date, summary) {
  return {
    date,
    type: '合同',
    summary,
    source: contract.source,
  };
}

export function buildTimeline(employee) {
  const events = [];
  for (const contract of employee.contracts || []) {
    const no = contract.contractNo ? `（${contract.contractNo}）` : '';
    if (contract.startDate) {
      events.push(contractEvent(contract, contract.startDate, `劳动合同起始${no}，期限至 ${contract.endDate || '未填'}`));
    }
    if (contract.endDate) {
      events.push(contractEvent(contract, contract.endDate, `劳动合同到期${no}`));
    }
  }
  for (const record of employee.attendanceRecords || []) {
    const label = ATTENDANCE_LABELS[record.status] || record.status;
    const hours = record.hours !== null && record.hours !== undefined ? `，${record.hours} 小时` : '';
    const shift = record.shift ? `，${record.shift}` : '';
    events.push({ date: record.date, type: '考勤', summary: `${label}${hours}${shift}`, source: record.source });
  }
  for (const record of employee.payrollRecords || []) {
    const parts = [];
    if (record.gross !== null && record.gross !== undefined) parts.push(`应发 ${record.gross}`);
    if (record.net !== null && record.net !== undefined) parts.push(`实发 ${record.net}`);
    const label = PAYROLL_LABELS[record.status] || record.status;
    events.push({ date: `${record.month}-01`, type: '工资', summary: `${parts.join(' / ') || '工资记录'}（${label}）`, source: record.source });
  }
  for (const record of employee.socialRecords || []) {
    const label = SOCIAL_LABELS[record.status] || record.status;
    const base = record.base !== null && record.base !== undefined ? `，基数 ${record.base}` : '';
    events.push({ date: `${record.month}-01`, type: '社保', summary: `${label}${base}`, source: record.source });
  }
  const order = { 合同: 0, 考勤: 1, 工资: 2, 社保: 3 };
  return events.sort((a, b) => String(a.date).localeCompare(String(b.date)) || (order[a.type] ?? 9) - (order[b.type] ?? 9));
}

export function sourceLabel(source) {
  if (!source) return '';
  const parts = [source.fileName || (source.file ? path.basename(source.file) : '')];
  if (source.page) parts.push(`第${source.page}页`);
  if (Array.isArray(source.pages) && source.pages.length > 1) parts.push(`共${source.pages.length}页`);
  if (source.sheetName) parts.push(`工作表 ${source.sheetName}`);
  if (source.row) parts.push(`第${source.row}行`);
  return parts.filter(Boolean).join(' ');
}

export function buildLedger(data, config, asOf = localDateStamp()) {
  const employees = new Map();
  const ensure = (key, name) => {
    if (!employees.has(key)) employees.set(key, employeeShell(key, name));
    const employee = employees.get(key);
    if (!employee.name || employee.name === '未识别姓名') employee.name = name || employee.name;
    return employee;
  };

  for (const contract of data.contracts || []) {
    const employee = ensure(contract.employeeKey, contract.name || contract.employeeName);
    employee.contracts.push(contract);
    if (contract.idNumberMasked) employee.idNumberMasked = contract.idNumberMasked;
    if (contract.position) employee.position = contract.position;
    if (contract.department) employee.department = contract.department;
  }
  for (const record of data.attendance || []) {
    const employee = ensure(record.employeeKey, record.employeeName);
    employee.attendanceRecords.push(record);
    if (record.department) employee.department = record.department;
  }
  for (const record of data.payroll || []) {
    ensure(record.employeeKey, record.employeeName).payrollRecords.push(record);
  }
  for (const record of data.social || []) {
    ensure(record.employeeKey, record.employeeName).socialRecords.push(record);
  }

  const list = [...employees.values()].map((employee) => analyzeEmployee(employee, config, asOf));
  const issues = list.flatMap((employee) => employee.compliance.map((item) => ({ employee: employee.name, ...item })));
  const byCode = {};
  for (const issue of issues) byCode[issue.code] = (byCode[issue.code] || 0) + 1;
  return {
    asOf,
    disclaimer: DISCLAIMER,
    employees: list,
    summary: {
      employees: list.length,
      contracts: (data.contracts || []).length,
      attendanceRecords: (data.attendance || []).length,
      payrollRecords: (data.payroll || []).length,
      socialRecords: (data.social || []).length,
      issues: issues.length,
      errors: issues.filter((issue) => issue.severity === 'error').length,
      warnings: issues.filter((issue) => issue.severity === 'warn').length,
      byCode,
    },
  };
}

function mdCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, '<br>').trim();
}

export function evidenceMarkdown(employee, meta = {}) {
  const asOf = meta.asOf || localDateStamp();
  const lines = [];
  lines.push(`# 用工证据包 · ${employee.name}`);
  lines.push('');
  lines.push(`生成日期：${asOf}`);
  lines.push('');
  lines.push(`> ${DISCLAIMER}`);
  lines.push('');
  lines.push('## 员工信息');
  lines.push('');
  lines.push('| 字段 | 内容 |');
  lines.push('| --- | --- |');
  lines.push(`| 姓名 | ${mdCell(employee.name)} |`);
  lines.push(`| 身份证号 | ${mdCell(employee.idNumberMasked || '未导入')} |`);
  lines.push(`| 岗位 | ${mdCell(employee.position || '未导入')} |`);
  lines.push(`| 部门 | ${mdCell(employee.department || '未导入')} |`);
  lines.push(`| 合同数 | ${employee.contracts.length} |`);
  lines.push(`| 考勤记录 | ${employee.attendanceRecords.length} |`);
  lines.push(`| 工资记录 | ${employee.payrollRecords.length} |`);
  lines.push(`| 社保记录 | ${employee.socialRecords.length} |`);
  lines.push('');

  lines.push('## 合规提示（参考）');
  lines.push('');
  if (!employee.compliance.length) {
    lines.push('_未发现需要提示的风险点。_');
  } else {
    lines.push('| 级别 | 类型 | 说明 |');
    lines.push('| --- | --- | --- |');
    for (const item of employee.compliance) {
      lines.push(`| ${mdCell(item.severity)} | ${mdCell(item.code)} | ${mdCell(item.message)} |`);
    }
  }
  lines.push('');
  lines.push(`> ${DISCLAIMER}`);
  lines.push('');

  lines.push('## 证据时间线');
  lines.push('');
  lines.push('| 日期 | 类型 | 摘要 | 来源 |');
  lines.push('| --- | --- | --- | --- |');
  for (const event of employee.timeline) {
    lines.push(`| ${event.date} | ${event.type} | ${mdCell(event.summary)} | ${mdCell(sourceLabel(event.source))} |`);
  }
  lines.push('');

  lines.push('## 劳动合同');
  lines.push('');
  if (!employee.contracts.length) {
    lines.push('_未导入劳动合同。_');
  } else {
    for (let i = 0; i < employee.contracts.length; i += 1) {
      const contract = employee.contracts[i];
      lines.push(`### 合同 ${i + 1}${contract.contractNo ? ` · ${contract.contractNo}` : ''}`);
      lines.push('');
      lines.push(`- 来源：${sourceLabel(contract.source)}`);
      lines.push(`- 期限：${contract.startDate || '未填'} 至 ${contract.endDate || '未填'}`);
      lines.push(`- 甲方：${contract.company || '未填'}`);
      lines.push(`- 岗位：${contract.position || '未填'}`);
      lines.push('');
      if (contract.rawText) {
        lines.push('<details><summary>合同文本摘录</summary>');
        lines.push('');
        lines.push('```text');
        lines.push(contract.rawText.slice(0, 4000));
        lines.push('```');
        lines.push('');
        lines.push('</details>');
        lines.push('');
      }
    }
  }

  lines.push('## 工资与社保');
  lines.push('');
  lines.push('| 月份 | 应发 | 实发 | 工资状态 | 社保状态 | 社保基数 |');
  lines.push('| --- | ---: | ---: | --- | --- | ---: |');
  const months = [...new Set([...employee.payrollRecords.map((row) => row.month), ...employee.socialRecords.map((row) => row.month)])].sort();
  for (const month of months) {
    const payroll = employee.payrollRecords.find((row) => row.month === month);
    const social = employee.socialRecords.find((row) => row.month === month);
    lines.push(
      `| ${month} | ${payroll?.gross ?? ''} | ${payroll?.net ?? ''} | ${PAYROLL_LABELS[payroll?.status] || payroll?.status || '无记录'} | ${SOCIAL_LABELS[social?.status] || social?.status || '无记录'} | ${social?.base ?? ''} |`,
    );
  }
  if (!months.length) lines.push('| - | - | - | - | - | - |');
  lines.push('');

  lines.push('---');
  lines.push('');
  lines.push('本证据包由 `dsh-employment-ledger` 在本机生成，原始文件未做修改。');
  lines.push('');
  return lines.join('\n');
}

export function evidenceHtml(employee, meta = {}) {
  const markdown = evidenceMarkdown(employee, meta);
  const sections = [];
  let inTable = false;
  const tableRows = [];
  const flushTable = () => {
    if (!tableRows.length) return;
    sections.push(`<table>${tableRows.join('')}</table>`);
    tableRows.length = 0;
    inTable = false;
  };
  for (const line of markdown.split('\n')) {
    if (line.startsWith('|')) {
      const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
      if (cells.every((cell) => /^-+$/.test(cell.replace(/:/g, '')))) continue;
      const tag = line.includes('---') ? 'th' : 'td';
      tableRows.push(`<tr>${cells.map((cell) => `<${tag}>${escapeHtml(cell)}</${tag}>`).join('')}</tr>`);
      inTable = true;
      continue;
    }
    flushTable();
    if (line.startsWith('### ')) sections.push(`<h3>${escapeHtml(line.slice(4))}</h3>`);
    else if (line.startsWith('## ')) sections.push(`<h2>${escapeHtml(line.slice(3))}</h2>`);
    else if (line.startsWith('# ')) sections.push(`<h1>${escapeHtml(line.slice(2))}</h1>`);
    else if (line.startsWith('> ')) sections.push(`<blockquote>${escapeHtml(line.slice(2))}</blockquote>`);
    else if (line.startsWith('- ')) sections.push(`<p class="item">${escapeHtml(line.slice(2))}</p>`);
    else if (line.startsWith('```')) continue;
    else if (line.trim() === '---') sections.push('<hr>');
    else if (line.trim()) sections.push(`<p>${escapeHtml(line)}</p>`);
  }
  flushTable();
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>用工证据包 · ${escapeHtml(employee.name)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; color: #1f2933; line-height: 1.6; font-size: 12.5px; }
  h1 { font-size: 22px; border-bottom: 2px solid #1f2933; padding-bottom: 8px; }
  h2 { font-size: 16px; margin-top: 24px; border-left: 4px solid #2f6f5e; padding-left: 8px; }
  h3 { font-size: 14px; margin-top: 16px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0 16px; page-break-inside: auto; }
  th, td { border: 1px solid #cbd2d9; padding: 5px 7px; text-align: left; vertical-align: top; }
  th { background: #eef4f1; }
  tr { page-break-inside: avoid; }
  blockquote { background: #fff8e6; border-left: 4px solid #d9a441; margin: 10px 0; padding: 8px 12px; }
  hr { border: none; border-top: 1px solid #cbd2d9; margin: 20px 0; }
  .item { margin: 4px 0; }
  @media print { .no-print { display: none; } }
</style>
</head>
<body>
${sections.join('\n')}
</body>
</html>`;
}

export function employeeIssues(ledger) {
  return ledger.employees.map((employee) => ({
    name: employee.name,
    employeeKey: employee.key,
    contracts: employee.contracts.length,
    attendance: employee.attendanceRecords.length,
    payroll: employee.payrollRecords.length,
    social: employee.socialRecords.length,
    maxConsecutiveAbsence: employee.attendance?.maxConsecutiveAbsence || 0,
    issues: employee.compliance,
  }));
}

export function exportEvidencePack(dataDir, employee, outDir, asOf) {
  const target = ensureDir(outDir ? path.resolve(outDir) : path.join(dataDir || '.', 'evidence', asOf));
  const stem = safeFileStem(`用工证据包-${employee.name}-${asOf}`, 'evidence');
  const mdFile = path.join(target, `${stem}.md`);
  const htmlFile = path.join(target, `${stem}.html`);
  const markdown = evidenceMarkdown(employee, { asOf });
  const html = evidenceHtml(employee, { asOf });
  fs.writeFileSync(mdFile, markdown, 'utf8');
  fs.writeFileSync(htmlFile, html, 'utf8');
  return { employee: employee.name, markdownFile: mdFile, htmlFile, bytes: { markdown: Buffer.byteLength(markdown), html: Buffer.byteLength(html) } };
}

export { addYearsMinusOneDay, parseAmount };
