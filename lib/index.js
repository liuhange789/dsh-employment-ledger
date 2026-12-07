import path from 'node:path';
import { loadConfig, saveConfig, DEFAULT_CONFIG } from './config.js';
import { expandFiles, extractContract } from './contract.js';
import { importRecordsFile } from './records.js';
import { buildLedger, evidenceMarkdown, employeeIssues, exportEvidencePack, sourceLabel } from './ledger.js';
import { listEmployees, loadAll, saveContracts, saveRecords } from './store.js';
import { DISCLAIMER, localDateStamp, resolveDataDir } from './util.js';

export const name = 'dsh-employment-ledger';
export const inject = ['tools'];

const CONTRACT_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.bmp', '.webp', '.tif', '.tiff', '.txt', '.md', '.json'];

function normName(value) {
  return String(value || '').replace(/[\s·,，.。:：]/g, '').toLowerCase();
}

function findEmployee(ledger, query) {
  const q = normName(query);
  if (!q) return null;
  const exact = ledger.employees.filter((employee) => normName(employee.name) === q || employee.key === query);
  if (exact.length === 1) return exact[0];
  const fuzzy = ledger.employees.filter((employee) => normName(employee.name).includes(q));
  if (fuzzy.length === 1) return fuzzy[0];
  if (!exact.length && !fuzzy.length) return null;
  return { ambiguous: exact.length > 1 ? exact : fuzzy };
}

function publicEmployee(employee) {
  return {
    name: employee.name,
    key: employee.key,
    idNumberMasked: employee.idNumberMasked,
    position: employee.position,
    department: employee.department,
    contracts: employee.contracts.map((contract) => ({
      id: contract.id,
      contractNo: contract.contractNo,
      startDate: contract.startDate,
      endDate: contract.endDate,
      company: contract.company,
      source: contract.source,
      sourceLabel: sourceLabel(contract.source),
      warnings: contract.warnings,
    })),
    attendance: {
      records: employee.attendanceRecords.length,
      period: employee.attendance.period,
      absentDates: employee.attendance.absentDates,
      maxConsecutiveAbsence: employee.attendance.maxConsecutiveAbsence,
      runs: employee.attendance.runs,
      statusCounts: employee.attendance.statusCounts,
    },
    payroll: {
      records: employee.payrollRecords.length,
      months: employee.payrollMonths,
      unpaidMonths: employee.payrollRecords.filter((record) => record.status === 'unpaid').map((record) => record.month),
    },
    social: {
      records: employee.socialRecords.length,
      months: employee.social.months,
      gapMonths: employee.social.gaps,
      missingAll: employee.social.missingAll,
    },
    compliance: employee.compliance,
    disclaimer: DISCLAIMER,
  };
}

export function apply(ctx, config = {}) {
  const baseConfig = { ...config };
  const dataDirOf = (args = {}) => resolveDataDir(args.dataDir || baseConfig.dataDir);
  const configOf = (args = {}) => loadConfig(dataDirOf(args));

  ctx.tools.register({
    name: 'ledger_import_contracts',
    description:
      '导入劳动合同：支持图片（本地 OCR）、带文字层的 PDF、TXT/MD、JSON。按员工姓名归集，识别合同编号、起止日期、岗位、身份证号（掩码展示）。姓名识别不到时可用 nameOverrides 指定。',
    parameters: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: '合同文件路径数组' },
        file: { type: 'string', description: '单个合同文件路径' },
        dir: { type: 'string', description: '合同目录，导入其中的 PDF/图片/TXT/JSON' },
        nameOverrides: { type: 'object', description: '按文件名指定员工姓名，例如 {"张三-合同.pdf":"张三"}' },
        mode: { type: 'string', enum: ['append', 'replace'], description: 'append 追加去重；replace 清空后导入。默认 append' },
        dataDir: { type: 'string' },
      },
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, result: { type: 'object' }, contracts: { type: 'array' }, errors: { type: 'array' }, error: { type: 'object' } } },
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.ok
            ? `已导入合同 ${value.result.imported} 份，累计 ${value.result.total} 份；${value.result.warnings} 份有识别提醒${value.errors.length ? `，${value.errors.length} 份失败` : ''}`
            : `导入失败：${value?.error?.message || '未知错误'}`,
        },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        const conf = configOf(args);
        const input = args.files || args.file || args.dir;
        if (!input) return { ok: false, error: { code: 'FILES_REQUIRED', message: '请提供 files / file / dir' } };
        const files = expandFiles(input, { extensions: CONTRACT_EXTENSIONS });
        if (!files.length) return { ok: false, error: { code: 'NO_CONTRACT_FILES', message: '没有找到支持的合同文件（pdf/图片/txt/md/json）' } };
        const contracts = [];
        const errors = [];
        for (const file of files) {
          try {
            contracts.push(await extractContract(file, conf, { dataDir, nameOverrides: args.nameOverrides, employeeName: args.employeeName }));
          } catch (error) {
            errors.push({ file: path.basename(file), error: error.message });
          }
        }
        const result = saveContracts(dataDir, contracts, args.mode || 'append');
        return {
          ok: true,
          result,
          contracts: contracts.map((contract) => ({
            file: contract.source.fileName,
            name: contract.employeeName,
            startDate: contract.startDate,
            endDate: contract.endDate,
            contractNo: contract.contractNo,
            page: contract.source.page,
            pages: contract.source.pages,
            confidence: contract.confidence,
            warnings: contract.warnings,
          })),
          errors,
        };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'IMPORT_CONTRACTS_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'ledger_import_records',
    description: '导入考勤、工资或社保记录（CSV/TSV/JSON/XLSX），按员工姓名归集。type 可选 attendance / payroll / social。',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['attendance', 'payroll', 'social'] },
        files: { type: 'array', items: { type: 'string' } },
        file: { type: 'string' },
        mode: { type: 'string', enum: ['append', 'replace'], description: '默认 append，按记录 id 去重' },
        dataDir: { type: 'string' },
      },
      required: ['type'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, result: { type: 'object' }, sample: { type: 'array' }, errors: { type: 'array' }, error: { type: 'object' } } },
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.ok
            ? `已导入 ${value.result.type} ${value.result.imported} 条，累计 ${value.result.total} 条${value.errors.length ? `；${value.errors.length} 个文件失败` : ''}`
            : `导入失败：${value?.error?.message || '未知错误'}`,
        },
      ],
    },
    async execute(args = {}) {
      try {
        if (!['attendance', 'payroll', 'social'].includes(args.type)) {
          return { ok: false, error: { code: 'INVALID_TYPE', message: 'type 只支持 attendance / payroll / social' } };
        }
        const dataDir = dataDirOf(args);
        const conf = configOf(args);
        const input = args.files || args.file;
        if (!input) return { ok: false, error: { code: 'FILES_REQUIRED', message: '请提供 files / file' } };
        const files = expandFiles(input, { extensions: ['.csv', '.tsv', '.json', '.xlsx', '.xls'] });
        if (!files.length) return { ok: false, error: { code: 'NO_RECORD_FILES', message: '没有找到支持的表格文件' } };
        const allRecords = [];
        const errors = [];
        for (const file of files) {
          try {
            const dataset = await importRecordsFile(args.type, file, conf);
            allRecords.push(...dataset.records);
          } catch (error) {
            errors.push({ file: path.basename(file), error: error.message });
          }
        }
        const result = saveRecords(dataDir, args.type, allRecords, args.mode || 'append', { fileName: files.map((file) => path.basename(file)).join(', ') });
        return { ok: true, result, sample: allRecords.slice(0, 5), errors };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'IMPORT_RECORDS_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'ledger_list',
    description: '查看已归集的员工清单及合同/考勤/工资/社保记录数量。',
    parameters: { type: 'object', properties: { dataDir: { type: 'string' } } },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, employees: { type: 'array' }, totals: { type: 'object' }, error: { type: 'object' } } },
      render: (_args, value) => [
        { type: 'text', text: value?.ok ? `已归集 ${value.employees.length} 名员工` : `读取失败：${value?.error?.message || '未知错误'}` },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        const employees = listEmployees(dataDir);
        const data = loadAll(dataDir);
        return {
          ok: true,
          employees,
          totals: {
            contracts: data.contracts.length,
            attendance: data.attendance.length,
            payroll: data.payroll.length,
            social: data.social.length,
          },
        };
      } catch (error) {
        return { ok: false, error: { code: 'LIST_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'ledger_check',
    description:
      '生成用工台账并做合规检查：合同到期前 30 天提醒、合同缺失/过期、社保断缴或缺月、连续缺勤超阈值、工资未发。不传员工姓名时返回全员汇总。',
    parameters: {
      type: 'object',
      properties: {
        employee: { type: 'string', description: '员工姓名；不传则检查全员' },
        asOf: { type: 'string', description: '检查基准日 YYYY-MM-DD，默认今天（用于合同到期计算）' },
        dataDir: { type: 'string' },
      },
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, asOf: { type: 'string' }, summary: { type: 'object' }, employee: { type: 'object' }, employees: { type: 'array' }, disclaimer: { type: 'string' }, error: { type: 'object' } } },
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.ok
            ? value.employee
              ? `${value.employee.name}：${value.employee.compliance.length} 条提示（${value.employee.compliance.filter((item) => item.severity === 'error').length} 错误 / ${value.employee.compliance.filter((item) => item.severity === 'warn').length} 提醒）`
              : `全员 ${value.summary.employees} 人，提示 ${value.summary.issues} 条（${value.summary.errors} 错误 / ${value.summary.warnings} 提醒）\n${value.disclaimer}`
            : `检查失败：${value?.error?.message || '未知错误'}`,
        },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        const conf = configOf(args);
        const asOf = args.asOf || localDateStamp();
        const data = loadAll(dataDir);
        const ledger = buildLedger(data, conf, asOf);
        if (args.employee) {
          const found = findEmployee(ledger, args.employee);
          if (!found) return { ok: false, error: { code: 'EMPLOYEE_NOT_FOUND', message: `没有找到员工: ${args.employee}` } };
          if (found.ambiguous) {
            return {
              ok: false,
              error: { code: 'EMPLOYEE_AMBIGUOUS', message: `匹配到多名员工：${found.ambiguous.map((item) => item.name).join('、')}` },
            };
          }
          return { ok: true, asOf, disclaimer: DISCLAIMER, summary: ledger.summary, employee: publicEmployee(found) };
        }
        return { ok: true, asOf, disclaimer: DISCLAIMER, summary: ledger.summary, employees: employeeIssues(ledger) };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'CHECK_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'ledger_evidence_pack',
    description:
      '导出用工证据包：按时间线排列合同、考勤、工资、社保，每条记录标注来源文件与页码/行号；输出 Markdown 和可打印 HTML。可指定单个员工或 all 全员导出。',
    parameters: {
      type: 'object',
      properties: {
        employee: { type: 'string', description: '员工姓名' },
        all: { type: 'boolean', description: 'true 时导出全员' },
        outDir: { type: 'string' },
        asOf: { type: 'string', description: '基准日 YYYY-MM-DD，默认今天' },
        dataDir: { type: 'string' },
      },
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, files: { type: 'array' }, disclaimer: { type: 'string' }, error: { type: 'object' } } },
      render: (_args, value) => [
        {
          type: 'text',
          text: value?.ok
            ? `已导出 ${value.files.length} 份证据包：\n${value.files.map((file) => `- ${file.employee}: ${file.markdownFile} / ${file.htmlFile}`).join('\n')}\n${value.disclaimer}`
            : `导出失败：${value?.error?.message || '未知错误'}`,
        },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        const conf = configOf(args);
        const asOf = args.asOf || localDateStamp();
        const ledger = buildLedger(loadAll(dataDir), conf, asOf);
        let targets;
        if (args.all) {
          targets = ledger.employees;
        } else {
          if (!args.employee) return { ok: false, error: { code: 'EMPLOYEE_REQUIRED', message: '请提供 employee，或设置 all=true' } };
          const found = findEmployee(ledger, args.employee);
          if (!found) return { ok: false, error: { code: 'EMPLOYEE_NOT_FOUND', message: `没有找到员工: ${args.employee}` } };
          if (found.ambiguous) {
            return { ok: false, error: { code: 'EMPLOYEE_AMBIGUOUS', message: `匹配到多名员工：${found.ambiguous.map((item) => item.name).join('、')}` } };
          }
          targets = [found];
        }
        if (!targets.length) return { ok: false, error: { code: 'NO_EMPLOYEES', message: '台账为空，请先导入合同与记录' } };
        const files = targets.map((employee) => exportEvidencePack(dataDir, employee, args.outDir, asOf));
        return { ok: true, asOf, files, disclaimer: DISCLAIMER };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'EVIDENCE_FAILED', message: error.message } };
      }
    },
  });

  ctx.tools.register({
    name: 'ledger_config',
    description: '读取或更新用工台账配置：合同到期提醒天数、考勤模式/工作日/连续缺勤阈值、社保断缴状态、列名别名。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set'] },
        patch: { type: 'object' },
        dataDir: { type: 'string' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, config: { type: 'object' }, configFile: { type: 'string' }, error: { type: 'object' } } },
      render: (_args, value) => [
        { type: 'text', text: value?.ok ? `配置${value.action === 'set' ? '已更新' : '如下'}：${value.configFile}` : `配置失败：${value?.error?.message || '未知错误'}` },
      ],
    },
    async execute(args = {}) {
      try {
        const dataDir = dataDirOf(args);
        if (args.action === 'get') return { ok: true, action: 'get', config: loadConfig(dataDir), configFile: path.join(dataDir, 'config.json') };
        if (!args.patch || typeof args.patch !== 'object' || Array.isArray(args.patch)) {
          return { ok: false, error: { code: 'INVALID_PATCH', message: 'patch 必须是对象' } };
        }
        const updated = saveConfig(dataDir, args.patch);
        return { ok: true, action: 'set', config: updated, configFile: path.join(dataDir, 'config.json') };
      } catch (error) {
        return { ok: false, error: { code: error.code || 'CONFIG_FAILED', message: error.message } };
      }
    },
  });
}

export { DEFAULT_CONFIG, DISCLAIMER, evidenceMarkdown };
