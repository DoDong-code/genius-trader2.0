(function () {
  'use strict';

  // P3.4：诊断日志开关（仅在 ?diag=1 或 window.GT_DIAGNOSTIC===true 时打印）
  var DIAGNOSTIC = /[?&]diag=1\b/.test(String((window.location && window.location.search) || '')) || window.GT_DIAGNOSTIC === true;
  function diagLog() {
    if (!DIAGNOSTIC) return;
    try { console.log.apply(console, arguments); } catch (e) {}
  }

  // P3.4：数据源切换请求版本（防止旧 source 响应覆盖新 source 状态）
  var sourceRequestVersion = 0;
  window.__sourceRefreshVersion = 0;

  var getApiBase = function() { return window.FUND_API_BASE || ''; };
  var active = 0;
  var MAX_CONCURRENT = 6;
  var queue = [];
  var FUND_SECTORS = {
    '014002': '\u5168\u7403\u667a\u80fd\u79d1\u6280',
    '022184': '\u5168\u7403\u79d1\u6280',
    '002771': '\u7075\u6d3b\u914d\u7f6e',
    '002207': '\u9ec4\u91d1\u77ff\u4e1a',
    '019633': '\u534a\u5bfc\u4f53\u8bbe\u5907',
    '007339': '\u6caa\u6df1300',
    '004253': '\u9ec4\u91d1',
    '013309': '\u6052\u751f\u79d1\u6280',
    '010827': '\u4ea7\u4e1a\u8d8b\u52bf',
    '025422': '\u6570\u5b57\u7ecf\u6d4e',
    '014847': '\u503a\u5238',
    '008173': '\u503a\u5238',
    '020741': '\u503a\u5238',
    '015736': '\u7eaf\u503a',
    '380006': '\u7eaf\u503a',
    '004103': '\u503a\u5238',
    '009690': '\u7075\u6d3b\u914d\u7f6e',
    // 二次验收：与小程序 utils/fundSectors.js 的 FUND_SECTORS_BY_CODE 完全一致（双端同一板块表）
    '000001': '\u6df7\u5408',
    '008702': '\u57fa\u91d1',
    '018147': '\u5168\u7403\u79d1\u6280',
    '016665': '\u5168\u7403\u79d1\u6280'
  };

  // 名称兜底识别（无代码映射时按名称归板块，避免 QDII/全球基金显示为「基金」）
  function sectorNameOfFund(fund) {
    if (!fund) return null;
    var fundName = String(fund.name || fund.fund_name || '');
    if (/恒生|港股|港美|香港/.test(fundName)) return '恒生科技';
    if (/QDII|全球|海外|新兴市场|纳斯达克|纳指|标普|日经|美股|道琼斯|欧洲/.test(fundName)) return '全球科技';
    return null;
  }

  function formatMoney(value) {
    var amount = Number(value) || 0;
    var sign = amount < 0 ? '−' : amount > 0 ? '+' : '';
    // P2 统一：金额最多 2 位小数、不强制补 0
    return sign + '' + Math.abs(amount).toLocaleString('zh-CN', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    });
  }

  function formatPercent(value) {
    var rate = (Number(value) || 0) * 100;
    // P2 统一：百分比最多 2 位小数、不强制补 0
    return (rate > 0 ? '+' : '') + String(Number(rate.toFixed(2))) + '%';
  }

  function marketClass(value) {
    return value > 0 ? 'market-up' : value < 0 ? 'market-down' : 'market-flat';
  }

  function currentFund(code) {
    var state = window.portfolioState;
    if (!state || !state.accounts || typeof state.getActive !== 'function') return null;
    var account = state.accounts[state.getActive()];
    var funds = account
      ? (typeof state.effectiveFunds === 'function' ? state.effectiveFunds(account) : (account.funds || []))
      : [];
    if (Array.isArray(funds)) {
      var hit = funds.find(function (fund) { return String(fund.code) === String(code); });
      if (hit) return hit;
    }
    // 兜底：子账户 / 组合账户的持仓在 active 账户里查不到，但仍渲染在列表里
    return findFundAnywhere(code);
  }

  function formatMMDD(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return '';
    var match = dateStr.match(/(\d{2})[-/](\d{2})$/);
    return match ? match[1] + '-' + match[2] : '';
  }

  function shanghaiDate() {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
  }

  function isTradingDay(date) {
    var weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai', weekday: 'short'
    }).format(date);
    if (weekday === 'Sat' || weekday === 'Sun') return false;
    var yyyymmdd = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(date);
    var holidays = [
      '2026-01-01', '2026-01-02',
      '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-23', '2026-02-24',
      '2026-04-06',
      '2026-05-01', '2026-05-04', '2026-05-05',
      '2026-06-19',
      '2026-09-25',
      '2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07'
    ];
    return holidays.indexOf(yyyymmdd) === -1;
  }

  function getPreviousTradingDay(dateStr) {
    var parts = dateStr.split('-');
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    while (true) {
      d.setDate(d.getDate() - 1);
      var yyyy = d.getFullYear();
      var mm = String(d.getMonth() + 1).padStart(2, '0');
      var dd = String(d.getDate()).padStart(2, '0');
      if (isTradingDay(new Date(yyyy, Number(mm) - 1, Number(dd)))) {
        return yyyy + '-' + mm + '-' + dd;
      }
    }
  }

  function getLatestTradingDay(dateStr) {
    var parts = dateStr.split('-');
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    while (true) {
      var yyyy = d.getFullYear();
      var mm = String(d.getMonth() + 1).padStart(2, '0');
      var dd = String(d.getDate()).padStart(2, '0');
      if (isTradingDay(new Date(yyyy, Number(mm) - 1, Number(dd)))) {
        return yyyy + '-' + mm + '-' + dd;
      }
      d.setDate(d.getDate() - 1);
    }
  }

  // 港股 / 恒生科技类基金：按「当日」规则处理（与美股 QDII 的 T+1 披露规则严格区分）
  function isHkFund(fund) {
    if (!fund) return false;
    var fundName = String(fund.name || fund.fund_name || '');
    return /恒生|港股|港美|香港/.test(fundName);
  }

  function isQdiiFund(fund) {
    if (!fund) return false;
    var fundName = String(fund.name || fund.fund_name || '');
    if (/恒生|港股|港美|香港/.test(fundName)) return false;
    var code = String(fund.code || '');
    if (code === '022184' || code === '014002') return true;
    return /QDII|全球|海外|纳斯达克|纳指|标普|日经|德国|法国|印度|越南|美国|道琼斯|欧洲/i.test(fundName);
  }

  // 2026 年香港公众假期（香港政府宪报）：周末 + 以下日期为非交易日
  var HK_HOLIDAYS_2026 = [
    '2026-01-01',
    '2026-02-17', '2026-02-18', '2026-02-19',
    '2026-04-03', '2026-04-04', '2026-04-06',
    '2026-05-01', '2026-05-25',
    '2026-06-19', '2026-07-01', '2026-09-26',
    '2026-10-01', '2026-10-19',
    '2026-12-25', '2026-12-26'
  ];

  function isHkTradingDay(date) {
    var weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai', weekday: 'short'
    }).format(date);
    if (weekday === 'Sat' || weekday === 'Sun') return false;
    var yyyymmdd = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(date);
    return HK_HOLIDAYS_2026.indexOf(yyyymmdd) === -1;
  }

  function getLatestHkTradingDay(dateStr) {
    var parts = dateStr.split('-');
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    while (true) {
      var yyyy = d.getFullYear();
      var mm = String(d.getMonth() + 1).padStart(2, '0');
      var dd = String(d.getDate()).padStart(2, '0');
      if (isHkTradingDay(new Date(yyyy, Number(mm) - 1, Number(dd)))) {
        return yyyy + '-' + mm + '-' + dd;
      }
      d.setDate(d.getDate() - 1);
    }
  }

  // 基金「今日正式净值」业务日期：
  //   A股            → 中国市场交易日（当日）
  //   港股/恒生科技   → 香港市场交易日（当日）
  //   QDII/美股/全球  → 实际 NAV 披露日期（前一交易日），绝不强制等于中国本地日期
  function expectedNavDateFor(fund) {
    var today = shanghaiDate();
    if (isHkFund(fund)) {
      return isHkTradingDay(new Date(today + 'T00:00:00')) ? today : getLatestHkTradingDay(today);
    }
    if (isQdiiFund(fund)) {
      return getPreviousTradingDay(isTradingDay(new Date(today + 'T00:00:00')) ? today : getLatestTradingDay(today));
    }
    return isTradingDay(new Date(today + 'T00:00:00')) ? today : getLatestTradingDay(today);
  }

  // 冻结三态（2026-08-25 最终规则，Web 与 mp1 完全一致；2026-10-17 修订蓝色/估值条件）：
  //   交易日 + 今日正式 NAV 已确认（nav.date === expected）→ { type: 'CONFIRMED_NAV', date }（蓝色今日日期）
  //   非交易日 + 最近正式 NAV 已确认（nav.date === expected）→ { type: 'CONFIRMED_NAV', date }（蓝色最近净值日期）
  //   交易日 + 今日 NAV 未发布 + 有估值   → { type: 'TODAY_ESTIMATE' }（灰色「估值」）
  //   其他                               → { type: 'NO_DATA' }（UI 留空）
  // 2026-10-17 修订：蓝色唯一条件 = nav.date === expected（交易日/非交易日统一）。
  // 旧实现 `!trading ||` 短路让非交易日任意旧确认净值都标蓝（周六库缺 10-13 起净值时
  // 显示蓝色 10-09），违反「非交易日 + 最近 NAV 未确认 → 留空」的本意。expected 已按
  // A股/港股/QDII 口径取最近应披露日，缓存缺该日就诚实留空，待补检回填后再变蓝。
  // 灰「估值」仅限交易日：非交易日的估值是上一交易日的陈旧值，显示同样误导。
  function getNavDisplayState(cacheEntry, accountFund) {
    if (!cacheEntry) return { type: 'NO_DATA' };
    var today = shanghaiDate();
    // 市场判定需要基金名称：FundStore 条目可能只含 code，名称来自账户基金对象
    var marketFund = accountFund || cacheEntry;
    var trading = isHkFund(marketFund)
      ? isHkTradingDay(new Date(today + 'T00:00:00'))
      : isTradingDay(new Date());
    var expected = expectedNavDateFor(marketFund);
    var nav = cacheEntry.nav || {};
    var hasConfirmedNav = nav.confirmed === true && nav.date &&
      Number.isFinite(Number(nav.value)) && Number(nav.value) > 0;
    var estimateReady = cacheEntry.estimate && cacheEntry.estimate.status === 'READY' &&
      cacheEntry.estimate.value !== null && cacheEntry.estimate.value !== undefined;
    if (hasConfirmedNav && String(nav.date) === expected) {
      return { type: 'CONFIRMED_NAV', date: String(nav.date) };
    }
    if (trading && estimateReady) {
      return { type: 'TODAY_ESTIMATE' };
    }
    return { type: 'NO_DATA' };
  }
  window.getNavDisplayState = getNavDisplayState;

  // 冻结刷新语义（2026-08-25）：刷新 = 增量检查当前账户全部持仓基金的最新状态。
  //   - 缓存中已有今日正式 NAV → 直接跳过，不重复请求；
  //   - 没有今日 NAV → 请求 today-nav（后端缓存优先，幂等）；
  //     - 返回有效今日净值 → 写入确认 NAV（confirmed=true）；
  //     - 今日净值未发布 → 保留已有正式 NAV，仅刷新今日估值；
  //   - 分批并发（每批 MAX_CONCURRENT）覆盖全部持仓，不裁剪前 20 只；
  //   - 不调用 /api/fund/:code?refresh=1 全量快照，不清空缓存。
  // 当前视图里真实渲染出来的基金 code（以 DOM 行为准）。
  // 「全部」视图会把子账户 / 组合账户的持仓一起渲染出来，但这些基金不在 active 账户的
  // funds 里，只按 active 账户取列表会漏掉它们 —— 表现为「点刷新净值没反应，点开详情抽屉才更新」。
  function visibleFundCodes() {
    var out = [];
    try {
      var rows = document.querySelectorAll('#view-root .fund-row[data-code]');
      for (var i = 0; i < rows.length; i += 1) {
        var code = rows[i] && rows[i].dataset ? String(rows[i].dataset.code || '') : '';
        if (code && out.indexOf(code) === -1) out.push(code);
      }
    } catch (err) { /* DOM 不可用时退回账户数据 */ }
    return out;
  }

  // 从任意账户查找基金对象（不局限于 active 账户）：子账户 / 组合账户持仓同样渲染在列表里，
  // 刷新与重绘必须覆盖到，否则它们永远停在旧净值。
  function findFundAnywhere(code) {
    var state = window.portfolioState;
    if (!state || !state.accounts) return null;
    var names = Object.keys(state.accounts);
    for (var i = 0; i < names.length; i += 1) {
      var acc = state.accounts[names[i]];
      if (!acc) continue;
      var funds = typeof state.effectiveFunds === 'function' ? state.effectiveFunds(acc) : (acc.funds || []);
      if (!Array.isArray(funds)) continue;
      for (var j = 0; j < funds.length; j += 1) {
        if (funds[j] && String(funds[j].code) === String(code)) return funds[j];
      }
    }
    return null;
  }

  function currentAccountFunds() {
    var state = window.portfolioState || {};
    var active = typeof state.getActive === 'function' ? state.getActive() : '';
    var account = state.accounts && state.accounts[active];
    var funds = account
      ? (typeof state.effectiveFunds === 'function' ? state.effectiveFunds(account) : (account.funds || []))
      : [];
    var list = Array.isArray(funds) ? funds.slice() : [];
    // 补齐：DOM 里渲染出来、但不在 active 账户列表中的基金（子账户 / 组合账户持仓）
    var seen = {};
    list.forEach(function (f) { if (f && f.code) seen[String(f.code)] = true; });
    visibleFundCodes().forEach(function (code) {
      if (seen[code]) return;
      var extra = findFundAnywhere(code);
      if (extra) { list.push(extra); seen[code] = true; }
    });
    return list;
  }

  function hasTodayConfirmedNav(code) {
    var cached = window.fundStore ? window.fundStore.get(code) : null;
    if (!cached || !cached.nav) return false;
    // 与徽章唯一判定入口 getNavDisplayState 保持一致：按「该基金应披露的净值日期」比较，
    // 而不是死板地等于今天。QDII/美股/全球基金的 NAV 披露日比中国本地日期晚一个交易日，
    // 用 shanghaiDate() 硬比会导致它们永远判定为「未确认」，从而每次刷新都重复请求。
    var expected = expectedNavDateFor(currentFund(code) || cached);
    return cached.nav.confirmed === true &&
      String(cached.nav.date) === expected &&
      Number.isFinite(Number(cached.nav.value)) && Number(cached.nav.value) > 0;
  }

  // explicitPercent：快照接口 latest_nav.changePercent（小数）。有值时优先用它，
  // 避免本地历史缺失导致涨跌幅算不出来（进而今日收益显示为空）。
  function applyTodayNav(code, date, navValue, explicitPercent) {
    var cached = window.fundStore ? window.fundStore.get(code) : null;
    if (!cached) return;
    var changePercent = (explicitPercent !== undefined && explicitPercent !== null && Number.isFinite(Number(explicitPercent)))
      ? Number(explicitPercent) : null;
    if (changePercent === null) {
      var history = cached._history && Array.isArray(cached._history.data) ? cached._history.data : [];
      var records = history
        .filter(function (item) { return item && item.date && Number.isFinite(Number(item.nav)); })
        .sort(function (left, right) { return String(left.date).localeCompare(String(right.date)); });
      var prevRecord = null;
      for (var i = records.length - 1; i >= 0; i -= 1) {
        if (String(records[i].date).localeCompare(String(date)) < 0) { prevRecord = records[i]; break; }
      }
      if (prevRecord && Number(prevRecord.nav) > 0) {
        changePercent = navValue / Number(prevRecord.nav) - 1;
      }
    }
    window.fundStore.update(code, {
      nav: {
        status: 'READY',
        date: date,
        value: navValue,
        percent: changePercent !== null ? changePercent : cached.nav.percent,
        confirmed: true
      }
    });
    if (typeof window.calculateTodayProfit === 'function') {
      window.fundStore.update(code, { todayProfit: window.calculateTodayProfit(cached) });
    }
  }

  // 从缓存直接计算正式净值涨跌幅（优先 nav.percent/changePercent，其次历史反推）。
  // 与徽章蓝色判定同源：蓝色正式净值 → 今日收益必须用该涨跌幅，绝不用估值顶替。
  function officialNavChangeFromCache(cached) {
    if (!cached || !cached.nav || !cached.nav.date) return null;
    var nav = cached.nav;
    if (nav.percent !== undefined && nav.percent !== null && Number.isFinite(Number(nav.percent))) {
      return Number(nav.percent);
    }
    if (nav.changePercent !== undefined && nav.changePercent !== null && Number.isFinite(Number(nav.changePercent))) {
      return Number(nav.changePercent);
    }
    var history = cached._history && Array.isArray(cached._history.data) ? cached._history.data : [];
    var records = history
      .filter(function (item) { return item && item.date && Number.isFinite(Number(item.nav)); })
      .sort(function (left, right) { return String(left.date).localeCompare(String(right.date)); });
    var idx = -1;
    for (var i = 0; i < records.length; i += 1) {
      if (String(records[i].date) === String(nav.date)) { idx = i; break; }
    }
    if (idx > 0 && Number(records[idx - 1].nav) > 0) {
      return Number(nav.value) / Number(records[idx - 1].nav) - 1;
    }
    return null;
  }

  function refreshEstimateOnly(code) {
    var fund = currentFund(code);
    var amount = fund ? (Number(fund.amount) || 0) : 0;
    return estimateFund(code, amount, true)
      .then(function (res) {
        if (res && res.success !== false && typeof window.mergeFundData === 'function') {
          window.mergeFundData(code, { estimate: res });
        }
      })
      .catch(function () { /* 单只失败不影响其他基金 */ });
  }

  // opts.navOnly = true：只拉今日官方净值，不回落去强拉估值（刷新按钮专用）。
  // 估值刷新改由「切换数据源」触发，避免点一次刷新就对全部持仓并发打第三方。
  // opts.onProgress（2026-12-01 二轮，additive）：刷新按钮真实进度回调——
  // 每只基金真实结算（成功/失败/兜底完成）后触发 {done, total}，绝不虚构计数。
  function refreshTodayNav(opts) {
    var navOnly = !!(opts && opts.navOnly);
    var onProgress = opts && typeof opts.onProgress === 'function' ? opts.onProgress : null;
    var bpCount = { done: 0, total: 0 };
    var report = function () { if (onProgress) onProgress({ done: bpCount.done, total: bpCount.total }); };
    var funds = currentAccountFunds();
    var stale = [];
    funds.forEach(function (f) {
      if (!f || !f.code) return;
      var code = String(f.code);
      if (!hasTodayConfirmedNav(code) && stale.indexOf(code) === -1) stale.push(code);
    });
    if (stale.length === 0) {
      // 观测日志：控制台可见「补检已发生且已收敛」，用于区分“没检查”与“检查后零请求”两种情况
      console.log('[TodayNav] 补检完成：当前账户最新交易日净值均已确认，零请求');
      markEstimatesRefreshed();
      report(); // total=0：本阶段无待补基金（按钮进度按已完成处理）
      return Promise.resolve();
    }
    console.log('[TodayNav] 补检：' + stale.length + ' 只基金待补（' + stale.slice(0, 8).join(', ') + (stale.length > 8 ? ' …' : '') + '）');
    bpCount.total = stale.length;
    report();
    var currentSource = preferredEstimateSource();
    var queue = stale.slice();
    var batchSize = MAX_CONCURRENT;
    // today-nav 对部分基金永远返回 provider-unavailable（数据源取不到当天净值），
    // 但详情抽屉走「导入 + 全量快照」能拿到 latest_nav。这里复用同一条链路做兜底，
    // 让「刷新净值」一次到位，不必逐个点开抽屉。
    var missing = [];

    function runBatch(codes) {
      return Promise.all(codes.map(function (code) {
        return requestJson(getApiBase() + '/api/fund/' + encodeURIComponent(code) + '/today-nav?source=' + encodeURIComponent(currentSource))
          .then(function (res) {
            var c = String(code);
            var navValue = res && res.nav !== undefined && res.nav !== null ? Number(res.nav) : NaN;
            if (res && res.success && res.date && Number.isFinite(navValue) && navValue > 0) {
              // 2026-10-17：today-nav 响应现附带 changePercent（服务端用 provider 连续序列 /
              // fund_nav 前一行推导，与 latest_nav.changePercent 同口径）。显式传入，避免本地
              // _history 有缺口（如 10-13~10-15 缺行）时把多日累计涨跌幅冒充单日今日收益。
              applyTodayNav(c, res.date, navValue, res.changePercent);
              return { code: c, nav: true };
            }
            // 今日正式 NAV 尚未发布：保留旧 NAV；navOnly 模式下记录待兜底，不拉估值
            if (navOnly) {
              if (missing.indexOf(c) === -1) missing.push(c);
              return { code: c, nav: false };
            }
            return refreshEstimateOnly(c).then(function () { return { code: c, nav: false }; });
          })
          .catch(function () {
            if (navOnly) {
              if (missing.indexOf(String(code)) === -1) missing.push(String(code));
              return { code: code, nav: false, error: true };
            }
            return refreshEstimateOnly(code).then(function () { return { code: code, nav: false }; })
              .catch(function () { return { code: code, nav: false, error: true }; });
          })
          .then(function (settled) {
            // 真实进度：无论成功/失败/待兜底，该基金本阶段已结算
            bpCount.done += 1;
            report();
            return settled;
          });
      }));
    }

    function drain() {
      if (queue.length === 0) return Promise.resolve();
      return runBatch(queue.splice(0, batchSize)).then(drain);
    }

    return drain()
      .catch(function () { /* 整体兜底：不影响后续渲染 */ })
      .then(function () { return deepFallback(missing, !!(opts && opts.deep), bpCount, report); })
      .then(function () {
        // 关键：净值写入 fundStore 后必须立即重绘列表行。
        // 旧代码这里走 scan(false, true)（estimateOnly=true），hydrateRow 会因为
        // estimateState 已是 'ready' 直接 return，一行都不重绘 —— 数据到位但界面不刷新，
        // 必须切 tab 或点开抽屉才显示。这里改为纯本地按 store 重绘，不发任何请求。
        renderRowsFromStore();
        markEstimatesRefreshed();
      });
  }

  // 每只基金每个账户每个页面会话只兜底一次：按「账户|基金」去重，避免跨账户串用、也避免 20 分钟轮询反复触发重量级同步
  var navDeepDone = {};

  function navDeepKey(code) {
    var accountName = window.portfolioState && window.portfolioState.getActive ? window.portfolioState.getActive() : '';
    return accountName + '|' + String(code);
  }

  // 兜底链路：与详情抽屉同源 —— refreshFund(code, true) 走 ?refresh=1&fast=1 全量快照，
  // 自带 404 → /api/fund/import/:code → 重试，因此未导入的基金也能拿到 latest_nav。
  function applySnapshotNav(code) {
    var key = navDeepKey(code);
    if (navDeepDone[key]) return Promise.resolve(false);
    navDeepDone[key] = true;
    if (typeof window.refreshFund !== 'function') return Promise.resolve(false);
    return window.refreshFund(code, true).then(function (res) {
      if (!res || res.success === false) return false;
      var latest = res.latest_nav || (res.fund && res.fund.latest_nav) || null;
      var value = latest ? Number(latest.nav) : NaN;
      if (!latest || !latest.date || !Number.isFinite(value) || value <= 0) return false;
      applyTodayNav(String(code), String(latest.date), value, latest.changePercent);
      return true;
    }).catch(function () { return false; });
  }

  // count/report（2026-12-01 二轮，additive）：兜底基金并入刷新按钮真实进度计数
  function deepFallback(codes, enabled, count, report) {
    if (!enabled || !codes.length) return Promise.resolve();
    var queue = codes.filter(function (code) { return !navDeepDone[navDeepKey(code)]; });
    if (count && report && queue.length) { count.total += queue.length; report(); }
    function drainDeep() {
      if (!queue.length) return Promise.resolve();
      return Promise.all(queue.splice(0, MAX_CONCURRENT).map(function (code) {
        return applySnapshotNav(code).then(function (r) {
          if (count && report) { count.done += 1; report(); }
          return r;
        });
      })).then(drainDeep);
    }
    return drainDeep();
  }

  // 把 fundStore 中已有的最新数据立即刷到持仓列表行上（纯本地，不发请求）
  function renderRowsFromStore() {
    document.querySelectorAll('#view-root .fund-row[data-code]').forEach(function (row) {
      var code = row.dataset.code;
      var fund = currentFund(code);
      if (!code || !fund) return;
      renderRowFromStore(row, code, fund);
    });
  }
  window.renderRowsFromStore = renderRowsFromStore;
  window.refreshTodayNav = refreshTodayNav;

  // 记录某账户最近一次成功刷新估值的时间（按账户），供 AI 诊断判断是否需要重新刷新
  function markEstimatesRefreshed() {
    var accountName = window.portfolioState && window.portfolioState.getActive ? window.portfolioState.getActive() : '';
    window.lastEstimatesRefreshAtByAccount = window.lastEstimatesRefreshAtByAccount || {};
    window.lastEstimatesRefreshAtByAccount[accountName] = Date.now();
  }
  window.markEstimatesRefreshed = markEstimatesRefreshed;

  function setFundMeta(row, fund) {
    var meta = row && row.querySelector('.fund-info small');
    if (!meta || !fund) return;
    // 二次验收：兜底与小程序 fundSectors.sectorNameOf 统一为「其他」（双端板块显示一致）
    var sector = FUND_SECTORS[fund.code] || fund.sector || sectorNameOfFund(fund) || fund.category || '\u5176\u4ed6';
    var text = fund.code + ' \u00b7 ' + sector;
    // This function is called by a DOM observer.  Do not rewrite an already
    // correct value, otherwise replaceChildren triggers the observer again.
    if (meta.dataset.fundMeta === text) return;
    var badge = meta.querySelector('.nav-updated-badge, .nav-estimate-badge');
    meta.dataset.fundMeta = text;
    meta.replaceChildren();
    if (badge) meta.appendChild(badge);

    var codeSpan = document.createElement('span');
    codeSpan.className = 'fund-code-text';
    codeSpan.textContent = fund.code;

    var sepSpan = document.createElement('span');
    sepSpan.className = 'fund-meta-sep';
    sepSpan.textContent = ' \u00b7 ';

    var sectorSpan = document.createElement('span');
    sectorSpan.className = 'fund-sector-text';
    sectorSpan.textContent = sector;

    meta.appendChild(codeSpan);
    meta.appendChild(sepSpan);
    meta.appendChild(sectorSpan);
  }

  function updateTodayCell(row, change, profit) {
    var cell = row.querySelector('.fund-today');
    if (!cell) return;
    delete cell.dataset.estimateUnavailable;
    cell.innerHTML = '<strong>' + formatMoney(profit) + '</strong><span>' + formatPercent(change) + '</span>';
    cell.classList.remove('market-up', 'market-down', 'market-flat');
    cell.classList.add(marketClass(change));
  }

  function showEstimateUnavailable(row) {
    var cell = row.querySelector('.fund-today');
    if (!cell) return;
    cell.dataset.estimateUnavailable = 'true';
    cell.innerHTML = '<strong>—</strong><span>待估值</span>';
    cell.classList.remove('market-up', 'market-down');
    cell.classList.add('market-flat');
  }

  function markNavUpdated(row, date, fund) {
    var meta = row.querySelector('.fund-info small');
    if (!meta) return;
    setFundMeta(row, fund || currentFund(row.dataset.code));
    
    // Remove estimate badge if present
    var estBadge = meta.querySelector('.nav-estimate-badge');
    if (estBadge) estBadge.remove();

    var mmddHyphen = formatMMDD(date);
    var mmddNoHyphen = mmddHyphen.replace('-', '');
    // 二次验收：蓝徽章直接显示实际净值日期（0820），不带「已更新」前缀（双端一致）
    var desktopText = mmddNoHyphen || mmddHyphen || '';
    var mobileText = mmddHyphen || desktopText;
    var badge = meta.querySelector('.nav-updated-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'nav-updated-badge';
    }
    badge.innerHTML = '<span class="desktop-tag-text">' + desktopText + '</span><span class="mobile-tag-text">' + mobileText + '</span>';
    badge.title = date ? '净值更新至 ' + date : '净值已更新';
    if (meta.firstChild !== badge) {
      meta.insertBefore(badge, meta.firstChild);
    }
  }

  // P4.5：灰色徽章（唯一灰章入口）。TODAY_ESTIMATE →「估值」；NO_DATA →「暂无数据」。
  function markEstimateBadge(row, fund, label) {
    var meta = row.querySelector('.fund-info small');
    if (!meta) return;
    setFundMeta(row, fund || currentFund(row.dataset.code));

    // Remove updated badge if present
    var upBadge = meta.querySelector('.nav-updated-badge');
    if (upBadge) upBadge.remove();

    var badge = meta.querySelector('.nav-estimate-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'nav-estimate-badge';
    }
    var text = label || '估值';
    badge.innerHTML = '<span class="desktop-tag-text">' + text + '</span><span class="mobile-tag-text">' + text + '</span>';
    badge.title = '今日估算数据（非官方净值）';
    if (meta.firstChild !== badge) {
      meta.insertBefore(badge, meta.firstChild);
    }
  }

  // P4.5：单请求 20s 超时保护——成功/失败/超时都必须 settle，杜绝「永远刷新中」。
  // 超时后当前请求结束（abort）、保留已有缓存、UI 显示已有数据、不无限重试。
  var REQUEST_TIMEOUT_MS = 20000;
  function requestJson(url, options) {
    var headers = Object.assign({}, (options && options.headers) || {}, window.auth && window.auth.authHeaders ? window.auth.authHeaders() : {});
    var controller = (typeof AbortController === 'function') ? new AbortController() : null;
    var timer = controller ? window.setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS) : null;
    return fetch(url, Object.assign({}, options, { headers: headers, signal: controller ? controller.signal : undefined }))
      .then(function (response) {
        if (!response.ok) {
          var error = new Error('HTTP ' + response.status);
          error.status = response.status;
          throw error;
        }
        return response.json();
      })
      .finally(function () {
        if (timer !== null) window.clearTimeout(timer);
      });
  }

  function refreshFund(code, force) {
    // 详情快照（持仓/历史净值）始终走服务端缓存/快速模式：持仓季度更新、历史每日增量
    var endpoint = getApiBase() + '/api/fund/' + encodeURIComponent(code) + (force ? '?refresh=1&fast=1' : '');
    return requestJson(endpoint).catch(function (error) {
      if (error.status !== 404) throw error;
      var importUrl = getApiBase() + '/api/fund/import/' + encodeURIComponent(code) + (force ? '?force=1' : '');
      return requestJson(importUrl)
        .then(function () { return requestJson(endpoint); });
    });
  }

  function estimateFund(code, amount, force) {
    var endpoint = getApiBase() + '/api/fund/' + encodeURIComponent(code) + '/estimate?amount=' + encodeURIComponent(amount) + (force ? '&force=1' : '');
    var source = preferredEstimateSource();
    if (source === 'auto') {
      // 自动模式：不传 mode，后端并行「小倍养基 / 养基宝 → 本地引擎」先到先得，最快返回有效估值
      // 不锁定单一数据源，避免一个慢源拖住整体估值显示
    } else if (source === 'local') {
      endpoint += '&mode=local';
    } else if (typeof window.getProviderStatus === 'function') {
      var available = window.getProviderStatus();
      if (available[source] === true) {
        endpoint += '&mode=provider&source=' + encodeURIComponent(source);
      } else {
        endpoint += '&mode=local';
      }
    } else {
      endpoint += '&mode=provider&source=' + encodeURIComponent(source);
    }
    var t0 = Date.now();
    return requestJson(endpoint).then(function (res) {
      var actual = res && (res.data_source_actual || res.source || res.estimate_source);
      var hasEst = !!(res && res.estimate_change !== undefined && res.estimate_change !== null);
      console.log('[estimate][web] code=' + code + ' reqSource=' + source + ' actual=' + actual + ' hit=' + hasEst + ' latency=' + (Date.now() - t0) + 'ms');
      return res;
    });
  }

  function preferredEstimateSource() {
    var accountName = window.portfolioState && window.portfolioState.getActive ? window.portfolioState.getActive() : '';
    try {
      var stored = localStorage.getItem('estimate_source_' + accountName);
      // 历史 'local' 迁移为 'auto'（不覆盖有效手动选择 xiaobeiyangji / yangjibao）
      if (stored === 'local') return 'auto';
      // 默认 'auto'：后端并行「小倍养基 / 养基宝 → 本地引擎」先到先得，优先已连接第三方、不锁定单一慢源
      return stored || 'auto';
    } catch (err) {
      return 'auto';
    }
  }

  function runTask(task) {
    active += 1;
    task().finally(function () {
      active -= 1;
      drain();
    });
  }

  function drain() {
    while (active < MAX_CONCURRENT && queue.length) runTask(queue.shift());
  }

  function enqueue(task) {
    queue.push(task);
    drain();
  }

  // 2026-10-30：暴露估值队列空闲状态 —— 打开网站时「更新估值」第一优先级，
  // 净值补检（app-refactor checkTodayNavOnce）须等本队列清空后再启动，
  // 避免两类请求同时并发抢占服务端/第三方数据源（用户口径：估值优先，净值补全可以慢）。
  window.estimatesIdle = function () { return active === 0 && queue.length === 0; };

  function renderRowFromStore(row, code, fund) {
    if (!row || !row.isConnected) return;

    var cached = window.fundStore.get(code);

    // P4.5 统一三态徽章（唯一判定入口 getNavDisplayState，与 mp1 完全一致）：
    //   CONFIRMED_NAV → 蓝色「实际净值日期」；TODAY_ESTIMATE → 灰色「估值」；NO_DATA → 灰色「暂无数据」
    var displayState = getNavDisplayState(cached, fund);
    // 今日收益与徽章严格同源（通用规则，不针对任何单只基金）：
    //   蓝色正式净值 → 净值涨跌幅；灰色估值 → 今日估值；无数据 → 待估值
    var amount = fund ? (Number(fund.amount) || 0) : 0;
    var change = null;
    var profit = null;
    if (displayState.type === 'CONFIRMED_NAV') {
      change = officialNavChangeFromCache(cached);
      profit = change === null ? null : amount * change;
    } else if (displayState.type === 'TODAY_ESTIMATE') {
      change = (cached.estimate && cached.estimate.value !== null && cached.estimate.value !== undefined)
        ? Number(cached.estimate.value) : null;
      profit = change === null ? null : amount * change;
    }
    // 同步预计算字段，保证账户汇总/排序等共用同一口径
    if (cached.todayProfit && (change !== null || profit !== null)) {
      cached.todayProfit.percent = change;
      cached.todayProfit.value = profit;
      cached.todayProfit.status = change === null ? 'EMPTY' : 'READY';
      // 同步到账户基金对象（f.today / f.todayEstimate），保证顶部汇总/排序同一口径
      if (typeof window.fundStore.propagate === 'function') window.fundStore.propagate(code);
    }
    if (displayState.type === 'CONFIRMED_NAV') {
      markNavUpdated(row, displayState.date, fund);
    } else if (displayState.type === 'TODAY_ESTIMATE') {
      markEstimateBadge(row, fund, '估值');
    } else {
      var meta = row.querySelector('.fund-info small');
      if (meta) {
        var estBadge = meta.querySelector('.nav-estimate-badge');
        if (estBadge) estBadge.remove();
        var upBadge = meta.querySelector('.nav-updated-badge');
        if (upBadge) upBadge.remove();
      }
    }

    diagLog('[BADGE_DECISION]', 'code=' + code,
      'state=' + displayState.type,
      'nav_date=' + cached.nav.date,
      'nav_confirmed=' + cached.nav.confirmed,
      'estimate_status=' + cached.estimate.status);

    if (change !== null && Number.isFinite(change)) {
      updateTodayCell(row, change, profit);
      row.dataset.estimateState = 'ready';
    } else {
      showEstimateUnavailable(row);
      row.dataset.estimateState = 'unavailable';
    }
  }

  function hydrateRow(row, force, estimateOnly) {
    if (!row) return;
    var code = row.dataset.code;
    var fund = currentFund(code);
    if (!code || !fund) return;
    setFundMeta(row, fund);

    // Sync fund object with latest fundStore data on load
    if (window.fundStore && typeof window.fundStore.propagate === 'function') {
      window.fundStore.propagate(code);
    }

    var cached = window.fundStore ? window.fundStore.get(code) : null;
    var hasValidCache = cached && Number.isFinite(cached.todayProfit.percent);

    // If we have valid cached data and we are not forcing a refresh,
    // we can immediately display it and set state to ready!
    if (hasValidCache && !force && row.dataset.estimateState !== 'loading' && !estimateOnly) {
      renderRowFromStore(row, code, fund);
      
      // 静默后台增量：读服务端缓存快照（fast 不触发 importFund）同步最新正式净值日期 + 今日估值，
      // 不清缓存、不强制重拉——保证登录/页面加载后 QDII 等基金能显示真实 NAV 日期而非一直估值。
      window.fundDataService.refresh(code, false).then(function() {
        renderRowFromStore(row, code, fund);
      }).catch(function() {});
      return;
    }

    if (row.dataset.estimateState === 'loading' || (!force && (row.dataset.estimateState === 'ready' || row.dataset.estimateState === 'unavailable'))) return;

    row.dataset.estimateState = 'loading';
    enqueue(function () {
      return window.fundDataService.refresh(code, force, { estimateOnly: estimateOnly }).then(function() {
        renderRowFromStore(row, code, fund);
      }).catch(function() {
        if (row.isConnected) {
          renderRowFromStore(row, code, fund);
          if (row.dataset.estimateState === 'loading') {
            row.dataset.estimateState = 'error';
          }
        }
      });
    });
  }

  function scan(force, estimateOnly) {
    // 退出/未登录时不扫描估值：避免旧账号后台任务在退出后继续抓取、持有旧数据引用
    var st = window.portfolioState;
    if (!st || typeof st.getActive !== 'function' || !st.getActive()) return;
    if (!window.auth || !window.auth.state || !window.auth.state.token) return;
    document.querySelectorAll('#view-root .fund-row[data-code]').forEach(function (row) {
      // 初次/切换 tab 进入：不强制重抓基金详情，走服务端缓存，避免多基金排队卡顿
      hydrateRow(row, force, estimateOnly);
    });
  }

  window.refreshFundEstimates = function (arg) {
    var estimateOnly = false;
    if (typeof arg === 'boolean') {
      estimateOnly = arg;
    } else if (arg && typeof arg === 'object') {
      estimateOnly = arg.estimateOnly === true;
    }
    document.querySelectorAll('#view-root .fund-row[data-code]').forEach(function (row) {
      delete row.dataset.estimateState;
    });
    scan(true, estimateOnly);
  };

  // 单行刷新：详情抽屉刷新出最新净值后，同步更新持仓列表对应行（走缓存，不重复抓取）
  window.refreshListRow = function (code) {
    var row = document.querySelector('#view-root .fund-row[data-code="' + String(code) + '"]');
    if (!row) return;
    delete row.dataset.estimateState;
    hydrateRow(row, false);
  };

  // P3.4：当前视图可见的基金 code 列表（数据源切换只刷新可见行）
  function visibleFundCodes() {
    var codes = [];
    document.querySelectorAll('#view-root .fund-row[data-code]').forEach(function (row) {
      var c = row.dataset.code;
      if (c && codes.indexOf(String(c)) === -1) codes.push(String(c));
    });
    return codes;
  }

  // P3.4：切换数据源的统一刷新入口（每次切换仅触发一次；带请求版本保护 + 结果提示 + 诊断日志）
  // 调用链：用户选择 source → applySourceSelection 写 localStorage → triggerSourceRefresh
  //   → fundDataService.refresh(code, true, {version}) → mergeFundData → FundStore
  //   → renderRowFromStore（按冻结优先级重算 badge）→ todayProfit 重算 → showToast 结果提示
  function triggerSourceRefresh(opts) {
    opts = opts || {};
    var to = opts.to || preferredEstimateSource();
    var from = opts.from;
    var version = ++sourceRequestVersion;
    window.__sourceRefreshVersion = version;
    diagLog('[SOURCE_SWITCH]', 'account=' + (window.portfolioState && window.portfolioState.getActive ? window.portfolioState.getActive() : ''),
      'from=' + (from || '-'), 'to=' + to, 'version=' + version);

    var codes = visibleFundCodes();
    if (codes.length === 0) {
      diagLog('[SOURCE_SWITCH]', 'no visible rows to refresh');
      return;
    }
    var results = [];
    codes.forEach(function (code) {
      var row = document.querySelector('#view-root .fund-row[data-code="' + String(code) + '"]');
      if (row) row.dataset.estimateState = 'loading'; // 立即给出刷新状态反馈
      refreshSourceRow(code, to, version, results);
    });
    // 用独立计数器确保 summary 在所有行结束后触发
    pendingSourceSummary = { version: version, to: to, remaining: codes.length, results: results };
  }

  // 等待所有行 refresh 完成后再汇总（避免过早提示）
  var pendingSourceSummary = null;
  function maybeSummarizeSourceRefresh() {
    if (!pendingSourceSummary) return;
    pendingSourceSummary.remaining -= 1;
    if (pendingSourceSummary.remaining > 0) return;
    var summary = pendingSourceSummary;
    pendingSourceSummary = null;
    if (summary.version !== window.__sourceRefreshVersion) {
      diagLog('[SOURCE_REFRESH_SUMMARY]', 'skipped stale version=' + summary.version);
      return; // 已有更新的切换，交给新切换汇总
    }
    summarizeSourceRefresh(summary.to, summary.version, summary.results);
  }

  function refreshSourceRow(code, to, version, results) {
    var fund = currentFund(code);
    diagLog('[SOURCE_REFRESH_START]', 'source=' + to, 'version=' + version, 'code=' + code);
    window.fundDataService.refresh(code, true, { version: version, estimateOnly: true }).then(function () {
      if (version !== window.__sourceRefreshVersion) {
        diagLog('[SOURCE_REFRESH_END]', 'source=' + to, 'version=' + version, 'code=' + code, 'result=discarded(stale)');
        maybeSummarizeSourceRefresh();
        return;
      }
      var cached = window.fundStore.get(code);
      var est = cached.estimate;
      var hasEstimate = Boolean(est && est.status === 'READY' && est.value !== null && est.value !== undefined);
      diagLog('[SOURCE_REFRESH_RESULT]', 'source=' + to, 'version=' + version, 'code=' + code,
        'estimate_status=' + (est ? est.status : 'EMPTY'),
        'trade_date=' + (est ? (est.trade_date || est.date || null) : null));
      var row = document.querySelector('#view-root .fund-row[data-code="' + String(code) + '"]');
      if (row && row.isConnected) renderRowFromStore(row, code, fund);
      results.push({ code: code, hasEstimate: hasEstimate });
      diagLog('[SOURCE_REFRESH_END]', 'source=' + to, 'version=' + version, 'code=' + code, 'result=ok');
      maybeSummarizeSourceRefresh();
    }).catch(function (err) {
      diagLog('[SOURCE_REFRESH_END]', 'source=' + to, 'version=' + version, 'code=' + code, 'result=error', err && err.message);
      // P4.5：失败也必须结束该行 loading——立即用现有缓存重渲染，禁止永久「刷新中」
      var row = document.querySelector('#view-root .fund-row[data-code="' + String(code) + '"]');
      if (row && row.isConnected) renderRowFromStore(row, code, fund);
      results.push({ code: code, status: 'ERROR', error: err });
      maybeSummarizeSourceRefresh();
    });
  }

  function showSourceToast(message, type) {
    if (typeof window.showToast === 'function') {
      window.showToast(message, type);
    } else {
      diagLog('[SOURCE_TOAST]', message);
    }
  }

  function summarizeSourceRefresh(to, version, results) {
    if (version !== window.__sourceRefreshVersion) return;
    var label = sourceDisplayName(to);
    if (to === 'auto') {
      showSourceToast('自动：已基于多源（小倍/养基宝/本地引擎）快速估值', 'success');
      return;
    }
    var errors = results.filter(function (r) { return r.status === 'ERROR'; });
    var hasData = results.some(function (r) { return r.hasEstimate; });
    if (results.length > 0 && errors.length === results.length) {
      showSourceToast(label + '：数据获取失败，已保留当前数据', 'error');
    } else if (!hasData) {
      showSourceToast(label + '：暂无今日估值数据，已保留最近确认净值', 'warning');
    } else {
      showSourceToast(label + '：已获取今日估值', 'success');
    }
  }

  window.triggerSourceRefresh = triggerSourceRefresh;

  var scanQueued = false;
  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    window.requestAnimationFrame(function () {
      scanQueued = false;
      scan();
    });
  }

  var observer = new MutationObserver(scheduleScan);
  // Rows are recreated when the active view is mounted. Watching only that
  // boundary prevents normal estimate-cell writes from scheduling re-scans.
  observer.observe(document.getElementById('view-root') || document.body, { childList: true });
  // P3.18：暴露交易日判断供分析页复用（不新建第二套交易日算法）
  window.__isTradingDay = isTradingDay;
  scan();
}());
