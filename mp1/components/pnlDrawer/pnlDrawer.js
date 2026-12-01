// components/pnlDrawer/pnlDrawer.js
// 盈亏分析抽屉（2026-11-30 从 Web 端 pnl-drawer.js 移植，参考养基宝）
// 功能：
//   1. 收益走势   —— canvas 2d 绘制账户级期间累计收益曲线（本月/今年/全部），
//                    Y 轴刻度 + 触摸悬浮显示「当日收益 + 累计」
//   2. 收益日历   —— 日/月/年 三粒度，逐日/逐月/逐年收益，涨红跌绿；
//                    今日格 = 实时估算（与持仓页汇总卡「今日收益」同源，带「估」标）
//   3. 盈亏明细   —— 默认当日 TOP5（实时估值口径）；点击日历某日/某月/某年
//                    切换为该区间每只基金盈亏明细（官方净值口径，服务端逐日累加）；
//                    「返回当日」复位
//   4. 金额 ↔ 收益率 切换 —— 同时作用于走势 / 日历 / 明细
// 数据契约（与 Web 端同一端点同一口径）：
//   - 历史：GET /api/portfolio/pnl-history?account=<名>
//       → { success, account, firstDate, lastDate, base, series:[{date,profit,value,rate,cum,cumRate}], warnings }
//   - 区间明细：同端点 + &from&to → { success, items:[{code,name,profit,rate}], total, rate }
//   - 当日部分由页面传入（todayProfit / todayRate / funds），与持仓汇总卡同一计算口径
// 颜色契约：涨 = #E62C3B 红，跌 = #0E9976 绿；估算值绝不标蓝
import { http } from '../../utils/request.js';

const UP_COLOR = '#e62c3b';
const DOWN_COLOR = '#0e9976';
const CACHE_TTL = 5 * 60 * 1000;

const PERIODS = [
  { key: 'day', label: '当日' },
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'year', label: '今年' },
  { key: 'all', label: '全部' }
];
const TREND_PERIODS = [
  { key: 'month', label: '本月' },
  { key: 'year', label: '今年' },
  { key: 'all', label: '全部' }
];

// ───────────────────────── 工具函数 ─────────────────────────
function pad2(n) { return String(n).padStart(2, '0'); }
function isoOf(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function todayIso() { return isoOf(new Date()); }
function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function mondayOf(d) {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
  return m;
}
function fmtMD(d) { return (d.getMonth() + 1) + '.' + pad2(d.getDate()); }
// 金额：负数 − 号；withSign 时正数加 +
function fmtMoney(v, withSign) {
  const n = Number(v) || 0;
  const s = n < 0 ? '−' : (withSign && n > 0 ? '+' : '');
  return s + Math.abs(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}
function fmtRate(r, withSign) {
  const n = Number(r);
  if (r == null || !Number.isFinite(n)) return '—';
  const s = n < 0 ? '−' : (withSign && n > 0 ? '+' : '');
  return s + (Math.abs(n) * 100).toFixed(2) + '%';
}
// 走势 Y 轴刻度：rate 模式 → 百分数；amount 模式 → 万/亿紧凑
function fmtTick(v, mode) {
  if (mode === 'rate') return (Number(v) || 0).toFixed(1) + '%';
  const n = Number(v) || 0;
  const abs = Math.abs(n);
  if (abs >= 1e8) return (n / 1e8).toFixed(1) + '亿';
  if (abs >= 1e4) return (n / 1e4).toFixed(1) + '万';
  return String(Math.round(n * 100) / 100);
}
function toneCls(v) { return v > 0 ? 'gain' : v < 0 ? 'loss' : 'flat'; }

Component({
  properties: {
    // 抽屉是否打开（父级控制）；打开时初始化并按缓存策略加载数据
    visible: {
      type: Boolean,
      value: false,
      observer(value) {
        if (value) this.onOpen();
        else this.onHide();
      }
    },
    accountName: { type: String, value: '' },
    // 当前账户持仓（页面已按官方净值/估值口径算好当日收益）：
    // [{ code, name, amount, profit, pct }]
    funds: { type: Array, value: [] },
    // 与持仓汇总卡「今日收益」同源的合计与收益率（小数）
    // 抽屉打开期间页面后台刷新估值 → 数值变化时实时同步（与 Web 端 liveFunds 动态取值等价）
    todayProfit: {
      type: Number,
      value: 0,
      observer() {
        if (this.properties.visible && this._state && this.data.rendered) this.rebuild();
      }
    },
    todayRate: { type: Number, value: 0 },
    safeTop: { type: Number, value: 0 }
  },

  data: {
    rendered: false,   // 节点是否存在（关闭动画结束后卸载）
    show: false,       // 滑入动画类
    loading: false,
    error: '',
    period: 'day',
    trendPeriod: 'month',
    mode: 'amount',    // amount | rate
    calView: 'day',    // day | month | year
    topTab: 'loss',
    calLabel: '',
    showCalNav: true,
    periodTabs: [],
    trendTabs: [],
    summary: null,     // { valueStr, valueCls, rateStr, asofStr }
    trend: null,       // { hasData, emptyMsg, labels: [start, end], sub }
    cal: null,         // { views, weekHeader, rows, footer, ... }
    detail: null,      // { isTop, ... }
    warnings: []
  },

  // 非渲染态（不进 setData）
  _state: null,
  _trendPoints: null,
  _hoverIndex: null,
  _canvasInfo: null,

  lifetimes: {
    detached() {
      if (this._closeTimer) clearTimeout(this._closeTimer);
    }
  },

  methods: {
    // ───────────────────────── 开合 ─────────────────────────
    onOpen() {
      const accountName = this.properties.accountName;
      if (!accountName) return;
      // 快速关→开竞态防护：清掉未触发的卸载定时器
      if (this._closeTimer) { clearTimeout(this._closeTimer); this._closeTimer = null; }
      const st = this._state || {};
      const lastD = st.data && st.data.lastDate ? parseDate(st.data.lastDate) : null;
      const fresh = st.data && st.account === accountName && (Date.now() - st.fetchedAt < CACHE_TTL);
      this._state = {
        account: accountName,
        data: fresh ? st.data : null,
        fetchedAt: fresh ? st.fetchedAt : 0,
        detailSel: null,
        detailData: null,
        detailLoading: false,
        detailError: ''
      };
      const anchor = (this._state.data && lastD) ? lastD : new Date();
      this.setData({
        rendered: true,
        show: false,
        loading: !fresh,
        error: '',
        period: 'day',
        trendPeriod: 'month',
        mode: 'amount',
        calView: 'day',
        topTab: 'loss',
        calY: anchor.getFullYear(),
        calM: anchor.getMonth(),
        warnings: []
      }, () => {
        // 等滑入动画启动后再置 show，保证 transition 生效
        setTimeout(() => this.setData({ show: true }), 30);
        if (fresh) {
          this.rebuild();
        } else {
          this.loadData(false);
        }
      });
    },
    onHide() {
      if (!this.data.rendered) return;
      this.setData({ show: false });
      this._closeTimer = setTimeout(() => {
        this._closeTimer = null;
        // 已重新打开则不卸载（关→开竞态防护）
        if (this.properties.visible) return;
        this.setData({ rendered: false });
        this._trendPoints = null;
        this._hoverIndex = null;
        this._canvasInfo = null;
        // 抽屉卸载后 canvas 节点失效，必须清缓存，下次打开重新查询
        this._canvasNode = null;
        this._canvasSize = null;
        this._canvasLeft = 0;
      }, 260);
    },
    onClose() {
      this.triggerEvent('close');
    },
    preventTouch() { /* 阻止抽屉内滚动穿透到底层页面 */ },
    noop() {},

    // ───────────────────────── 数据获取 ─────────────────────────
    loadData(force) {
      const accountName = this._state.account;
      const url = '/api/portfolio/pnl-history?account=' + encodeURIComponent(accountName) + (force ? '&t=' + Date.now() : '');
      this.setData({ loading: true, error: '' });
      http.get(url, null, { silent: true }).then((json) => {
        if (!json || !json.success) throw new Error(json && json.error ? json.error : '盈亏历史获取失败');
        if (!this.data.rendered || this._state.account !== accountName) return;
        this._state.data = json;
        this._state.fetchedAt = Date.now();
        const d = json.lastDate ? parseDate(json.lastDate) : null;
        if (d) this.setData({ calY: d.getFullYear(), calM: d.getMonth() });
        this.setData({ loading: false });
        this.rebuild();
      }).catch((err) => {
        if (!this.data.rendered) return;
        const msg = (err && err.errMsg && String(err.errMsg).indexOf('401') >= 0)
          ? '请先登录后再查看盈亏分析'
          : ((err && err.message) || '盈亏历史加载失败');
        this.setData({ loading: false, error: msg });
      });
    },
    fetchDetail(from, to, sel) {
      const url = '/api/portfolio/pnl-history?account=' + encodeURIComponent(this._state.account) +
        '&from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to);
      this._state.detailLoading = true;
      http.get(url, null, { silent: true }).then((json) => {
        if (!json || !json.success) throw new Error(json && json.error ? json.error : '盈亏明细获取失败');
        if (this._state.detailSel !== sel) return; // 已切换到其他区间
        this._state.detailData = json;
        this._state.detailLoading = false;
        this.rebuild();
      }).catch((err) => {
        if (this._state.detailSel !== sel) return;
        this._state.detailLoading = false;
        this._state.detailError = (err && err.message) || '盈亏明细加载失败';
        this.rebuild();
      });
    },
    onRefresh() {
      this._state.data = null;
      this.loadData(true);
    },

    // ───────────────────────── 期间计算（口径与 Web 端一致） ─────────────────────────
    seriesForPeriod(periodKey) {
      const data = this._state.data || {};
      const series = data.series || [];
      if (!series.length) return { sub: [], prevValue: data.base || 0 };
      const lastD = parseDate(data.lastDate);
      let sub = series;
      let prevPoint = null;
      if (periodKey === 'week' && lastD) {
        const mon = mondayOf(lastD);
        const idx = series.findIndex((p) => p.date >= isoOf(mon));
        if (idx > 0) prevPoint = series[idx - 1];
        sub = series.slice(Math.max(idx, 0));
      } else if (periodKey === 'month' && lastD) {
        const mKey = lastD.getFullYear() + '-' + pad2(lastD.getMonth() + 1);
        const idx = series.findIndex((p) => p.date.slice(0, 7) === mKey);
        if (idx > 0) prevPoint = series[idx - 1];
        sub = series.slice(Math.max(idx, 0));
      } else if (periodKey === 'year' && lastD) {
        const yKey = String(lastD.getFullYear());
        const idx = series.findIndex((p) => p.date.slice(0, 4) === yKey);
        if (idx > 0) prevPoint = series[idx - 1];
        sub = series.slice(Math.max(idx, 0));
      }
      return { sub, prevValue: prevPoint ? prevPoint.value : (data.base || 0) };
    },
    periodSummary() {
      if (this.data.period === 'day') {
        return {
          profit: Number(this.properties.todayProfit) || 0,
          rate: Number(this.properties.todayRate),
          isEstimate: true,
          asOf: null
        };
      }
      // 2026-12-01 口径统一：「全部」= 自建仓累计收益（成本口径 = 市值−成本），
      // 取服务端成本锚定的绝对累计终点，与首页「累计收益」完全一致；
      // 本周/本月/今年仍为还原窗口内的净值涨跌收益（Σ日收益）。
      if (this.data.period === 'all') {
        const seriesAll = (this._state.data && this._state.data.series) || [];
        const lastRow = seriesAll.length ? seriesAll[seriesAll.length - 1] : null;
        if (lastRow && Number.isFinite(Number(lastRow.cumAbs))) {
          return {
            profit: Number(lastRow.cumAbs),
            rate: lastRow.cumAbsRate == null ? null : Number(lastRow.cumAbsRate),
            isEstimate: false,
            asOf: this._state.data ? this._state.data.lastDate : null
          };
        }
      }
      const ps = this.seriesForPeriod(this.data.period);
      const sum = ps.sub.reduce((s, p) => s + (Number(p.profit) || 0), 0);
      return {
        profit: sum,
        rate: ps.prevValue > 0 ? sum / ps.prevValue : null,
        isEstimate: false,
        asOf: this._state.data ? this._state.data.lastDate : null
      };
    },

    // ───────────────────────── 走势数据点（期间累计口径，与汇总卡一致） ─────────────────────────
    buildTrendPoints() {
      const data = this._state.data || {};
      const ps = this.seriesForPeriod(this.data.trendPeriod);
      const denom = ps.prevValue > 0 ? ps.prevValue : (data.base || 0);
      // 2026-12-01：「全部」tab 切换为成本锚定绝对累计 cumAbs（= Σ(市值−成本)），
      // 终点 == 首页累计收益，与「全部」汇总卡同口径。
      const useAbsAll = this.data.trendPeriod === 'all' &&
        Number(data.costTotal) > 0 &&
        ps.sub.length && ps.sub[ps.sub.length - 1].cumAbs != null;
      let acc = 0;
      if (useAbsAll) {
        return ps.sub.map((p) => {
          const vAbs = Number(p.cumAbs);
          const rAbs = p.cumAbsRate == null ? null : Number(p.cumAbsRate);
          return {
            date: p.date,
            v: this.data.mode === 'amount'
              ? (Number.isFinite(vAbs) ? Math.round(vAbs * 100) / 100 : 0)
              : (rAbs != null ? Math.round(rAbs * 10000) / 100 : 0),
            profit: Number(p.profit) || 0
          };
        });
      }
      return ps.sub.map((p) => {
        acc += Number(p.profit) || 0;
        return {
          date: p.date,
          v: this.data.mode === 'amount'
            ? Math.round(acc * 100) / 100
            : (denom > 0 ? Math.round(acc / denom * 10000) / 100 : 0),
          profit: Number(p.profit) || 0
        };
      });
    },

    // ───────────────────────── 日历聚合 ─────────────────────────
    monthAgg(y, m) {
      const data = this._state.data || {};
      const series = data.series || [];
      const key = y + '-' + pad2(m + 1);
      const sub = series.filter((p) => p.date.slice(0, 7) === key);
      const profit = sub.reduce((s, p) => s + (Number(p.profit) || 0), 0);
      let prevValue = null;
      const idx = series.findIndex((p) => p.date.slice(0, 7) === key);
      if (idx > 0) prevValue = series[idx - 1].value;
      else if (sub.length) prevValue = data.base || null;
      const rate = (prevValue && prevValue > 0) ? profit / prevValue : null;
      return { profit, rate, count: sub.length };
    },
    yearAgg(y) {
      const data = this._state.data || {};
      const series = data.series || [];
      const key = String(y);
      const sub = series.filter((p) => p.date.slice(0, 4) === key);
      const profit = sub.reduce((s, p) => s + (Number(p.profit) || 0), 0);
      let prevValue = null;
      const idx = series.findIndex((p) => p.date.slice(0, 4) === key);
      if (idx > 0) prevValue = series[idx - 1].value;
      else if (sub.length) prevValue = data.base || null;
      const rate = (prevValue && prevValue > 0) ? profit / prevValue : null;
      return { profit, rate, count: sub.length };
    },
    dayPoint(dateStr) {
      const series = (this._state.data && this._state.data.series) || [];
      return series.find((p) => p.date === dateStr) || null;
    },
    calCellVal(p) {
      if (!p) return '—';
      return this.data.mode === 'amount'
        ? fmtMoney(p.profit, true)
        : fmtRate(p.rate != null ? p.rate : null, true);
    },
    calCellTone(p) {
      if (!p) return 'empty';
      const v = this.data.mode === 'amount'
        ? Number(p.profit)
        : (p.rate != null ? Number(p.rate) : null);
      if (v === null || !Number.isFinite(v)) return 'flat';
      return v > 0 ? 'gain' : v < 0 ? 'loss' : 'flat';
    },
    availableYears() {
      const series = (this._state.data && this._state.data.series) || [];
      const set = {};
      series.forEach((p) => { set[p.date.slice(0, 4)] = true; });
      return Object.keys(set).sort();
    },
    calClamp(dir) {
      const data = this._state.data || {};
      const lastD = data.lastDate ? parseDate(data.lastDate) : null;
      const firstD = data.firstDate ? parseDate(data.firstDate) : null;
      if (!lastD) return;
      if (this.data.calView === 'day') {
        const t = new Date(this.data.calY, this.data.calM + dir, 1);
        if (t > new Date(lastD.getFullYear(), lastD.getMonth() + 1, 0)) return;
        if (firstD && t < new Date(firstD.getFullYear(), firstD.getMonth(), 1)) return;
        this.setData({ calY: t.getFullYear(), calM: t.getMonth() });
      } else {
        const y = this.data.calY + dir;
        if (y > lastD.getFullYear()) return;
        if (firstD && y < firstD.getFullYear()) return;
        this.setData({ calY: y });
      }
    },
    calLabelText() {
      if (this.data.calView === 'day') return this.data.calY + '年' + (this.data.calM + 1) + '月';
      if (this.data.calView === 'month') return this.data.calY + '年';
      return '全部年份';
    },

    // ───────────────────────── 总 rebuild（状态 → WXML 结构） ─────────────────────────
    rebuild() {
      const st = this._state;
      if (!st || !this.data.rendered) return;
      const hasData = Boolean(st.data && st.data.lastDate && (st.data.series || []).length);

      // ① 期间 tabs / 汇总
      const sum = this.periodSummary();
      const summary = {
        valueStr: this.data.mode === 'amount'
          ? fmtMoney(sum.profit)
          : (sum.rate != null ? fmtRate(sum.rate) : '—'),
        valueCls: toneCls(sum.profit),
        rateStr: this.data.mode === 'amount'
          ? (sum.rate != null ? '（' + fmtRate(sum.rate) + '）' : '')
          : (sum.isEstimate ? '（' + fmtMoney(sum.profit) + '）' : ''),
        asofStr: sum.isEstimate
          ? '实时估算 · 净值以晚间官方公布为准'
          : (st.data && st.data.lastDate ? '数据截至官方净值 ' + st.data.lastDate : '')
      };

      // ② 走势
      const absAll = this.data.trendPeriod === 'all' &&
        Number(this._state.data && this._state.data.costTotal) > 0;
      const trendSub = absAll
        ? (this.data.mode === 'amount' ? '累计收益（金额·成本口径）' : '累计收益率（成本口径 %）')
        : (this.data.mode === 'amount' ? '期间累计收益（金额）' : '期间累计收益率（%）');
      let trend;
      if (!hasData) {
        this._trendPoints = null;
        trend = { hasData: false, emptyMsg: '暂无官方净值数据，无法绘制走势', labels: ['', ''], sub: trendSub };
      } else {
        this._trendPoints = this.buildTrendPoints();
        const pts = this._trendPoints;
        const d1 = pts.length ? parseDate(pts[0].date) : null;
        const d2 = pts.length ? parseDate(pts[pts.length - 1].date) : null;
        trend = {
          hasData: pts.length >= 2,
          emptyMsg: '该期间官方净值样本不足，暂无法绘制走势',
          labels: [d1 ? fmtMD(d1) : (pts[0] ? pts[0].date : ''), d2 ? fmtMD(d2) : (pts[pts.length - 1] ? pts[pts.length - 1].date : '')],
          sub: trendSub
        };
      }

      // ③ 日历
      const cal = this.buildCalendar(hasData);

      // ④ 明细
      const detail = this.buildDetail();

      this.setData({
        loading: false,
        periodTabs: PERIODS.map((p) => ({ key: p.key, label: p.label, active: this.data.period === p.key })),
        trendTabs: TREND_PERIODS.map((p) => ({ key: p.key, label: p.label, active: this.data.trendPeriod === p.key })),
        summary,
        trend,
        cal,
        detail,
        warnings: (st.data && st.data.warnings) || []
      }, () => {
        if (trend.hasData) this.drawTrend(this._hoverIndex);
        else this._hoverIndex = null;
      });
    },

    buildCalendar(hasData) {
      const st = this._state;
      const sel = st.detailSel;
      const tIso = todayIso();
      const estProfit = Number(this.properties.todayProfit) || 0;
      const estRate = Number(this.properties.todayRate);
      const hasEst = (this.properties.funds || []).length > 0;

      const cal = {
        views: [
          { key: 'day', label: '日', active: this.data.calView === 'day' },
          { key: 'month', label: '月', active: this.data.calView === 'month' },
          { key: 'year', label: '年', active: this.data.calView === 'year' }
        ],
        label: '',
        showNav: this.data.calView !== 'year',
        weekHeader: ['一', '二', '三', '四', '五'],
        isDayView: this.data.calView === 'day',
        isMonthView: this.data.calView === 'month',
        rows: [],
        footer: ''
      };
      cal.label = this.calLabelText();

      if (!hasData) {
        cal.empty = true;
        cal.emptyMsg = '暂无官方净值数据，无法生成日历';
        return cal;
      }
      cal.empty = false;

      const cellOf = (p, extra) => {
        const tone = this.calCellTone(p);
        return Object.assign({
          blank: false,
          dayLabel: '',
          val: p ? this.calCellVal(p) : '',
          tone,
          today: false,
          est: false,
          clickable: Boolean(p),
          selected: false,
          kind: '',
          key: ''
        }, extra || {});
      };
      const isSelDay = (iso) => Boolean(sel && sel.kind === 'day' && sel.from === iso);

      if (this.data.calView === 'day') {
        const y = this.data.calY, m = this.data.calM;
        const first = new Date(y, m, 1);
        const offset = (first.getDay() + 6) % 7; // 周一=0（7 列制）
        const daysInMonth = new Date(y, m + 1, 0).getDate();
        const weekCount = Math.floor((offset + daysInMonth - 1) / 7) + 1;
        const rows = [];
        for (let w = 0; w < weekCount; w++) rows.push([null, null, null, null, null]);
        for (let d = 1; d <= daysInMonth; d++) {
          const pos = offset + d - 1;
          const col = pos % 7;
          if (col >= 5) continue; // 周六/周日：不占工作日列
          const dt = new Date(y, m, d);
          const iso = isoOf(dt);
          const isToday = tIso === iso;
          let cell;
          if (isToday && hasEst) {
            // 今日格 = 实时估算（与汇总卡「今日收益」同源）
            const val = this.data.mode === 'amount'
              ? fmtMoney(estProfit, true)
              : (Number.isFinite(estRate) ? fmtRate(estRate, true) : '—');
            cell = cellOf(null, {
              dayLabel: '今',
              est: true,
              today: true,
              val,
              tone: toneCls(estProfit),
              clickable: true,
              kind: 'day',
              key: iso,
              selected: isSelDay(iso)
            });
          } else {
            const p = this.dayPoint(iso);
            cell = cellOf(p, {
              dayLabel: isToday ? '今' : String(d),
              today: isToday,
              kind: 'day',
              key: iso,
              selected: isSelDay(iso)
            });
          }
          rows[Math.floor(pos / 7)][col] = cell;
        }
        cal.rows = rows.map((row) => row.map((c) => c || { blank: true, dayLabel: '', val: '', tone: 'empty' }));
        // 首月纯周末周整行剔除
        cal.rows = cal.rows.filter((row) => row.some((c) => !c.blank));
        const agg = this.monthAgg(y, m);
        cal.footer = (m + 1) + '月累计收益：' + fmtMoney(agg.profit) +
          (agg.rate != null ? '（' + fmtRate(agg.rate) + '）' : '');
        cal.footerCls = toneCls(agg.profit);
      } else if (this.data.calView === 'month') {
        const y = this.data.calY;
        const cells = [];
        for (let mm = 0; mm < 12; mm++) {
          const agg = this.monthAgg(y, mm);
          const has = agg.count > 0;
          const mk = y + '-' + pad2(mm + 1);
          cells.push(cellOf(has ? { profit: agg.profit, rate: agg.rate } : null, {
            dayLabel: (mm + 1) + '月',
            val: has ? this.calCellVal({ profit: agg.profit, rate: agg.rate }) : '',
            clickable: has,
            kind: 'month',
            key: mk,
            selected: Boolean(sel && sel.kind === 'month' && sel.from.slice(0, 7) === mk)
          }));
        }
        // 4 列 × 3 行
        cal.rows = [0, 1, 2].map((r) => cells.slice(r * 4, r * 4 + 4));
        cal.isMonthView = true;
        const yAgg = this.yearAgg(y);
        cal.footer = y + '年累计收益：' + fmtMoney(yAgg.profit) +
          (yAgg.rate != null ? '（' + fmtRate(yAgg.rate) + '）' : '');
        cal.footerCls = toneCls(yAgg.profit);
      } else {
        const years = this.availableYears();
        cal.rows = [years.map((yy) => {
          const agg = this.yearAgg(yy);
          return cellOf(agg.count ? { profit: agg.profit, rate: agg.rate } : null, {
            dayLabel: yy + '年',
            val: agg.count ? this.calCellVal({ profit: agg.profit, rate: agg.rate }) : '',
            clickable: Boolean(agg.count),
            kind: 'year',
            key: yy,
            selected: Boolean(sel && sel.kind === 'year' && sel.from.slice(0, 4) === yy)
          });
        })];
        cal.showNav = false;
      }
      // 统一为 [{key, cells:[{...cell, k}]}] 结构，供 WXML 稳定 wx:key
      cal.rows = (cal.rows || []).map((row, ri) => ({
        key: 'r' + ri,
        cells: row.map((c, ci) => Object.assign({}, c, {
          k: c.key ? c.kind + '-' + c.key : 'b-' + ri + '-' + ci
        }))
      }));
      return cal;
    },

    // ───────────────────────── 明细（当日 TOP5 / 日历选中区间） ─────────────────────────
    detailRows(list) {
      const maxAbs = list.reduce((m, f) => Math.max(m, Math.abs(Number(f.profit) || 0)), 0) || 1;
      return list.map((f, i) => {
        const profit = Number(f.profit) || 0;
        const val = this.data.mode === 'amount'
          ? fmtMoney(profit, true)
          : (Number.isFinite(Number(f.rate)) ? fmtRate(Number(f.rate), true) : '—');
        return {
          rank: String(i + 1),
          name: f.name || f.code,
          barW: Math.max(4, Math.round(Math.abs(profit) / maxAbs * 100)),
          valStr: val,
          cls: toneCls(profit)
        };
      });
    },
    buildDetail() {
      const st = this._state;
      const sel = st.detailSel;
      if (sel) {
        const kindNoun = sel.kind === 'day' ? '日' : sel.kind === 'month' ? '月' : '年';
        const d = st.detailData;
        const shown = ((d && d.items) || []).filter((f) => Number(f.profit) !== 0);
        return {
          isTop: false,
          title: sel.label + '盈亏明细',
          sub: sel.isTodayEst ? '实时估值口径（与持仓列表一致）' : '官方净值口径 · ' + sel.from + ' ~ ' + sel.to,
          loading: st.detailLoading,
          error: st.detailError,
          loadingMsg: '正在加载' + sel.label + '盈亏明细…',
          emptyMsg: '该' + kindNoun + '暂无可算的盈亏数据',
          items: st.detailLoading || st.detailError ? [] : this.detailRows(shown),
          totalStr: st.detailLoading || st.detailError || !shown.length ? '' : fmtMoney(d.total),
          totalCls: st.detailData ? toneCls(d.total) : 'flat',
          rateStr: (st.detailData && d.rate != null && shown.length) ? '（' + fmtRate(d.rate) + '）' : ''
        };
      }
      // 默认：当日盈利/亏损 TOP5（实时估值口径）
      const funds = (this.properties.funds || [])
        .filter((f) => Number.isFinite(Number(f.profit)) && Number(f.profit) !== 0)
        .map((f) => ({ code: f.code, name: f.name, profit: Number(f.profit), rate: Number(f.rate) }));
      const gains = funds.filter((f) => f.profit > 0).sort((a, b) => b.profit - a.profit).slice(0, 5);
      const losses = funds.filter((f) => f.profit < 0).sort((a, b) => a.profit - b.profit).slice(0, 5);
      const list = this.data.topTab === 'gain' ? gains : losses;
      return {
        isTop: true,
        sub: '实时估值口径，与持仓列表一致',
        tabs: [
          { key: 'gain', label: '盈利 TOP5', active: this.data.topTab === 'gain' },
          { key: 'loss', label: '亏损 TOP5', active: this.data.topTab === 'loss' }
        ],
        items: this.detailRows(list),
        emptyMsg: this.data.topTab === 'gain' ? '当日暂无盈利基金' : '当日暂无亏损基金',
        hint: '提示：点击上方日历的日期 / 月份 / 年份，可查看对应区间的盈亏明细'
      };
    },

    // ───────────────────────── 交互 ─────────────────────────
    onPeriodTap(e) {
      const key = e.currentTarget.dataset.key;
      if (!key || key === this.data.period) return;
      this.setData({ period: key });
      this.rebuild();
    },
    onTrendTabTap(e) {
      const key = e.currentTarget.dataset.key;
      if (!key || key === this.data.trendPeriod) return;
      this._hoverIndex = null;
      this.setData({ trendPeriod: key });
      this.rebuild();
    },
    onModeToggle() {
      this._hoverIndex = null;
      this.setData({ mode: this.data.mode === 'amount' ? 'rate' : 'amount' });
      this.rebuild();
    },
    onCalViewTap(e) {
      const key = e.currentTarget.dataset.key;
      if (!key || key === this.data.calView) return;
      this.setData({ calView: key });
      this.rebuild();
    },
    onCalPrev() { this.calClamp(-1); this.rebuild(); },
    onCalNext() { this.calClamp(1); this.rebuild(); },
    onTopTabTap(e) {
      const key = e.currentTarget.dataset.key;
      if (!key || key === this.data.topTab) return;
      this.setData({ topTab: key });
      this.rebuild();
    },
    onDetailClear() {
      this._state.detailSel = null;
      this._state.detailData = null;
      this._state.detailError = '';
      this.rebuild();
    },
    // 日历格点击 → 区间盈亏明细（重复点击同一格只补选中态，不发请求）
    onCalCellTap(e) {
      const ds = e.currentTarget.dataset;
      const kind = ds.kind;
      const key = ds.key;
      if (!kind || !key) return;
      const sel = this.buildSel(kind, key);
      if (!sel) return;
      const st = this._state;
      const same = st.detailSel && st.detailSel.kind === sel.kind &&
        st.detailSel.from === sel.from && st.detailSel.to === sel.to;
      if (same && (st.detailData || st.detailLoading)) {
        this.rebuild(); // 只刷新选中态
        return;
      }
      st.detailSel = sel;
      st.detailData = null;
      st.detailError = '';
      st.detailLoading = false;
      if (sel.isTodayEst) {
        // 今日：与持仓列表同一估算口径，本地直接构建（与「当日」汇总同步）
        const funds = (this.properties.funds || [])
          .filter((f) => Number.isFinite(Number(f.profit)) && Number(f.profit) !== 0)
          .map((f) => ({ code: f.code, name: f.name, profit: Number(f.profit), rate: Number(f.rate) }))
          .sort((a, b) => b.profit - a.profit);
        st.detailData = {
          items: funds,
          total: Math.round(funds.reduce((s, f) => s + f.profit, 0) * 100) / 100,
          rate: null
        };
        this.rebuild();
        return;
      }
      // 非今日：先置 loading 再 rebuild，避免请求期间闪现「空态」
      st.detailLoading = true;
      this.rebuild(); // 渲染 loading
      this.fetchDetail(sel.from, sel.to, sel);
    },
    buildSel(kind, key) {
      if (kind === 'day') {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
        if (!m) return null;
        return {
          kind: 'day',
          label: Number(m[2]) + '月' + Number(m[3]) + '日',
          from: key, to: key,
          isTodayEst: key === todayIso()
        };
      }
      if (kind === 'month') {
        const m = /^(\d{4})-(\d{2})$/.exec(key);
        if (!m) return null;
        const my = Number(m[1]), mo = Number(m[2]);
        const lastDay = new Date(my, mo, 0).getDate();
        return {
          kind: 'month',
          label: my + '年' + mo + '月',
          from: key + '-01', to: key + '-' + pad2(lastDay),
          isTodayEst: false
        };
      }
      if (kind === 'year') {
        if (!/^\d{4}$/.test(key)) return null;
        return { kind: 'year', label: key + '年', from: key + '-01-01', to: key + '-12-31', isTodayEst: false };
      }
      return null;
    },

    // ───────────────────────── 走势 canvas（type=2d，触摸悬浮） ─────────────────────────
    onTrendTouchStart(e) {
      if (!this._trendPoints || this._trendPoints.length < 2) return;
      this.handleTrendTouch(e);
    },
    onTrendTouchMove(e) {
      if (!this._trendPoints || this._trendPoints.length < 2) return;
      this.handleTrendTouch(e);
    },
    onTrendTouchEnd() {
      this._hoverIndex = null;
      this.drawTrend(null);
    },
    handleTrendTouch(e) {
      const t = e.touches && e.touches[0];
      const info = this._canvasInfo;
      if (!t || !info) return;
      const n = this._trendPoints.length;
      const x = t.clientX - info.left;
      const plotW = info.width - info.paddingLeft - info.paddingRight;
      let i = Math.round((x - info.paddingLeft) / plotW * (n - 1));
      i = Math.max(0, Math.min(n - 1, i));
      if (i !== this._hoverIndex) {
        this._hoverIndex = i;
        this.drawTrend(i);
      }
    },
    drawTrend(hoverIndex) {
      const pts = this._trendPoints;
      if (!pts || pts.length < 2) return;
      // 已缓存 canvas 节点（触摸悬浮重绘）→ 不再重新查询节点
      if (this._canvasNode) { this.renderTrendCanvas(hoverIndex); return; }
      const query = this.createSelectorQuery();
      query.select('#pnlTrendCanvas').fields({ node: true, size: true, rect: true }).exec((res) => {
        if (!res[0] || !res[0].node) return;
        this._canvasNode = res[0].node;
        this._canvasSize = { width: res[0].width, height: res[0].height };
        this._canvasLeft = res[0].left || 0;
        this.renderTrendCanvas(hoverIndex);
      });
    },
    renderTrendCanvas(hoverIndex) {
      const pts = this._trendPoints;
      const canvas = this._canvasNode;
      const width = this._canvasSize.width;
      const height = this._canvasSize.height;
      if (!canvas || !pts || pts.length < 2 || !width) return;
      const ctx = canvas.getContext('2d');
      let dpr = 2;
      try {
        if (typeof wx.getWindowInfo === 'function') dpr = wx.getWindowInfo().pixelRatio || 2;
        else if (typeof wx.getSystemInfoSync === 'function') dpr = wx.getSystemInfoSync().pixelRatio || 2;
      } catch (e2) { /* 默认 2 */ }
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

        const PL = 52, PR = 10, PT = 10, PB = 6;
        const plotW = width - PL - PR;
        const plotH = height - PT - PB;

        const vals = pts.map((p) => Number(p.v) || 0);
        let min = Math.min(...vals, 0);
        let max = Math.max(...vals, 0);
        if (max === min) { max = min + Math.abs(min) * 0.1 + 1; min = min - Math.abs(min) * 0.1 - 1; }
        const pad = (max - min) * 0.06; // 上下留白，避免曲线贴边
        max += pad; min -= pad;
        const span = max - min;
        const getX = (i) => PL + plotW * (i / (pts.length - 1));
        const getY = (v) => PT + plotH * (1 - (v - min) / span);

        this._canvasInfo = { left: this._canvasLeft, width, paddingLeft: PL, paddingRight: PR };

        // 缓存绘制上下文（触摸悬浮重绘用）
        this._drawCtx = { ctx, width, height, PL, PR, PT, PB, plotW, plotH, min, max, span, pts, getX, getY };

        // ── 网格 + Y 轴刻度（5 条） ──
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let t = 0; t <= 4; t++) {
          const tv = min + span * t / 4;
          const ty = getY(tv);
          ctx.beginPath();
          ctx.moveTo(PL, ty);
          ctx.lineTo(width - PR, ty);
          ctx.strokeStyle = 'rgba(0,0,0,.06)';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = '#86868b';
          ctx.fillText(fmtTick(tv, this.data.mode), PL - 6, ty);
        }
        // 零轴虚线
        if (min < 0 && max > 0) {
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([4, 4]);
          ctx.moveTo(PL, getY(0));
          ctx.lineTo(width - PR, getY(0));
          ctx.strokeStyle = 'rgba(0,0,0,.18)';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();
        }

        // ── 曲线颜色：终点值 >= 0 红，< 0 绿 ──
        const last = pts[pts.length - 1].v;
        const color = last >= 0 ? UP_COLOR : DOWN_COLOR;

        // 渐变面积
        const gradient = ctx.createLinearGradient(0, PT, 0, height);
        gradient.addColorStop(0, last >= 0 ? 'rgba(230,44,59,.18)' : 'rgba(14,153,118,.18)');
        gradient.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.beginPath();
        ctx.moveTo(getX(0), getY(0));
        pts.forEach((p, i) => ctx.lineTo(getX(i), getY(p.v)));
        ctx.lineTo(getX(pts.length - 1), getY(0));
        ctx.closePath();
        ctx.fillStyle = gradient;
        ctx.fill();

        // 曲线
        ctx.beginPath();
        pts.forEach((p, i) => {
          if (i === 0) ctx.moveTo(getX(i), getY(p.v));
          else ctx.lineTo(getX(i), getY(p.v));
        });
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();

        // ── 悬浮：竖线 + 圆点 + 提示框 ──
        if (hoverIndex != null && hoverIndex >= 0 && hoverIndex < pts.length) {
          const p = pts[hoverIndex];
          const sx = getX(hoverIndex);
          const sy = getY(p.v);
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(sx, PT);
          ctx.lineTo(sx, height - PB);
          ctx.strokeStyle = 'rgba(0,0,0,.25)';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.restore();

          // 提示框（画在 canvas 上，避免同层渲染定位问题）
          const dayColor = p.profit > 0 ? '#ff9099' : p.profit < 0 ? '#52c9a8' : '#ffffff';
          const l1 = p.date;
          const l2 = '当日 ' + fmtMoney(p.profit, true);
          const l3 = this.data.mode === 'amount' ? '累计 ' + fmtMoney(p.v, true) : '累计 ' + fmtRate(p.v / 100, true);
          ctx.font = '11px sans-serif';
          const tw = Math.max(ctx.measureText(l1).width, ctx.measureText(l2).width, ctx.measureText(l3).width) + 20;
          const th = 58;
          let bx = sx + 14;
          if (bx + tw > width - 4) bx = sx - tw - 14;
          const by = Math.max(4, Math.min(height - th - 4, sy - 20));
          ctx.save();
          ctx.fillStyle = 'rgba(29,29,31,.92)';
          ctx.beginPath();
          if (ctx.roundRect) {
            ctx.roundRect(bx, by, tw, th, 8);
            ctx.fill();
          } else {
            ctx.fillRect(bx, by, tw, th);
          }
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillStyle = '#ffffff';
          ctx.fillText(l1, bx + 10, by + 8);
          ctx.fillStyle = dayColor;
          ctx.fillText(l2, bx + 10, by + 24);
          ctx.fillStyle = '#ffffff';
          ctx.fillText(l3, bx + 10, by + 40);
          ctx.restore();
        }
      }
    }
  });

