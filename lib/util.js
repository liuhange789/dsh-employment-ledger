import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { createWorker } from 'tesseract.js';

const require = createRequire(import.meta.url);

export const DISCLAIMER = '本工具输出为参考建议，不构成专业意见，最终决策由企业主/财务/法务确认。';
export const PACKAGE_NAME = 'dsh-employment-ledger';

export function resolveDataDir(explicit) {
  if (explicit && String(explicit).trim()) return path.resolve(String(explicit));
  if (process.env.DSH_WORKSHOP_DATA_DIR) return path.resolve(process.env.DSH_WORKSHOP_DATA_DIR);
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'storages', 'dsh-employment-ledger');
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

export function nowIso() {
  return new Date().toISOString();
}

export function localDateStamp(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function hashId(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 10);
}

export function compactCjkSpaces(value) {
  return String(value ?? '')
    .replace(/([\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeDate(value) {
  if (value === null || value === undefined || value === '') return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) return localDateStamp(value);
  if (typeof value === 'number' && Number.isFinite(value) && value > 20000 && value < 80000) {
    const date = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  }
  const text = String(value).trim();
  if (!text) return '';
  let match = text.match(/(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/);
  if (match) return `${match[1]}-${String(Number(match[2])).padStart(2, '0')}-${String(Number(match[3])).padStart(2, '0')}`;
  match = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (match) return `${match[3]}-${String(Number(match[1])).padStart(2, '0')}-${String(Number(match[2])).padStart(2, '0')}`;
  return '';
}

export function normalizeMonth(value) {
  if (value === null || value === undefined) return '';
  const text = String(value).trim();
  if (!text) return '';
  let match = text.match(/(20\d{2})\s*[-/.年]\s*(\d{1,2})/);
  if (match) return `${match[1]}-${String(Number(match[2])).padStart(2, '0')}`;
  match = text.match(/^(20\d{2})(\d{2})$/);
  if (match) return `${match[1]}-${match[2]}`;
  return '';
}

export function addDays(date, days) {
  const parsed = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed)) return '';
  const next = new Date(parsed + days * 86400000);
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

export function addYearsMinusOneDay(date, years) {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return '';
  const next = new Date(Date.UTC(parsed.getUTCFullYear() + years, parsed.getUTCMonth(), parsed.getUTCDate()));
  next.setUTCDate(next.getUTCDate() - 1);
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

export function dateDiffDays(a, b) {
  if (!a || !b) return null;
  const left = Date.parse(`${a}T00:00:00Z`);
  const right = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(left) || Number.isNaN(right)) return null;
  return Math.round((left - right) / 86400000);
}

export function monthRange(startDate, endDate) {
  if (!startDate || !endDate) return [];
  const start = new Date(`${startDate.slice(0, 7)}-01T00:00:00Z`);
  const end = new Date(`${endDate.slice(0, 7)}-01T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return [];
  const months = [];
  for (let cursor = start; cursor <= end; cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))) {
    months.push(`${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return months;
}

export function parseAmount(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  let text = String(value).trim();
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = text.replace(/[¥￥$€,\s元人民币]/g, '').replace(/[^\d.-]/g, '');
  if (!text) return null;
  const num = Number(text);
  return Number.isFinite(num) ? Math.round((negative ? -num : num) * 100) / 100 : null;
}

export function parseHours(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[^\d.-]/g, '');
  if (!text) return null;
  const num = Number(text);
  return Number.isFinite(num) ? num : null;
}

export function maskIdNumber(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.length <= 4) return text;
  return `****${text.slice(-4)}`;
}

export function personKey(name, idNumber = '') {
  const base = String(name ?? '').replace(/[\s·,，.。:：]/g, '').toLowerCase();
  const last4 = String(idNumber ?? '').replace(/\D/g, '').slice(-4);
  return last4 ? `${base}|${last4}` : base;
}

export function parseDelimited(text, delimiter) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') field += ch;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
}

export function detectDelimiter(text) {
  const sample = String(text ?? '').split(/\r?\n/).slice(0, 8).join('\n');
  const counts = [
    [',', (sample.match(/,/g) || []).length],
    ['\t', (sample.match(/\t/g) || []).length],
    [';', (sample.match(/;/g) || []).length],
  ].sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

function readJsonRows(text) {
  const parsed = JSON.parse(text);
  if (Array.isArray(parsed)) {
    if (parsed.length && Array.isArray(parsed[0])) return parsed;
    if (parsed.length && typeof parsed[0] === 'object') {
      const headers = [...new Set(parsed.flatMap((row) => Object.keys(row)))];
      return [headers, ...parsed.map((row) => headers.map((header) => row[header] ?? ''))];
    }
  }
  if (parsed && Array.isArray(parsed.rows)) return readJsonRows(JSON.stringify(parsed.rows));
  throw new Error('JSON 必须是对象数组、二维数组，或 {"rows": [...]}');
}

async function readXlsxRows(file) {
  let XLSX;
  try {
    const lib = await import('xlsx');
    XLSX = lib.default || lib;
  } catch {
    const err = new Error('未安装 xlsx 依赖，无法读取 Excel；请另存为 CSV');
    err.code = 'E_XLSX_MISSING';
    throw err;
  }
  const workbook = XLSX.read(fs.readFileSync(file), { type: 'buffer', cellDates: true });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error('Excel 没有工作表');
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: true, defval: '', blankrows: false });
  return { rows, sheetName };
}

export async function readTabularFile(file) {
  const resolved = path.resolve(String(file));
  if (!fs.existsSync(resolved)) {
    const err = new Error(`文件不存在: ${resolved}`);
    err.code = 'E_INPUT_MISSING';
    throw err;
  }
  const ext = path.extname(resolved).toLowerCase();
  if (ext === '.xlsx' || ext === '.xls') {
    const parsed = await readXlsxRows(resolved);
    return { rows: parsed.rows, sheetName: parsed.sheetName, file: resolved };
  }
  if (ext === '.json') return { rows: readJsonRows(fs.readFileSync(resolved, 'utf8')), sheetName: '', file: resolved };
  if (['.csv', '.tsv', '.txt'].includes(ext)) {
    const text = fs.readFileSync(resolved, 'utf8');
    return { rows: parseDelimited(text, ext === '.tsv' ? '\t' : detectDelimiter(text)), sheetName: '', file: resolved };
  }
  const err = new Error(`不支持的表格格式: ${ext}`);
  err.code = 'E_UNSUPPORTED_FORMAT';
  throw err;
}

const UNIT_WORDS = ['根', '件', '个', '只', '套', '张', '片', '块', '箱', '包', '桶', '卷', '米', '公斤', '千克', '吨', '升'];

function resolveTessdataDir() {
  if (process.env.DSH_TESSDATA_DIR) {
    const dir = path.resolve(process.env.DSH_TESSDATA_DIR);
    if (fs.existsSync(dir)) return dir;
  }
  try {
    const entry = require.resolve('@tesseract.js-data/chi_sim');
    const base = path.dirname(entry);
    for (const candidate of ['4.0.0_best_int', '4.0.0']) {
      const dir = path.join(base, candidate);
      if (fs.existsSync(path.join(dir, 'chi_sim.traineddata.gz'))) return dir;
    }
  } catch {
    // ignore
  }
  const err = new Error('找不到本地 chi_sim 语言数据：请安装 @tesseract.js-data/chi_sim 或设置 DSH_TESSDATA_DIR');
  err.code = 'E_TESSDATA_MISSING';
  throw err;
}

function resolveCorePath() {
  try {
    return path.dirname(require.resolve('tesseract.js-core/package.json'));
  } catch {
    return undefined;
  }
}

export async function ocrImage(file, options = {}) {
  const langPath = `${resolveTessdataDir()}${path.sep}`;
  const cachePath = ensureDir(path.join(resolveDataDir(options.dataDir), 'cache', 'tesseract'));
  const workerOptions = { langPath, gzip: true, cachePath, corePath: resolveCorePath() };
  const worker = await createWorker('chi_sim', 1, workerOptions);
  try {
    const { data } = await worker.recognize(path.resolve(file));
    return { text: data.text || '', confidence: data.confidence ?? null };
  } finally {
    await worker.terminate().catch(() => {});
  }
}

export async function pdfText(file) {
  let pdfParse;
  try {
    pdfParse = require('pdf-parse/lib/pdf-parse.js');
  } catch {
    const err = new Error('未安装 pdf-parse 依赖，无法读取 PDF');
    err.code = 'E_PDF_MISSING';
    throw err;
  }
  const data = await pdfParse(fs.readFileSync(file));
  const pages = String(data.text || '').split('\f');
  return {
    pages: pages.map((text, index) => ({ page: index + 1, text })),
    numpages: data.numpages || pages.length,
  };
}

export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.tif', '.tiff'];

export function isImage(file) {
  return IMAGE_EXTENSIONS.includes(path.extname(String(file)).toLowerCase());
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function safeFileStem(text, fallback = 'document') {
  return String(text || fallback).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80) || fallback;
}

export function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object') {
      out[key] = deepMerge(base[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export { UNIT_WORDS };
