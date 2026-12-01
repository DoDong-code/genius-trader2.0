import { http } from '../../utils/request.js';
import { shanghaiDate, officialNavChange, expectedNavDateFor, inferDataStatusFromEstimate, isTradingDay, isHkFund, isHkTradingDay, getNavDisplayState } from '../../utils/tradingDay.js';
import { assetClassOf, sectorNameOf } from '../../utils/fundSectors.js';
import { pct, money } from '../../utils/format.js';
const app = getApp();
// 周末净值补检守卫（纯函数，node --test 可测，见 server/tests/navSyncGuard.test.js）
const navSyncGuard = require('../../utils/navSyncGuard.js');

function syncFundAcrossAccounts(code, updates) {
  const accounts = app.globalData.accounts || {};
  Object.keys(accounts).forEach(name => {
    const acc = accounts[name];
    if (!acc || !Array.isArray(acc.funds)) return;
    acc.funds.forEach(fund => {
      if (fund.code === code) {
        Object.keys(updates).forEach(key => {
          if (key === 'todayEstimate') {
            const amt = Number(fund.amount) || 0;
            fund.todayEstimate = amt * (updates.today || 0);
          } else {
            fund[key] = updates[key];
          }
        });
      }
    });
  });
}

const COLUMN_LABELS = {
  holdingProfit: '持有收益',
  todayProfit: '今日收益',
  amount: '持有金额'
};

const COLUMN_WIDTHS = {
  holdingProfit: 'minmax(130rpx, 0.74fr)',
  todayProfit: 'minmax(120rpx, 0.62fr)',
  amount: 'minmax(130rpx, 0.74fr)'
};

const SORT_CYCLES = {
  holding: ['default', 'holdingProfitAsc', 'holdingProfitDesc', 'holdingRateAsc', 'holdingRateDesc'],
  today: ['default', 'todayProfitAsc', 'todayProfitDesc', 'todayRateAsc', 'todayRateDesc'],
  amount: ['default', 'amountAsc', 'amountDesc']
};

const SORT_LABELS = {
  default: '默认顺序',
  holdingProfitAsc: '持有收益 低→高',
  holdingProfitDesc: '持有收益 高→低',
  holdingRateAsc: '持有收益率 低→高',
  holdingRateDesc: '持有收益率 高→低',
  todayProfitAsc: '今日收益 低→高',
  todayProfitDesc: '今日收益 高→低',
  todayRateAsc: '今日估算 低→高',
  todayRateDesc: '今日估算 高→低',
  amountAsc: '持有金额 低→高',
  amountDesc: '持有金额 高→低'
};

const COLUMN_FOR_STATE = {
  default: '',
  holdingProfitAsc: 'holding', holdingProfitDesc: 'holding', holdingRateAsc: 'holding', holdingRateDesc: 'holding',
  todayProfitAsc: 'today', todayProfitDesc: 'today', todayRateAsc: 'today', todayRateDesc: 'today',
  amountAsc: 'amount', amountDesc: 'amount'
};

Page({
  data: {
    activeAccountName: '',
    // 刷新按钮「进行中」状态（图标旋转 + 禁止重复点击）
    refreshing: false,
    refreshPct: 0, // 刷新圆钮真实进度 0-100（逐基金真实结算计数）
    // scroll-view 自定义下拉刷新「进行中」状态（true=显示转圈，false=收起）
    pullRefreshing: false,
    totalAssetsStr: '¥0',
    todayProfit: 0,
    todayProfitStr: '¥0.00',
    todayProfitPctStr: '0.00%',

    // Custom Topbar heights
    statusBarHeight: 20,
    navBarHeight: 44,

    // Holding profit metrics
    totalProfit: 0,
    totalProfitStr: '¥0',
    totalProfitPctStr: '0.00%',

    // Ticking Status Clock
    timeStr: '00:00:00',
    dateStr: '2026-08-05',

    // Filters
    activeCategory: '全部',

    // Account segmented tabs (持仓页：只展示「有持仓」的账户，无「全部」)
    accountTabs: [],
    selectedAccountTab: '',
    // 账户 tab 布局状态：tab 总长超过 2/3 屏宽时为 true（单独一行），否则与时间组同一行（纯 UI 布局，非业务逻辑）
    accountTabFullRow: false,

    // 数据源切换（与网页端 estimate_source_<account> 对齐：auto / local / yjb / xbyj）
    // 默认 auto：后端并行「小倍养基 / 养基宝 → 本地引擎」先到先得，优先已连接第三方、不锁定单一慢源
    estimateSource: 'auto',
    estimateSourceLabel: '自动(优先第三方)',

    // Sorting state machine
    sortState: 'default',

    // Column customization
    columnOrder: ['todayProfit', 'holdingProfit', 'amount'],
    columnLabels: COLUMN_LABELS,
    headerColumns: [],
    gridTemplateColumns: '',
    filteredFunds: [],

    // 数据标识状态机（对齐网页端 live-estimates.js）
    navDateMap: {},  // code -> { navDate: 'yyyy-mm-dd', source: 'local'|'xiaobeiyangji'|'yangjibao', day: 'yyyy-mm-dd' }
    // 注意：navDatePending 不放 data（data 会 JSON 序列化，Set 会退化）；改为实例变量 this._navDatePending，见 _initNavDatePending()

    // 基金详情抽屉
    showDrawer: false,
    drawerVisible: false,
    drawerSettled: false,  // 滑入动画完成后置 true，用于移除 drawer-panel 的 transform（让 fundDetail 内 fixed 弹窗正常铺满）
    drawerCode: '',
    drawerTopPad: 0,
    drawerCloseTop: 0,

    // 盈亏分析抽屉（2026-11-30 从 Web 端移植）：今日收益点击打开
    pnlDrawerVisible: false,
    pnlFunds: [],          // [{code,name,amount,profit,pct}] 页面已按官方净值/估值口径算好
    pnlTodayProfit: 0,     // 与汇总卡「今日收益」同源
    pnlTodayRate: 0,       // 当日收益率（小数）

    // Add Fund Modal inputs
    showAddModal: false,
    newFundCode: '',
    newFundName: '',
    newFundAmount: '',
    newFundProfit: '',
    authUser: null,  // 正式登录用户 { id, email }；null = 游客模式
    lookupStatus: '请输入6位代码自动查询匹配',
    lookupSuccess: false,
    fundsCatalog: [], // 全量基金目录（fund_code, fund_name），用于名称→代码模糊搜索

    // Customize header modal
    showCustomizeModal: false,
    tempColumnOrder: [],
    draggingIndex: -1,
    dragOffsetY: 0,
    dragStartY: 0,
    dragStartIndex: -1,
    dragCurrentIndex: -1,
    itemOffsets: [],  // 每个 item 的让位 transform（被拖项由 dragOffsetY 控制）
    itemHeightPx: 0,
    listTopPx: 0,

    windowWidth: 375
  },

  // 统一初始化 navDatePending：必须是纯运行时 Set（实例变量，不放 data，避免 JSON 序列化退化成 {}）
  // 在 onLoad / onShow / refreshData 等入口调用，保证 _refreshNavDatesIfNeeded 执行前一定是 Set
  _initNavDatePending() {
    if (!(this._navDatePending instanceof Set)) {
      this._navDatePending = new Set();
    }
  },

  onLoad() {
    this._initNavDatePending();
    let windowWidth = 375;
    try {
      const info = (typeof wx.getWindowInfo === 'function') ? wx.getWindowInfo() : wx.getSystemInfoSync();
      windowWidth = info.windowWidth || 375;
    } catch (e) { /* ignore */ }

    const savedOrder = wx.getStorageSync('genius-trader-column-order') || ['todayProfit', 'holdingProfit', 'amount'];
    const validOrder = savedOrder.filter(k => COLUMN_LABELS[k]);
    if (validOrder.length !== 3) validOrder.push(...['todayProfit', 'holdingProfit', 'amount'].filter(k => !validOrder.includes(k)));

    this.setData({
      statusBarHeight: app.globalData.statusBarHeight,
      navBarHeight: app.globalData.navBarHeight,
      windowWidth,
      columnOrder: validOrder
    });

    this.buildHeaderColumns();
    this.initClock();
  },

  onUnload() {
    if (this.clockInterval) {
      clearInterval(this.clockInterval);
    }
    if (this._navIdleTimer) {
      clearTimeout(this._navIdleTimer);
      this._navIdleTimer = null;
    }
  },

  onShow() {
    this._initNavDatePending();
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().highlight('/pages/portfolio/portfolio');
    }
    this.setData({ authUser: (app.globalData.auth && app.globalData.auth.user) || null });
    this.refreshData();
    // 非交易日净值补检（2026-10-17）：周末/节假日本地与库里存的净值可能落后最近交易日，
    // 而 onShow 原本从不发起净值请求（交易日冻结规则不变）→ 展示的一直是旧净值。
    // 非交易日最近交易日净值已定档、无盘中污染风险。判定逻辑见 utils/navSyncGuard.js：
    //   - _nonTradingNavSyncing 防同实例并发；仅「全部基金取到净值」才置 _nonTradingNavSynced（会话级去重）；
    //   - 失败/部分失败不标记成功，下次 onShow 自动重试（today-nav 幂等且服务端缓存优先，
    //     已确认基金零请求，重试收敛、无高频请求风险）；syncTodayNav 单只失败被静默 catch，
    //     故以返回值 updated/total 差值识别失败，不依赖 Promise reject。
    if (navSyncGuard.shouldStartNonTradingSync({
      synced: this._nonTradingNavSynced,
      syncing: this._nonTradingNavSyncing,
      isTrading: isTradingDay(new Date())
    })) {
      this._nonTradingNavSyncing = true;
      Promise.resolve(this.syncTodayNav())
        .then(res => {
          if (navSyncGuard.judgeNonTradingSyncResult(res).success) {
            this._nonTradingNavSynced = true;
          }
          this.refreshData(); // 全部/部分成功都要立刻重算徽章与今日收益
        })
        .catch(() => { /* 网络异常/超时：不标记成功，下次 onShow 重试 */ })
        .finally(() => { this._nonTradingNavSyncing = false; });
    }
    // 交易日盘中净值补检（2026-11-05，与 Web 2026-10-30 修复同步）：
    // 昨晚服务端漏跑每日净值同步时，盘中打开小程序也能补齐漏掉的最近披露日净值
    this._maybeTradingNavCheck();
    this.updateClock();
  },

  onReady() {
    this.measureAccountTabs();
  },

  // 测量账户 tab 总宽，超过 2/3 屏宽则单独成行（纯 UI 布局，不触碰 tab 选择/数据逻辑）
  measureAccountTabs() {
    const tabs = this.data.accountTabs;
    if (!tabs || tabs.length <= 1) {
      if (this.data.accountTabFullRow) this.setData({ accountTabFullRow: false });
      return;
    }
    wx.createSelectorQuery().in(this)
      .select('.account-segmented').boundingClientRect()
      .exec(res => {
        const rect = res && res[0];
        if (!rect || !rect.width) return;
        let winW = 375;
        try { winW = (wx.getWindowInfo ? wx.getWindowInfo().windowWidth : wx.getSystemInfoSync().windowWidth) || 375; } catch (e) {}
        const full = rect.width > winW * 2 / 3;
        if (full !== this.data.accountTabFullRow) this.setData({ accountTabFullRow: full });
      });
  },

  // 登录 / 注册入口（未登录）
  goLogin() {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  // 进入账号中心（已登录）
  goProfile() {
    wx.navigateTo({ url: '/pages/profile/profile' });
  },

  // 下拉刷新 = 只刷新估值（force=1 绕过服务端 5 分钟缓存）；净值刷新归「刷新净值」按钮负责。
  // 手势来源：scroll-view 自带 refresher（页面级 enablePullDownRefresh 的手势会被 scroll-view 吞掉，
  // 导致旧代码里 onPullDownRefresh 根本不触发、看不到 loading）。pullRefreshing 控制转圈收起。
  onPullDownRefresh() {
    if (this._pullRefreshing) return;
    this._pullRefreshing = true;
    this.setData({ pullRefreshing: true });
    wx.showLoading({ title: '正在刷新估值...', mask: true });
    const source = this.data.estimateSource || 'local';
    const done = () => {
      wx.hideLoading();
      this.setData({ pullRefreshing: false });
      this._pullRefreshing = false;
      try { wx.stopPullDownRefresh(); } catch (e) { /* 页面级下拉不存在时忽略 */ }
    };
    Promise.resolve(this.refreshEstimatesBySource(source, { force: true, showLoading: false, toast: false }))
      .then(res => {
        this.refreshData();
        this._showEstimateResult(res);
      })
      .catch(() => { wx.showToast({ title: '刷新失败，请重试', icon: 'none' }); })
      .finally(done);
  },

  initClock() {
    this.updateClock();
    this.clockInterval = setInterval(() => {
      this.updateClock();
    }, 1000);
  },

  updateClock() {
    const pad = n => String(n).padStart(2, '0');
    const now = new Date();
    const utc = now.getTime() + now.getTimezoneOffset() * 60000;
    const shanghaiTime = new Date(utc + 3600000 * 8);

    const hh = pad(shanghaiTime.getHours());
    const mm = pad(shanghaiTime.getMinutes());
    const ss = pad(shanghaiTime.getSeconds());
    const y = shanghaiTime.getFullYear();
    const m = pad(shanghaiTime.getMonth() + 1);
    const d = pad(shanghaiTime.getDate());

    this.setData({
      timeStr: `${hh}:${mm}:${ss}`,
      dateStr: `${y}-${m}-${d}`
    });
  },

  // 刷新按钮 = 只拉今日官方净值（对齐网页端「刷新净值」按钮）。
  // 不再强拉估值：估值由「切换数据源」和「下拉刷新」触发，避免一次点击对全持仓并发打第三方。
  // 2026-12-01（二轮）：真实进度——圆钮中心显示真实百分比（逐基金真实结算计数），
  // 不再用无限旋转圈与全局 showLoading 遮罩。
  onRefreshClick() {
    if (this.data.refreshing || this._pullRefreshing) return; // 防重复点击
    this.setData({ refreshing: true, refreshPct: 0 });
    const reportPct = p => {
      if (!p || !p.total) return;
      this.setData({ refreshPct: Math.min(100, Math.round((p.done / p.total) * 100)) });
    };
    Promise.resolve(this.syncTodayNav(reportPct))
      .then(nav => {
        this.setData({ refreshPct: 100 }); // 全部真实基金结算完成
        this.refreshData();
        const total = (nav && nav.total) || 0;
        const updated = (nav && nav.updated) || 0;
        if (!total) wx.showToast({ title: '当前账户无持仓', icon: 'none' });
        else if (updated > 0) wx.showToast({ title: `净值已更新 ${updated}/${total} 条`, icon: 'none' });
        else wx.showToast({ title: '今日净值暂未发布', icon: 'none' });
      })
      .catch(() => { wx.showToast({ title: '刷新失败，请重试', icon: 'none' }); })
      .finally(() => {
        // 让 100% 短暂可见后恢复原样
        setTimeout(() => this.setData({ refreshing: false, refreshPct: 0 }), 400);
      });
  },

  // 按真实刷新结果提示：全部成功 / 部分失败 / 失败；res 为 null（已有刷新占用）时不提示
  _showEstimateResult(res) {
    if (!res) return;
    if (res.updated > 0 && res.failed > 0) {
      wx.showToast({ title: `已更新 ${res.updated} 条，${res.failed} 条失败`, icon: 'none' });
    } else if (res.updated > 0) {
      wx.showToast({ title: `估值已更新 ${res.updated} 条`, icon: 'success' });
    } else {
      wx.showToast({ title: '估值刷新失败', icon: 'none' });
    }
  },

  // P3.18-NET：批量同步当天净值（后端 today-nav 幂等：命中 fund_nav 缓存直接返回，不重复请求 provider）。
  // 调用入口：显式刷新（下拉刷新/刷新按钮）+ 交易日盘中补检 _maybeTradingNavCheck（2026-11-05，
  // 20 分钟节流 + 估值优先等待）；切 Tab/切数据源不调用（读本地缓存，不发起净值请求）。
  // 返回 Promise：供下拉刷新/手动刷新串行等待净值同步完成后再刷估值（不改变原有幂等语义）
  // 返回 Promise<{total, updated}>：updated = 真正取到今日官方净值的基金数。
  // 供刷新按钮按真实结果提示（单只失败被静默 catch，旧代码因此永远弹「净值已更新」）。
  // 2026-12-01（二轮）：onProgress（可选）——每只基金真实结算后触发 {done,total}，
  // 刷新圆钮显示真实百分比（deep 兜底基金并入计数），绝不虚构进度。
  syncTodayNav(onProgress) {
    this._navDeepDone = this._navDeepDone || {};
    const account = app.getActiveAccount();
    const funds = (account && account.funds) || [];
    if (!funds.length) return Promise.resolve({ total: 0, updated: 0 });
    const codes = [...new Set(funds.map(f => f && f.code).filter(Boolean))].slice(0, 20); // 并发上限
    const missing = [];
    const bp = { done: 0, total: codes.length };
    const report = () => { if (typeof onProgress === 'function') onProgress({ done: bp.done, total: bp.total }); };
    report();
    const tasks = codes.map(code =>
      http.get(`/api/fund/${encodeURIComponent(code)}/today-nav`, null, { silent: true })
        .then(res => {
          if (!res || !res.success || !res.cached || !res.nav) {
            if (missing.indexOf(code) === -1) missing.push(code);
            return 0;
          }
          // 缓存已就绪：更新 navDateMap，让当前页面徽章立即变蓝（不等下次快照）。
          // 2026-10-17：today-nav 响应附带 changePercent（服务端 provider 连续序列推导），
          // 显式传入 _applyNavDate，今日收益立即正确，不再依赖 fast=1 回源回填。
          this._applyNavDate(
            code, res.date, res.source || 'xiaobeiyangji',
            Number.isFinite(Number(res.changePercent)) ? Number(res.changePercent) : null,
            Number(res.nav)
          );
          return 1;
        })
        .catch(() => {
          // 静默：单只失败不影响其他；记录待兜底
          if (missing.indexOf(code) === -1) missing.push(code);
          return 0;
        })
        .then(r => {
          // 真实进度：无论成功/失败/待兜底，该基金本阶段已结算
          bp.done += 1;
          report();
          return r;
        })
    );
    return Promise.all(tasks).then(arr =>
      this._deepNavFallback(missing, bp, report).then(fixed => {
        if (fixed > 0 && typeof app.saveState === 'function') app.saveState();
        return { total: codes.length, updated: arr.reduce((sum, n) => sum + (n || 0), 0) + fixed };
      })
    );
  },

  // 交易日盘中净值补检（2026-11-05，与 Web checkTodayNavOnce 去盘中闸门修复同步）：
  // 场景 = 昨晚服务端每日净值同步漏跑（Render 休眠），当天盘中打开小程序永远显示旧净值。
  // 成本可控：today-nav 幂等且服务端缓存优先（已确认基金零第三方请求）；deep 兜底每会话
  // 每基金仅一次（_navDeepDone）；同账户 20 分钟节流、切账户立即放行（与 Web 同口径）。
  // 估值优先：先等当前估值刷新结束再发起（轮询 _estimatesRefreshing，120s 超时兜底放行，
  // 对齐 Web waitForEstimatesIdle）——净值补全排在估值之后，绝不抢首屏估值带宽。
  _maybeTradingNavCheck() {
    if (!isTradingDay(new Date())) return; // 非交易日由既有守卫（shouldStartNonTradingSync）负责
    const accountName = app.globalData.activeAccountName || '';
    const now = Date.now();
    const accountChanged = this._tradingNavCheckAccount !== accountName;
    if (!accountChanged && now - (this._tradingNavCheckAt || 0) < 20 * 60 * 1000) return;
    if (this._tradingNavSyncing) return;
    // 先记账占住节流槽：等待期间 onShow 重入不会重复排队
    this._tradingNavCheckAt = now;
    this._tradingNavCheckAccount = accountName;
    const startedAt = now;
    const waitIdle = () => {
      if (this._tradingNavSyncing) return;
      if (!this._estimatesRefreshing || Date.now() - startedAt > 120 * 1000) {
        this._tradingNavSyncing = true;
        Promise.resolve(this.syncTodayNav())
          .then(() => this.refreshData())
          .catch(() => { /* 静默：失败不标记，下次 onShow 重试 */ })
          .then(() => { this._tradingNavSyncing = false; });
        return;
      }
      this._navIdleTimer = setTimeout(waitIdle, 500);
    };
    waitIdle();
  },

  // 写入单只基金的净值日期徽章（navDateMap），并同步回账户基金对象，供 refreshData 预填充
  _applyNavDate(code, navDate, source, officialChange, navValue) {
    const map = { ...(this.data.navDateMap || {}) };
    const today = app.globalData.shanghaiToday || '';
    map[code] = {
      navDate,
      source: source || 'local',
      officialChange: Number.isFinite(Number(officialChange)) ? Number(officialChange) : null,
      day: today,
      kind: 'updated'
    };
    this.setData({ navDateMap: map });
    const acc = app.getActiveAccount();
    const f = ((acc && acc.funds) || []).find(x => String(x.code) === String(code));
    if (f) {
      const prevNav = f.latest_nav || null;
      f.navUpdatedAt = navDate;
      f.latest_nav = Object.assign({}, prevNav || {}, {
        date: navDate,
        nav: Number.isFinite(Number(navValue)) ? Number(navValue) : (prevNav ? prevNav.nav : null),
        // P2（2026-10-17）：净值日期前进且暂无新涨跌幅 → 置 null（今日收益显示「—」），
        // 禁止把旧日期涨跌幅冒充新日期涨跌幅；_refreshNavDatesIfNeeded 会因
        // officialChange 非有限数回源 ?fast=1 回填正确值（裁决逻辑见 utils/navSyncGuard.js）
        changePercent: navSyncGuard.resolveAppliedChangePercent({
          prevDate: prevNav ? prevNav.date : null,
          prevChangePercent: prevNav ? prevNav.changePercent : null,
          navDate,
          officialChange
        })
      });
    }
  },

  // 兜底：与网页端 refreshTodayNav 的 deepFallback 同源。
  // today-nav 对「未导入」的基金永远返回 provider-unavailable，但全量快照（?refresh=1&fast=1）
  // 自带 404 → 导入 → 重试，能拿到 latest_nav —— 网页端点详情抽屉走的就是这条路。
  // 串行执行 + 每只基金每会话只兜底一次，避免并发打爆后端。
  // bp/report（2026-12-01 二轮，additive）：兜底基金并入刷新按钮真实进度计数。
  _deepNavFallback(codes, bp, report) {
    this._navDeepDone = this._navDeepDone || {};
    const list = (codes || []).filter(c => c && !this._navDeepDone[c]);
    if (!list.length) return Promise.resolve(0);
    if (bp && report) { bp.total += list.length; report(); }
    const runOne = code => {
      this._navDeepDone[code] = true;
      return http.get(`/api/fund/${encodeURIComponent(code)}?refresh=1&fast=1`, null, { silent: true })
        .then(res => {
          const latest = res && (res.latest_nav || (res.fund && res.fund.latest_nav));
          const val = latest ? Number(latest.nav) : NaN;
          if (!latest || !latest.date || !Number.isFinite(val) || val <= 0) return 0;
          const pct = Number.isFinite(Number(latest.changePercent)) ? Number(latest.changePercent) : null;
          this._applyNavDate(code, String(latest.date), 'local', pct, val);
          return 1;
        })
        .catch(() => 0)
        .then(r => {
          if (bp && report) { bp.done += 1; report(); }
          return r;
        });
    };
    return list.reduce(
      (chain, code) => chain.then(sum => runOne(code).then(n => sum + n)),
      Promise.resolve(0)
    );
  },

  navigateToOverview() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  refreshData() {
    this._initNavDatePending();
    const accounts = app.globalData.accounts || {};
    let activeAccountName = app.globalData.activeAccountName;
    if (!activeAccountName || !accounts[activeAccountName]) {
      const firstValid = Object.keys(accounts)[0] || '主账户';
      app.setActiveAccount(firstValid);
      activeAccountName = firstValid;
    }
    const account = accounts[activeAccountName] || { name: activeAccountName, funds: [] };
    const funds = account.funds || [];

    // 自动初始化/预填充 navDateMap，让已有最新净值（周末或今日已更新）的行在首屏秒出蓝色徽章
    const todayStr = shanghaiDate();
    const initialMap = { ...(this.data.navDateMap || {}) };
    let mapChanged = false;
    funds.forEach(f => {
      const navDate = (f.latest_nav && f.latest_nav.date) || f.navUpdatedAt;
      const expectedNavDate = expectedNavDateFor(f, todayStr);
      const isTr = isHkFund(f) ? isHkTradingDay(new Date()) : isTradingDay(new Date());
      if (navDate && (navDate === expectedNavDate || (!isTr && navDate))) {
          if (!initialMap[f.code] || initialMap[f.code].day !== todayStr) {
            // 修复：officialUpdated 时今日收益用官方当日涨跌幅；优先 latest_nav.changePercent（权威，与详情页同源），
            // 回退 officialNavChange(f.history)。避免本地 history 未含今日 NAV 时 changePercent 误为 null。
            let officialChange = null;
            if (f.latest_nav && Number.isFinite(Number(f.latest_nav.changePercent))) {
              officialChange = Number(f.latest_nav.changePercent);
            } else {
              officialChange = officialNavChange(f.history || [], navDate);
            }
            initialMap[f.code] = {
              navDate,
              source: f.estimateSource || 'local',
              officialChange,
              day: todayStr,
              kind: 'updated'
            };
            mapChanged = true;
          }
      }
    });
    if (mapChanged) {
      this.data.navDateMap = initialMap;
    }

    // 恢复当前账户的「数据源」偏好（与网页端 estimate_source_<account> 对齐：auto / xbyj / yjb）
    let estimateSource = this.data.estimateSource || 'auto';
    try {
      const saved = wx.getStorageSync(`genius-mp-estimate-source-${activeAccountName}`);
      // 历史 'local' 迁移为 'auto'（不覆盖有效手动选择 xbyj / yjb）
      if (saved === 'local') estimateSource = 'auto';
      else if (saved && ['yjb', 'xbyj', 'auto'].includes(saved)) estimateSource = saved;
    } catch (e) { /* ignore */ }

    let totalAssets = 0;
    let todayProfit = 0;
    let totalProfit = 0;
    const pnlFunds = []; // 盈亏分析抽屉用（与下方口径完全同源）

    funds.forEach(f => {
      const amt = Number(f.amount) || 0;
      const profitVal = Number(f.holdingProfit) || 0;

      // 预估百分比/收益计算（与 filterAndSortFunds 的逻辑完全对齐，彻底消除账户摘要不同步）
      const cached = this.data.navDateMap && this.data.navDateMap[f.code];
      const expectedNavDate = expectedNavDateFor(f, todayStr);
      // 正式净值已发布（navDate 命中期望日期）→ 今日收益必须用净值涨跌幅，估值绝不顶替净值
      const officialUpdated = Boolean(cached && cached.navDate && cached.navDate === expectedNavDate);
      let officialChange = null;
      if (officialUpdated) {
        // 修复：区分 null（未知）与真实 0（平盘）。原 Number.isFinite(Number(null)) 误判为 0，
        // 导致 officialChange 误用 null→0、跳过 changePercent 兜底（原 BUG：今日收益栏恒为 0）。
        const raw = cached && cached.officialChange;
        officialChange = (raw != null && Number.isFinite(Number(raw))) ? Number(raw) : null;
        if (officialChange === null && f.latest_nav && Number.isFinite(Number(f.latest_nav.changePercent))) {
          officialChange = Number(f.latest_nav.changePercent);
        }
      }

      let finalTodayPct = Number(f.today) || 0;
      let finalTodayProfit = Number.isFinite(Number(f.todayEstimate))
        ? Number(f.todayEstimate)
        : amt * finalTodayPct;
      if (officialUpdated) {
        finalTodayPct = officialChange;
        finalTodayProfit = officialChange === null ? null : amt * officialChange;
      }

      totalAssets += amt;
      todayProfit += Number.isFinite(Number(finalTodayProfit)) ? Number(finalTodayProfit) : 0;
      totalProfit += profitVal;
      // 盈亏抽屉：与汇总卡同一口径的每只基金当日收益
      pnlFunds.push({
        code: f.code,
        name: f.name || f.code,
        amount: amt,
        profit: Number.isFinite(Number(finalTodayProfit)) ? Number(finalTodayProfit) : 0,
        pct: Number.isFinite(Number(finalTodayPct)) ? Number(finalTodayPct) : null
      });
    });

    const totalCost = totalAssets - totalProfit;
    const totalProfitPct = totalCost > 0 ? (totalProfit / totalCost) * 100 : 0;
    const todayProfitPct = totalAssets > 0 ? (todayProfit / totalAssets) * 100 : 0;

    this.setData({ holdingsCount: funds.length });
    this.buildAccountTabs(); // 先构建 tab，保证 selectedAccountTab 与 tabs 一致

    // 菜单仅三项（自动/小倍/养基宝）：未知/历史 local 统一显示为「自动」，与迁移逻辑一致
    const estimateSourceLabel = estimateSource === 'yjb' ? '养基宝' : estimateSource === 'xbyj' ? '小倍' : '自动';

    this.setData({
      activeAccountName,
      estimateSource,
      estimateSourceLabel,
      totalAssetsStr: `¥${money(totalAssets)}`,
      todayProfit,
      todayProfitStr: `${todayProfit >= 0 ? '+' : '-'}¥${money(Math.abs(todayProfit))}`,
      todayProfitPctStr: pct(todayProfitPct / 100),
      totalProfit,
      totalProfitStr: `${totalProfit >= 0 ? '+' : '-'}¥${money(Math.abs(totalProfit))}`,
      totalProfitPctStr: pct(totalProfitPct / 100),
      // 盈亏分析抽屉数据（与上方汇总同一次循环产出，天然同源）
      pnlFunds,
      pnlTodayProfit: todayProfit,
      pnlTodayRate: totalAssets > 0 ? todayProfit / totalAssets : 0
    });

    this.updateSortUI();
    this.filterAndSortFunds();
    // 首屏 / 切账户自动补估值：仅对「今日无有效估值」的基金按当前数据源静默刷新（不 force、不重复请求）
    this._autoRefreshEstimatesIfNeeded();
  },

  // 构建持仓页账户分段 tab：根账户（有持仓才显示，避免空主账户占 tab）+ 子账户（始终显示，新建后可立即进入添加基金）
  // 与网页端对齐：网页端子账户通过账户卡片点击进入，小程序持仓页无该路径，故子账户直接纳入分段 tab 可选中。
  buildAccountTabs() {
    const accounts = app.globalData.accounts || {};
    const activeName = app.globalData.activeAccountName;
    const tabs = [];

    Object.keys(accounts).forEach(name => {
      const acc = accounts[name];
      if (!acc) return;
      if (acc.parent) {
        // 子账户：始终显示，确保「新建子账户 → 立即在持仓列表看到并进入」可用
        tabs.push({ key: name, label: name, isChild: true });
      } else if (acc.funds && acc.funds.length > 0) {
        // 根账户：仅在有持仓时显示（保留原行为）
        tabs.push({ key: name, label: name, isChild: false });
      }
    });

    // 保证当前激活账户（即使是空子账户）出现在 tab 中，避免被自动切走
    if (activeName && !tabs.find(t => t.key === activeName) && accounts[activeName]) {
      tabs.push({ key: activeName, label: activeName, isChild: Boolean(accounts[activeName].parent) });
    }

    const validActive = tabs.find(t => t.key === activeName) ? activeName : (tabs[0] ? tabs[0].key : '');

    this.setData({
      accountTabs: tabs,
      selectedAccountTab: validActive
    }, () => {
      this.measureAccountTabs();
    });

    // 如果当前激活账户不在 tabs（空账户或已被删），自动切到第一个可用
    if (validActive && app.globalData.activeAccountName !== validActive) {
      app.setActiveAccount(validActive);
    }
  },

  // 账户分段 tab 点击：切换全局激活账户并刷新列表
  onAccountTabSelect(e) {
    const tab = e.currentTarget.dataset.tab;
    if (!tab || tab === this.data.selectedAccountTab) return;
    if (!app.globalData.accounts[tab]) return;
    app.setActiveAccount(tab);
    this.setData({ selectedAccountTab: tab });
    this.refreshData();
  },

    // 顶部右侧「数据源」切换：弹出菜单式（与网页版一致），不再循环切换
    onSwitchEstimateSource() {
      // 菜单仅三项：自动 / 小倍 / 养基宝（"本地"已改名"自动"；历史 local 迁移为 auto）
      // 与网页端 SOURCE_OPTIONS 对齐：auto 始终可用，未连接的第三方在请求时回退为 auto（不必然失败）
      const items = [
        { key: 'auto', label: '自动' },
        { key: 'xbyj', label: '小倍' },
        { key: 'yjb', label: '养基宝' }
      ];
      const itemList = items.map(i => `${i.label}${i.key === this.data.estimateSource ? ' ✓' : ''}`);
    // 二次验收修复：wx.showActionSheet 自带底部「取消」，不再手动往 itemList 塞「取消」（曾出现两个取消）
    wx.showActionSheet({
      itemList,
      success: (res) => {
        if (typeof res.tapIndex !== 'number') return;
        const picked = items[res.tapIndex];
        if (!picked || picked.key === this.data.estimateSource) return;
        this.setData({ estimateSource: picked.key, estimateSourceLabel: picked.label });
        try { wx.setStorageSync(`genius-mp-estimate-source-${app.globalData.activeAccountName}`, picked.key); } catch (e) {}
        // 切源后必须立刻按新源刷新，且带 force=1：服务端 fund_code 单 key 缓存会返回旧 source 的估值
        // local 也走服务端本地估值引擎重算（mode=local，不请求第三方）
        // _pendingSource：若此刻已有刷新在跑（并发保护会丢弃本次），由那次刷新的 finish 补拉新源
        this._pendingSource = picked.key;
        this.refreshEstimatesBySource(picked.key, { force: true, showLoading: true, toast: true });
        this.refreshData();
      },
      fail: () => { /* 用户点击系统底部「取消」 */ }
    });
  },

  // 判断某只基金是否已有「今日有效估值」：必须有数值，且 estimateUpdatedAt 落在上海时区今天
  // （仅有数值无法区分「今日平盘 0」与「无数据 0」，故以时间戳为准）
  _hasValidTodayEstimate(f) {
    if (!f) return false;
    const hasVal = Number.isFinite(Number(f.today)) || Number.isFinite(Number(f.todayEstimate));
    if (!hasVal) return false;
    if (!f.estimateUpdatedAt) return false;
    const ts = new Date(f.estimateUpdatedAt);
    if (isNaN(ts.getTime())) return false;
    return shanghaiDate(ts) === shanghaiDate();
  },

  // 首屏 / 切账户自动补估值：只请求「今日无有效估值」的基金，且不带 force=1（打开页面不强制打第三方）
  // 同一「账户 + 数据源 + 日期」只自动检查一次；切账户 / 切数据源因 key 变化会重新检查（不串账户状态）
  _autoRefreshEstimatesIfNeeded() {
    if (this._estimatesRefreshing) return;
    const account = app.getActiveAccount();
    const funds = (account && account.funds) || [];
    if (!funds.length) return;
    const source = this.data.estimateSource || 'local';
    const key = `${app.globalData.activeAccountName || ''}|${source}|${shanghaiDate()}`;
    if (this._autoEstimateKey === key) return; // 已检查过 → 不重复请求
    this._autoEstimateKey = key;
    const codes = funds.filter(f => f && f.code && !this._hasValidTodayEstimate(f)).map(f => f.code);
    if (!codes.length) return; // 今日估值都有效 → 静默返回
    this.refreshEstimatesBySource(source, { force: false, showLoading: false, toast: false, codes })
      .catch(() => { /* 首屏自动补估值失败不打扰用户 */ });
  },

  // 按数据源批量拉估值：yjb / xbyj 走第三方（mode=provider）；local 走服务端本地估值引擎（mode=local，不请求第三方）
  // options:
  //   force       → 请求追加 force=1，绕过服务端 fund_code 单 key 估值缓存（手动刷新 / 切源必传）
  //   showLoading → 是否由本函数托管 loading（下拉刷新/手动刷新由调用方托管时传 false）
  //   toast       → 是否由本函数弹提示（调用方按真实结果提示时传 false）
  //   codes       → 只刷新指定基金（首屏自动补估值用）；不传则刷新当前账户全部持仓
  // 返回 Promise<{ source, total, updated, failed, providerHits } | null>；null = 已有刷新在进行中（并发保护）
  refreshEstimatesBySource(source, options) {
    const opts = options || {};
    const force = opts.force === true;
    const showLoading = opts.showLoading !== false;
    const showToast = opts.toast !== false;
    const onlyCodes = Array.isArray(opts.codes) ? new Set(opts.codes.filter(Boolean)) : null;
    if (!source) source = 'local';
    if (this._estimatesRefreshing) return Promise.resolve(null); // 防并发：连续下拉 / 下拉与按钮同时触发

    const account = app.getActiveAccount();
    const funds = (account && account.funds) || [];
    const queue = funds.filter(f => f && f.code && (!onlyCodes || onlyCodes.has(f.code)));
    const total = queue.length;
    if (!total) {
      // 没有需要刷新的基金：直接刷新本地列表，避免 loading 永不关闭
      this.refreshData();
      return Promise.resolve({ source, total: 0, updated: 0, failed: 0, providerHits: 0 });
    }

    this._estimatesRefreshing = true;
    if (showLoading) {
      wx.showLoading({ title: source === 'local' ? '正在计算本地估值...' : '同步真实估值...', mask: true });
    }
    const CONCURRENCY = 6; // 并发上限，避免多基金同时请求卡顿（对齐网页端 MAX_CONCURRENT）
    let pending = total;
    let updated = 0;
    let failed = 0;
    let providerHits = 0;
    let active = 0;
    let finished = false;
    let watchdog = null;
    let resolveFn = null;
    const resultPromise = new Promise(resolve => { resolveFn = resolve; });

    // 无论成功/失败/超时，最终一定关闭 loading、复位并发标记、落盘并刷新列表
    const finish = () => {
      if (finished) return;
      finished = true;
      if (watchdog) clearTimeout(watchdog);
      if (showLoading) wx.hideLoading();
      this._estimatesRefreshing = false;
      // 本次已覆盖「当前账户 + 该数据源 + 今日」，抑制紧随其后的首屏自动补估值，避免同一批基金被重复请求
      this._autoEstimateKey = `${app.globalData.activeAccountName || ''}|${source}|${shanghaiDate()}`;
      app.saveState(); // 保存的是本次最新估值（today / todayEstimate / estimateSource / estimateUpdatedAt）
      this.refreshData();
      if (showToast) {
        wx.showToast({
          title: updated > 0
            ? `已同步 ${updated} 条·${source}${providerHits > 0 ? '·provider' : '·本地'}`
            : `源=${source} 无新数据`,
          icon: updated > 0 ? 'success' : 'none'
        });
      }
      resolveFn({ source, total, updated, failed, providerHits });
      // 结构化日志：区分来源、命中、失败、provider 实际命中数（不记录任何 token/key）
      console.log(`[estimate][mp] source=${source} total=${total} updated=${updated} failed=${failed} providerHits=${providerHits}`);
      // 用户在本次刷新「进行中」切换了数据源（并发保护会丢弃那次切换）→ 立即按新源补拉一次，
      // 否则会出现「切了源但数字不变化」
      const pendingSource = this._pendingSource;
      this._pendingSource = null;
      if (pendingSource && pendingSource !== source) {
        this.refreshEstimatesBySource(pendingSource, { force: true, showLoading: true, toast: true });
      }
    };
    // 兜底看门狗：极端情况下（接口挂起）20s 后强制结束，避免永久转圈
    watchdog = setTimeout(() => {
      if (!finished) {
        console.warn('[A-Debug] refreshEstimatesBySource watchdog 触发（接口可能挂起）| source =', source);
        finish();
      }
    }, 20000);

    const done = () => {
      pending -= 1;
      if (pending <= 0) finish();
    };
    const runNext = () => {
      while (active < CONCURRENCY && queue.length) {
        const f = queue.shift();
        active += 1;
        const amount = Number(f.amount) || 0;
        // force=1：手动刷新 / 切源时绕过服务端 fund_code 单 key 缓存，避免返回旧 source 的估值
        // auto：不传 mode，后端并行「小倍养基 / 养基宝 → 本地引擎」先到先得，最快返回有效估值
        let modeParam;
        // 未连接的第三方源不发起 provider 请求（避免必然失败的死请求），回退为 auto 并行快速估值
        const pStatus = app.globalData.providerStatus || {};
        const providerConnected = source === 'yjb' ? Boolean(pStatus.yjbConnected)
          : source === 'xbyj' ? Boolean(pStatus.xbyjConnected)
          : true;
        if (source === 'auto' || !providerConnected) {
          modeParam = '';
        } else if (source === 'local') {
          modeParam = '&mode=local';
        } else {
          modeParam = `&mode=provider&source=${encodeURIComponent(source)}`;
        }
        const url = `/api/fund/${encodeURIComponent(f.code)}/estimate?amount=${amount}${modeParam}${force ? '&force=1' : ''}`;
        http.get(url, null, { silent: true })
          .then(res => {
            const est = (res && (res.estimate || res)) || {};
            const change = Number(est.estimate_change);
            if (Number.isFinite(change)) {
              f.today = change;
              f.todayEstimate = Number.isFinite(Number(est.estimate_profit)) ? Number(est.estimate_profit) : amount * change;
              f.estimateSource = source;
              f.estimateUpdatedAt = new Date().toISOString();
              // P3.18-ESTIMATE-STATE：记录后端统一数据状态（徽章展示用）
              // 临时降级：后端未部署 data_status 时，前端用 estimate 响应自推（部署后后端接管）
              let dataStatus = est.data_status || null;
              if (!dataStatus) dataStatus = inferDataStatusFromEstimate(f, est);
              f.dataStatus = dataStatus;

              // 同步更新所有账户中相同 code 的基金
              syncFundAcrossAccounts(f.code, {
                today: f.today,
                todayEstimate: f.todayEstimate,
                estimateSource: f.estimateSource,
                estimateUpdatedAt: f.estimateUpdatedAt,
                dataStatus: f.dataStatus
              });

              updated += 1;
              // 诊断：标记是否真正拿到 provider 数据（data_source_actual==='local' 表示后端回退到本地引擎）
              const _actual = est.data_source_actual || null;
              if (source !== 'local' && _actual !== 'local') providerHits += 1;
            } else {
              failed += 1;
            }
          })
          .catch(() => { failed += 1; /* 单只失败不影响其他 */ })
          .finally(() => {
            active -= 1;
            done();
            runNext();
          });
      }
    };
    runNext();
    return resultPromise;
  },

  // ---------- Column header rendering ----------
  buildHeaderColumns() {
    const order = this.data.columnOrder;
    const sortState = this.data.sortState;
    const activeColumn = COLUMN_FOR_STATE[sortState];
    const isAsc = sortState.endsWith('Asc');
    const isDesc = sortState.endsWith('Desc');
    const isRate = sortState.indexOf('Rate') !== -1; // 收益率态（对齐网页端 sortedLabel 的 '率'）

    const headerColumns = order.map(key => {
      const column = key === 'amount' ? 'amount' : (key === 'todayProfit' ? 'today' : 'holding');
      const active = activeColumn === column;
      // 排序状态直接显示在表头（对齐网页端 portfolio-fix.js:191-196）
      // 收益率态：基数标签追加「率」（今日收益→今日收益率、持有收益→持有收益率）
      let label = COLUMN_LABELS[key];
      if (active && sortState !== 'default' && isRate) label = COLUMN_LABELS[key] + '率';
      // 箭头方向与网页端一致：升序 ↑、降序 ↓
      const arrow = active ? (isAsc ? '↑' : (isDesc ? '↓' : '')) : '';
      return {
        key,
        column,
        label,
        active,
        arrow
      };
    });

    const gridTemplateColumns = `minmax(0, 1fr) ${order.map(k => COLUMN_WIDTHS[k]).join(' ')}`;

    this.setData({ headerColumns, gridTemplateColumns });
  },

  // ---------- Sorting state machine ----------
  onSortChange(e) {
    const column = e.currentTarget.dataset.column;
    const cycle = SORT_CYCLES[column];
    const currentIdx = cycle.indexOf(this.data.sortState);
    const nextIdx = (currentIdx === -1 ? 0 : currentIdx) + 1;
    const nextState = cycle[nextIdx % cycle.length];

    this.setData({ sortState: nextState }, () => {
      this.updateSortUI();
      this.filterAndSortFunds();
    });
  },

  updateSortUI() {
    // 排序状态已直接渲染在表头（箭头 + 收益率态标签），不再额外显示辅助文案
    this.buildHeaderColumns();
  },

  filterAndSortFunds() {
    const account = app.getActiveAccount();
    let list = [...(account.funds || [])];
    const sortState = this.data.sortState;

    if (sortState !== 'default') {
      const isAsc = sortState.endsWith('Asc');
      const key = sortState;

      list.sort((a, b) => {
        let valA = 0, valB = 0;

        if (key.startsWith('holdingProfit')) {
          valA = Number(a.holdingProfit) || 0;
          valB = Number(b.holdingProfit) || 0;
        } else if (key.startsWith('holdingRate')) {
          valA = Number(a.holdingRate) || Number(a.hold) || 0;
          valB = Number(b.holdingRate) || Number(b.hold) || 0;
        } else if (key.startsWith('todayProfit')) {
          // 金额排序优先 todayEstimate，否则 amt×today（对齐 Web portfolio-fix.js:581-583）
          valA = Number.isFinite(Number(a.todayEstimate)) ? Number(a.todayEstimate) : (Number(a.amount) || 0) * (Number(a.today) || 0);
          valB = Number.isFinite(Number(b.todayEstimate)) ? Number(b.todayEstimate) : (Number(b.amount) || 0) * (Number(b.today) || 0);
        } else if (key.startsWith('todayRate')) {
          valA = Number(a.today) || 0;
          valB = Number(b.today) || 0;
        } else if (key.startsWith('amount')) {
          valA = Number(a.amount) || 0;
          valB = Number(b.amount) || 0;
        }

        if (valA < valB) return isAsc ? -1 : 1;
        if (valA > valB) return isAsc ? 1 : -1;
        return 0;
      });
    } else {
      // P1 默认排序：基金（名称）→ 今日收益 → 持有收益 → 持有金额（数值键均降序）
      list.sort((a, b) => {
        const nameA = String(a.name || a.code || '');
        const nameB = String(b.name || b.code || '');
        if (nameA !== nameB) return nameA.localeCompare(nameB, 'zh-Hans-CN');
        const todayA = Number.isFinite(Number(a.todayEstimate)) ? Number(a.todayEstimate) : (Number(a.amount) || 0) * (Number(a.today) || 0);
        const todayB = Number.isFinite(Number(b.todayEstimate)) ? Number(b.todayEstimate) : (Number(b.amount) || 0) * (Number(b.today) || 0);
        if (todayA !== todayB) return todayB - todayA;
        const profitA = Number(a.holdingProfit) || 0;
        const profitB = Number(b.holdingProfit) || 0;
        if (profitA !== profitB) return profitB - profitA;
        return (Number(b.amount) || 0) - (Number(a.amount) || 0);
      });
    }

    const filteredFunds = list.map(f => {
      const amt = Number(f.amount) || 0;
      const profit = Number(f.holdingProfit) || 0;
      const todayPct = Number(f.today) || 0;
      // 当日收益优先用估值引擎算好的金额 todayEstimate，否则 amt×today（对齐 Web detail-api.js:98-104）
      const todayProfitVal = Number.isFinite(Number(f.todayEstimate))
        ? Number(f.todayEstimate)
        : amt * todayPct;
      const holdRate = Number(f.holdingRate) || Number(f.hold) || 0;

      // 数据标识徽章（三态状态机，对齐网页端 live-estimates.js）
      // 优先级：①官方净值已更新到预期日期(蓝"已更新MMDD") ②非交易日(蓝"已更新MMDD"最近交易日) ③盘中/盘后(灰"估值/小倍/养基宝")
      const cached = this.data.navDateMap && this.data.navDateMap[f.code];
      const status = app.globalData.providerStatus || {};
      // 估值数据源优先级：用户选的 estimateSource → navDateMap 里的 source → 'local'
      let source = 'local';
      if (this.data.estimateSource === 'yjb' && status.yjbConnected) source = 'yjb';
      else if (this.data.estimateSource === 'xbyj' && status.xbyjConnected) source = 'xbyj';
      // navDateMap 里的 source 优先（如果该基金有第三方已结算净值）
      if (cached && cached.source) source = cached.source;
      const navDate = cached ? cached.navDate : null;
      // 是否存在今日估值数据：有限今日涨跌幅 / 估值金额（navDate 存在不代表有估值，避免昨日净值误判为估值）
      const hasEstimateData = Number.isFinite(Number(f.today))
        || Number.isFinite(Number(f.todayEstimate));
      // 冻结三态（2026-08-25）：交易日 + 今日 NAV → 蓝今日日期；交易日 + 今日 NAV 未发布 → 灰「估值」；
      // 非交易日 → 蓝最近净值；无数据 → 留空。禁止「昨日净值蓝标」。
      const todayStr = shanghaiDate();
      const isTr = isHkFund(f) ? isHkTradingDay(new Date()) : isTradingDay(new Date());
      const ln = f.latest_nav;
      const navConfirmed = f.dataStatus === 'CONFIRMED_NAV' ||
        Boolean(ln && ln.date && Number.isFinite(Number(ln.nav)) && Number(ln.nav) > 0);
      const displayNavDate = navDate || (f.latest_nav && f.latest_nav.date) || null;
      const badge = getNavDisplayState({
        navConfirmed,
        navDate: displayNavDate,
        estimateReady: hasEstimateData,
        isTradingDayFlag: isTr,
        today: todayStr,
        fund: f
      });

      // 与蓝色「已更新」徽章同源：最新 NAV 已是今天（QDII 为前一交易日）的正式净值时，
      // 今日收益/收益率改用官方当日涨跌幅，避免「蓝日期 + 收益按旧 NAV 算」错位。
      // （对齐网页端 resolveTodayData 的 officialUpdated 分支；不新增数据层、不改算法）
      const expectedNavDate = expectedNavDateFor(f, todayStr);
      // 正式净值已发布（navDate 命中期望日期）→ 今日收益用净值涨跌幅，估值绝不顶替净值
      const officialUpdated = Boolean(cached && cached.navDate && cached.navDate === expectedNavDate);
      let officialChange = null;
      if (officialUpdated) {
        // 修复：同上，区分 null 与真实 0，确保 navDateMap.officialChange 为 null 时回退到 ln.changePercent。
        const raw = cached && cached.officialChange;
        officialChange = (raw != null && Number.isFinite(Number(raw))) ? Number(raw) : null;
        if (officialChange === null && ln && Number.isFinite(Number(ln.changePercent))) {
          officialChange = Number(ln.changePercent);
        }
      }
      let finalTodayPct = todayPct;
      let finalTodayProfit = todayProfitVal;
      if (officialUpdated) {
        // 与蓝徽章同一净值分支：收益率 = 官方当日涨跌幅，收益 = 持仓金额 × 官方涨跌幅
        finalTodayPct = officialChange;
        finalTodayProfit = officialChange === null ? null : amt * officialChange;
      }

      return {
        ...f,
        // 二次验收：板块显示与网页端一致（FUND_SECTORS[code] → sector → category → 其他）
        sector: sectorNameOf(f),
        amountStr: `¥${money(amt)}`,
        holdingProfitStr: `${profit >= 0 ? '+' : '-'}¥${money(Math.abs(profit))}`,
        holdingRateStr: pct(holdRate),
        todayProfit: finalTodayProfit,
        todayProfitStr: Number.isFinite(Number(finalTodayProfit))
          ? `${finalTodayProfit >= 0 ? '+' : '-'}¥${money(Math.abs(finalTodayProfit))}`
          : '—',
        todayProfitPctStr: pct(finalTodayPct),
        // UI 展示：去掉蓝色徽章里的「已更新」前缀，只保留日期，减少行高避免列表下方被遮挡
        dataBadge: badge ? { ...badge, text: badge.text.replace(/^已更新/, '') } : null
      };
    });

    this.setData({ filteredFunds });
    // 异步并发刷新每只基金的 navDate（首次/缓存失效时拉取）
    this._refreshNavDatesIfNeeded(account.funds || []);
  },

  // 并发拉取每只基金的 latest_nav.date（fast=1 不重算，直接读缓存）
  // 当日已确认更新的跳过（避免重复请求）；与网页端三态蓝色判定同源（latest_nav 日期 = 确认净值）
  _refreshNavDatesIfNeeded(funds) {
    if (!Array.isArray(funds) || !funds.length) return;
    const today = shanghaiDate();
    const map = { ...(this.data.navDateMap || {}) };
    const queue = [];
    const CONCURRENCY = 6;
    let active = 0;
    let remaining = 0;
    let startedRefresh = false;
    const start = () => {
      while (active < CONCURRENCY && queue.length) {
        const code = queue.shift();
        const entry = map[code];
        // 修复：仅当「已确认更新 且 今日收益已知(officialChange 为有限数)」才跳过；
        // 否则（officialChange 仍未知）仍需去服务端拉权威 latest_nav.changePercent 校正，避免今日收益栏恒为 0。
        if (entry && entry.day === today && entry.kind === 'updated' && Number.isFinite(entry.officialChange)) continue;
        if (this._navDatePending && this._navDatePending.has(code)) continue; // 正在请求中，跳过
        active += 1;
        remaining += 1;
        startedRefresh = true;
        this._navDatePending.add(code);
        http.get(`/api/fund/${code}?fast=1`, null, { silent: true })
          .then(res => {
            // 关键字段：后端 fund 字段是 fund_code/fund_name，但 navDate 在 latest_nav.date
            const fund = res && res.fund;
            const navDate = fund && fund.latest_nav && fund.latest_nav.date;
            const source = (res && res.data_status && res.data_status.source) || null;
            if (navDate) {
              // 官方涨跌幅：优先服务端 latest_nav.changePercent（权威，与详情页 _resolveCurrentNav 同源），
              // 回退 officialNavChange(serverHistory)。确保今日收益与详情页统一（不再恒为 0）。
              const latestNav = (res && res.fund && res.fund.latest_nav) || (res && res.latest_nav) || null;
              let officialChange = officialNavChange((res && res.history) || [], navDate);
              if (!Number.isFinite(officialChange) && latestNav && Number.isFinite(Number(latestNav.changePercent))) {
                officialChange = Number(latestNav.changePercent);
              }
              const next = { ...this.data.navDateMap, [code]: { navDate, source, officialChange, day: today, kind: 'updated' } };
              this.setData({ navDateMap: next });
              this.filterAndSortFunds(); // 重新渲染徽章 + 今日收益
            }
          })
          .catch(() => { /* 单只失败不影响 */ })
          .finally(() => {
            this._navDatePending.delete(code);
            active -= 1;
            remaining -= 1;
            // 全部完成后清掉 loading 标记（用于头部转圈提示）
            if (remaining === 0 && startedRefresh) {
              this.setData({ isSyncingNavDates: false });
            }
            start();
          });
      }
    };
    // 用 isSyncingNavDates 让外部显示一个轻微的转圈提示（避免点击刷新按钮后长时间没反馈）
    this.setData({ isSyncingNavDates: true });
    funds.forEach(f => { if (f && f.code && !queue.includes(f.code)) queue.push(f.code); });
    start();
  },

  // ---------- Customize header order modal ----------
  onShowCustomizeModal() {
    this.setData({
      showCustomizeModal: true,
      tempColumnOrder: [...this.data.columnOrder],
      draggingIndex: -1,
      dragOffsetY: 0,
      dragStartIndex: -1,
      dragCurrentIndex: -1
    });
    setTimeout(() => this.queryCustomizeRects(), 60);
  },

  onCancelCustomize() {
    this.setData({ showCustomizeModal: false });
  },

  onSaveCustomize() {
    const order = this.data.tempColumnOrder;
    wx.setStorageSync('genius-trader-column-order', order);
    this.setData({
      showCustomizeModal: false,
      columnOrder: order
    }, () => {
      this.buildHeaderColumns();
      this.filterAndSortFunds();
      wx.showToast({ title: '表头顺序已保存', icon: 'success' });
    });
  },

  queryCustomizeRects() {
    const query = wx.createSelectorQuery().in(this);
    query.select('.customize-items').boundingClientRect();
    query.select('.customize-draggable').boundingClientRect();
    query.exec(res => {
      if (!res || !res[0] || !res[1]) return;
      this.setData({
        listTopPx: res[0].top,
        itemHeightPx: res[1].height
      });
    });
  },

  onDragStart(e) {
    const index = e.currentTarget.dataset.index;
    const touch = e.touches && e.touches[0] ? e.touches[0] : (e.changedTouches && e.changedTouches[0]);
    if (!touch) return;

    if (!this.data.itemHeightPx) {
      this.queryCustomizeRects();
    }

    this.setData({
      draggingIndex: index,
      dragStartIndex: index,
      dragCurrentIndex: index,
      dragStartY: touch.pageY,
      dragOffsetY: 0,
      itemOffsets: new Array((this.data.tempColumnOrder || []).length).fill(0)
    });
  },

  onDragMove(e) {
    if (this.data.draggingIndex === -1) return;
    const touch = e.touches && e.touches[0] ? e.touches[0] : (e.changedTouches && e.changedTouches[0]);
    if (!touch) return;

    const { listTopPx, itemHeightPx, dragStartY, dragStartIndex, tempColumnOrder } = this.data;
    if (!itemHeightPx) return;

    // 计算视觉上的目标位置（基于手指 Y 坐标）
    let targetIndex = Math.floor((touch.pageY - listTopPx + itemHeightPx / 2) / itemHeightPx);
    targetIndex = Math.max(0, Math.min(tempColumnOrder.length - 1, targetIndex));

    // ★ 关键修复：拖动期间不修改 tempColumnOrder，避免 wx:for 重渲染导致按钮内容交换
    // 1. 被拖项用 dragOffsetY 跟随手指
    // 2. 其他项根据 dragStartIndex → targetIndex 计算让位 transform
    const dragOffsetY = touch.pageY - dragStartY;
    const itemOffsets = this._computeItemOffsets(dragStartIndex, targetIndex, itemHeightPx);

    this.setData({
      dragCurrentIndex: targetIndex,
      dragOffsetY,
      itemOffsets
    });
  },

  // 计算每个 item 的让位偏移：被拖项由 dragOffsetY 控制；其他项若在原位置和目标位置之间则让位 itemHeightPx
  _computeItemOffsets(fromIndex, toIndex, itemHeightPx) {
    const len = this.data.tempColumnOrder ? this.data.tempColumnOrder.length : 0;
    const offsets = new Array(len).fill(0);
    if (fromIndex === toIndex) return offsets;
    const movePx = itemHeightPx + 32; // 32rpx gap (转 px 由调用方换算，这里直接用 px)
    if (toIndex > fromIndex) {
      // 向下拖：原位置与目标位置之间的项向上让位
      for (let i = fromIndex + 1; i <= toIndex; i++) offsets[i] = -movePx;
    } else {
      // 向上拖：原位置与目标位置之间的项向下让位
      for (let i = toIndex; i < fromIndex; i++) offsets[i] = movePx;
    }
    return offsets;
  },

  onDragEnd() {
    const { draggingIndex, dragStartIndex, dragCurrentIndex, tempColumnOrder } = this.data;
    if (draggingIndex === -1 || dragStartIndex === dragCurrentIndex || dragStartIndex < 0) {
      this.setData({
        draggingIndex: -1,
        dragOffsetY: 0,
        dragStartIndex: -1,
        dragCurrentIndex: -1,
        itemOffsets: []
      });
      return;
    }
    // 松手时才真正重排 tempColumnOrder + columnOrder
    const arr = [...tempColumnOrder];
    const [moved] = arr.splice(dragStartIndex, 1);
    arr.splice(dragCurrentIndex, 0, moved);
    this.setData({
      tempColumnOrder: arr,
      columnOrder: arr,
      draggingIndex: -1,
      dragOffsetY: 0,
      dragStartIndex: -1,
      dragCurrentIndex: -1,
      itemOffsets: []
    });
  },

  // ---------- 盈亏分析抽屉（2026-11-30 从 Web 端移植） ----------
  // 入口：汇总卡「今日收益」点击（与 Web 端 .portfolio-summary-today 一致）
  // 盈亏分析：独立页面推入（与基金详情 navigateTo 同构），数据经 globalData 一次性携带
  onOpenPnlDrawer() {
    if (!this.data.activeAccountName) return;
    getApp().globalData.__pnlPayload = {
      accountName: this.data.activeAccountName,
      funds: this.data.pnlFunds || [],
      todayProfit: this.data.pnlTodayProfit || 0,
      todayRate: this.data.pnlTodayRate || 0
    };
    wx.navigateTo({
      url: '/pages/pnl/pnl?account=' + encodeURIComponent(this.data.activeAccountName)
    });
  },

  // ---------- Fund detail page ----------
  openDetailDrawer(e) {
    const code = e.currentTarget.dataset.code;
    if (!code) return;
    wx.navigateTo({
      url: `/pages/fund/fund?code=${code}`
    });
  },

  closeDrawer() {
    this.setData({ drawerVisible: false, drawerSettled: false }, () => {
      setTimeout(() => {
        this.setData({ showDrawer: false, drawerCode: '' });
      }, 280);
    });
  },

  // 抽屉内「从左往右滑」关闭抽屉（返回上一层），避免触发 iOS 系统左滑退出小程序
  onDrawerTouchStart(e) {
    const t = e.touches && e.touches[0];
    if (!t) return;
    this._drawerTouch = { x: t.clientX, y: t.clientY };
  },
  onDrawerTouchEnd(e) {
    if (!this._drawerTouch) return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - this._drawerTouch.x;
    const dy = t.clientY - this._drawerTouch.y;
    this._drawerTouch = null;
    // 横向右滑 > 60px 且横向位移明显大于纵向（避免误触纵向滚动）
    if (dx > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      this.closeDrawer();
    }
  },

  preventBubble() {},

  onDrawerChanged() {
    this.refreshData();
  },

  onDrawerDeleted() {
    this.closeDrawer();
    this.refreshData();
  },

  // ---------- Add Fund Modal ----------
  showAddModal() {
    this.setData({
      showAddModal: true,
      newFundCode: '',
      newFundName: '',
      newFundAmount: '',
      newFundProfit: '',
      lookupStatus: '请输入6位代码自动查询匹配',
      lookupSuccess: false
    });
    this.fetchFundsCatalog();
  },

  hideAddModal() {
    this.setData({ showAddModal: false });
  },

  // 拉基金目录（后端已导入基金 + 前端内置常用目录），用于名称→代码模糊搜索
  fetchFundsCatalog() {
    // 先合并内置常用目录（后端 /api/funds 只返回数据库已导入的基金，通常很少，无法覆盖全量）
    const builtin = (require('../../utils/fundCatalog.js').default || []).map(f => ({
      fund_code: f.code, fund_name: f.name
    }));
    this.setData({ fundsCatalog: builtin });
    if (!http || !http.get) return;
    http.get('/api/funds', null, { silent: true })
      .then(res => {
        const list = (res && res.funds) || [];
        const remote = Array.isArray(list) ? list : [];
        // 合并去重：内置在前，后端补充（后端有 latest_nav 等详情，但这里只要 code/name）
        const merged = [...builtin];
        const seen = new Set(builtin.map(f => f.fund_code));
        remote.forEach(f => {
          const code = String(f.fund_code || f.code || '');
          if (code && !seen.has(code)) {
            seen.add(code);
            merged.push({ fund_code: code, fund_name: String(f.fund_name || f.name || '') });
          }
        });
        this.setData({ fundsCatalog: merged });
      })
      .catch(() => { /* 静默失败：内置目录仍在 */ });
  },

  onInputFundName(e) {
    const name = e.detail.value;
    this.setData({ newFundName: name });

    // 双向自动填策略（与网页版一致）：
    // 1) 优先用全量基金目录做模糊匹配（fund_name 包含输入 或 输入包含 fund_name）→ 填代码并查
    // 2) 其次正则从名称里提取 6 位数字（如「易方达蓝筹(005827)」）
    const trimmed = (name || '').trim();
    if (!trimmed) return;

    const catalog = this.data.fundsCatalog || [];
    let matchedCode = '';
    if (catalog.length) {
      // 按相关度排序：① 名称完全等于输入 ② 名称以输入开头 ③ 名称包含输入；取最相关的一个
      const scored = [];
      catalog.forEach(f => {
        const fn = String(f.fund_name || f.name || '').replace(/\s/g, '');
        const q = trimmed.replace(/\s/g, '');
        if (!fn || !q) return;
        let score = -1;
        if (fn === q) score = 3;
        else if (fn.startsWith(q)) score = 2;
        else if (fn.includes(q)) score = 1;
        if (score > 0) scored.push({ code: String(f.fund_code || f.code || ''), score });
      });
      scored.sort((a, b) => b.score - a.score);
      if (scored.length) matchedCode = scored[0].code;
    }
    // 兜底：正则提取 6 位数字
    if (!matchedCode) {
      const m = trimmed.match(/\b(\d{6})\b/);
      if (m) matchedCode = m[1];
    }

    if (matchedCode && this.data.newFundCode !== matchedCode) {
      this.setData({ newFundCode: matchedCode });
      this._lookupFundByCode(matchedCode);
    } else if (!matchedCode && !this.data.newFundCode) {
      this.setData({ lookupStatus: '请输入6位代码，或在名称里包含代码也可自动识别', lookupSuccess: false });
    }
  },

  onInputFundAmount(e) {
    this.setData({ newFundAmount: e.detail.value });
  },

  onInputFundProfit(e) {
    this.setData({ newFundProfit: e.detail.value });
  },

  onInputFundCode(e) {
    const val = e.detail.value.trim();
    this.setData({ newFundCode: val });

    if (val.length === 6 && /^\d+$/.test(val)) {
      this._lookupFundByCode(val);
    } else if (val.length > 0) {
      this.setData({ lookupStatus: '请输入完整的6位数字基金代码', lookupSuccess: false });
    } else {
      this.setData({ lookupStatus: '请输入6位代码自动查询匹配', lookupSuccess: false });
    }
  },

  // 抽出：根据 6 位代码联网查基金名称 + 自动分类（被代码输入和名称输入双向触发）
  _lookupFundByCode(code) {
    this.setData({ lookupStatus: '正在联网查询对应基金...', lookupSuccess: false });

    http.get(`/api/fund/${code}`, null, { silent: true })
      .then(data => {
        if (data && data.fund) {
          const f = data.fund;
          // 后端字段是 fund_name 不是 name —— 之前用 f.name 永远取不到，导致自动回填失败
          const name = String(f.fund_name || f.name || '').trim();
          // P1：删除「分类」picker，分类由系统自动识别（assetClassOf：代码板块映射→名称关键词→其他），无需 catIdx

          // 仅在名称框为空时才回填服务器名称，避免覆盖用户手输的名称
          const currentName = (this.data.newFundName || '').trim();
          const updates = {
            lookupStatus: name
              ? `已成功匹配真实基金: ${name}`
              : '已查询，但该代码暂未返回基金名称（请手动输入）',
            lookupSuccess: Boolean(name)
          };
          if (!currentName && name) {
            updates.newFundName = name;
          }
          this.setData(updates);
        } else {
          this.setData({ lookupStatus: '查询完成，但未能解析具体数据' });
        }
      })
      .catch(err => {
        console.warn('Fund lookup failed:', err);
        this.setData({ lookupStatus: '未能在服务器找到该代码，请手动输入名称' });
      });
  },

  submitAddFund() {
    const code = this.data.newFundCode.trim();
    const name = this.data.newFundName.trim();
    const amountVal = Number(this.data.newFundAmount);
    const profitVal = Number(this.data.newFundProfit) || 0;
    // P1：系统自动识别板块/大类（代码板块映射 → 名称关键词 → 历史 category → '其他'），删除手动「分类」选择
    const category = assetClassOf({ code, name });

    if (!code || code.length !== 6 || !/^\d+$/.test(code)) {
      wx.showToast({ title: '请输入正确的6位基金代码', icon: 'none' });
      return;
    }

    if (!name) {
      wx.showToast({ title: '请输入基金名称', icon: 'none' });
      return;
    }

    if (isNaN(amountVal) || amountVal <= 0) {
      wx.showToast({ title: '请输入有效的持有金额', icon: 'none' });
      return;
    }

    const activeAccountName = this.data.activeAccountName;
    const account = app.globalData.accounts[activeAccountName];
    if (account && account.funds && account.funds.some(f => f.code === code)) {
      wx.showToast({ title: '该账户中已存在此基金', icon: 'none' });
      return;
    }

    const totalCost = amountVal - profitVal;
    const holdingRate = totalCost > 0 ? profitVal / totalCost : 0;

    const newFund = {
      name,
      code,
      category,
      amount: amountVal,
      holdingProfit: profitVal,
      holdingRate,
      hold: holdingRate,
      today: 0,
      todayEstimate: 0,
      notes: ['手动导入'],
      holdings: [],
      transactionVersion: 2,
      transactions: [{
        type: 'buy',
        amount: amountVal,
        fee: 0,
        date: app.globalData.shanghaiToday
      }]
    };

    const success = app.addFund(activeAccountName, newFund);
    if (success) {
      wx.showToast({ title: '成功添加持仓', icon: 'success' });
      this.setData({ showAddModal: false });
      this.refreshData();
    } else {
      wx.showToast({ title: '添加失败，请重试', icon: 'none' });
    }
  }
});
