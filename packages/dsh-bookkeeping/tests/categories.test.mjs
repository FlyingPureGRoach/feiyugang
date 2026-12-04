// 自动分类。
// 防的是「一句话记错科目」：分类错了月度报表全歪，而且用户未必看得出来。
// 重点是「最长关键词优先、同长时自定义压内置、内置按声明顺序」这三条取舍规则。

import test from 'node:test';
import assert from 'node:assert/strict';

const cat = await import(new URL('../dist/src/categories.js', import.meta.url).href);
const { LedgerError } = await import(new URL('../dist/src/types.js', import.meta.url).href);

const { categorize, normalizeCategory, categoryNames, categoryKind, isKnownCategory, DEFAULT_CATEGORY, BUILTIN_CATEGORIES } = cat;
const isLedgerError = (e) => e instanceof LedgerError;

test('categorize：命中内置关键词并回填关键词', () => {
  assert.deepEqual(categorize('午饭'), { category: '餐饮', matched: true, keyword: '午饭' });
  assert.equal(categorize('打车去机场').category, '交通');
  assert.equal(categorize('电影票').category, '娱乐');
  assert.equal(categorize('房租').category, '居住');
});

test('categorize：最长关键词优先（共享单车压过单车）', () => {
  const r = categorize('骑共享单车');
  assert.equal(r.category, '交通');
  assert.equal(r.keyword, '共享单车');
});

test('categorize：同长度冲突按内置声明顺序，先到先得', () => {
  // 餐饮排在娱乐之前，两个长度都是 2 → 餐饮赢
  const r = categorize('火锅电影');
  assert.equal(r.category, '餐饮');
  assert.equal(r.keyword, '火锅');
});

test('categorize：自定义规则同长压内置、更长时优先级更高', () => {
  assert.deepEqual(categorize('外卖', [{ keyword: '外卖', category: '社交' }]), {
    category: '社交', matched: true, keyword: '外卖',
  });
  assert.deepEqual(categorize('买了咖啡豆', [{ keyword: '咖啡豆', category: '购物' }]), {
    category: '购物', matched: true, keyword: '咖啡豆',
  });
  // 没命中自定义规则时仍走内置
  assert.equal(categorize('咖啡', [{ keyword: '咖啡豆', category: '购物' }]).category, '餐饮');
});

test('categorize：大小写不敏感，返回的 keyword 已小写', () => {
  const r = categorize('早上喝了 COFFEE');
  assert.equal(r.category, '餐饮');
  assert.equal(r.keyword, 'coffee');
});

test('categorize：无命中回落到"其他"且 matched=false', () => {
  assert.deepEqual(categorize('zzz 一些没关键词的话'), { category: DEFAULT_CATEGORY, matched: false, keyword: null });
  assert.equal(DEFAULT_CATEGORY, '其他');
  assert.equal(categorize('').matched, false);
  assert.equal(categorize('', [{ keyword: 'x', category: '自定义' }]).category, DEFAULT_CATEGORY);
});

test('normalizeCategory：去空白与控制字符、限长、空名报错', () => {
  assert.equal(normalizeCategory(' 餐饮 '), '餐饮');
  assert.equal(normalizeCategory('餐\u0000饮\u007f'), '餐饮');
  assert.throws(() => normalizeCategory(''), /empty/, isLedgerError);
  assert.throws(() => normalizeCategory('   '), /empty/, isLedgerError);
  assert.throws(() => normalizeCategory('\u0001\u0002'), /empty/, isLedgerError);
  assert.equal(normalizeCategory('x'.repeat(50)).length, 50);
  assert.throws(() => normalizeCategory('x'.repeat(51)), /too long/, isLedgerError);
});

test('categoryKind / categoryNames / isKnownCategory 的一致性', () => {
  assert.equal(categoryKind('收入'), 'income');
  assert.equal(categoryKind('餐饮'), 'expense');
  assert.equal(categoryKind('其他'), 'both');
  assert.equal(categoryKind('不存在的分类'), undefined);

  const builtinCount = categoryNames([]).length;
  assert.equal(builtinCount, BUILTIN_CATEGORIES.length);
  assert.ok(builtinCount >= 9);

  const rules = [{ keyword: '猫粮', category: '宠物' }, { keyword: '狗粮', category: '宠物' }];
  const names = categoryNames(rules);
  assert.equal(names.length, builtinCount + 1, '同一个新分类不能重复登记');
  assert.ok(names.includes('宠物'));
  assert.equal(isKnownCategory('宠物', []), false);
  assert.equal(isKnownCategory('宠物', rules), true);
  assert.equal(isKnownCategory('餐饮', []), true);
});

test('边界：categorize(null) 抛 TypeError；normalizeCategory(null/undefined) 归入未分类', () => {
  // 仍未修：categorize(null) 在 text.toLowerCase() 上抛原生 TypeError。
  // 它是自动分类入口，调用方（ledger.add）自己会补空串，所以留作已知缺口。
  assert.throws(() => categorize(null), TypeError);
  // normalizeCategory 先 String() 再校验时，null 会变成字符串 "null" 混过校验，
  // 账本里就凭空多出一个叫 "null" 的分类。没给类别 ≠ 类别叫 "null"：
  // 一律归入本包既有的未分类表示 DEFAULT_CATEGORY（"其他"），不新造第二种表示。
  assert.equal(normalizeCategory(null), DEFAULT_CATEGORY);
  assert.equal(normalizeCategory(undefined), DEFAULT_CATEGORY);
  assert.equal(DEFAULT_CATEGORY, '其他');
  assert.equal(isKnownCategory(normalizeCategory(null), []), true);
});
