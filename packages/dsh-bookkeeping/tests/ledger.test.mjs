// 账本主链路（真实 SQLite，走 better-sqlite3）。
// 防的是「对外可用、对内算错」：金额落库、自动分类、预算预警、汇总口径、
// 导出内容——这些错了不会报错，只会悄悄给出一份错账。所以这里用真库跑完整流程。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SRC = (f) => new URL(`../dist/src/${f}`, import.meta.url).href;
const { BookkeepingStore } = await import(SRC('store.js'));
const { Ledger } = await import(SRC('ledger.js'));
const { LedgerError } = await import(SRC('types.js'));

const NOW = new Date(2026, 7, 17, 12, 0, 0); // 2026-08-17 周一
const isLedgerError = (e) => e instanceof LedgerError;

/** 每个用例一个独立临时库，结束就清干净（只删自己刚建的东西）。 */
function fresh(t, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bk-test-'));
  const store = new BookkeepingStore(dir);
  const handles = [store];
  const ledger = new Ledger({ store, now: () => NOW, ...opts });
  t.after(() => {
    // 先倒序关掉所有句柄（Windows 上库文件还开着时 rmSync 会 EPERM），再删目录
    for (const s of handles.reverse()) {
      try { s.close(); } catch { /* already closed */ }
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store, ledger, handles };
}

test('add：支出落库，金额转分、自动分类、日期默认今天', (t) => {
  const { ledger } = fresh(t);
  const r = ledger.add({ amountText: '35', remark: '午饭' });
  assert.equal(r.entry.amountCents, 3500);
  assert.equal(r.entry.currency, 'CNY');
  assert.equal(r.entry.type, 'expense');
  assert.equal(r.entry.category, '餐饮');
  assert.equal(r.entry.date, '2026-08-17');
  assert.equal(r.autoCategory, true);
  assert.deepEqual(r.warnings, []);
  assert.ok(r.entry.id > 0);
});

test('add：收入类关键词反推 type（没说收支也能记对）', (t) => {
  const { ledger } = fresh(t);
  const r = ledger.add({ amountText: '8000', remark: '工资' });
  assert.equal(r.entry.type, 'income');
  assert.equal(r.entry.category, '收入');
  assert.equal(r.entry.amountCents, 800000);
});

test('add：显式分类/标签/币种，不再自动分类', (t) => {
  const { ledger } = fresh(t);
  const r = ledger.add({
    amountText: '$35.99', remark: '午饭', category: '工作餐', tags: [' 外卖 ', '外卖', ''],
    type: 'expense',
  });
  assert.equal(r.autoCategory, false);
  assert.equal(r.entry.category, '工作餐');
  assert.equal(r.entry.currency, 'USD');
  // 标签：去空白、去重、丢空串
  assert.deepEqual(r.entry.tags, ['外卖']);
});

test('add：自然语言日期落到正确的那天', (t) => {
  const { ledger } = fresh(t);
  assert.equal(ledger.add({ amountText: '1', remark: 'x', date: '昨天' }).entry.date, '2026-08-16');
  assert.equal(ledger.add({ amountText: '2', remark: 'x', date: '上个月' }).entry.date, '2026-07-17');
  assert.equal(ledger.add({ amountText: '3', remark: 'x', date: '2026-01-05' }).entry.date, '2026-01-05');
});

test('add：错误输入抛 LedgerError，且不会写脏账本', (t) => {
  const { ledger } = fresh(t);
  assert.throws(() => ledger.add({ amountText: 'abc', remark: 'x' }), isLedgerError);
  assert.throws(() => ledger.add({ amountText: '0', remark: 'x' }), isLedgerError);
  assert.throws(() => ledger.add({ amountText: '10', type: 'transfer', remark: 'x' }), /Invalid type/, isLedgerError);
  assert.throws(() => ledger.add({ amountText: '10', date: '瞎写的', remark: 'x' }), /Invalid date/, isLedgerError);
  assert.equal(ledger.list().entries.length, 0, '校验失败前不能先落库');
});

test('add：maxUnits 上限对单笔生效', (t) => {
  const { ledger } = fresh(t, { maxUnits: 100 });
  assert.throws(() => ledger.add({ amountText: '101', remark: 'x' }), /maximum of 100/, isLedgerError);
  assert.equal(ledger.add({ amountText: '100', remark: 'x' }).entry.amountCents, 10000);
});

test('预算：接近与超支各给一条预警，收入不进支出预算', (t) => {
  const { ledger } = fresh(t);
  ledger.setBudget({ month: '2026-08', category: '餐饮', amountText: '1000' });

  const near = ledger.add({ amountText: '900', remark: '午饭' });
  assert.equal(near.warnings.length, 1);
  assert.match(near.warnings[0], /near budget limit/);
  assert.match(near.warnings[0], /90%/);

  const over = ledger.add({ amountText: '200', remark: '晚饭' });
  assert.match(over.warnings[0], /over budget/);
  assert.match(over.warnings[0], /¥1,100\.00/);

  // 收入不占用支出预算（不加不算）
  const income = ledger.add({ amountText: '500', remark: '工资' });
  assert.deepEqual(income.warnings, []);
});

test('预算：没配预算时不报警，check 结果为空', (t) => {
  const { ledger } = fresh(t);
  const r = ledger.add({ amountText: '99999', remark: '午饭' });
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(ledger.budgetStatus('2026-08', '餐饮'), []);
});

test('预算：金额 "0" 删除预算，重复删除不报错', (t) => {
  const { ledger } = fresh(t);
  ledger.setBudget({ month: '2026-08', category: '餐饮', amountText: '500' });
  assert.equal(ledger.budgets('2026-08').length, 1);
  const del = ledger.setBudget({ month: '2026-08', category: '餐饮', amountText: '0' });
  assert.deepEqual(del, { row: null, removed: true });
  assert.equal(ledger.budgets('2026-08').length, 0);
});

test('list：按月份/类型/分类过滤，totals 与过滤结果一致', (t) => {
  const { ledger } = fresh(t);
  ledger.add({ amountText: '30', remark: '午饭' });
  ledger.add({ amountText: '20', remark: '打车' });
  ledger.add({ amountText: '500', remark: '工资' });
  ledger.add({ amountText: '10', remark: '上个月的午饭', date: '上个月' });

  const aug = ledger.list({ month: '2026-08' });
  assert.equal(aug.entries.length, 3);
  assert.equal(aug.totals.expenseCents, 5000);
  assert.equal(aug.totals.incomeCents, 50000);
  assert.equal(aug.totals.count, 3);

  const expenseOnly = ledger.list({ month: '2026-08', type: 'expense' });
  assert.equal(expenseOnly.entries.length, 2);
  assert.equal(expenseOnly.totals.incomeCents, 0);

  const food = ledger.list({ category: '餐饮' });
  assert.equal(food.entries.length, 2);
  assert.ok(food.entries.every((e) => e.category === '餐饮'));

  assert.equal(ledger.list({ month: '2026-07' }).entries.length, 1);
  // 非法月份要拦，不能静默返回空
  assert.throws(() => ledger.list({ month: '2026-13' }), isLedgerError);
});

test('remove：删存在的返回 true，再删返回 false', (t) => {
  const { ledger } = fresh(t);
  const { entry } = ledger.add({ amountText: '10', remark: 'x' });
  assert.equal(ledger.remove(entry.id), true);
  assert.equal(ledger.remove(entry.id), false);
  assert.equal(ledger.list().entries.length, 0);
});

test('report：daily/monthly/category 的汇总口径', (t) => {
  const { ledger } = fresh(t);
  ledger.add({ amountText: '30', remark: '午饭' });
  ledger.add({ amountText: '10', remark: '打车' });
  ledger.add({ amountText: '100', remark: '工资' });
  ledger.add({ amountText: '50', remark: '7月的午饭', date: '2026-07-10' });

  const daily = ledger.report('daily', { month: '2026-08' });
  assert.equal(daily.rows.length, 1);
  assert.deepEqual(daily.rows[0], { date: '2026-08-17', expenseCents: 4000, incomeCents: 10000, count: 3 });

  const monthly = ledger.report('monthly');
  assert.equal(monthly.rows.length, 2);
  assert.deepEqual(monthly.rows[1], {
    month: '2026-08', expenseCents: 4000, incomeCents: 10000, netCents: 6000, count: 3,
  });

  // 分类汇总：金额降序 + share 之和为 1
  const byCat = ledger.report('category');
  const cats = byCat.rows.map((r) => r.category);
  assert.equal(cats[0], '收入');
  const amountCents = byCat.rows.map((r) => r.amountCents);
  assert.deepEqual(amountCents, [...amountCents].sort((a, b) => b - a));
  const shareSum = byCat.rows.reduce((a, r) => a + r.share, 0);
  assert.ok(Math.abs(shareSum - 1) < 1e-9, 'share 之和必须是 1');

  // 不认识的报表类型要报错
  assert.throws(() => ledger.report('weekly'), /Invalid report kind/, isLedgerError);
});

test('report：trend 零填充空月份，months 参数有边界', (t) => {
  const { ledger } = fresh(t);
  ledger.add({ amountText: '30', remark: '午饭' });
  ledger.add({ amountText: '50', remark: '6月的午饭', date: '2026-06-10' });

  const rows = ledger.report('trend', { months: 3 }).rows;
  assert.deepEqual(rows.map((r) => r.month), ['2026-06', '2026-07', '2026-08']);
  assert.equal(rows[0].expenseCents, 5000);
  assert.equal(rows[1].expenseCents, 0, '空月份要补 0 而不是断档');
  assert.equal(rows[2].expenseCents, 3000);

  assert.throws(() => ledger.report('trend', { months: 0 }), /Invalid months/, isLedgerError);
  assert.throws(() => ledger.report('trend', { months: 1.5 }), /Invalid months/, isLedgerError);
});

test('export：CSV 带 BOM、行数正确、公式注入被转义', (t) => {
  const { ledger, dir } = fresh(t);
  ledger.add({ amountText: '35', remark: '午饭, 加"蛋"' });
  ledger.add({ amountText: '1', remark: '=cmd|calc' });

  const out = join(dir, 'exports');
  const res = ledger.exportEntries({}, 'csv', out);
  assert.equal(res.count, 2);
  assert.equal(res.format, 'csv');
  assert.ok(existsSync(res.path));

  const text = readFileSync(res.path, 'utf8');
  assert.ok(text.startsWith('\uFEFF'), 'Excel 打开中文需要 BOM');
  const lines = text.split('\n').filter((l) => l.length > 0);
  assert.equal(lines.length, 3, '表头 + 2 行');
  assert.match(lines[0], /^﻿?id,date,type,category,remark,tags,currency,amount$/);
  // 逗号与引号进引号内并翻倍；= 开头的备注必须被包起来，否则表格软件会当公式执行
  assert.match(text, /"午饭, 加""蛋"""/);
  assert.match(text, /"=cmd\|calc"/);
  assert.throws(() => ledger.exportEntries({}, 'xlsx', out), /Invalid export format/, isLedgerError);
});

test('规则：自定义规则改走向，删掉后回落到内置', (t) => {
  const { ledger } = fresh(t);
  // 没有规则时 "咖啡豆" 靠内置的 "咖啡" 落到餐饮
  assert.deepEqual(ledger.categorize('咖啡豆'), { category: '餐饮', matched: true, keyword: '咖啡' });

  ledger.addRule('咖啡豆', '购物');
  assert.deepEqual(ledger.categorize('咖啡豆'), { category: '购物', matched: true, keyword: '咖啡豆' });
  assert.equal(ledger.add({ amountText: '30', remark: '咖啡豆' }).entry.category, '购物');

  assert.equal(ledger.removeRule('  咖啡豆 '), true, '删除要按同样规则规范化');
  assert.equal(ledger.categorize('咖啡豆').category, '餐饮');
  assert.throws(() => ledger.addRule('   ', '购物'), /keyword is empty/, isLedgerError);
});

test('store：条目与规则在重开数据库后仍然在（真的落盘）', (t) => {
  const { dir, store, ledger, handles } = fresh(t);
  ledger.add({ amountText: '35', remark: '午饭' });
  ledger.addRule('咖啡豆', '购物');
  store.close();
  handles.length = 0; // 已经手动关过，别在 after 里重复关

  const reopened = new BookkeepingStore(dir);
  handles.push(reopened);
  const entries = reopened.listEntries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].amountCents, 3500);
  assert.deepEqual(entries[0].tags, []);
  assert.equal(reopened.listRules().length, 1);
  assert.equal(reopened.listRules()[0].keyword, '咖啡豆');
});

// 2026-12-03：传进来的不是对象时，原来会在 input.amountText 处直接抛原生
// TypeError（Cannot read properties of null）。调用方按 LedgerError 兜的那层
// 接不住，用户看到的是「程序崩了」而不是「你漏填了金额」。
// 这两条钉住「形状错也走同一条错误通道」。
test('add：传 null / undefined / 数字 / 字符串 / 数组都抛 LedgerError', (t) => {
  const { ledger } = fresh(t);
  for (const bad of [null, undefined, 42, 'x', []]) {
    assert.throws(() => ledger.add(bad), isLedgerError, String(bad));
  }
});

test('setBudget：传 null / undefined / 数字 / 字符串 / 数组都抛 LedgerError', (t) => {
  const { ledger } = fresh(t);
  for (const bad of [null, undefined, 42, 'x', []]) {
    assert.throws(() => ledger.setBudget(bad), isLedgerError, String(bad));
  }
});