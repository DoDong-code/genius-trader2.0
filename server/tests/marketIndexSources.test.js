// 指数行情多源竞速：东财已从指数路径移除（push2 对 Render 出口 IP 屏蔽）。
// 契约：腾讯/新浪双源并行，任一源先返回 ≥5/8 条有效数据即整体胜出；
// 双源都不完整时按覆盖数择优并逐指数补位；双源全败返回 8 条 ok=false，不抛错。
const test = require('node:test');
const assert = require('node:assert');
const marketService = require('../services/marketService');

const realFetch = globalThis.fetch;

// 腾讯 s_ 格式：~ 分隔，[3]=现价、[5]=涨跌幅(%)
const TX_QUOTES = {
  s_sh000001: [3391.88, 0.42],
  s_sh000300: [3956.12, 0.35],
  s_sz399001: [11022.5, -0.18],
  s_sh000688: [1024.66, 0.66],
  s_sz399006: [2264.31, -0.51],
  s_hkHSTECH: [5123.4, 1.02],
  s_usIXIC: [23585.8, 0.74],
  s_usINX: [6032.9, 0.31]
};
// 新浪 s_ 格式：逗号分隔，[1]=现价、[3]=涨跌幅(%)，仅 A 股 5 指数
const SINA_QUOTES = {
  s_sh000001: [3391.9, 0.43],
  s_sh000300: [3956.2, 0.36],
  s_sz399001: [11022.6, -0.19],
  s_sh000688: [1024.7, 0.67],
  s_sz399006: [2264.4, -0.52]
};

function tencentText() {
  return Object.entries(TX_QUOTES)
    .map(([code, [price, pct]]) => `v_${code}="~名~代码~${price}~x~${pct}~y~z";`)
    .join('\n');
}
function sinaText() {
  return Object.entries(SINA_QUOTES)
    .map(([code, [price, pct]]) => `var hq_str_${code}="名,${price},差,${pct},量,额";`)
    .join('\n');
}

function stubbedFetch({ tencent, sina }) {
  return async (url) => {
    const u = String(url);
    if (u.includes('qt.gtimg.cn')) {
      if (!tencent) throw new Error('HTTP 000 (tencent blocked)');
      return { ok: true, status: 200, headers: { get: () => 'text/plain' }, text: async () => tencentText() };
    }
    if (u.includes('hq.sinajs.cn')) {
      if (!sina) throw new Error('HTTP 403 (sina rejected)');
      return { ok: true, status: 200, headers: { get: () => 'text/plain' }, text: async () => sinaText() };
    }
    // 指数路径不得再访问东财（2026-11-30 用户决策：指数去东财）
    if (u.includes('eastmoney')) throw new Error('eastmoney must not be called for indices');
    throw new Error('unexpected url: ' + u);
  };
}

test.afterEach(() => { globalThis.fetch = realFetch; });

test('fetchIndexQuotes：指数路径完全不再请求东财', async () => {
  marketService.__resetIndexCacheForTest();
  let eastmoneyCalled = false;
  globalThis.fetch = async (url) => {
    if (String(url).includes('eastmoney')) { eastmoneyCalled = true; throw new Error('blocked'); }
    return stubbedFetch({ tencent: true, sina: true })(url);
  };
  const rows = await marketService.fetchIndexQuotes(true);
  assert.equal(eastmoneyCalled, false, '指数路径不得请求东财');
  assert.equal(rows.length, 8);
  assert.equal(rows.every((e) => e.ok), true);
});

test('fetchIndexQuotes：腾讯胜出（快且完整），美股语义口径不变', async () => {
  marketService.__resetIndexCacheForTest();
  globalThis.fetch = stubbedFetch({ tencent: true, sina: false });
  const rows = await marketService.fetchIndexQuotes(true);
  assert.equal(rows.length, 8);
  assert.equal(rows.every((e) => e.ok), true);
  assert.equal(rows.find((e) => e.name === '上证指数').price, 3391.88);
  assert.equal(rows.find((e) => e.name === '纳斯达克').price, 23585.8); // s_usIXIC 口径
  assert.ok(Math.abs(rows.find((e) => e.name === '沪深300').changePercent - 0.0035) < 1e-9);
});

test('fetchIndexQuotes：腾讯全败 → 新浪 A 股 5 指数可用，港美如实 ok=false', async () => {
  marketService.__resetIndexCacheForTest();
  globalThis.fetch = stubbedFetch({ tencent: false, sina: true });
  const rows = await marketService.fetchIndexQuotes(true);
  const aShare = rows.filter((e) => ['上证指数', '沪深300', '深证成指', '科创50', '创业板指'].includes(e.name));
  const overseas = rows.filter((e) => ['恒生科技', '纳斯达克', '标普500'].includes(e.name));
  assert.equal(aShare.every((e) => e.ok), true, '新浪应补位 A 股 5 指数');
  assert.equal(aShare.find((e) => e.name === '上证指数').price, 3391.9);
  assert.equal(overseas.every((e) => !e.ok), true, '新浪不覆盖港美，应如实空值');
});

test('fetchIndexQuotes：双源都不完整 → 按覆盖择优并逐指数补位', async () => {
  marketService.__resetIndexCacheForTest();
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('qt.gtimg.cn')) {
      // 腾讯只回 A 股 3 条有效（<5，不能直接胜出）
      const partial = Object.entries(TX_QUOTES).filter(([c]) => ['s_sh000001', 's_sh000300', 's_hkHSTECH'].includes(c));
      return {
        ok: true, status: 200, headers: { get: () => 'text/plain' },
        text: async () => partial.map(([code, [price, pct]]) => `v_${code}="~名~代码~${price}~x~${pct}~y~z";`).join('\n')
      };
    }
    if (u.includes('hq.sinajs.cn')) {
      // 新浪回 A 股全部 5 条
      return { ok: true, status: 200, headers: { get: () => 'text/plain' }, text: async () => sinaText() };
    }
    throw new Error('unexpected url: ' + u);
  };
  const rows = await marketService.fetchIndexQuotes(true);
  // 合并后：A股5（新浪）+ 恒生科技（腾讯补位）= 6 条 ok
  const okNames = rows.filter((e) => e.ok).map((e) => e.name);
  for (const n of ['上证指数', '沪深300', '深证成指', '科创50', '创业板指', '恒生科技']) {
    assert.ok(okNames.includes(n), `合并后应包含 ${n}`);
  }
  assert.equal(rows.find((e) => e.name === '上证指数').price, 3391.9, 'A股以新浪值为准');
  assert.equal(rows.find((e) => e.name === '恒生科技').price, 5123.4, '恒生科技由腾讯补位');
});

test('fetchIndexQuotes：双源全败 → 返回 8 条 ok=false，不抛错', async () => {
  marketService.__resetIndexCacheForTest();
  globalThis.fetch = stubbedFetch({ tencent: false, sina: false });
  const rows = await marketService.fetchIndexQuotes(true);
  assert.equal(rows.length, 8);
  assert.equal(rows.every((e) => !e.ok), true);
  assert.ok(rows.every((e) => e.price === null));
});

// ─── 市场分组（2026-12-01：哪个有数据哪个先出，分组独立竞速+缓存）───

test('fetchIndexQuotes：分组 cn（A股5）独立竞速，仅返回 5 条', async () => {
  marketService.__resetIndexCacheForTest();
  globalThis.fetch = stubbedFetch({ tencent: true, sina: false });
  const rows = await marketService.fetchIndexQuotes(true, 'cn');
  assert.equal(rows.length, 5);
  assert.equal(rows.every((e) => ['上证指数', '沪深300', '深证成指', '科创50', '创业板指'].includes(e.name)), true);
  assert.equal(rows.every((e) => e.ok), true);
  assert.equal(rows.find((e) => e.name === '上证指数').price, 3391.88);
});

test('fetchIndexQuotes：分组 hk/us 仅腾讯覆盖，新浪源不参与', async () => {
  marketService.__resetIndexCacheForTest();
  let sinaCalled = false;
  globalThis.fetch = async (url) => {
    if (String(url).includes('sinajs')) { sinaCalled = true; throw new Error('hk/us 分组不应请求新浪'); }
    return stubbedFetch({ tencent: true, sina: false })(url);
  };
  const hk = await marketService.fetchIndexQuotes(true, 'hk');
  assert.equal(hk.length, 1);
  assert.equal(hk[0].name, '恒生科技');
  assert.equal(hk[0].ok, true);
  const us = await marketService.fetchIndexQuotes(true, 'us');
  assert.equal(us.length, 2);
  assert.equal(us.map((e) => e.name).join(','), '纳斯达克,标普500');
  assert.equal(sinaCalled, false, 'hk/us 分组不得请求新浪');
});

test('fetchIndexQuotes：分组与全量缓存独立（cn 刷新不影响 all 缓存命中）', async () => {
  marketService.__resetIndexCacheForTest();
  let upstreamCalls = 0;
  globalThis.fetch = async (url) => {
    upstreamCalls += 1;
    return stubbedFetch({ tencent: true, sina: true })(url);
  };
  const all = await marketService.fetchIndexQuotes(true);
  assert.equal(all.length, 8);
  const callsAfterAll = upstreamCalls;
  const cn = await marketService.fetchIndexQuotes(true, 'cn');
  assert.equal(cn.length, 5);
  // cn 强制刷新走了独立缓存键，all 再次读取应命中缓存、不再发起上游请求
  const allAgain = await marketService.fetchIndexQuotes(false);
  assert.equal(allAgain.length, 8);
  // cn 组同样含腾讯+新浪两源（2 次请求）；all 再次读取命中缓存、不再发起上游请求
  assert.equal(upstreamCalls, callsAfterAll + 2, 'all 缓存命中后上游请求数不应再增加（cn 组竞速的 2 次除外）');
});

test('fetchIndexQuotes：非法 group 回退全量 8 条（兼容旧客户端）', async () => {
  marketService.__resetIndexCacheForTest();
  globalThis.fetch = stubbedFetch({ tencent: true, sina: false });
  const rows = await marketService.fetchIndexQuotes(true, 'xx');
  assert.equal(rows.length, 8);
});
