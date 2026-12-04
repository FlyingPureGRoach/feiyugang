// 金额解析/格式化。
// 防的是「精度与币种错配」：账本里 0.1 元的浮点尾差、或把 JPY 当成两位小数，
// 记进去就是错的，而且很难在事后发现。所以这里逐条钉死解析口径与拒绝条件。

import test from 'node:test';
import assert from 'node:assert/strict';

const money = await import(new URL('../dist/src/money.js', import.meta.url).href);
const { LedgerError } = await import(new URL('../dist/src/types.js', import.meta.url).href);

const { parseAmount, formatCents, centsToUnits, normalizeCurrency, currencyExponent, DEFAULT_MAX_UNITS } = money;
const isLedgerError = (e) => e instanceof LedgerError;

test('parseAmount：整数金额按分存，绝不产生浮点尾差', () => {
  assert.deepEqual(parseAmount('35'), { units: '35', cents: 3500, currency: 'CNY' });
  assert.equal(parseAmount('0.01').cents, 1);
  // 0.1 + 0.2 那类尾差必须在这里就被消掉：字符串拼接后再转整数。
  assert.equal(parseAmount('0.1').cents + parseAmount('0.2').cents, 30);
  assert.equal(parseAmount('1.23').cents, 123);
});

test('parseAmount：小数位原样保留在 units，补零只发生在 cents', () => {
  assert.deepEqual(parseAmount('35.5'), { units: '35.5', cents: 3550, currency: 'CNY' });
  assert.deepEqual(parseAmount('35.50'), { units: '35.50', cents: 3550, currency: 'CNY' });
});

test('parseAmount：符号与中文后缀决定币种', () => {
  assert.equal(parseAmount('¥35').currency, 'CNY');
  assert.equal(parseAmount('￥35').currency, 'CNY');
  assert.equal(parseAmount('35元').currency, 'CNY');
  assert.equal(parseAmount('35块').currency, 'CNY');
  assert.equal(parseAmount('$35.99').cents, 3599);
  assert.equal(parseAmount('$35.99').currency, 'USD');
  assert.equal(parseAmount('€10').currency, 'EUR');
  assert.equal(parseAmount('£10').currency, 'GBP');
});

test('parseAmount：千分位必须成组，正常写法要认', () => {
  assert.deepEqual(parseAmount('1,234.56'), { units: '1234.56', cents: 123456, currency: 'CNY' });
  assert.equal(parseAmount('12,345').cents, 1234500);
});

test('parseAmount：零小数位币种（JPY）按整数分存，小数一律拒绝', () => {
  assert.deepEqual(parseAmount('100', { defaultCurrency: 'JPY' }), { units: '100', cents: 100, currency: 'JPY' });
  assert.deepEqual(parseAmount('100円'), { units: '100', cents: 100, currency: 'JPY' });
  assert.equal(currencyExponent('JPY'), 0);
  assert.equal(currencyExponent('KRW'), 0);
  assert.equal(currencyExponent('CNY'), 2);
  // 两位小数的币种给 JPY 用 → 精度超了，必须报错而不是悄悄截断。
  assert.throws(() => parseAmount('100.5', { defaultCurrency: 'JPY' }), isLedgerError);
});

test('parseAmount：拒绝空串、非数字、零、负数、畸形千分位', () => {
  assert.throws(() => parseAmount(''), isLedgerError);
  assert.throws(() => parseAmount('   '), isLedgerError);
  assert.throws(() => parseAmount('abc'), isLedgerError);
  assert.throws(() => parseAmount('35元整'), isLedgerError);
  assert.throws(() => parseAmount('0'), isLedgerError);
  assert.throws(() => parseAmount('0.00'), isLedgerError);
  assert.throws(() => parseAmount('-5'), isLedgerError);
  assert.throws(() => parseAmount('0,123'), /malformed thousands/, isLedgerError);
  assert.throws(() => parseAmount('12,34'), /malformed thousands/, isLedgerError);
});

test('parseAmount：拒绝超上限与超长整数', () => {
  assert.throws(() => parseAmount('101', { maxUnits: 100 }), /maximum of 100/, isLedgerError);
  assert.equal(parseAmount('100', { maxUnits: 100 }).cents, 10000);
  assert.equal(parseAmount(`${DEFAULT_MAX_UNITS}`).cents, DEFAULT_MAX_UNITS * 100);
  // 17 位整数一定超出安全整数范围，必须在转 number 之前就拦住。
  assert.throws(() => parseAmount('12345678901234567'), /too large/, isLedgerError);
});

test('parseAmount：币种冲突要报错，不能猜', () => {
  assert.throws(() => parseAmount('$35', { currency: 'CNY' }), /conflicts/, isLedgerError);
  assert.throws(() => parseAmount('35元', { currency: 'USD' }), /conflicts/, isLedgerError);
  assert.throws(() => parseAmount('$35元'), /conflicts/, isLedgerError);
  // 一致时不报错
  assert.equal(parseAmount('$35', { currency: 'USD' }).cents, 3500);
});

test('normalizeCurrency：大小写规范、拒绝非三字母', () => {
  assert.equal(normalizeCurrency('cny'), 'CNY');
  assert.equal(normalizeCurrency(' usd '), 'USD');
  assert.equal(normalizeCurrency(undefined), undefined);
  assert.throws(() => normalizeCurrency('RMB1'), /3-letter/, isLedgerError);
  assert.throws(() => normalizeCurrency('人民币'), isLedgerError);
});

test('normalizeCurrency：非字符串（null/数字/对象）抛 LedgerError，undefined 仍然放行', () => {
  // undefined 是「没指定币种」的合法写法，保持返回 undefined；null 是明确给错了。
  assert.equal(normalizeCurrency(undefined), undefined);
  for (const bad of [null, 36, {}, [], true]) {
    assert.throws(() => normalizeCurrency(bad), isLedgerError, `normalizeCurrency(${JSON.stringify(bad)}) 应抛 LedgerError`);
  }
  assert.throws(() => normalizeCurrency(null), /currency.*got null/, isLedgerError);
});

test('formatCents：千分位 + 符号 + 负数 + 零', () => {
  assert.equal(formatCents(123456, 'CNY'), '¥1,234.56');
  assert.equal(formatCents(3500, 'CNY'), '¥35.00');
  assert.equal(formatCents(0, 'CNY'), '¥0.00');
  assert.equal(formatCents(0, 'JPY'), '¥0');
  assert.equal(formatCents(100, 'JPY'), '¥100');
  assert.equal(formatCents(3599, 'USD'), '$35.99');
  assert.equal(formatCents(-3550, 'CNY'), '-¥35.50');
});

test('centsToUnits：导出口径不带符号、按币种小数位', () => {
  assert.equal(centsToUnits(3550, 'CNY'), '35.50');
  assert.equal(centsToUnits(100, 'JPY'), '100');
  assert.equal(centsToUnits(123456789, 'CNY'), '1234567.89');
  assert.equal(centsToUnits(-3550, 'CNY'), '-35.50');
});

test('边界：非金额输入抛 LedgerError（不是原生 TypeError），消息说清要的是什么', () => {
  // 上层（tools.js / ledger.add）一律 try/catch 只认 LedgerError。抛原生 TypeError 的话
  // 这类输入会以「未捕获异常」冒出去，用户看到的是堆栈，不是「金额给错了」。
  for (const bad of [null, undefined, 35, 1.5, {}, [], true]) {
    assert.throws(() => parseAmount(bad), isLedgerError, `parseAmount(${JSON.stringify(bad)}) 应抛 LedgerError`);
  }
  // 消息里要点名「要的是金额字符串、你给的是 null」这种，别只说 invalid。
  assert.throws(() => parseAmount(null), /amount string.*got null/, isLedgerError);
  assert.throws(() => parseAmount(undefined), /got undefined/, isLedgerError);
  assert.throws(() => parseAmount(35), /got (a )?number/, isLedgerError);
  assert.throws(() => parseAmount({}), /got (an )?object/, isLedgerError);
  assert.throws(() => parseAmount([]), /got (an )?array/, isLedgerError);
  assert.throws(() => parseAmount(true), /got (a )?boolean/, isLedgerError);
});
