#!/usr/bin/env node
import process from 'node:process';
import path from 'node:path';
import { WorkspaceError, errorMessage, fail } from './lib/errors.mjs';
import { loadConfig, loadConfigForDoctor, kitVersion, listPresets } from './lib/config.mjs';
import { parseDateOption, todayString, addEvent, listEvents } from './lib/events.mjs';
import {
  runGenerate, runVerify, runArchive, runDoctor, runDoctorWithoutConfig, runStatus, initWorkspace
} from './lib/engine.mjs';

const BOOLEAN_FLAGS = new Set(['adopt', 'json', 'help', 'version', 'no-events', 'no-decisions']);
const VALUE_FLAGS = new Set(['root', 'preset', 'name', 'now', 'actor', 'stream', 'before']);

function usage() {
  return `飞鱼港 · 通用工作区底座（workspace-kit ${kitVersion()}）

用法：node tools/workspace-kit/ws.mjs <命令> [参数]

命令：
  init [目录] --preset <minimal|code|doc|all> [--name 名字]
      在新的工作区里装上底座和 workspace.json（已有入口文件则拒绝覆盖）
  generate [--adopt]        生成索引、自动状态块和清单；手改过的生成物会先备份再重建
  verify                    按已启用的模块校验；通过后记下这次的文件基线
  doctor                    只读体检：漏整理、过期知识、漏更新交接/测试、坏配置/事件、漏校验
  event add <流水> <类型> [JSON内容] [--actor 名字]
      追加一条不可变事件文件（tests.run 会同时写测试快照）
  event list [--stream 流水]
  archive [--before YYYY-MM] [--no-events] [--no-decisions]
      只移动不删除：把该月份之前的事件移到归档区，把已失效决策移到 decisions/_archive/
  status                    看当前状态（只读）

通用参数：
  --root <目录>             工作区目录，默认当前目录
  --now <ISO时间或日期>     指定“现在”（测试/补记用）
  --json                    机器可读输出
  --help                    显示帮助
  --version                 显示版本

流水：${'tests / verify / handoff / version / repair / notes'}
事件类型：${'tests.run / verify.run / handoff.update / version.change / repair / note'}
退出码：0 正常；1 校验失败/有冲突/有提醒；2 用法、配置或环境错误。
`;
}

function parseArgs(argv) {
  const positional = [];
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (BOOLEAN_FLAGS.has(key)) {
      if (eq !== -1) fail('bad-args', `参数 --${key} 不需要值`);
      opts[key] = true;
      continue;
    }
    if (!VALUE_FLAGS.has(key)) fail('bad-args', `不认识的参数 --${key}`);
    let value;
    if (eq !== -1) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) fail('bad-args', `参数 --${key} 后面需要一个值`);
      i += 1;
    }
    opts[key] = value;
  }
  return { positional, opts };
}

function printFindings(findings) {
  for (const finding of findings) {
    const where = finding.path ? `${finding.path}${finding.line ? `:${finding.line}` : ''}：` : '';
    console.log(`  ✗ [${finding.code}] ${where}${finding.message}`);
  }
}

function statusText(status) {
  const lines = [
    `工作区：${status.root}`,
    `预设：${status.preset}（kit ${status.kitVersion}）｜模块：${status.modules.join(', ')}`,
    `知识树：${status.knowledge.enabled ? `${status.knowledge.valid} 篇已登记 / ${status.knowledge.pending} 篇待整理` : '未启用'}｜决策：${status.decisions.enabled ? `${status.decisions.active} 条生效 / ${status.decisions.pending} 条待整理` : '未启用'}`,
    `流水事件：${status.events.valid} 条有效 / ${status.events.malformed} 个坏文件`,
    `上次校验：${status.lastVerifiedAt || '还没有'}`,
    `上次测试：${status.lastTests ? `${status.lastTests.finishedAt}，exit=${status.lastTests.exit}，通过 ${status.lastTests.passed} / 失败 ${status.lastTests.failed}` : '还没有测试快照'}`
  ];
  return `${lines.join('\n')}\n`;
}

function makeCtx(root, opts, warnings = []) {
  const loaded = loadConfig(root, { warnings });
  const now = parseDateOption(opts.now);
  return { root: loaded.root, config: loaded.config, configWarnings: warnings, now, today: todayString(now) };
}

async function main() {
  const { positional, opts } = parseArgs(process.argv.slice(2));
  if (opts.version) {
    console.log(kitVersion());
    return 0;
  }
  if (opts.help || positional.length === 0) {
    console.log(usage());
    return positional.length === 0 && !opts.help ? 2 : 0;
  }
  const command = positional[0];
  const root = path.resolve(opts.root || process.cwd());

  if (command === 'init') {
    const target = positional[1] ? path.resolve(opts.root || process.cwd(), positional[1]) : root;
    const preset = opts.preset || 'all';
    if (!listPresets().includes(preset)) fail('preset-unknown', `没有名为 ${preset} 的预设（可选：${listPresets().join(' / ')}）`);
    const result = await initWorkspace({ target, preset, name: opts.name || null, now: parseDateOption(opts.now) });
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`✓ 已初始化 ${result.target}（预设 ${result.config.preset}，kit ${result.kitVersion}）`);
      for (const write of result.generated.writes) console.log(`  - ${write.action}：${write.path}`);
      console.log('下一步：补真实的 AGENT / 交接内容，再运行 verify、doctor。');
    }
    return 0;
  }

  if (command === 'generate') {
    const ctx = makeCtx(root, opts);
    const result = await runGenerate(ctx, { adopt: Boolean(opts.adopt) });
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else {
      for (const item of result.results) {
        if (item.status === 'skipped') console.log(`… [${item.id}] 跳过：${item.skippedReason}`);
        else if (item.status === 'error') console.log(`✗ [${item.id}] 生成出错`);
        else if (item.status === 'fail') console.log(`✗ [${item.id}] 生成时发现问题`);
        else console.log(`✓ [${item.id}]${item.note ? ` ${item.note}` : ''}`);
      }
      for (const write of result.writes) {
        const note = write.backup ? `（原文件备份到 ${write.backup}）` : (write.note ? `（${write.note}）` : '');
        console.log(`  生成物 ${write.path}：${write.action}${note}`);
      }
      printFindings(result.findings);
      console.log(result.ok ? '生成完成。' : `生成未完全成功：${result.findings.length} 个问题需要处理。`);
    }
    return result.ok ? 0 : 1;
  }

  if (command === 'verify') {
    const ctx = makeCtx(root, opts);
    const result = await runVerify(ctx);
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else {
      for (const item of result.results) {
        if (item.status === 'pass') console.log(`✓ [${item.id}]${item.note ? ` ${item.note}` : ''}`);
        else if (item.status === 'skipped') console.log(`… [${item.id}] 跳过：${item.skippedReason}`);
        else if (item.status === 'error') console.log(`✗ [${item.id}] 出错`);
        else console.log(`✗ [${item.id}] 未通过`);
      }
      printFindings(result.findings);
      const pass = result.results.filter((r) => r.status === 'pass').length;
      const skip = result.results.filter((r) => r.status === 'skipped').length;
      const failCount = result.results.filter((r) => r.status === 'fail').length;
      const errorCount = result.results.filter((r) => r.status === 'error').length;
      if (result.ok) console.log(`校验通过：${pass} 项通过${skip ? `，${skip} 项跳过` : ''}。`);
      else console.log(`校验未通过：${pass} 项通过 / ${failCount} 项失败 / ${skip} 项跳过 / ${errorCount} 项出错。跳过不等于通过。`);
    }
    return result.ok ? 0 : 1;
  }

  if (command === 'doctor') {
    const warnings = [];
    const loaded = loadConfigForDoctor(root);
    const now = parseDateOption(opts.now);
    let result;
    if (loaded.config) {
      // doctor 只读：保留 loadConfig 发现的未知字段等提示
      const ctx = { root: loaded.root, config: loaded.config, configWarnings: loaded.warnings, now, today: todayString(now) };
      result = await runDoctor(ctx, { configWarnings: loaded.warnings });
    } else {
      result = await runDoctorWithoutConfig(loaded.root, loaded.error, loaded.warnings);
    }
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else {
      if (result.warnings.length === 0) console.log('✓ 工作区健康，没有发现待整理或漏更新。');
      else {
        for (const warning of result.warnings) {
          const where = warning.path ? `${warning.path}${warning.line ? `:${warning.line}` : ''}：` : '';
          console.log(`⚠ [${warning.code}] ${where}${warning.message}`);
        }
        console.log(`发现 ${result.warnings.length} 条提醒（只读，没有改动任何文件；提醒不等于校验失败，逐条看）。`);
      }
    }
    return result.ok ? 0 : 1;
  }

  if (command === 'event') {
    const sub = positional[1];
    if (sub === 'add') {
      const stream = positional[2];
      const type = positional[3];
      if (!stream || !type) fail('bad-args', '用法：ws event add <流水> <类型> [JSON内容]');
      let payload = {};
      if (positional[4] !== undefined) {
        try {
          payload = JSON.parse(positional[4]);
        } catch (error) {
          fail('event-payload-invalid', `事件内容不是合法 JSON：${error.message}`);
        }
      }
      const ctx = makeCtx(root, opts);
      const result = await addEvent(root, ctx.config, { stream, type, payload, actor: opts.actor || 'cli', now: ctx.now });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`✓ 已追加事件：${result.file}`);
        if (result.snapshot) console.log(`  测试快照已更新：${result.snapshot}`);
      }
      return 0;
    }
    if (sub === 'list') {
      const ctx = makeCtx(root, opts);
      const result = listEvents(root, ctx.config, { stream: opts.stream || null });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else {
        for (const event of result.events) console.log(`${event.ts}  [${event.stream}/${event.type}]  ${event.id}  ${event._file}`);
        for (const bad of result.malformed) console.log(`⚠ [events-malformed] ${bad.path}：${bad.message}`);
        console.log(`共 ${result.events.length} 条有效事件，${result.malformed.length} 个坏文件。`);
      }
      return result.malformed.length > 0 ? 1 : 0;
    }
    fail('bad-args', '用法：ws event add <流水> <类型> [JSON内容] 或 ws event list [--stream 流水]');
  }

  if (command === 'status') {
    const ctx = makeCtx(root, opts);
    const status = await runStatus(ctx);
    if (opts.json) console.log(JSON.stringify(status, null, 2));
    else process.stdout.write(statusText(status));
    return 0;
  }

  if (command === 'archive') {
    const ctx = makeCtx(root, opts);
    const result = await runArchive(ctx, {
      eventsBefore: opts.before || null,
      events: !opts['no-events'],
      decisions: !opts['no-decisions']
    });
    const movedDecision = result.moved.some((item) => item.kind === 'decision');
    let regenerated = null;
    if (result.ok && movedDecision) {
      regenerated = await runGenerate(ctx, { adopt: false });
      if (!regenerated.ok) result.ok = false;
    }
    if (opts.json) console.log(JSON.stringify({ ...result, regenerated }, null, 2));
    else {
      for (const item of result.moved) console.log(`✓ 已归档（${item.kind === 'event' ? '事件' : '决策'}）：${item.from} → ${item.to}`);
      for (const finding of result.findings) console.log(`  ✗ [${finding.code}] ${finding.path ? `${finding.path}：` : ''}${finding.message}`);
      if (result.ok) console.log(result.moved.length > 0 ? `归档完成：移动 ${result.moved.length} 个文件（只移动，不删除）。` : '没有需要归档的内容。');
      else console.log(`归档未完成：发现 ${result.findings.length} 个问题；目标已存在的文件没有被覆盖。`);
    }
    return result.ok ? 0 : 1;
  }

  fail('bad-command', `不认识的命令：${command}（用 --help 查看用法）`);
  return 2;
}

main().then((code) => {
  process.exitCode = code;
}).catch((error) => {
  if (error instanceof WorkspaceError) {
    console.error(`✗ [${error.code}] ${errorMessage(error)}`);
    process.exitCode = error.exitCode ?? 2;
  } else {
    console.error(`✗ 未预期的错误：${error?.stack || error}`);
    process.exitCode = 2;
  }
});
