import fs from 'node:fs';
import path from 'node:path';
import {
  addYearsMinusOneDay,
  compactCjkSpaces,
  hashId,
  isImage,
  maskIdNumber,
  normalizeDate,
  ocrImage,
  pdfText,
} from './util.js';

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseLineFields(line, aliases) {
  const text = String(line || '').replace(/[：]/g, ':').replace(/\s+/g, ' ').trim();
  const matches = [];
  for (const [field, words] of Object.entries(aliases)) {
    for (const word of words || []) {
      const regex = new RegExp(escapeRegExp(word), 'gi');
      let match;
      while ((match = regex.exec(text))) {
        matches.push({ field, word, index: match.index, end: match.index + match[0].length });
      }
    }
  }
  if (!matches.length) return null;
  matches.sort((a, b) => a.index - b.index || b.word.length - a.word.length);
  const isLabel = (item) => {
    if (item.index === 0) return true;
    const after = text.slice(item.end, item.end + 2);
    const before = text.slice(0, item.index);
    if (/^\s*[:：]/.test(after)) return true;
    // 空格分隔的标签（如“姓名 张三 岗位 电工”），但值内部的词（如“机加工车间”）不算标签
    return /^\s/.test(before) && /^\s/.test(after);
  };
  const deduped = [];
  for (const item of matches) {
    if (deduped.some((prev) => item.index >= prev.index && item.index < prev.end)) continue;
    if (!isLabel(item)) continue;
    deduped.push(item);
  }
  const fields = {};
  for (let i = 0; i < deduped.length; i += 1) {
    const current = deduped[i];
    const next = deduped[i + 1];
    let value = text.slice(current.end, next ? next.index : text.length);
    value = value.replace(/^\s*[:：]?\s*/, '').replace(/[,;，；]+$/, '').trim();
    if (value && fields[current.field] === undefined) fields[current.field] = value;
  }
  return Object.keys(fields).length ? fields : null;
}

export function parseFieldsFromText(text, aliases) {
  const fields = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const lineFields = parseLineFields(line, aliases);
    if (!lineFields) continue;
    for (const [field, value] of Object.entries(lineFields)) {
      if (fields[field] === undefined) fields[field] = compactCjkSpaces(value);
    }
  }
  return fields;
}

function findDateRange(text) {
  const source = String(text || '');
  const pattern = /(20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?)\s*(?:至|到|—|－|-)\s*(20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?)/;
  const match = source.match(pattern);
  if (!match) return {};
  return { startDate: normalizeDate(match[1]), endDate: normalizeDate(match[2]) };
}

function termYears(value) {
  const text = String(value || '');
  let match = text.match(/期限\s*[:：]?\s*(\d{1,2})\s*年(?!\s*\d{1,2}\s*月)(?!\d)/);
  if (!match) match = text.match(/(?:^|[^\d])(\d{1,2})\s*年(?!\s*\d{1,2}\s*月)(?!\d)/);
  if (!match) return null;
  const years = Number(match[1]);
  return years >= 1 && years <= 50 ? years : null;
}

export function finalizeContract(raw, meta, config) {
  const fields = { ...raw };
  fields.name = String(meta.employeeName || fields.name || '').trim();
  fields.company = String(fields.company || '').trim();
  fields.position = String(fields.position || '').trim();
  fields.department = String(fields.department || '').trim();
  fields.contractNo = String(fields.contractNo || '').trim();
  fields.idNumber = String(fields.idNumber || '').replace(/\s/g, '');
  fields.startDate = normalizeDate(fields.startDate);
  fields.endDate = normalizeDate(fields.endDate);
  if (!fields.startDate && fields.term) {
    const startMatch = String(fields.term).match(/(20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?)/);
    if (startMatch) fields.startDate = normalizeDate(startMatch[1]);
  }
  if (!fields.endDate && fields.startDate) {
    const years = termYears(fields.term) || termYears(meta.rawText);
    if (years) fields.endDate = addYearsMinusOneDay(fields.startDate, years);
  }
  if (!fields.startDate || !fields.endDate) {
    const range = findDateRange(meta.rawText);
    if (!fields.startDate && range.startDate) fields.startDate = range.startDate;
    if (!fields.endDate && range.endDate) fields.endDate = range.endDate;
  }
  const source = {
    file: meta.file,
    fileName: path.basename(meta.file),
    type: meta.type,
    page: meta.page || 1,
    pages: meta.pages || [meta.page || 1],
    sheetName: meta.sheetName || '',
  };
  const warnings = [];
  if (!fields.name) warnings.push('未识别到员工姓名');
  if (!fields.startDate) warnings.push('未识别到合同起始日期');
  if (!fields.endDate) warnings.push('未识别到合同到期日期');
  if (meta.confidence !== null && meta.confidence !== undefined && meta.confidence < 60) {
    warnings.push(`OCR 置信度 ${meta.confidence} 偏低，请核对原文`);
  }
  const contract = {
    id: `CT-${hashId([meta.file, fields.name, fields.startDate, fields.endDate, fields.contractNo].join('|'))}`,
    ...fields,
    idNumberMasked: maskIdNumber(fields.idNumber),
    source,
    confidence: meta.confidence ?? null,
    warnings,
    rawText: String(meta.rawText || '').slice(0, 20000),
    importedAt: new Date().toISOString(),
  };
  contract.employeeKey = contract.name
    ? contract.name.replace(/[\s·,，.。:：]/g, '').toLowerCase()
    : `未识别|${contract.id}`;
  contract.employeeName = contract.name || `未识别姓名（${source.fileName}）`;
  return contract;
}

function jsonFields(obj, aliases) {
  const fields = {};
  for (const [field, words] of Object.entries(aliases)) {
    for (const word of [field, ...(words || [])]) {
      if (obj[word] !== undefined && obj[word] !== '') {
        fields[field] = obj[word];
        break;
      }
    }
  }
  return fields;
}

export function extractContractFromJson(file, config, options = {}) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const fields = jsonFields(raw, config.aliases.contract);
  return finalizeContract(
    fields,
    {
      file,
      type: 'json',
      page: Number(raw.page) || 1,
      pages: Array.isArray(raw.pages) ? raw.pages : [Number(raw.page) || 1],
      employeeName: options.employeeName || '',
      rawText: raw.rawText || JSON.stringify(raw, null, 2),
      confidence: raw.confidence ?? null,
    },
    config,
  );
}

function pageOfName(pages, aliases) {
  for (const page of pages) {
    const fields = parseFieldsFromText(page.text, aliases);
    if (fields.name) return page.page;
  }
  return pages[0]?.page || 1;
}

export async function extractContract(file, config, options = {}) {
  const resolved = path.resolve(String(file));
  if (!fs.existsSync(resolved)) {
    const err = new Error(`合同文件不存在: ${resolved}`);
    err.code = 'E_INPUT_MISSING';
    throw err;
  }
  const ext = path.extname(resolved).toLowerCase();
  const basename = path.basename(resolved);
  const employeeName = options.nameOverrides?.[basename] || options.nameOverrides?.[resolved] || options.employeeName || '';
  if (ext === '.json') return extractContractFromJson(resolved, config, { employeeName });
  if (ext === '.pdf') {
    const parsed = await pdfText(resolved);
    const merged = {};
    for (const page of parsed.pages) {
      const fields = parseFieldsFromText(page.text, config.aliases.contract);
      for (const [key, value] of Object.entries(fields)) if (merged[key] === undefined) merged[key] = value;
    }
    return finalizeContract(
      merged,
      {
        file: resolved,
        type: 'pdf',
        page: pageOfName(parsed.pages, config.aliases.contract),
        pages: parsed.pages.map((page) => page.page),
        employeeName,
        rawText: parsed.pages.map((page) => page.text).join('\n'),
        confidence: null,
      },
      config,
    );
  }
  if (isImage(resolved)) {
    const ocr = await ocrImage(resolved, { dataDir: options.dataDir });
    const fields = parseFieldsFromText(ocr.text, config.aliases.contract);
    return finalizeContract(
      fields,
      {
        file: resolved,
        type: 'image',
        page: 1,
        pages: [1],
        employeeName,
        rawText: ocr.text,
        confidence: ocr.confidence,
      },
      config,
    );
  }
  if (['.txt', '.md'].includes(ext)) {
    const text = fs.readFileSync(resolved, 'utf8');
    const fields = parseFieldsFromText(text, config.aliases.contract);
    return finalizeContract(
      fields,
      { file: resolved, type: 'text', page: 1, pages: [1], employeeName, rawText: text, confidence: null },
      config,
    );
  }
  const err = new Error(`不支持的合同格式: ${ext}（支持 pdf / 图片 / txt / md / json）`);
  err.code = 'E_UNSUPPORTED_FORMAT';
  throw err;
}

export function expandFiles(input, options = {}) {
  const list = Array.isArray(input) ? input : [input];
  const files = [];
  for (const raw of list.flat().filter(Boolean)) {
    const resolved = path.resolve(String(raw));
    if (!fs.existsSync(resolved)) continue;
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(resolved)) {
        const candidate = path.join(resolved, entry);
        if (fs.statSync(candidate).isFile()) files.push(candidate);
      }
    } else if (stat.isFile()) {
      files.push(resolved);
    }
  }
  if (options.extensions) return [...new Set(files)].filter((file) => options.extensions.includes(path.extname(file).toLowerCase()));
  return [...new Set(files)];
}
