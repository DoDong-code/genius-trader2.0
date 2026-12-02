/**
 * QDII（美股/港股）净值交易日归属回归测试（2026-12-02）：
 * - nextTradingDayIso：跳过周末与中国大陆节假日（与 status-clock.js 同一节假日清单）；
 * - shiftQdiiPoints：净值点日期前移到下一国内交易日（12.1 格 = 国内 12.1 收益 +
 *   美股基金 11.27 周五收益）；境外休市（感恩节）当日涨跌为 0 顺延；今日净值不前移
 *   （避免日历出现未来日期）；冲突合并时 Σnav 序列涨跌总额不变。
 * 全程纯内存，不触库、不发网络请求。
 */
const test = require('node:test');
const assert = require('node:assert');

const pnl = require('../services/pnlHistoryService');

test('nextTradingDayIso：周五 → 下周一；周四（美国感恩节但国内开市）→ 周五', () => {
  assert.equal(pnl.nextTradingDayIso('2026-11-27'), '2026-11-30', '周五 → 跳过周末 → 周一');
  assert.equal(pnl.nextTradingDayIso('2026-11-26'), '2026-11-27', '周四 → 周五');
  // 2026 国庆清单：10-01/02/05/06/07 休市，10-08（周四）为交易日（与 status-clock.js 同一清单）
  assert.equal(pnl.nextTradingDayIso('2026-09-30'), '2026-10-08', '国庆假期（10-01~10-07）整体跳过');
  assert.equal(pnl.nextTradingDayIso('2026-09-25'), '2026-09-28', '节假日当日（中秋）→ 跳到下一交易日');
});

test('shiftQdiiPoints：净值日涨跌归属到下一国内交易日（12.1 格显示 11.30 净值涨跌）', () => {
  const points = [
    { date: '2026-11-25', nav: 2.7508 },
    { date: '2026-11-26', nav: 2.7522 },
    { date: '2026-11-27', nav: 2.8059 },
    { date: '2026-11-30', nav: 2.8497 }
  ];
  const shifted = pnl.shiftQdiiPoints(points);
  assert.deepEqual(shifted.map(p => p.date), ['2026-11-26', '2026-11-27', '2026-11-30', '2026-12-01']);
  // 11.30 净值涨跌（+1.56%）应显示在 12.1 格
  assert.equal(shifted[shifted.length - 1].nav, 2.8497);
});

test('shiftQdiiPoints：目标日超过今日不前移（净值日期=今日），冲突时合并且涨跌总额不变', () => {
  // 构造：中间点 12.1 前移到今日（12.2），今日净值不前移 → 与前移点同日合并。
  // 合并不变式：首点存在真实前驱时，Σ涨跌（telescoping）严格不变。
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
  const points = [
    { date: '2026-11-27', nav: 0.9 }, // 周五 → 前移到 11.30（周一）
    { date: '2026-12-01', nav: 1.0 }, // 周二 → 前移到 12.2（今日）
    { date: today, nav: 1.1 }         // 今日净值：shift 目标 > today → 保持原日期 → 与上一点合并
  ];
  const shifted = pnl.shiftQdiiPoints(points);
  const sumNavDiff = (arr) => arr.slice(1).reduce((s, p, i) => s + (p.nav - arr[i].nav), 0);
  assert.ok(shifted.length >= 1);
  assert.ok(
    Math.abs(sumNavDiff(shifted) - sumNavDiff(points)) < 1e-9,
    '合并前后 Σ涨跌必须一致（逐日求和口径不被破坏）'
  );
  shifted.forEach(p => assert.ok(p.date <= today, '不允许出现未来日期'));
  assert.equal(shifted[0].date, '2026-11-30');
});

test('isQdiiFundType：QDII 与「海外」类型命中，普通境内类型不命中', () => {
  assert.equal(pnl.isQdiiFundType('QDII-普通股票'), true);
  assert.equal(pnl.isQdiiFundType('QDII-混合偏股'), true);
  assert.equal(pnl.isQdiiFundType('指数型-海外股票'), true);
  assert.equal(pnl.isQdiiFundType('指数型-股票'), false);
  assert.equal(pnl.isQdiiFundType('混合型-偏股'), false);
  assert.equal(pnl.isQdiiFundType('商品'), false);
  assert.equal(pnl.isQdiiFundType(null), false);
});

test('prevTradingDayIso：上一交易日（周末与节假日顺延，严格早于参数日）', () => {
  // 2026-12-02（周三）→ 12-01（周二）
  assert.equal(pnl.prevTradingDayIso('2026-12-02'), '2026-12-01');
  // 周一 → 上周五（跳过周末）
  assert.equal(pnl.prevTradingDayIso('2026-11-30'), '2026-11-27');
  // 周六 → 周五
  assert.equal(pnl.prevTradingDayIso('2026-11-28'), '2026-11-27');
  // 国庆休市清单 10-01/02/05/06/07 + 周末 10-03/04 → 10-08（周四）为节后首个交易日
  assert.equal(pnl.prevTradingDayIso('2026-10-09'), '2026-10-08');
  assert.equal(pnl.prevTradingDayIso('2026-10-08'), '2026-09-30');
});
