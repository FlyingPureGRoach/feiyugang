import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  WorkspaceError, fail, errorMessage
} from './errors.mjs';
import {
  atomicWriteFile, resolveInside, walkFiles, sha256, exists, isFile, relFrom,
  copyFileBackedUp, stampForBackup, assertSafeRel
} from './fs-safe.mjs';
import {
  parseFrontmatter, findAutoBlocks, getAutoBlockInner, replaceAutoBlock, checkMarkdownLinks
} from './markdown.mjs';
import { KIT_DIR, loadConfig, buildInitialConfig, providerAvailable, kitVersion } from './config.mjs';
import {
  collectWatchFiles, snapshotWatch, generatedIndexPaths, newestSourceMtime, mapDiff
} from './watch.mjs';
import { listEvents, countEventFilesByMonth } from './events.mjs';

export const KNOWLEDGE_STATUS = Object.freeze(['active', 'draft', 'archived', 'unverified']);
export const DECISION_STATUS = Object.freeze(['active', 'superseded', 'archived']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function charCount(text) {
  return [...String(text)].length;
}

function isValidDate(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

function normalizeEol(text) {
  return String(text).replace(/\r\n/g, '\n');
}

function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function hasModule(config, id) {
  return config.modules.includes(id);
}

function readTextIfExists(abs) {
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

// ---------- 知识叶子与决策 ----------

export function parseKnowledgeEntries(ctx) {
  const config = ctx.config;
  const baseRel = config.paths.knowledge;
  const baseAbs = resolveInside(ctx.root, baseRel);
  if (!fs.existsSync(baseAbs)) return [];
  const indexRel = `${baseRel}/index.md`;
  const entries = [];
  for (const rel of walkFiles(ctx.root, baseRel, { skipDirs: new Set(['_archive']) })) {
    if (!rel.endsWith('.md')) continue;
    if (rel.split('/').some((part) => part.startsWith('_archive'))) continue;
    const fullRel = `${baseRel}/${rel}`;
    if (fullRel === indexRel) continue;
    const abs = resolveInside(ctx.root, fullRel);
    const text = readTextIfExists(abs) ?? '';
    const stem = path.posix.basename(rel, '.md');
    const fm = parseFrontmatter(text);
    if (!fm.ok) {
      entries.push({
        path: fullRel, rel, stem, valid: false,
        problems: [`${fm.message}${fm.line ? `（第 ${fm.line} 行）` : ''}`],
        id: stem, title: stem, when: [], status: 'unverified', reviewBy: ''
      });
      continue;
    }
    const data = fm.data;
    const problems = [];
    const id = typeof data.id === 'string' ? data.id.trim() : '';
    if (!id) problems.push('缺少 id（需要一个非空字符串）');
    const title = typeof data.title === 'string' ? data.title.trim() : '';
    if (!title) problems.push('缺少 title（需要一个非空字符串）');
    let when = [];
    if (typeof data.when === 'string' && data.when.trim() !== '') when = [data.when.trim()];
    else if (Array.isArray(data.when) && data.when.length > 0 && data.when.every((x) => typeof x === 'string' && x.trim() !== '')) {
      when = data.when.map((x) => x.trim());
    } else problems.push('when 必须是一条文字或一组非空文字');
    if (!KNOWLEDGE_STATUS.includes(data.status)) problems.push(`status 必须是 ${KNOWLEDGE_STATUS.join(' / ')} 之一`);
    if (!isValidDate(data.reviewBy)) problems.push('reviewBy 必须是 YYYY-MM-DD 格式的有效日期');
    entries.push({
      path: fullRel, rel, stem, valid: problems.length === 0, problems,
      id: id || stem, title: title || stem, when,
      status: typeof data.status === 'string' ? data.status : 'unverified',
      reviewBy: typeof data.reviewBy === 'string' ? data.reviewBy : '',
      data
    });
  }
  return entries;
}

export function parseDecisionEntries(ctx) {
  const config = ctx.config;
  const baseRel = config.paths.decisions;
  const baseAbs = resolveInside(ctx.root, baseRel);
  if (!fs.existsSync(baseAbs)) return [];
  const indexRel = `${baseRel}/index.md`;
  const entries = [];
  for (const rel of walkFiles(ctx.root, baseRel, { skipDirs: new Set(['_archive']) })) {
    if (!rel.endsWith('.md')) continue;
    if (rel.split('/').some((part) => part.startsWith('_archive'))) continue;
    const fullRel = `${baseRel}/${rel}`;
    if (fullRel === indexRel) continue;
    const abs = resolveInside(ctx.root, fullRel);
    const text = readTextIfExists(abs) ?? '';
    const stem = path.posix.basename(rel, '.md');
    const fm = parseFrontmatter(text);
    if (!fm.ok) {
      entries.push({
        path: fullRel, rel, stem, valid: false,
        problems: [`${fm.message}${fm.line ? `（第 ${fm.line} 行）` : ''}`],
        id: stem, title: stem, status: 'unverified', scope: '', date: '', supersedes: '', chars: charCount(text)
      });
      continue;
    }
    const data = fm.data;
    const problems = [];
    const id = typeof data.id === 'string' ? data.id.trim() : '';
    const heading = fm.body.split(/\r?\n/).map((line) => line.match(/^#\s+(.+)$/)?.[1]?.trim()).find(Boolean);
    const title = (typeof data.title === 'string' && data.title.trim()) || heading || stem;
    if (!DECISION_STATUS.includes(data.status)) problems.push(`status 必须是 ${DECISION_STATUS.join(' / ')} 之一`);
    if (typeof data.scope !== 'string' || data.scope.trim() === '') problems.push('缺少 scope（需要一个非空字符串）');
    if (!isValidDate(data.date)) problems.push('date 必须是 YYYY-MM-DD 格式的有效日期');
    entries.push({
      path: fullRel, rel, stem, valid: problems.length === 0, problems,
      id: id || stem, title, status: typeof data.status === 'string' ? data.status : 'unverified',
      scope: typeof data.scope === 'string' ? data.scope.trim() : '',
      date: typeof data.date === 'string' ? data.date : '',
      supersedes: typeof data.supersedes === 'string' ? data.supersedes : '',
      chars: charCount(text), data
    });
  }
  return entries;
}

export function renderKnowledgeIndex(entries) {
  const good = entries.filter((entry) => entry.valid);
  const pending = entries.filter((entry) => !entry.valid);
  const lines = [
    '# 知识树索引',
    '',
    '> 由 workspace-kit 自动生成，别手改；改叶子 frontmatter 后重新生成。',
    '',
    `## 已登记（${good.length} 篇）`,
    ''
  ];
  if (good.length === 0) {
    lines.push('（暂无）');
  } else {
    lines.push('| ID | 标题 | 什么时候看 | 状态 | 复审日期 | 位置 |', '|---|---|---|---|---|---|');
    for (const entry of good) {
      lines.push(`| \`${escapeCell(entry.id)}\` | ${escapeCell(entry.title)} | ${escapeCell(entry.when.join('；'))} | ${escapeCell(entry.status)} | ${escapeCell(entry.reviewBy)} | [${escapeCell(entry.rel)}](<${entry.rel}>) |`);
    }
  }
  if (pending.length > 0) {
    lines.push('', `## 待整理（${pending.length} 篇）`, '');
    for (const entry of pending) {
      lines.push(`- [${escapeCell(entry.rel)}](<${entry.rel}>)：${escapeCell(entry.problems.join('；'))}`);
    }
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

export function renderDecisionIndex(entries) {
  const active = entries.filter((entry) => entry.valid && entry.status === 'active');
  const pending = entries.filter((entry) => !entry.valid);
  const lines = [
    '# 决策索引',
    '',
    '> 由 workspace-kit 自动生成，只列生效中的决定；改决策文件 frontmatter 后重新生成。',
    '',
    `## 生效中（${active.length} 条）`,
    ''
  ];
  if (active.length === 0) {
    lines.push('（暂无）');
  } else {
    lines.push('| ID | 决定 | 适用范围 | 日期 | 文件 |', '|---|---|---|---|---|');
    for (const entry of active) {
      lines.push(`| \`${escapeCell(entry.id)}\` | ${escapeCell(entry.title)} | ${escapeCell(entry.scope)} | ${escapeCell(entry.date)} | [${escapeCell(entry.rel)}](<${entry.rel}>) |`);
    }
  }
  if (pending.length > 0) {
    lines.push('', `## 待整理（${pending.length} 条）`, '');
    for (const entry of pending) {
      lines.push(`- [${escapeCell(entry.rel)}](<${entry.rel}>)：${escapeCell(entry.problems.join('；'))}`);
    }
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function expectedStatusInner(ctx, knowledgeEntries = null, decisionEntries = null) {
  let goodKnowledge = 0;
  let pendingKnowledge = 0;
  let activeDecisions = 0;
  if (hasModule(ctx.config, 'knowledge')) {
    const entries = knowledgeEntries || parseKnowledgeEntries(ctx);
    goodKnowledge = entries.filter((entry) => entry.valid).length;
    pendingKnowledge = entries.filter((entry) => !entry.valid).length;
  }
  if (hasModule(ctx.config, 'decisions')) {
    const entries = decisionEntries || parseDecisionEntries(ctx);
    activeDecisions = entries.filter((entry) => entry.valid && entry.status === 'active').length;
  }
  return `> 自动状态：生效决策 ${activeDecisions} 条｜知识叶子 ${goodKnowledge} 篇（待整理 ${pendingKnowledge} 篇）`;
}

// ---------- 生成物所有权清单 ----------

function manifestRel(config) {
  return `${config.paths.cache}/generated.json`;
}

function loadManifest(ctx) {
  const rel = manifestRel(ctx.config);
  const abs = resolveInside(ctx.root, rel);
  const raw = readTextIfExists(abs);
  if (raw === null) return { rel, manifest: { version: 1, files: {} }, existsOnDisk: false, malformed: false };
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed) || !isPlainObject(parsed.files)) throw new Error('缺少 files 对象');
    return { rel, manifest: { version: 1, files: { ...parsed.files } }, existsOnDisk: true, malformed: false };
  } catch (error) {
    return {
      rel, manifest: { version: 1, files: {} }, existsOnDisk: true, malformed: true,
      message: `生成物清单 ${rel} 损坏：${error.message}`
    };
  }
}

async function saveManifest(ctx, holder) {
  if (!holder.dirty) return;
  const abs = resolveInside(ctx.root, holder.rel);
  await atomicWriteFile(abs, `${JSON.stringify(holder.manifest, null, 2)}\n`);
  holder.dirty = false;
}

async function writeGeneratedOwned(ctx, holder, relInput, content, { adopt = false, stamp }) {
  const rel = assertSafeRel(relInput, '生成物路径');
  const abs = resolveInside(ctx.root, rel, '生成物路径');
  const desiredBuf = Buffer.from(content, 'utf8');
  const desiredHash = sha256(desiredBuf);
  let record = holder.manifest.files[rel];
  if (exists(abs)) {
    if (!isFile(abs)) fail('generated-conflict', `生成物目标不是普通文件：${rel}`, { path: rel, exitCode: 1 });
    const currentBuf = fs.readFileSync(abs);
    const currentHash = sha256(currentBuf);
    if (record === undefined) {
      // 配置里改了路径（比如把知识目录从 knowledge-trees 挪到 docs/kb）：
      // 文件被原样搬走时，内容哈希仍等于清单里某个旧路径的记录，且旧路径已不存在。
      // 只在这种能证明「是我们生成的那份」的情况下，把所有权跟到新路径；否则仍按冲突处理。
      const sameHashRecords = Object.keys(holder.manifest.files)
        .filter((oldRel) => oldRel !== rel && holder.manifest.files[oldRel] === currentHash);
      if (sameHashRecords.length === 1) {
        const oldRel = sameHashRecords[0];
        if (!exists(resolveInside(ctx.root, oldRel))) {
          delete holder.manifest.files[oldRel];
          holder.manifest.files[rel] = currentHash;
          holder.dirty = true;
          record = currentHash;
        }
      }
    }
    if (currentHash === desiredHash) {
      if (record !== currentHash) {
        holder.manifest.files[rel] = currentHash;
        holder.dirty = true;
        return { path: rel, action: 'unchanged', note: '内容一致，已登记所有权' };
      }
      return { path: rel, action: 'unchanged' };
    }
    if (record === currentHash) {
      await atomicWriteFile(abs, desiredBuf);
      holder.manifest.files[rel] = desiredHash;
      holder.dirty = true;
      return { path: rel, action: 'updated' };
    }
    if (record || adopt) {
      const backup = copyFileBackedUp(ctx.root, abs, `${ctx.config.paths.archive}/generated`, stamp);
      await atomicWriteFile(abs, desiredBuf);
      holder.manifest.files[rel] = desiredHash;
      holder.dirty = true;
      return { path: rel, action: record ? 'repaired' : 'adopted', backup };
    }
    fail('generated-conflict', `生成物 ${rel} 已存在、内容不同且没有所有权记录；为避免覆盖手写内容已停手。先备份或移走该文件，或确认后加 --adopt`, { path: rel, exitCode: 1 });
  }
  await atomicWriteFile(abs, desiredBuf);
  holder.manifest.files[rel] = desiredHash;
  holder.dirty = true;
  return { path: rel, action: 'created' };
}

// ---------- 内置模块 ----------

async function generateCore(ctx) {
  const handoffRel = ctx.config.paths.handoff;
  const abs = resolveInside(ctx.root, handoffRel);
  const text = readTextIfExists(abs);
  if (text === null) {
    return { findings: [{ code: 'missing-file', path: handoffRel, message: `缺少交接文件 ${handoffRel}` }] };
  }
  const inner = expectedStatusInner(ctx);
  const replaced = replaceAutoBlock(text, 'status', inner);
  if (!replaced.ok) {
    return { findings: [{ code: 'auto-block-malformed', path: handoffRel, message: replaced.message }] };
  }
  if (!replaced.changed) return { writes: [], findings: [] };
  return { writes: [{ path: handoffRel, content: replaced.text, kind: 'auto' }], findings: [] };
}

async function checkCore(ctx) {
  const findings = [];
  for (const key of ['agent', 'handoff']) {
    const rel = ctx.config.paths[key];
    if (!isFile(resolveInside(ctx.root, rel))) {
      findings.push({ code: 'missing-file', path: rel, message: `缺少必需文件 ${rel}` });
    }
  }
  const handoffRel = ctx.config.paths.handoff;
  const handoffAbs = resolveInside(ctx.root, handoffRel);
  const text = readTextIfExists(handoffAbs);
  if (text !== null) {
    const parsed = findAutoBlocks(text);
    if (!parsed.ok) {
      findings.push({ code: 'auto-block-malformed', path: handoffRel, message: parsed.message });
    } else if (!parsed.blocks.has('status')) {
      findings.push({ code: 'auto-block-missing', path: handoffRel, message: '交接文件里缺少 ws:auto:begin:status / end:status 自动块' });
    } else {
      const inner = getAutoBlockInner(text, 'status');
      if (!inner.ok) {
        findings.push({ code: 'auto-block-malformed', path: handoffRel, message: inner.message });
      } else if (normalizeEol(inner.inner).trim() !== expectedStatusInner(ctx)) {
        findings.push({ code: 'generated-out-of-date', path: handoffRel, message: '交接里的自动状态块过期，运行 generate 更新' });
      }
    }
  }
  return { findings };
}

async function checkLimits(ctx) {
  const findings = [];
  const limits = ctx.config.limits;
  for (const [key, limitKey, label] of [['agent', 'agentMaxChars', '入口规则文件'], ['handoff', 'handoffMaxChars', '交接文件']]) {
    const rel = ctx.config.paths[key];
    const abs = resolveInside(ctx.root, rel);
    if (!isFile(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
    const count = charCount(text);
    if (count > limits[limitKey]) {
      findings.push({ code: 'limit-exceeded', path: rel, message: `${label} ${rel} 有 ${count} 字符，超过上限 ${limits[limitKey]}；把细节挪到叶子文件并留下链接` });
    }
  }
  return { findings };
}

async function checkLinks(ctx) {
  const config = ctx.config;
  const files = new Set();
  for (const rel of [config.paths.agent, config.paths.handoff]) {
    if (isFile(resolveInside(ctx.root, rel))) files.add(rel);
  }
  for (const base of [config.paths.knowledge, config.paths.decisions]) {
    const abs = resolveInside(ctx.root, base);
    if (!fs.existsSync(abs)) continue;
    for (const rel of walkFiles(ctx.root, base, { skipDirs: new Set(['_archive']) })) {
      if (!rel.endsWith('.md')) continue;
      if (rel.split('/').some((part) => part.startsWith('_archive'))) continue;
      files.add(`${base}/${rel}`);
    }
  }
  return { findings: checkMarkdownLinks(ctx.root, [...files].sort()) };
}

async function generateKnowledge(ctx) {
  if (!hasModule(ctx.config, 'knowledge')) return { writes: [], findings: [] };
  const entries = parseKnowledgeEntries(ctx);
  return { writes: [{ path: `${ctx.config.paths.knowledge}/index.md`, content: renderKnowledgeIndex(entries), kind: 'generated' }], findings: [] };
}

async function checkKnowledge(ctx) {
  if (!hasModule(ctx.config, 'knowledge')) return { findings: [] };
  const findings = [];
  const entries = parseKnowledgeEntries(ctx);
  const seen = new Map();
  for (const entry of entries) {
    if (!entry.valid) {
      findings.push({ code: 'leaf-invalid', path: entry.path, message: `知识叶子元数据不完整或格式不对：${entry.problems.join('；')}` });
      continue;
    }
    if (seen.has(entry.id)) {
      findings.push({ code: 'leaf-duplicate-id', path: entry.path, message: `知识叶子 id 与 ${seen.get(entry.id)} 重复：${entry.id}` });
    } else {
      seen.set(entry.id, entry.path);
    }
  }
  const indexRel = `${ctx.config.paths.knowledge}/index.md`;
  const disk = readTextIfExists(resolveInside(ctx.root, indexRel));
  if (disk !== renderKnowledgeIndex(entries)) {
    findings.push({ code: 'generated-out-of-date', path: indexRel, message: `${indexRel} 不是最新生成结果（缺失、过期或被手改），运行 generate 更新` });
  }
  return { findings };
}

async function generateDecisions(ctx) {
  if (!hasModule(ctx.config, 'decisions')) return { writes: [], findings: [] };
  const entries = parseDecisionEntries(ctx);
  return { writes: [{ path: `${ctx.config.paths.decisions}/index.md`, content: renderDecisionIndex(entries), kind: 'generated' }], findings: [] };
}

async function checkDecisions(ctx) {
  if (!hasModule(ctx.config, 'decisions')) return { findings: [] };
  const findings = [];
  const entries = parseDecisionEntries(ctx);
  for (const entry of entries) {
    if (!entry.valid) {
      findings.push({ code: 'decision-invalid', path: entry.path, message: `决策文件元数据不完整或格式不对：${entry.problems.join('；')}` });
    }
  }
  const active = entries.filter((entry) => entry.valid && entry.status === 'active');
  const limits = ctx.config.limits;
  if (active.length > limits.activeDecisionMax) {
    findings.push({ code: 'decisions-active-limit', path: ctx.config.paths.decisions, message: `生效中的决策有 ${active.length} 条，超过上限 ${limits.activeDecisionMax}；归档旧决策或把已结束的改成 superseded/archived` });
  }
  const activeChars = active.reduce((sum, entry) => sum + entry.chars, 0);
  if (activeChars > limits.activeDecisionMaxChars) {
    findings.push({ code: 'decisions-active-chars', path: ctx.config.paths.decisions, message: `生效中的决策合计 ${activeChars} 字符，超过上限 ${limits.activeDecisionMaxChars}` });
  }
  const indexRel = `${ctx.config.paths.decisions}/index.md`;
  const disk = readTextIfExists(resolveInside(ctx.root, indexRel));
  if (disk !== renderDecisionIndex(entries)) {
    findings.push({ code: 'generated-out-of-date', path: indexRel, message: `${indexRel} 不是最新生成结果（缺失、过期或被手改），运行 generate 更新` });
  }
  return { findings };
}

const BUILTINS = {
  core: { id: 'core', apiVersion: 1, generate: generateCore, check: checkCore },
  links: { id: 'links', apiVersion: 1, check: checkLinks },
  limits: { id: 'limits', apiVersion: 1, check: checkLimits },
  knowledge: { id: 'knowledge', apiVersion: 1, generate: generateKnowledge, check: checkKnowledge },
  decisions: { id: 'decisions', apiVersion: 1, generate: generateDecisions, check: checkDecisions }
};

export function builtinModuleIds() {
  return Object.keys(BUILTINS);
}

export async function loadModules(ctx) {
  const loaded = [];
  const findings = [];
  for (const request of ctx.config.modules) {
    try {
      let mod = null;
      if (Object.hasOwn(BUILTINS, request)) {
        mod = BUILTINS[request];
      } else if (request.includes('/') || request.includes('\\') || request.startsWith('.') || request.endsWith('.mjs')) {
        const abs = resolveInside(ctx.root, request, `模块 ${request}`);
        if (!fs.existsSync(abs)) {
          findings.push({ code: 'module-load-error', module: request, message: `本地模块不存在：${request}` });
          continue;
        }
        const imported = await import(pathToFileURL(abs).href);
        mod = imported.default && typeof imported.default === 'object' && (imported.default.id || imported.default.apiVersion)
          ? imported.default : imported;
      } else {
        findings.push({ code: 'module-unknown', module: request, message: `不认识的模块 ${request}（内置：${Object.keys(BUILTINS).join(' / ')}；本地模块请写相对路径）` });
        continue;
      }
      if (!mod || typeof mod !== 'object' || typeof mod.id !== 'string' || mod.apiVersion !== 1
        || (typeof mod.check !== 'function' && typeof mod.generate !== 'function')) {
        findings.push({ code: 'module-invalid', module: request, message: `模块 ${request} 接口不合法（需要 id、apiVersion: 1，以及 check/generate 函数）` });
        continue;
      }
      const requires = Array.isArray(mod.requires) ? mod.requires : [];
      loaded.push({ id: mod.id, request, mod, requires });
    } catch (error) {
      findings.push({ code: 'module-load-error', module: request, message: `模块 ${request} 加载失败：${error.message}` });
    }
  }
  return { loaded, findings };
}

function missingRequires(ctx, requires) {
  return requires.filter((name) => typeof name !== 'string' || !providerAvailable(ctx.config, name));
}

function normalizeModuleFindings(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(normalizeFinding).filter(Boolean);
  if (Array.isArray(raw.findings)) return raw.findings.map(normalizeFinding).filter(Boolean);
  return [];
}

function normalizeFinding(finding) {
  if (typeof finding === 'string') return { code: 'finding', message: finding };
  if (isPlainObject(finding)) {
    return {
      ...finding,
      code: typeof finding.code === 'string' ? finding.code : 'finding',
      message: typeof finding.message === 'string' ? finding.message : JSON.stringify(finding)
    };
  }
  return null;
}

// ---------- generate / verify ----------

export async function runGenerate(ctx, { adopt = false } = {}) {
  const holder = loadManifest(ctx);
  const findings = [];
  const results = [];
  const writesLog = [];
  if (holder.malformed) {
    findings.push({ code: 'manifest-malformed', path: holder.rel, message: holder.message });
  }
  const { loaded, findings: loadFindings } = await loadModules(ctx);
  for (const finding of loadFindings) {
    findings.push(finding);
    results.push({ id: finding.module || 'module', status: 'error', findings: [finding] });
  }
  const stamp = stampForBackup(ctx.now);
  for (const item of loaded) {
    const missing = missingRequires(ctx, item.requires);
    if (missing.length > 0) {
      results.push({ id: item.id, status: 'skipped', findings: [], skippedReason: `缺少 provider：${missing.join(', ')}` });
      continue;
    }
    if (typeof item.mod.generate !== 'function') {
      results.push({ id: item.id, status: 'pass', findings: [], note: '无生成步骤' });
      continue;
    }
    const result = { id: item.id, status: 'pass', findings: [] };
    let output;
    try {
      output = await item.mod.generate(ctx);
    } catch (error) {
      const finding = { code: 'module-generate-error', module: item.request, message: `模块 ${item.request} 生成时出错：${error.message}` };
      result.status = 'error';
      result.findings.push(finding);
      findings.push(finding);
      results.push(result);
      continue;
    }
    for (const rawFinding of normalizeModuleFindings(output)) {
      result.findings.push(rawFinding);
      findings.push(rawFinding);
      result.status = 'fail';
    }
    const writes = Array.isArray(output?.writes) ? output.writes : [];
    for (const write of writes) {
      if (!isPlainObject(write) || typeof write.path !== 'string' || typeof write.content !== 'string') {
        const finding = { code: 'module-bad-write', module: item.request, message: `模块 ${item.request} 返回了不合法的生成物（需要 path 和 content 字符串）` };
        result.findings.push(finding);
        findings.push(finding);
        result.status = 'fail';
        continue;
      }
      try {
        if (write.kind === 'auto') {
          const rel = assertSafeRel(write.path, '自动块文件路径');
          const abs = resolveInside(ctx.root, rel);
          const current = readTextIfExists(abs);
          if (current === write.content) {
            writesLog.push({ path: rel, action: 'unchanged' });
            continue;
          }
          let backup = null;
          if (current !== null) backup = copyFileBackedUp(ctx.root, abs, `${ctx.config.paths.archive}/auto`, stamp);
          await atomicWriteFile(abs, write.content);
          writesLog.push({ path: rel, action: current === null ? 'created' : 'updated-auto', backup });
        } else {
          const entry = await writeGeneratedOwned(ctx, holder, write.path, write.content, { adopt, stamp });
          writesLog.push(entry);
        }
      } catch (error) {
        const code = error instanceof WorkspaceError ? error.code : 'write-failed';
        const finding = { code, path: write.path, message: error instanceof WorkspaceError ? error.message : `写入 ${write.path} 失败：${error.message}` };
        result.findings.push(finding);
        findings.push(finding);
        result.status = 'fail';
        writesLog.push({ path: write.path, action: code === 'generated-conflict' ? 'conflict' : 'error' });
      }
    }
    results.push(result);
  }
  if (holder.dirty) {
    try {
      await saveManifest(ctx, holder);
    } catch (error) {
      const finding = { code: 'manifest-save-failed', path: holder.rel, message: `保存生成物清单失败：${error.message}` };
      findings.push(finding);
    }
  }
  const ok = findings.length === 0 && results.every((result) => result.status !== 'error' && result.status !== 'fail');
  return { ok, results, findings, writes: writesLog };
}

export async function runVerify(ctx) {
  const results = [];
  const findings = [];
  const { loaded, findings: loadFindings } = await loadModules(ctx);
  for (const finding of loadFindings) {
    findings.push(finding);
    results.push({ id: finding.module || 'module', status: 'error', findings: [finding] });
  }
  for (const item of loaded) {
    const missing = missingRequires(ctx, item.requires);
    if (missing.length > 0) {
      results.push({ id: item.id, status: 'skipped', findings: [], skippedReason: `缺少 provider：${missing.join(', ')}` });
      continue;
    }
    if (typeof item.mod.check !== 'function') {
      results.push({ id: item.id, status: 'pass', findings: [], note: '无校验步骤' });
      continue;
    }
    try {
      const output = await item.mod.check(ctx);
      const moduleFindings = normalizeModuleFindings(output);
      findings.push(...moduleFindings);
      results.push({ id: item.id, status: moduleFindings.length > 0 ? 'fail' : 'pass', findings: moduleFindings });
    } catch (error) {
      const finding = { code: 'module-check-error', module: item.request, message: `模块 ${item.request} 校验时出错：${error.message}` };
      findings.push(finding);
      results.push({ id: item.id, status: 'error', findings: [finding] });
    }
  }
  let ok = results.every((result) => result.status === 'pass') && findings.length === 0;
  let verifiedAt = null;
  if (ok) {
    verifiedAt = ctx.now.toISOString();
    const state = {
      schemaVersion: 1,
      verifiedAt,
      files: snapshotWatch(ctx.root, ctx.config).files
    };
    try {
      await atomicWriteFile(resolveInside(ctx.root, `${ctx.config.paths.cache}/state.json`, '校验快照路径'), `${JSON.stringify(state, null, 2)}\n`);
    } catch (error) {
      const finding = { code: 'state-save-failed', path: `${ctx.config.paths.cache}/state.json`, message: `保存校验快照失败：${error.message}` };
      findings.push(finding);
      ok = false;
      verifiedAt = null;
    }
  }
  return { ok, results, findings, verifiedAt };
}

// ---------- 归档（只移动，不删除） ----------

export async function runArchive(ctx, { eventsBefore = null, events = true, decisions = true } = {}) {
  const config = ctx.config;
  const before = eventsBefore || ctx.now.toISOString().slice(0, 7);
  if (typeof before !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(before)) {
    fail('bad-args', `--before 需要 YYYY-MM 格式的月份，收到：${eventsBefore}`);
  }
  const candidates = [];
  if (events) {
    const baseRel = config.paths.events;
    const baseAbs = resolveInside(ctx.root, baseRel);
    if (fs.existsSync(baseAbs)) {
      for (const streamDir of fs.readdirSync(baseAbs, { withFileTypes: true }).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
        const streamAbs = path.join(baseAbs, streamDir.name);
        for (const monthDir of fs.readdirSync(streamAbs, { withFileTypes: true }).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
          if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthDir.name) || monthDir.name >= before) continue;
          const monthAbs = path.join(streamAbs, monthDir.name);
          for (const rel of walkFiles(monthAbs, '', { maxFiles: 100000 })) {
            candidates.push({
              kind: 'event',
              from: `${baseRel}/${streamDir.name}/${monthDir.name}/${rel}`,
              to: `${config.paths.archive}/events/${streamDir.name}/${monthDir.name}/${rel}`
            });
          }
        }
      }
    }
  }
  if (decisions && hasModule(config, 'decisions')) {
    for (const entry of parseDecisionEntries(ctx)) {
      if (!entry.valid || entry.status === 'active') continue;
      candidates.push({
        kind: 'decision',
        from: entry.path,
        to: `${config.paths.decisions}/_archive/${entry.rel}`
      });
    }
  }
  const findings = [];
  const seenTargets = new Set();
  for (const item of candidates) {
    if (seenTargets.has(item.to)) {
      findings.push({ code: 'archive-conflict', path: item.to, message: `归档目标重复：${item.to}` });
      continue;
    }
    seenTargets.add(item.to);
    if (exists(resolveInside(ctx.root, item.to))) {
      findings.push({ code: 'archive-conflict', path: item.to, message: `归档目标已存在，拒绝覆盖：${item.to}` });
    }
  }
  if (findings.length > 0) return { ok: false, moved: [], findings, eventsBefore: before };
  const moved = [];
  for (const item of candidates) {
    try {
      const fromAbs = resolveInside(ctx.root, item.from);
      const toAbs = resolveInside(ctx.root, item.to);
      if (!isFile(fromAbs)) {
        findings.push({ code: 'archive-source-missing', path: item.from, message: `待归档文件不存在：${item.from}` });
        continue;
      }
      fs.mkdirSync(path.dirname(toAbs), { recursive: true });
      fs.renameSync(fromAbs, toAbs);
      moved.push(item);
    } catch (error) {
      findings.push({ code: 'archive-move-failed', path: item.from, message: `移动 ${item.from} 失败：${error.message}` });
    }
  }
  return { ok: findings.length === 0, moved, findings, eventsBefore: before };
}

// ---------- doctor ----------

function addWarning(list, seen, code, message, extra = {}) {
  const key = `${code}|${extra.path || ''}|${extra.line || ''}|${message}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push({ code, message, ...(extra.path ? { path: extra.path } : {}), ...(extra.line ? { line: extra.line } : {}) });
}

function readJsonCache(ctx, rel) {
  const abs = resolveInside(ctx.root, rel);
  const raw = readTextIfExists(abs);
  if (raw === null) return { state: 'missing' };
  try {
    return { state: 'ok', value: JSON.parse(raw) };
  } catch (error) {
    return { state: 'malformed', message: error.message };
  }
}

export async function runDoctor(ctx, { configWarnings = [] } = {}) {
  const warnings = [];
  const seen = new Set();
  const push = (code, message, extra = {}) => addWarning(warnings, seen, code, message, extra);
  for (const warning of configWarnings) push(warning.code, warning.message, warning);

  const config = ctx.config;
  const handoffRel = config.paths.handoff;
  const agentRel = config.paths.agent;

  // 模块装载问题只报告，不阻断其余检查
  const { loaded, findings: loadFindings } = await loadModules(ctx);
  for (const finding of loadFindings) push(finding.code, finding.message, { path: finding.module });
  for (const item of loaded) {
    const missing = missingRequires(ctx, item.requires);
    if (missing.length > 0) push('module-skipped', `模块 ${item.id} 跳过：缺少 provider ${missing.join(', ')}`, { path: item.request });
  }

  // 必需文件与自动块
  for (const rel of [agentRel, handoffRel]) {
    if (!isFile(resolveInside(ctx.root, rel))) push('missing-file', `缺少必需文件 ${rel}`, { path: rel });
  }
  const handoffAbs = resolveInside(ctx.root, handoffRel);
  const handoffText = readTextIfExists(handoffAbs);

  let knowledgeEntries = [];
  let decisionEntries = [];
  if (hasModule(config, 'knowledge')) {
    knowledgeEntries = parseKnowledgeEntries(ctx);
    for (const entry of knowledgeEntries) {
      if (!entry.valid) push('leaf-invalid', `知识叶子 ${entry.path} 待整理：${entry.problems.join('；')}`, { path: entry.path });
      else if (entry.reviewBy < ctx.today) push('knowledge-expired', `知识叶子 ${entry.path} 复审日期 ${entry.reviewBy} 已过（今天 ${ctx.today}）`, { path: entry.path });
    }
    const seenIds = new Map();
    for (const entry of knowledgeEntries.filter((e) => e.valid)) {
      if (seenIds.has(entry.id)) push('leaf-duplicate-id', `知识叶子 id ${entry.id} 重复：${entry.path} 与 ${seenIds.get(entry.id)}`, { path: entry.path });
      else seenIds.set(entry.id, entry.path);
    }
    const indexRel = `${config.paths.knowledge}/index.md`;
    const disk = readTextIfExists(resolveInside(ctx.root, indexRel));
    if (disk !== renderKnowledgeIndex(knowledgeEntries)) {
      push('generated-out-of-date', `知识索引 ${indexRel} 缺失、过期或被手改，运行 generate 重建`, { path: indexRel });
    }
  }

  if (hasModule(config, 'decisions')) {
    decisionEntries = parseDecisionEntries(ctx);
    for (const entry of decisionEntries) {
      if (!entry.valid) push('decision-invalid', `决策文件 ${entry.path} 待整理：${entry.problems.join('；')}`, { path: entry.path });
    }
    const active = decisionEntries.filter((entry) => entry.valid && entry.status === 'active');
    if (active.length > config.limits.activeDecisionMax) {
      push('decisions-active-limit', `生效中的决策有 ${active.length} 条，超过上限 ${config.limits.activeDecisionMax}`, { path: config.paths.decisions });
    }
    const activeChars = active.reduce((sum, entry) => sum + entry.chars, 0);
    if (activeChars > config.limits.activeDecisionMaxChars) {
      push('decisions-active-chars', `生效中的决策合计 ${activeChars} 字符，超过上限 ${config.limits.activeDecisionMaxChars}`, { path: config.paths.decisions });
    }
    const indexRel = `${config.paths.decisions}/index.md`;
    const disk = readTextIfExists(resolveInside(ctx.root, indexRel));
    if (disk !== renderDecisionIndex(decisionEntries)) {
      push('generated-out-of-date', `决策索引 ${indexRel} 缺失、过期或被手改，运行 generate 重建`, { path: indexRel });
    }
  }

  if (handoffText !== null) {
    const parsed = findAutoBlocks(handoffText);
    if (!parsed.ok) push('auto-block-malformed', `交接自动块标记有问题：${parsed.message}（generate 也会停手，先修复标记）`, { path: handoffRel });
    else if (!parsed.blocks.has('status')) push('auto-block-missing', '交接文件里缺少 ws:auto:begin:status / end:status 自动块', { path: handoffRel });
    else {
      const inner = getAutoBlockInner(handoffText, 'status');
      const expected = expectedStatusInner(ctx, knowledgeEntries, decisionEntries);
      if (!inner.ok || normalizeEol(inner.inner).trim() !== expected) {
        push('generated-out-of-date', '交接里的自动状态块过期或被手改，运行 generate 更新（标记外正文不会动）', { path: handoffRel });
      }
    }
  }

  // 坏事件文件与轮转
  const events = listEvents(ctx.root, config);
  for (const bad of events.malformed) {
    push('events-malformed', `流水事件文件有问题：${bad.message}（其他事件仍可读）`, { path: bad.path });
  }
  const eventCounts = countEventFilesByMonth(ctx.root, config);
  for (const [month, count] of Object.entries(eventCounts)) {
    if (count > config.limits.eventMonthMaxFiles) {
      push('events-rotation-due', `流水 ${month} 已有 ${count} 个事件文件，超过上限 ${config.limits.eventMonthMaxFiles}；该归档/轮转了`, { path: `${config.paths.events}/${month}` });
    }
  }

  // 受监视文件快照
  const watch = snapshotWatch(ctx.root, config);
  const handoffMtime = handoffText !== null ? fs.statSync(handoffAbs).mtimeMs : 0;
  if (handoffMtime > 0) {
    const late = Object.entries(watch.mtimes)
      .filter(([rel, mtime]) => rel !== handoffRel && mtime > handoffMtime)
      .map(([rel]) => rel);
    if (late.length > 0) {
      push('handoff-stale', `有 ${late.length} 个文件比 交接 更新，交接可能没跟上：${late.slice(0, 5).join(', ')}${late.length > 5 ? ' 等' : ''}`, { path: handoffRel });
    }
  }

  // 测试快照
  const testsRel = `${config.paths.cache}/tests.json`;
  const testsCache = readJsonCache(ctx, testsRel);
  if (testsCache.state === 'missing') {
    push('tests-missing', '还没有测试快照；跑完测试后用 ws event add tests tests.run 记录', { path: testsRel });
  } else if (testsCache.state === 'malformed') {
    push('tests-malformed', `测试快照不是合法 JSON：${testsCache.message}`, { path: testsRel });
  } else {
    const tests = testsCache.value;
    if (!isPlainObject(tests) || typeof tests.finishedAt !== 'string' || Number.isNaN(Date.parse(tests.finishedAt))) {
      push('tests-malformed', '测试快照缺少合法的 finishedAt 时间', { path: testsRel });
    } else {
      if (tests.exit !== 0 || (tests.failed ?? 0) > 0) {
        push('tests-failed', `最近一次测试没有通过（exit=${tests.exit}, failed=${tests.failed ?? 0}）`, { path: testsRel });
      }
      const changed = isPlainObject(tests.files) ? mapDiff(tests.files, watch.files) : null;
      if (changed && changed.length > 0) {
        push('tests-stale', `测试快照过期：${changed.length} 个受监视文件在测试后变了：${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ' 等' : ''}`, { path: testsRel });
      } else if (newestSourceMtime(watch.mtimes, config) > Date.parse(tests.finishedAt)) {
        push('tests-stale', '测试快照过期：有受监视文件比最近一次测试记录更新', { path: testsRel });
      }
    }
  }

  // 上次 verify 基线
  const stateCache = readJsonCache(ctx, `${config.paths.cache}/state.json`);
  if (stateCache.state === 'missing') {
    push('never-verified', '还没有成功校验记录，先运行 ws verify', { path: `${config.paths.cache}/state.json` });
  } else if (stateCache.state === 'malformed') {
    push('state-malformed', `校验快照不是合法 JSON：${stateCache.message}`, { path: `${config.paths.cache}/state.json` });
  } else if (!isPlainObject(stateCache.value) || !isPlainObject(stateCache.value.files)) {
    push('state-malformed', '校验快照缺少 files 基线', { path: `${config.paths.cache}/state.json` });
  } else {
    const changed = mapDiff(stateCache.value.files, watch.files);
    if (changed.length > 0) {
      push('unverified-changes', `自上次成功校验后有 ${changed.length} 个受监视文件改动/新增/删除：${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ' 等' : ''}`, { path: `${config.paths.cache}/state.json` });
    }
  }

  // 监视配置缺失路径
  for (const rel of config.watch) {
    if (!exists(resolveInside(ctx.root, rel))) push('watch-missing', `watch 配置里的路径不存在：${rel}`, { path: rel });
  }

  return { ok: warnings.length === 0, warnings };
}

export async function runDoctorWithoutConfig(root, error, configWarnings = []) {
  const warnings = [];
  const seen = new Set();
  const push = (code, message, extra = {}) => addWarning(warnings, seen, code, message, extra);
  if (error) {
    const where = [error.path, error.line ? `第 ${error.line} 行` : null].filter(Boolean).join(' ');
    push('config-invalid', `配置有问题${where ? `（${where}）` : ''}：${error.message}；下面先做能做的只读文件检查`, { path: error.path || 'workspace.json', line: error.line });
  }
  for (const warning of configWarnings) push(warning.code, warning.message, warning);
  for (const rel of ['AGENT.md', '交接.md']) {
    const abs = resolveInside(root, rel);
    if (!isFile(abs)) push('missing-file', `缺少必需文件 ${rel}`, { path: rel });
  }
  const files = ['AGENT.md', '交接.md'].filter((rel) => isFile(resolveInside(root, rel)));
  for (const finding of checkMarkdownLinks(root, files)) push(finding.code, finding.message, finding);
  return { ok: false, warnings };
}

// ---------- status / init ----------

export async function runStatus(ctx) {
  const config = ctx.config;
  const knowledge = hasModule(config, 'knowledge') ? parseKnowledgeEntries(ctx) : [];
  const decisions = hasModule(config, 'decisions') ? parseDecisionEntries(ctx) : [];
  const events = listEvents(ctx.root, config);
  const stateCache = readJsonCache(ctx, `${config.paths.cache}/state.json`);
  const testsCache = readJsonCache(ctx, `${config.paths.cache}/tests.json`);
  return {
    root: ctx.root,
    preset: config.preset,
    kitVersion: config.kitVersion,
    modules: config.modules,
    knowledge: {
      enabled: hasModule(config, 'knowledge'),
      valid: knowledge.filter((entry) => entry.valid).length,
      pending: knowledge.filter((entry) => !entry.valid).length
    },
    decisions: {
      enabled: hasModule(config, 'decisions'),
      active: decisions.filter((entry) => entry.valid && entry.status === 'active').length,
      pending: decisions.filter((entry) => !entry.valid).length
    },
    events: {
      valid: events.events.length,
      malformed: events.malformed.length
    },
    lastVerifiedAt: stateCache.state === 'ok' ? stateCache.value.verifiedAt || null : null,
    lastTests: testsCache.state === 'ok'
      ? { finishedAt: testsCache.value.finishedAt || null, exit: testsCache.value.exit ?? null, passed: testsCache.value.passed ?? null, failed: testsCache.value.failed ?? null }
      : null
  };
}

function templateAgent(name) {
  return [
    `# ${name} 工作区`,
    '',
    '## 入口',
    '',
    '- 开工先读 [交接.md](交接.md)，收工更新它。',
    '- 用 `node tools/workspace-kit/ws.mjs generate` 更新索引和自动状态块，用 `verify` / `doctor` 检查。',
    '- 手写事实只写一处；自动生成区别手改。',
    ''
  ].join('\n');
}

function templateHandoff() {
  return [
    '# 交接',
    '',
    '> 短交接：只写现在做到哪、下一步、不能碰的规矩和没解决的风险。自动状态块由 generate 维护，标记外手写。',
    '',
    '<!-- ws:auto:begin:status -->',
    '<!-- ws:auto:end:status -->',
    '',
    '## 当前进度',
    '',
    '- 工作区刚由 workspace-kit 初始化，还没有业务进展。',
    '',
    '## 下一步',
    '',
    '- 按真实任务补充交接，保持简短。',
    '',
    '## 已知风险',
    '',
    '- 暂无。',
    ''
  ].join('\n');
}

export async function initWorkspace({ target, preset = 'all', name = null, now = new Date() } = {}) {
  if (!target) fail('init-target-missing', '请给出要初始化的工作区目录');
  const targetAbs = path.resolve(target);
  const kitSource = KIT_DIR;
  if (targetAbs === kitSource) fail('init-target-self', '不能在 workspace-kit 自己的源码目录里直接初始化工作区');
  fs.mkdirSync(targetAbs, { recursive: true });
  const configAbs = path.join(targetAbs, 'workspace.json');
  const agentAbs = path.join(targetAbs, 'AGENT.md');
  const handoffAbs = path.join(targetAbs, '交接.md');
  if (exists(configAbs) || exists(agentAbs) || exists(handoffAbs)) {
    fail('init-target-busy', `目标目录已有 workspace.json / AGENT.md / 交接.md，拒绝覆盖：${targetAbs}`, { path: targetAbs, exitCode: 1 });
  }
  const destKit = path.join(targetAbs, 'tools', 'workspace-kit');
  if (exists(destKit)) {
    fail('init-target-busy', `目标目录已有 ${relFrom(targetAbs, destKit)}，拒绝覆盖`, { path: 'tools/workspace-kit', exitCode: 1 });
  }
  const workspaceName = name || path.basename(targetAbs);
  const config = buildInitialConfig(preset, { name: workspaceName });

  // 复制运行时（tests 是源码库的，不复制进业务工作区）
  fs.mkdirSync(destKit, { recursive: true });
  const copyEntries = ['ws.mjs', 'lib', 'presets', 'package.json', 'README.md'];
  for (const entry of copyEntries) {
    const src = path.join(kitSource, entry);
    if (!exists(src)) continue;
    fs.cpSync(src, path.join(destKit, entry), {
      recursive: true,
      filter: (source) => !source.includes(`${path.sep}tests${path.sep}`) && !source.endsWith(`${path.sep}tests`)
    });
  }
  await atomicWriteFile(configAbs, `${JSON.stringify(config, null, 2)}\n`);
  await atomicWriteFile(agentAbs, templateAgent(workspaceName));
  await atomicWriteFile(handoffAbs, templateHandoff());
  for (const key of ['knowledge', 'decisions']) {
    if (hasModule(config, key === 'knowledge' ? 'knowledge' : 'decisions')) {
      fs.mkdirSync(path.join(targetAbs, ...config.paths[key].split('/')), { recursive: true });
    }
  }
  const warnings = [];
  const loaded = loadConfig(targetAbs, { warnings });
  const ctx = { root: targetAbs, config: loaded.config, configWarnings: warnings, today: now.toISOString().slice(0, 10), now };
  const generated = await runGenerate(ctx);
  if (!generated.ok) {
    fail('init-generate-failed', `初始化后生成失败：${generated.findings.map((f) => f.message).join('；')}`, { exitCode: 1 });
  }
  return { target: targetAbs, config: loaded.config, generated, kitVersion: kitVersion() };
}
