// 文本/文件输出层（纯函数，不需要数据库）。
// 防的是「账算对了、给人看的那份错了」：导出到 Excel 的 CSV 被公式注入、
// 汇总行口径跟明细不一致、空账本导出成一张坏表。这些是用户直接看到的产物。

import test from 'node:test';
import assert from 'node:assert/strict';

const fmt = await import(new URL('../dist/src/format.js', import.meta.url).href);
const exp = await import(new URL('../dist/src/export.js', import.meta.url).href);

const entry = (over = {}) => ({
  id: 12,
  amountCents: 3500,
  currency: 'CNY',
  type: 'expense',
  category: '餐饮',
  remark: '午饭',
  tags: ['外卖'],
  date: '2026-08-17',
  createdAt: '2026-08-17T04:00:00.000Z',
  ...over,
});

test('formatEntryLine：id / 日期 / 分类 / 收支符号 / 备注 / 标签都在', () => {
  assert.equal(fmt.formatEntryLine(entry(), { withId: true }), '#12 2026-08-17 餐饮 -¥35.00 午饭 [外卖]');
  assert.equal(fmt.formatEntryLine(entry(), { withId: false }), '2026-08-17 餐饮 -¥35.00 午饭 [外卖]');
  assert.equal(fmt.formatEntryLine(entry(), {}), '2026-08-17 餐饮 -¥35.00 午饭 [外卖]');
  // 收入用 +，标签为空时不出现空方括号
  assert.equal(
    fmt.formatEntryLine(entry({ type: 'income', category: '收入', amountCents: 800000, remark: '工资', tags: [] })),
    '2026-08-17 收入 +¥8,000.00 工资',
  );
});

test('formatList：空账本给一句人话，非空时尾行合计与明细条数一致', () => {
  assert.equal(fmt.formatList([], { expenseCents: 0, incomeCents: 0, count: 0 }), 'No entries found');
  const entries = [entry(), entry({ id: 13, amountCents: 500, category: '交通', remark: '打车', tags: [] })];
  const text = fmt.formatList(entries, { expenseCents: 4000, incomeCents: 0, count: 2 });
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[2], /^Total: expense ¥40\.00, income ¥0\.00, 2 entries$/);
});

test('formatDaily / formatMonthly / formatCategory / formatTrend：口径与空态', () => {
  assert.equal(fmt.formatDaily([]), 'No data for the period');
  assert.equal(fmt.formatMonthly([]), 'No data for the period');
  assert.equal(fmt.formatCategory([]), 'No data for the period');
  assert.equal(fmt.formatTrend([]), 'No data');

  assert.match(
    fmt.formatDaily([{ date: '2026-08-17', expenseCents: 4000, incomeCents: 800000, count: 3 }]),
    /2026-08-17: expense ¥40\.00, income ¥8,000\.00 \(3 entry\/entries\)/,
  );
  assert.match(
    fmt.formatMonthly([{ month: '2026-08', expenseCents: 4000, incomeCents: 800000, netCents: 796000, count: 3 }]),
    /net ¥7,960\.00/,
  );
  // 占比四舍五入到整数百分比
  assert.match(
    fmt.formatCategory([{ category: '餐饮', amountCents: 4000, count: 1, share: 0.3333 }]),
    /餐饮: ¥40\.00 \(1 entry\/entries, 33%\)/,
  );
});

test('formatBudgetStatus / formatBudgets：三档标签与空态', () => {
  assert.equal(fmt.formatBudgetStatus([]), 'No budget is set for this month');
  assert.equal(fmt.formatBudgets([]), 'No budgets set');

  const out = fmt.formatBudgetStatus([
    { month: '2026-08', category: '*', limitCents: 100000, spentCents: 110000, usedRatio: 1.1, level: 'over' },
    { month: '2026-08', category: '餐饮', limitCents: 100000, spentCents: 90000, usedRatio: 0.9, level: 'near' },
  ]);
  assert.match(out, /^OVER Overall: ¥1,100\.00 \/ ¥1,000\.00 \(110%\)$/m);
  assert.match(out, /^NEAR 餐饮: ¥900\.00 \/ ¥1,000\.00 \(90%\)$/m);

  assert.match(fmt.formatBudgets([{ month: '2026-08', category: '*', limitCents: 100000 }]), /\(overall\): limit ¥1,000\.00/);
});

test('formatCategories / formatRules：内置分类与自定义规则不混淆', () => {
  const builtin = [{ name: '餐饮', kind: 'expense', keywords: [] }];
  assert.equal(fmt.formatCategories(builtin, []), '餐饮 (expense)');
  assert.match(
    fmt.formatCategories(builtin, [{ keyword: '咖啡豆', category: '购物', createdAt: '' }]),
    /餐饮 \(expense\)\nCustom rules:\n {2}咖啡豆 -> 购物/,
  );
  assert.equal(fmt.formatRules([]), 'No custom rules');
  assert.equal(fmt.formatRules([{ keyword: '咖啡豆', category: '购物' }]), '咖啡豆 -> 购物');
});

test('toCsv：空账本也给出可用的表头（带 BOM）', () => {
  const csv = exp.toCsv([]);
  assert.equal(csv, '\uFEFFid,date,type,category,remark,tags,currency,amount\n');
});

test('toCsv：字段转义与公式注入防护', () => {
  const csv = exp.toCsv([
    entry({ remark: '含,逗号' }),
    entry({ remark: '含"引号"' }),
    entry({ remark: '=1+1' }),
    entry({ remark: '@sum' }),
    entry({ remark: '普通备注' }),
  ]);
  assert.match(csv, /"含,逗号"/);
  assert.match(csv, /"含""引号"""/);
  // 表格软件会把 = + - @ 开头的单元格当公式执行 → 必须加引号包住
  assert.match(csv, /"=1\+1"/);
  assert.match(csv, /"@sum"/);
  assert.match(csv, /,普通备注,/);
  // 金额列不带货币符号，便于排序与再计算
  assert.match(csv, /CNY,35\.00$/m);
});

test('toHtml：HTML 转义、标题与汇总卡片', () => {
  const html = exp.toHtml(
    [entry({ remark: '<script>alert(1)</script>', category: '餐&饮' })],
    { title: '我的 <账本>', range: '2026-08', expenseCents: 3500, incomeCents: 800000, currency: 'CNY' },
  );
  assert.match(html, /^<!DOCTYPE html>/);
  assert.ok(html.includes('我的 &lt;账本&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('餐&amp;饮'));
  assert.ok(!html.includes('<script>'), '用户内容不能被当成标签');
  assert.match(html, /¥35\.00/);
  assert.match(html, /¥8,000\.00/);
  // 净值 = 收入 - 支出
  assert.match(html, /¥7,965\.00/);
  assert.match(html, /2026-08/);
});

test('toHtml：空账本与无 meta 时不炸', () => {
  const html = exp.toHtml([]);
  assert.match(html, /<tbody>/);
  assert.ok(!html.includes('undefined'));
  const partial = exp.toHtml([entry()], { expenseCents: 3500 });
  assert.ok(!partial.includes('undefined'));
});
