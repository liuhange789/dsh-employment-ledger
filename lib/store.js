import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, nowIso, readJson, resolveDataDir, writeJsonAtomic } from './util.js';

const FILES = {
  contracts: 'contracts.json',
  attendance: 'attendance.json',
  payroll: 'payroll.json',
  social: 'social.json',
};

function filePath(dataDir, type) {
  return path.join(resolveDataDir(dataDir), FILES[type]);
}

export function loadAll(dataDir) {
  return {
    contracts: readJson(filePath(dataDir, 'contracts'), []) || [],
    attendance: readJson(filePath(dataDir, 'attendance'), []) || [],
    payroll: readJson(filePath(dataDir, 'payroll'), []) || [],
    social: readJson(filePath(dataDir, 'social'), []) || [],
    meta: readJson(path.join(resolveDataDir(dataDir), 'meta.json'), {}) || {},
  };
}

function writeList(dataDir, type, rows, meta) {
  ensureDir(resolveDataDir(dataDir));
  writeJsonAtomic(filePath(dataDir, type), rows);
  const metaFile = path.join(resolveDataDir(dataDir), 'meta.json');
  const current = readJson(metaFile, {}) || {};
  current[type] = { ...(current[type] || {}), ...meta, total: rows.length, updatedAt: nowIso() };
  writeJsonAtomic(metaFile, current);
}

export function saveContracts(dataDir, contracts, mode = 'append') {
  const existing = mode === 'replace' ? [] : loadAll(dataDir).contracts;
  const map = new Map(existing.map((row) => [row.id, row]));
  for (const contract of contracts) map.set(contract.id, contract);
  const rows = [...map.values()];
  writeList(dataDir, 'contracts', rows, {
    imported: contracts.length,
    withWarnings: contracts.filter((contract) => contract.warnings.length).length,
    mode,
  });
  return { type: 'contracts', imported: contracts.length, total: rows.length, warnings: contracts.filter((contract) => contract.warnings.length).length };
}

export function saveRecords(dataDir, type, records, mode = 'append', datasetMeta = {}) {
  if (!['attendance', 'payroll', 'social'].includes(type)) throw new Error(`未知记录类型: ${type}`);
  const existing = mode === 'replace' ? [] : loadAll(dataDir)[type];
  const map = new Map(existing.map((row) => [row.id, row]));
  for (const record of records) map.set(record.id, record);
  const rows = [...map.values()];
  writeList(dataDir, type, rows, {
    imported: records.length,
    fileName: datasetMeta.fileName || '',
    sheetName: datasetMeta.sheetName || '',
    mode,
  });
  return { type, imported: records.length, total: rows.length };
}

export function listEmployees(dataDir) {
  const data = loadAll(dataDir);
  const map = new Map();
  const ensure = (key, name) => {
    if (!map.has(key)) map.set(key, { key, name: name || '未识别姓名', contracts: 0, attendance: 0, payroll: 0, social: 0, warnings: 0 });
    return map.get(key);
  };
  for (const contract of data.contracts) {
    const row = ensure(contract.employeeKey, contract.name || contract.employeeName);
    row.contracts += 1;
    if (contract.warnings?.length) row.warnings += 1;
  }
  for (const type of ['attendance', 'payroll', 'social']) {
    for (const record of data[type]) ensure(record.employeeKey, record.employeeName)[type] += 1;
  }
  return [...map.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));
}

export function clearType(dataDir, type) {
  if (!FILES[type]) throw new Error(`未知类型: ${type}`);
  writeList(dataDir, type, [], { cleared: true });
}
