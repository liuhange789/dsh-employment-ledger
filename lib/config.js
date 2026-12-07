import path from 'node:path';
import { DISCLAIMER, deepMerge, ensureDir, readJson, resolveDataDir, writeJsonAtomic } from './util.js';

export const DEFAULT_CONFIG = {
  disclaimer: DISCLAIMER,
  contract: {
    expiringDays: 30,
    requiredFields: ['name', 'startDate', 'endDate'],
  },
  attendance: {
    mode: 'daily',
    workdays: [1, 2, 3, 4, 5, 6],
    absenceThresholdDays: 3,
    period: null,
  },
  social: {
    gapStatuses: ['断缴', '未缴', '停缴', '欠缴'],
  },
  aliases: {
    contract: {
      name: ['姓名', '员工姓名', '乙方', '劳动者', '职工姓名', 'Name'],
      company: ['甲方', '用人单位', '公司名称', '单位名称', 'Employer'],
      idNumber: ['身份证号', '身份证号码', '证件号码', '身份证', 'ID'],
      position: ['岗位', '职位', '工种', '职务', 'Position'],
      department: ['部门', '车间', '班组', 'Department'],
      contractNo: ['合同编号', '合同号', '编号', 'Contract No'],
      startDate: ['合同起始日', '起始日期', '开始日期', '合同期限自', '入职日期', 'Start Date'],
      endDate: ['合同到期日', '终止日期', '结束日期', '合同期限至', '到期日期', 'End Date'],
      term: ['合同期限', '期限', 'Term'],
    },
    attendance: {
      employee: ['姓名', '员工', '员工姓名', '人员', '考勤人', '职工'],
      date: ['日期', '考勤日期', '打卡日期', '出勤日期'],
      status: ['状态', '考勤状态', '出勤状态', '结果', '考勤结果'],
      hours: ['工时', '出勤工时', '小时数', '工作小时'],
      shift: ['班次', '班别'],
      department: ['部门', '车间', '班组'],
    },
    payroll: {
      employee: ['姓名', '员工', '员工姓名', '人员', '职工'],
      month: ['月份', '工资月份', '所属月份', '发薪月份', '薪资月份'],
      gross: ['应发', '应发工资', '应发金额', '税前工资', '基本工资'],
      net: ['实发', '实发工资', '实发金额', '到手工资'],
      paidDate: ['发放日期', '发薪日期', '实发日期'],
      status: ['状态', '发放状态', '工资状态'],
    },
    social: {
      employee: ['姓名', '员工', '员工姓名', '人员', '职工'],
      month: ['月份', '社保月份', '所属月份', '缴纳月份'],
      status: ['状态', '缴纳状态', '社保状态'],
      base: ['基数', '缴费基数', '社保基数'],
      paidDate: ['缴纳日期', '缴费日期'],
    },
  },
};

export function configPath(dataDir) {
  return path.join(resolveDataDir(dataDir), 'config.json');
}

export function loadConfig(dataDir) {
  const raw = readJson(configPath(dataDir), {});
  return deepMerge(DEFAULT_CONFIG, raw && typeof raw === 'object' ? raw : {});
}

export function saveConfig(dataDir, patch) {
  const dir = resolveDataDir(dataDir);
  ensureDir(dir);
  const merged = deepMerge(loadConfig(dir), patch || {});
  writeJsonAtomic(path.join(dir, 'config.json'), merged);
  return merged;
}
