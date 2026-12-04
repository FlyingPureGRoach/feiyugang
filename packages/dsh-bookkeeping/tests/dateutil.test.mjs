// 自然语言日期解析。
// 防的是「把日期记到错的日子」：账本按月统计，差一天就跨月、差一年就把钱算进去年。
// 所有断言都用固定 now（2026-08-17 周一 12:00 本地），不吃系统时钟。

import test from 'node:test';
import assert from 'node:assert/strict';

const { parseDate, formatDate, toMonth, isValidDate, currentMonth, monthRange, addMonths, normalizeBound } =
  await import(new URL('../dist/src/dateutil.js', import.meta.url).href);

const NOW = new Date(2026, 7, 17, 12, 0, 0); // 2026-08-17 是周一
const p = (text, now = NOW) => parseDate(text, now);

test('formatDate：零填充本地日期', () => {
  assert.equal(formatDate(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(formatDate(NOW), '2026-08-17');
});

test('parseDate：绝对日期四种写法归一到 YYYY-MM-DD', () => {
  for (const s of ['2026-08-17', '2026/8/17', '2026.8.17', '2026年8月17日', '8/17', '8月17日']) {
    assert.equal(p(s), '2026-08-17', s);
  }
});

test('parseDate：不存在的日历日期返回 null，不能向后溢出', () => {
  assert.equal(p('2026-02-30'), null);
  assert.equal(p('2026-13-01'), null);
  assert.equal(p('2025-02-29'), null);
  assert.equal(p('2024-02-29'), '2024-02-29'); // 闰年要认
});

test('parseDate：相对日词', () => {
  assert.equal(p('今天'), '2026-08-17');
  assert.equal(p('今日'), '2026-08-17');
  assert.equal(p('today'), '2026-08-17');
  assert.equal(p('昨天'), '2026-08-16');
  assert.equal(p('前天'), '2026-08-15');
  assert.equal(p('明天'), '2026-08-18');
  assert.equal(p('后天'), '2026-08-19');
});

test('parseDate：周内日期固定在同一周（周一为起点）', () => {
  assert.equal(p('周一'), '2026-08-17');
  assert.equal(p('星期三'), '2026-08-19');
  assert.equal(p('礼拜日'), '2026-08-23');
  assert.equal(p('周天'), '2026-08-23');
  // 同一周：周日 - 周一 = 6 天
  const mon = new Date(p('周一') + 'T00:00:00');
  const sun = new Date(p('周日') + 'T00:00:00');
  assert.equal((sun - mon) / 86400000, 6);
});

test('parseDate：上周/下周（带星期与不带）', () => {
  assert.equal(p('上周'), '2026-08-10');
  assert.equal(p('下周'), '2026-08-24');
  assert.equal(p('上周一'), '2026-08-10');
  assert.equal(p('下周一'), '2026-08-24');
  assert.equal(p('上个周日'), '2026-08-16');
  assert.equal(p('下周日'), '2026-08-30');
});

test('parseDate：上个月/下个月，月末按目标月最后一天收敛', () => {
  assert.equal(p('上个月'), '2026-07-17');
  assert.equal(p('下个月'), '2026-09-17');
  assert.equal(p('本月'), '2026-08-17');
  // 3/31 的上个月没有 31 号 → 收敛到 2/28，不能变成 3/3
  assert.equal(parseDate('上个月', new Date(2026, 2, 31, 9)), '2026-02-28');
  // 12/31 的下个月同理
  assert.equal(parseDate('下个月', new Date(2026, 11, 31, 9)), '2027-01-31');
});

test('parseDate：跨年偏移', () => {
  assert.equal(parseDate('上个月', new Date(2026, 0, 15, 9)), '2025-12-15');
  assert.equal(parseDate('下个月', new Date(2026, 11, 15, 9)), '2027-01-15');
});

test('parseDate：N 天/周/月前后', () => {
  assert.equal(p('3天前'), '2026-08-14');
  assert.equal(p('2天后'), '2026-08-19');
  assert.equal(p('1周前'), '2026-08-10');
  assert.equal(p('2周后'), '2026-08-31');
  assert.equal(p('2个月前'), '2026-06-17');
  assert.equal(p('1个月后'), '2026-09-17');
  assert.equal(p('0天前'), null); // 0 不是合法相对量
});

test('parseDate："3月" 用当前日号，月末不越界', () => {
  assert.equal(p('3月'), '2026-03-17');
  // 3/31 说"2月"：2 月没有 31 号 → 收敛到 28 号
  assert.equal(parseDate('2月', new Date(2026, 2, 31, 9)), '2026-02-28');
  assert.equal(p('13月'), null);
});

test('parseDate：无意义输入与空串返回 null（不抛）', () => {
  assert.equal(p(''), null);
  assert.equal(p('   '), null);
  assert.equal(p('随便写的'), null);
  assert.equal(p('2026-08'), null); // 只有年月不是完整日期
});

test('isValidDate：日历校验且只认补零格式', () => {
  assert.equal(isValidDate('2026-02-28'), true);
  assert.equal(isValidDate('2024-02-29'), true);
  assert.equal(isValidDate('2026-02-29'), false);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('2026-08'), true);
  assert.equal(isValidDate('2026-13'), false);
  assert.equal(isValidDate('2026-8-17'), false); // 单位数月
  assert.equal(isValidDate('abc'), false);
  assert.equal(isValidDate(''), false);
});

test('monthRange / addMonths / normalizeBound / toMonth 的边界', () => {
  assert.deepEqual(monthRange('2024-02'), { start: '2024-02-01', end: '2024-02-29' });
  assert.deepEqual(monthRange('2026-02'), { start: '2026-02-01', end: '2026-02-28' });
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-08', 0), '2026-08');
  assert.equal(addMonths('2026-01', -13), '2024-12');
  assert.equal(normalizeBound('2026-02', 'start'), '2026-02-01');
  assert.equal(normalizeBound('2026-02', 'end'), '2026-02-28');
  assert.equal(normalizeBound('2026-02-09', 'end'), '2026-02-09');
  assert.equal(toMonth('2026-08-17'), '2026-08');
  assert.equal(currentMonth(NOW), '2026-08');
});

test('边界：非字符串输入返回 null，不以原生 TypeError 冒出去', () => {
  // parseDate 的契约是「解析不了就返回 null」，转成 LedgerError 是调用方（ledger.add）的事。
  // 所以非字符串输入不该在 text.trim() 上崩成 TypeError。
  for (const bad of [null, undefined, 42, 1.5, {}, [], true]) {
    assert.equal(parseDate(bad), null, `parseDate(${JSON.stringify(bad)}) 应返回 null`);
  }
});
