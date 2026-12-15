import fs from 'node:fs';
import path from 'node:path';
import { resolveInside } from './fs-safe.mjs';

const FRONTMATTER_KEY = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/;

function unsupportedScalar(text) {
  return /^[&*!|>{}\[]/.test(text) || text.startsWith('- ');
}

function parseScalar(raw) {
  const text = raw.trim();
  if (text.startsWith("'")) {
    if (text.length < 2 || !text.endsWith("'")) return { error: '单引号没有闭合' };
    return { value: text.slice(1, -1).replace(/''/g, "'") };
  }
  if (text.startsWith('"')) {
    if (text.length < 2 || !text.endsWith('"')) return { error: '双引号没有闭合' };
    return { value: text.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\') };
  }
  if (unsupportedScalar(text)) return { error: `不支持的 YAML 写法：${text.slice(0, 24)}` };
  return { value: text };
}

function parseInlineArray(raw) {
  if (!raw.endsWith(']')) return { error: '行内数组缺少右方括号 ]' };
  const inner = raw.slice(1, -1).trim();
  if (inner === '') return { value: [] };
  const items = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      current += ch;
      if (ch === quote && inner[i + 1] === quote && quote === "'") {
        current += inner[i + 1];
        i += 1;
      } else if (ch === quote && inner[i - 1] !== '\\') {
        quote = null;
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (quote) return { error: '行内数组里有没闭合的引号' };
  items.push(current.trim());
  const out = [];
  for (const item of items) {
    if (item === '') return { error: '行内数组含空项' };
    const parsed = parseScalar(item);
    if (parsed.error) return parsed;
    out.push(parsed.value);
  }
  return { value: out };
}

export function parseFrontmatter(text) {
  const source = String(text).replace(/^\uFEFF/, '');
  const lines = source.split(/\r?\n/);
  if (lines[0] !== '---') {
    return { ok: false, kind: 'missing', message: '缺少 frontmatter（首行应为 ---）' };
  }
  let close = -1;
  for (let i = 1; i < Math.min(lines.length, 201); i += 1) {
    if (lines[i] === '---') {
      close = i;
      break;
    }
  }
  if (close === -1) {
    return { ok: false, kind: 'unterminated', line: 1, message: 'frontmatter 缺少结束的 ---' };
  }
  const data = {};
  const seen = new Set();
  let pendingArrayKey = null;
  for (let i = 1; i < close; i += 1) {
    const raw = lines[i];
    const lineNo = i + 1;
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    if (raw.includes('\t')) {
      return { ok: false, kind: 'syntax', line: lineNo, message: 'frontmatter 不允许 Tab 缩进' };
    }
    const listMatch = raw.match(/^\s*-\s+(.*)$/);
    if (listMatch || /^\s*-\s*$/.test(raw)) {
      if (!pendingArrayKey) {
        return { ok: false, kind: 'syntax', line: lineNo, message: '列表项前面没有对应的空键' };
      }
      const parsed = parseScalar(listMatch ? listMatch[1] : '');
      if (parsed.error) return { ok: false, kind: 'syntax', line: lineNo, message: parsed.error };
      data[pendingArrayKey].push(parsed.value);
      continue;
    }
    if (/^\s/.test(raw)) {
      return { ok: false, kind: 'syntax', line: lineNo, message: '不支持缩进的嵌套对象或多行文本' };
    }
    const keyMatch = raw.match(FRONTMATTER_KEY);
    if (!keyMatch) {
      return { ok: false, kind: 'syntax', line: lineNo, message: `无法解析这一行：${raw.slice(0, 32)}` };
    }
    const key = keyMatch[1];
    const rest = keyMatch[2].trim();
    if (seen.has(key)) {
      return { ok: false, kind: 'syntax', line: lineNo, message: `键 ${key} 重复了` };
    }
    seen.add(key);
    if (rest === '') {
      data[key] = [];
      pendingArrayKey = key;
      continue;
    }
    pendingArrayKey = null;
    if (rest.startsWith('[')) {
      const parsed = parseInlineArray(rest);
      if (parsed.error) return { ok: false, kind: 'syntax', line: lineNo, message: parsed.error };
      data[key] = parsed.value;
    } else {
      const parsed = parseScalar(rest);
      if (parsed.error) return { ok: false, kind: 'syntax', line: lineNo, message: parsed.error };
      data[key] = parsed.value;
    }
  }
  const body = lines.slice(close + 1).join('\n');
  return { ok: true, data, body, bodyLine: close + 2 };
}

export function frontmatterValueText(value) {
  if (Array.isArray(value)) return value.join(', ');
  return value === null || value === undefined ? '' : String(value);
}

function splitLinesWithOffsets(text) {
  const rows = [];
  let pos = 0;
  while (pos <= text.length) {
    const nl = text.indexOf('\n', pos);
    if (nl === -1) {
      const line = text.slice(pos);
      rows.push({ start: pos, next: text.length, end: pos + line.length, text: line.endsWith('\r') ? line.slice(0, -1) : line });
      break;
    }
    const line = text.slice(pos, nl);
    rows.push({ start: pos, next: nl + 1, end: nl, text: line.endsWith('\r') ? line.slice(0, -1) : line });
    pos = nl + 1;
    if (pos === text.length) break;
  }
  return rows;
}

export function findAutoBlocks(text) {
  const rows = splitLinesWithOffsets(text);
  const blocks = new Map();
  let fence = null;
  let open = null;
  for (const row of rows) {
    const trimmed = row.text.trim();
    const fenceMatch = trimmed.match(/^(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = { char: marker, len: fenceMatch[1].length };
      else if (fence.char === marker && fenceMatch[1].length >= fence.len) fence = null;
      continue;
    }
    if (fence) continue;
    if (!trimmed.includes('ws:auto:')) continue;
    const begin = trimmed.match(/^<!--\s*ws:auto:begin:([A-Za-z0-9_-]+)\s*-->$/);
    const end = trimmed.match(/^<!--\s*ws:auto:end:([A-Za-z0-9_-]+)\s*-->$/);
    if (!begin && !end) {
      return { ok: false, blocks, message: `第 ${rows.indexOf(row) + 1} 行的自动块标记不合法` };
    }
    if (begin) {
      if (open) return { ok: false, blocks, message: `第 ${rows.indexOf(row) + 1} 行出现嵌套的自动块 ${begin[1]}` };
      if (blocks.has(begin[1])) return { ok: false, blocks, message: `自动块 ${begin[1]} 出现了不止一对` };
      open = { name: begin[1], beginStart: row.start, beginEnd: row.end, innerStart: row.next, line: rows.indexOf(row) + 1 };
    } else {
      if (!open) return { ok: false, blocks, message: `第 ${rows.indexOf(row) + 1} 行有没有开头标记的自动块结束标记` };
      if (open.name !== end[1]) {
        return { ok: false, blocks, message: `第 ${rows.indexOf(row) + 1} 行自动块标记错配：begin:${open.name} 对上 end:${end[1]}` };
      }
      blocks.set(open.name, {
        name: open.name,
        beginStart: open.beginStart,
        beginEnd: open.beginEnd,
        innerStart: open.innerStart,
        innerEnd: row.start,
        endStart: row.start,
        endEnd: row.end
      });
      open = null;
    }
  }
  if (open) return { ok: false, blocks, message: `自动块 ${open.name} 只有开头标记，缺少结束标记` };
  return { ok: true, blocks };
}

export function getAutoBlockInner(text, name) {
  const result = findAutoBlocks(text);
  if (!result.ok) return { ok: false, message: result.message };
  const block = result.blocks.get(name);
  if (!block) return { ok: false, message: `找不到自动块 ${name}` };
  return { ok: true, inner: text.slice(block.innerStart, block.innerEnd) };
}

export function replaceAutoBlock(text, name, inner) {
  const result = findAutoBlocks(text);
  if (!result.ok) return { ok: false, message: result.message };
  const block = result.blocks.get(name);
  if (!block) return { ok: false, message: `找不到自动块 ${name}（需要一对 ws:auto:begin:${name} / ws:auto:end:${name} 标记）` };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const normalizedInner = String(inner).replace(/\r\n/g, '\n').split('\n').join(eol);
  const nextText = text.slice(0, block.innerStart) + normalizedInner + (normalizedInner.endsWith(eol) || normalizedInner === '' ? '' : eol) + text.slice(block.innerEnd);
  return { ok: true, text: nextText, changed: nextText !== text };
}

export function stripCodeForLinks(text) {
  const rows = splitLinesWithOffsets(text);
  const kept = [];
  let fence = null;
  for (const row of rows) {
    const trimmed = row.text.trim();
    const fenceMatch = trimmed.match(/^(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = { char: marker, len: fenceMatch[1].length };
      else if (fence.char === marker && fenceMatch[1].length >= fence.len) fence = null;
      continue;
    }
    if (fence) continue;
    kept.push({ text: row.text.replace(/`[^`\n]*`/g, ''), line: rows.indexOf(row) + 1 });
  }
  return kept;
}

export function findMarkdownLinks(text) {
  const links = [];
  for (const row of stripCodeForLinks(text)) {
    const re = /!?\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;
    let match;
    while ((match = re.exec(row.text)) !== null) {
      let target = match[1];
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
      links.push({ target, line: row.line });
    }
  }
  return links;
}

export function checkMarkdownLinks(root, relFiles) {
  const findings = [];
  const rootAbs = path.resolve(root);
  for (const rel of relFiles) {
    let text;
    try {
      text = fs.readFileSync(resolveInside(rootAbs, rel), 'utf8');
    } catch {
      continue;
    }
    for (const link of findMarkdownLinks(text)) {
      const rawTarget = link.target.trim();
      if (rawTarget === '' || rawTarget.startsWith('#') || rawTarget.startsWith('//')) continue;
      if (/^[A-Za-z]:[\\/]/.test(rawTarget) || rawTarget.startsWith('/') || rawTarget.startsWith('\\')) {
        findings.push({ code: 'link-absolute', path: rel, line: link.line, message: `链接用了绝对路径：${rawTarget}` });
        continue;
      }
      if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawTarget)) continue;
      const clean = rawTarget.split('#')[0].split('?')[0];
      if (clean === '') continue;
      let decoded = clean;
      try {
        decoded = decodeURIComponent(clean);
      } catch { /* 保持原样，等存在性检查报错 */ }
      const targetAbs = path.resolve(path.dirname(resolveInside(rootAbs, rel)), decoded);
      const relCheck = path.relative(rootAbs, targetAbs);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        findings.push({ code: 'link-outside', path: rel, line: link.line, message: `链接跳出了工作区：${rawTarget}` });
        continue;
      }
      if (!fs.existsSync(targetAbs)) {
        findings.push({ code: 'link-broken', path: rel, line: link.line, message: `链接指向的文件不存在：${rawTarget}` });
      }
    }
  }
  return findings;
}
