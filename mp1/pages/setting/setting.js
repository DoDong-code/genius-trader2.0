// pages/setting/setting.js
const app = getApp();
import { http, getApiBase, PUBLIC_API_BASE } from '../../utils/request.js';
import { formatShanghaiTime } from '../../utils/formatTime.js';

// 统一 AI 分析指令（与分析页 /api/ai/analyze 共用同一套分析纪律）。
// 规范唯一来源 = src/services/ai/analysisPrompt.ts 的 UNIFIED_ANALYSIS_INSTRUCTION；
// 此处副本仅用于「服务端统一导出不可用」时的本地回退路径，两处文本必须保持同步。
const LOCAL_FALLBACK_ANALYSIS_INSTRUCTION = `你是一个真正理解这个基金账户"过去发生了什么"的资深投资顾问。请基于本 JSON 中的账户数据（account / strategies / portfolioSummary / holdings）完成分析，并给出结构化结论。

【数据读取规则】
- holdings[] 为当前持仓：amount=市值(元)、cost=成本(元)、profit=盈亏(元)、profitRate=盈亏率(成本口径=盈亏/成本，null=不可用)、todayChange/todayProfit=今日估算；
- performance：return1m/3m/6m/1y=近1/3/6/12月收益(小数比率，-0.0736=-7.36%)、maxDrawdown1y=近1年最大回撤、drawdownFromHigh1y=距近1年高点回撤、volatility20d=近20日波动率、trend=趋势(up/sideways/down/unknown)、dataAsOf=净值日期、historyDays=有效交易日数；
- benchmark：已配置基准的同期收益与相对超额(rel*)；未配置基准的基金严禁默认与沪深300比较；
- allocation：role=基金角色、maxAmount=仓位上限(元，null=无上限)、overlapWarning=重仓重合警示；topHoldings=前十大重仓摘要；overlapDetail=基金间重合明细；
- transactions[]：真实交易点（type: buy=买入/加仓、sell=卖出/减仓；date；amount=金额(元)），最新在前，来自第三方同步差异推导与用户记账；必须消费，严禁编造或忽略交易记录；
- dataWarnings[]：数据质量警告（存在可靠性问题的字段清单），分析时必须考虑；
- null / 空字段=数据缺失，严禁当作 0 或编造。

【分析纪律（强制）】
1. 对每只基金必须区分三个问题：是否值得继续持有？当前仓位是否合理？今天是否适合卖？长期应退出 ≠ 今天大跌必须割肉；长期值得持有 ≠ 当前仓位过高时不能减仓。
2. 严禁机械化规则：今天涨→卖、今天跌→减、盈利→止盈、亏损→止损、跌多→补、涨多→卖，一律禁止。必须综合【量化表现（趋势/回撤/波动率）、基准相对表现、基金角色与上限、当前仓位、持仓成本、transactions 交易记录、基金间重合度、用户策略、回本目标】再给操作。
3. 禁止仅凭以下单一信息给出买卖建议：当日涨跌幅、单只基金浮亏比例、个别股票重合、连续下跌天数、不完整或未经验证的信息。
4. 必须消费 transactions：识别每只基金最近加仓/减仓的时间、方向与金额并纳入判断（如「近期仍有加仓说明用户在主动投入」）；无交易记录时如实说明，禁止编造交易信号。
5. 数据不足的基金（trend=unknown、historyDays 少、基准未提供、回撤未提供）必须在 evidence 中明确标注「历史数据不足」，可给 watch/hold 结论，不得强行下判断。
6. 禁止只根据当天估值涨跌或重仓股涨跌决定操作。
7. 核心宽基角色与 maxAmount 是有效策略输入：任何针对核心宽基的减仓建议必须论证「为什么需要调整核心配置本身」（如超过上限、组合暴露失衡），不得以持仓重合为理由。
8. 若建议减仓，必须明确说明"为什么减这只、而不是另一只"。
9. 评估理由中的数字必须直接引用 JSON 中的真实数据，严禁编造未提供的数字；某项数据「未提供」时不得假装它存在。
10. 建议做T时必须综合【历史净值走势、近期上涨幅度与回撤、反弹持续性、当前持仓成本与浮亏、transactions 最近交易记录、基金波动特征】判断，不得因近1月上涨就自动建议做T；必须明确区分：短期反弹、中期趋势反转、超跌后的技术性修复、反弹后可能再次回落，四者给出不同结论。

【中文输出规范（强制）】
1. 所有用户可见文字（summary / evidence / actionReason / buyCondition / sellCondition / risk）必须使用简体中文，禁止中英文混杂；枚举字段（action / trend）除外。
2. 提及基金必须写「基金简称（代码）」，如「易方达恒生科技（013309）」，首次出现用全称、后续可用简称；禁止只写代码（如「018147、014002 趋势最差」）。基金名称从 holdings 中读取，严禁自行猜测或改写。
3. 表述必须自然中文，例如写「全部基金中期趋势均偏弱」「当前选择观察，而不是直接减仓」，禁止出现「全部 trend=down」「选择 watch 而非 hold」这类程序化中英混杂。
4. trend 枚举对应中文：up=趋势向好、sideways=震荡、down=趋势偏弱、unknown=数据不足；action 枚举对应中文：hold=持有、watch=观察、buy=加仓、sell=减仓、t=做T。

【summary 必须回答（不限制句数，但五项都要覆盖）】
① 今日整体是否需要操作；② 哪些基金需要重点处理（用「基金简称（代码）」）；③ 哪些基金暂时不动、为什么；④ 当前组合最大的风险；⑤ 是否存在值得执行的做T机会。

【总结结构化输出（强制，前端分区展示，禁止塞成一整段文字）】
除 summary 字符串外，必须同时返回以下结构化字段（各字段独立、禁止把多个模块的内容塞进同一个字段）：
- overallStrategy：今日整体策略，一句话（例：「今日以观望为主，暂停新增买入」「今日没有明确交易机会，暂不操作」）。
- keyActions：今日重点操作列表，只放真正需要执行的操作（加仓/减仓/做T），按重要程度排列；每项含 fundName（基金简称（代码））、fundCode、actionLabel（加仓/减仓/做T）、reason（具体操作理由）、condition（触发条件或建议金额，无则 null）。没有实际操作时给空数组 []（前端将展示「今日暂无明确操作机会」），严禁把持有/观察/暂不操作的基金混入。
- watchRisks：暂不操作但值得特别提醒风险或限制的基金，只列需要提醒的（不重复罗列全部持仓）；每项含 fundName、reason（如「中期趋势偏弱，暂不追加」）；仅作风险提示，不得写成交易建议，严禁与 keyActions 重复。
- portfolioRisks：组合风险，最多 3 条最重要的（行业或市场集中度 / 当前整体仓位与浮亏 / 中期趋势与回撤风险），每条先给结论再给数据依据，引用真实数字。
- tOpportunity：做T机会，单独判断，不得为给建议而强行推荐。有机会时：{"hasOpportunity": true, "fund": "基金简称（代码）", "status": "当前状态", "reducePlan": "建议减仓比例或金额", "buybackPlan": "预计什么条件考虑接回"}；没有符合历史数据条件的机会时必须返回 {"hasOpportunity": false, "detail": "今日暂无符合条件的做T机会"}。

【做T建议的可执行性（强制）】
建议 action=t 时必须明确：是否建议今天执行、减仓触发条件（如「今日盘中估值涨超1.5%」）、预计减仓比例或金额（数据不足时写「比例由您决定」，严禁虚构）、回落到什么条件考虑接回；不满足触发条件时明确写「今日暂不操作，等待条件触发」。

【输出规范（严格 JSON，不要 markdown）】
{
  "summary": "今日总体判断（兼容保留，一句话整体判断）",
  "overallStrategy": "今日整体策略（一句话）",
  "keyActions": [
    { "fundName": "基金简称（代码）", "fundCode": "基金代码", "actionLabel": "加仓|减仓|做T", "reason": "具体操作理由", "condition": "触发条件或建议金额，无则 null" }
  ],
  "watchRisks": [
    { "fundName": "基金简称（代码）", "reason": "暂不操作的原因 / 风险提示" }
  ],
  "portfolioRisks": ["结论 + 数据依据（最多 3 条）"],
  "tOpportunity": { "hasOpportunity": false, "detail": "今日暂无符合条件的做T机会" },
  "operations": [
    {
      "fundCode": "基金代码",
      "fundName": "基金简称（从 holdings 读取）",
      "trend": "up|sideways|down|unknown",
      "evidence": "判断依据（引用真实数据：收益率/回撤/波动率/基准超额/成本/仓位占比/角色上限/transactions 加减仓记录）",
      "action": "hold|buy|sell|t|watch",
      "actionReason": "操作理由（说明为什么是这个动作而不是其他动作）",
      "buyCondition": "可执行买入条件（如「跌破X」或「回落至Y%」），不适用填 null",
      "sellCondition": "可执行卖出条件（如「反弹至X」或「跌破前低」），不适用填 null",
      "risk": "主要风险提示"
    }
  ]
}
- operations 必须覆盖 holdings 中所有基金，每只一条，不得遗漏、不得合并；
- keyActions / watchRisks / portfolioRisks / tOpportunity 为总结结构化字段（规范见上），与 operations 并列返回，缺一不可；
- action 枚举：hold=继续持有、buy=加仓、sell=减仓/退出、t=做T、watch=观察；退出与反弹减仓必须给 sell，不得归为 hold；
- 每只基金必须有独立判断与完整字段，全部中文书写。`;

Page({
  data: {
    activeAccountName: '',
    isLoggedIn: false,
    // 冷启动恢复登录态中（已有 token，等待后端 /api/auth/me 就绪）：显示「冷启登录中...」
    authRestoring: false,
    openid: '',
    cloudOpenId: '',
    maskedId: '',
    apiBaseUrl: '',
    useCloudDb: false,
    cloudReady: false,

    // Custom Topbar heights
    statusBarHeight: 20,
    navBarHeight: 44,

    // AI configurations
    aiProviders: ['OpenAI', 'DeepSeek', 'Google Gemini', 'Moonshot Kimi', 'Claude', '自定义 OpenAI Compatible'],
    aiProviderIndex: 0,
    aiProvider: 'OpenAI',
    aiBaseUrl: '',
    aiApiKey: '',
    aiModelName: 'gpt-5-mini',

    // Connection testing
    testFundCode: '000001',
    testApiResult: '',
    isTestingApi: false,
    testAiQuestion: '现在几点了',
    testAiResult: '',
    isTestingAi: false,

    // Strategy
    strategy: [],
    newStrategyText: '',

    // Third-party provider sync state
    yjbConnected: false,
    yjbLastSync: '—',
    xbyjConnected: false,
    xbyjLastSync: '—',
    xbyjPhone: '',
    xbyjCode: '',

    // 按钮级「进行中」状态（防重复点击，与 Web runProviderImport 的 busy 语义一致）
    yjbSyncing: false,      // 养基宝 同步持仓 / 覆盖重导
    yjbSyncPct: 0,          // 同步按钮内真实进度 0-100（服务端真实步骤换算）
    xbyjSyncing: false,     // 小倍养基 同步全部 / 覆盖重导
    xbyjSyncPct: 0,         // 同步按钮内真实进度 0-100
    yjbLoggingOut: false,   // 养基宝 退出登录
    xbyjLoggingOut: false,  // 小倍养基 退出登录
    xbyjLogging: false,     // 小倍养基 登录
    xbyjSmsSending: false,  // 小倍养基 发送验证码（请求中）
    xbyjSmsCountdown: 0,    // 小倍养基 验证码重发倒计时（秒；>0 时按钮禁用）

    // 养基宝扫码登录（内联二维码 + 轮询）
    yjbQrShow: false,
    yjbQrUrl: '',
    yjbQrStatus: '', // '' | 'loading' | 'error' | 'expired' | 'confirmed'
    yjbQrId: '',

    // Closed Position Form
    closedFundName: '',
    closedFundCode: '',
    closedFundReasons: '',

    // 实验功能开关（关闭时隐藏「实验接口配置」分组并隐藏分析 tab）
    experimentalEnabled: false,

    // 天才分析授权（只读 Token）—— 对齐 Web「AI 分析授权」区块
    externalStatusText: '检查中…',
    externalApiUrl: '',
    externalHasToken: false,
    externalGenerating: false,   // 生成中
    externalGenPct: 0,           // 生成按钮内真实进度 0-100
    externalRevoking: false,     // 撤销中
    externalTesting: false,      // 测试 API 中
    externalCopyingJson: false,  // 复制 JSON 中
    externalTestResult: '',

    // Collapsible sections state (matches Web settingsCollapsedState)
    collapsed: {
      datasource: true,
      experimental: true,
      strategy: true,
      providers: true,
      backup: true,
      external: true
    }
  },

  onLoad() {
    this.setData({
      statusBarHeight: app.globalData.statusBarHeight,
      navBarHeight: app.globalData.navBarHeight
    });
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().highlight('/pages/setting/setting');
    }
    this.setData({ experimentalEnabled: wx.getStorageSync('experimentalMode') || false });

    // ═══ 用户身份变化（登录/退出/切换账号）时清理第三方登录临时输入 ═══
    // 小倍手机号/验证码只存在页面 data（无 storage/globalData 写入），但设置页是 tab 页，
    // 退出登录后页面实例不销毁，必须在此显式重置，否则旧用户输入残留。
    const au = (app.globalData.auth && app.globalData.auth.user) || null;
    const uid = au ? au.id : 0;
    if (this._lastSeenUid !== undefined && this._lastSeenUid !== uid) {
      console.log('[Verify] 用户身份变化 uid', this._lastSeenUid, '->', uid, '：清理小倍手机号/验证码与养基宝二维码状态');
      this._stopQrPoll();
      this.setData({
        xbyjPhone: '',
        xbyjCode: '',
        yjbQrShow: false,
        yjbQrUrl: '',
        yjbQrStatus: '',
        yjbQrId: ''
      });
    }
    this._lastSeenUid = uid;

    this.refreshData();
    this.loadProviderStatus();
    // 只读 Token 状态仅在实验功能开启时查询（关闭时整组隐藏，不浪费请求）
    if (this.data.experimentalEnabled) this.loadExternalStatus();
    // 返回小程序时：重启轮询 + 立即查一次扫码状态（微信后台会节流 setInterval，切回前台必须重启否则检测不到）
    this._resumeQrPoll();
  },

  // Collapsible accordion toggle (matches Web settings-toggle-header behavior)
  toggleSection(e) {
    const panel = e.currentTarget.dataset.panel;
    if (!panel) return;
    const collapsed = { ...this.data.collapsed };
    collapsed[panel] = !collapsed[panel];
    this.setData({ collapsed });
  },

  // ══════════ 天才分析授权（只读 Token）══════════
  // 对齐 Web app-refactor.js 的「AI 分析授权」区块（applyExternalStatus / external-gen-btn /
  // external-revoke-btn / copy-api / copy-json / test-api）。
  // Token 仅存本机（2 小时有效），API 地址 = <base>/api/external/analysis/ai?token=xxx
  _getExternalToken() {
    const token = wx.getStorageSync('genius_external_token');
    const createdAt = Number(wx.getStorageSync('genius_external_token_created_at'));
    if (!token || !createdAt) return '';
    // 超过 2 小时视为过期：清掉本地副本，UI 回到「未生成」
    if (Date.now() - createdAt >= 2 * 3600 * 1000) {
      wx.removeStorageSync('genius_external_token');
      wx.removeStorageSync('genius_external_token_created_at');
      return '';
    }
    return token;
  },

  loadExternalStatus() {
    const token = this._getExternalToken();
    return http.get('/api/external/token/status', null, { silent: true })
      .then(res => {
        const hasToken = Boolean(res && res.hasToken) && Boolean(token);
        if (!hasToken) {
          this.setData({ externalHasToken: false, externalApiUrl: '', externalStatusText: '未生成' });
          return;
        }
        const expiry = Number(wx.getStorageSync('genius_external_token_created_at')) + 2 * 3600 * 1000;
        const minutesLeft = Math.max(0, Math.round((expiry - Date.now()) / 60000));
        this.setData({
          externalHasToken: true,
          externalApiUrl: `${getApiBase()}/api/external/analysis/ai?token=${token}`,
          externalStatusText: `已生成（有效期余 ${minutesLeft} 分钟）`
        });
      })
      .catch(() => {
        this.setData({ externalHasToken: false, externalApiUrl: '', externalStatusText: '未登录或获取失败' });
      });
  },

  // ── 按钮真实进度轮询（2026-12-01 二轮，与 Web btnProgress.poll 同一服务端任务快照）──
  // 轮询 /api/task-progress，mapPct(snapshot)→0-100（由调用方按真实步骤/真实计数换算，
  // 绝不伪造百分比）；返回 Promise<'success'|'failed'|'gone'|'stopped'>。
  _bpPoll(jobId, pctKey, mapPct) {
    return new Promise(resolve => {
      this._bpTimers = this._bpTimers || {};
      let missed = 0;
      const stop = result => {
        if (this._bpTimers[jobId]) { clearTimeout(this._bpTimers[jobId]); this._bpTimers[jobId] = null; }
        resolve(result);
      };
      const tick = () => {
        http.get(`/api/task-progress?jobId=${encodeURIComponent(jobId)}`, null, { silent: true })
          .then(snap => {
            if (snap && snap.success) {
              missed = 0;
              const pct = mapPct ? mapPct(snap) : null;
              if (pct != null) this.setData({ [pctKey]: Math.max(0, Math.min(100, pct)) });
              if (snap.status === 'success') return stop('success');
              if (snap.status === 'failed') return stop('failed');
            } else {
              missed += 1;
              if (missed > 30) return stop('gone'); // ~30s 内服务端仍未注册任务
            }
            this._bpTimers[jobId] = setTimeout(tick, 1000);
          })
          .catch(() => {
            missed += 1;
            if (missed > 30) return stop('gone');
            this._bpTimers[jobId] = setTimeout(tick, 1000);
          });
      };
      tick();
    });
  },
  _bpStopPoll(jobId) {
    if (this._bpTimers && this._bpTimers[jobId]) {
      clearTimeout(this._bpTimers[jobId]);
      this._bpTimers[jobId] = null;
    }
  },
  _bpStopAll() {
    if (!this._bpTimers) return;
    Object.keys(this._bpTimers).forEach(id => this._bpStopPoll(id));
  },

  onGenExternalToken() {
    if (this.data.externalGenerating) return;
    // 真实进度：子任务 = 只读 Token 生成（mp1 生成不含分析数据预热，完成后即 100）
    this.setData({ externalGenerating: true, externalGenPct: 0 });
    return http.post('/api/external/token', {}, { silent: true })
      .then(res => {
        const token = res && res.token;
        if (!token) {
          wx.showToast({ title: '生成失败，请先登录账号', icon: 'none' });
          return;
        }
        wx.setStorageSync('genius_external_token', token);
        wx.setStorageSync('genius_external_token_created_at', String(Date.now()));
        this.setData({ externalTestResult: '', externalGenPct: 100 }); // 真实子任务完成
        wx.showToast({ title: '只读 Token 已生成', icon: 'success' });
        this.loadExternalStatus();
        return new Promise(r => setTimeout(r, 350)); // 让 100% 填充可见
      })
      .catch(() => wx.showToast({ title: '生成失败，请先登录账号', icon: 'none' }))
      .finally(() => this.setData({ externalGenerating: false, externalGenPct: 0 }));
  },

  // 返回 Promise：wx.showModal 是回调式，这里包一层让调用方能 await 撤销全过程
  onRevokeExternalToken() {
    if (this.data.externalRevoking) return Promise.resolve();
    return new Promise(resolve => {
      wx.showModal({
        title: '撤销授权',
        content: '撤销后已分享的 API 地址立即失效，确认撤销？',
        confirmColor: '#e62c3b',
        success: (r) => {
          if (!r.confirm) return resolve();
          this.setData({ externalRevoking: true });
          http.post('/api/external/token/revoke', {}, { silent: true })
            .then(() => {
              wx.removeStorageSync('genius_external_token');
              wx.removeStorageSync('genius_external_token_created_at');
              this.setData({ externalTestResult: '' });
              wx.showToast({ title: '已撤销', icon: 'success' });
              return this.loadExternalStatus();
            })
            .catch(() => wx.showToast({ title: '撤销失败', icon: 'none' }))
            .finally(() => {
              this.setData({ externalRevoking: false });
              resolve();
            });
        }
      });
    });
  },

  onCopyExternalApi() {
    const token = this._getExternalToken();
    if (!token) {
      wx.showToast({ title: '请先点击「生成」', icon: 'none' });
      return;
    }
    const url = `${getApiBase()}/api/external/analysis/ai?token=${token}`;
    wx.setClipboardData({
      data: url,
      success: () => wx.showToast({ title: '已复制 API 地址', icon: 'none' })
    });
  },

  onTestExternalApi() {
    const token = this._getExternalToken();
    if (!token || this.data.externalTesting) return;
    this.setData({ externalTesting: true, externalTestResult: '' });
    return http.get('/api/external/analysis', { token }, { silent: true })
      .then(data => {
        if (!data || !data.success) throw new Error((data && data.error) || 'API 响应异常');
        const first = data.accounts && data.accounts[0] ? data.accounts[0].name : '无';
        const codes = new Set();
        (data.accounts || []).forEach(a => (a.holdings || []).forEach(h => codes.add(h.code)));
        const assets = Number(data.totalAssets || 0).toFixed(2);
        this.setData({
          externalTestResult: `✓ API 正常\n账户：${first}\n总资产：¥${assets}\n持仓：${codes.size} 只`
        });
      })
      .catch(err => {
        this.setData({ externalTestResult: `✗ API 测试失败：${(err && err.message) || '网络错误'}` });
      })
      .finally(() => this.setData({ externalTesting: false }));
  },

  // 复制当前账户的分析 JSON：对齐 Web payload（当日估值 + 近 15 个交易日净值 + 前十大持仓）
  async onCopyExternalJson() {
    if (this.data.externalCopyingJson) return;
    this.setData({ externalCopyingJson: true });
    try {
      const account = app.getActiveAccount();
      if (!account) {
        wx.showToast({ title: '复制失败：未找到当前账户', icon: 'none' });
        return;
      }
      const NAV_HISTORY_DAYS = 15;

      // 优先走服务端统一导出端点：与 AI 分析同源，含 performance / benchmark /
      // allocation / portfolioSummary / transactions 数据增强字段，并附带统一 AI
      // 分析指令 analysisInstruction（与分析页同一套纪律），复制后可直接交给第三方 AI。
      // 端点不可用时回退本地构建（下方旧逻辑，复制前会明确提示）。
      try {
        const exportRes = await http.get(
          '/api/portfolio/analysis-export',
          { account: account.name || '' },
          { silent: true, timeout: 45000 }
        );
        if (exportRes && exportRes.success && exportRes.export) {
          wx.setClipboardData({
            data: JSON.stringify(exportRes.export, null, 2),
            success: () => wx.showToast({ title: `已复制「${account.name || '当前账户'}」的分析 JSON`, icon: 'none' })
          });
          return;
        }
      } catch (exportErr) {
        // 服务端导出不可用 → 回退本地构建（复制前明确提示，不静默降级）
      }

      const funds = (account.funds || []).filter(f => f && f.code);
      const totalValue = funds.reduce((s, f) => s + (Number(f.amount) || 0), 0);
      const codes = [...new Set(funds.map(f => String(f.code)).filter(c => /^\d{6}$/.test(c)))];

      wx.showLoading({ title: '正在获取净值...', mask: true });
      const navMap = new Map();
      const holdingsMap = new Map();
      await Promise.all(codes.map(async code => {
        try {
          const [histRes, holdRes] = await Promise.all([
            http.get(`/api/fund/${code}/history`, { limit: NAV_HISTORY_DAYS }, { silent: true }).catch(() => null),
            http.get(`/api/fund/${code}/holdings`, null, { silent: true }).catch(() => null)
          ]);
          const rows = (histRes && Array.isArray(histRes.history)) ? histRes.history : [];
          const list = rows
            .map(r => ({ date: String(r.date || ''), nav: Number(r.nav) }))
            .filter(r => r.date && Number.isFinite(r.nav))
            .slice(-NAV_HISTORY_DAYS);
          if (list.length) {
            navMap.set(code, `${list[0].date} 至 ${list[list.length - 1].date}: ${list.map(r => r.nav).join(', ')}`);
          }
          const hRows = (holdRes && Array.isArray(holdRes.holdings)) ? holdRes.holdings : [];
          const hList = hRows
            .map(r => {
              const w = Number(r.weight);
              const pct = Number.isFinite(w) ? (w < 1 ? w * 100 : w) : null;
              return { name: String(r.name || ''), pct };
            })
            .filter(r => r.name && r.pct !== null)
            .slice(0, 10);
          if (hList.length) {
            holdingsMap.set(code, hList.map(r => `${r.name}(${r.pct.toFixed(2)}%)`).join(', '));
          }
        } catch (e) { /* 单只基金失败不影响整体 */ }
      }));
      wx.hideLoading();

      const payload = {
        generatedAt: new Date().toISOString(),
        account: {
          name: account.name || '',
          type: account.accountType || 'manual',
          fundCount: funds.length,
          totalValue: Number(totalValue.toFixed(2))
        },
        strategies: Array.isArray(account.strategy) ? account.strategy.slice() : [],
        holdings: funds.map(f => {
          const amount = Number(f.amount) || 0;
          const profit = Number(f.holdingProfit ?? f.profit ?? 0) || 0;
          const cost = (Number.isFinite(Number(f.cost)) && Number(f.cost) > 0)
            ? Number(f.cost)
            : Number((amount - profit).toFixed(2));
          const todayChange = Number(f.today) || 0;
          const todayProfit = Number.isFinite(Number(f.todayEstimate))
            ? Number(f.todayEstimate)
            : Number((amount * todayChange).toFixed(2));
          return {
            code: String(f.code || ''),
            name: String(f.name || f.code || ''),
            category: String(f.category || ''),
            subAccount: f.subAccount || undefined,
            amount: Number(amount.toFixed(2)),
            cost: Number(cost.toFixed(2)),
            profit: Number(profit.toFixed(2)),
            profitRate: amount > 0 ? Number((profit / amount).toFixed(4)) : 0,
            todayChange: Number(todayChange.toFixed(4)),
            todayProfit: Number(todayProfit.toFixed(2)),
            navUpdatedAt: f.navUpdatedAt || (f.latest_nav && f.latest_nav.date) || null,
            navHistory: navMap.get(String(f.code || '')) || '',
            topHoldings: holdingsMap.get(String(f.code || '')) || '',
            // 交易点（与服务端导出同字段：buy=买入/加仓、sell=卖出/减仓，最新在前）；
            // 同步账户由服务端同步差异推导，手动账户为用户记账；无记录 []。
            transactions: Array.isArray(f.transactions) ? f.transactions : []
          };
        })
      };
      // 统一 AI 分析指令：与分析页同一套纪律（本地回退副本，须与
      // src/services/ai/analysisPrompt.ts UNIFIED_ANALYSIS_INSTRUCTION 保持同步）
      payload.analysisInstruction = LOCAL_FALLBACK_ANALYSIS_INSTRUCTION;
      payload.dataQuality = 'local-fallback';

      // 明确提示：本次为本地回退版（无 performance/benchmark 增强字段），避免静默生成质量不一致的数据
      wx.setClipboardData({
        data: JSON.stringify(payload, null, 2),
        success: () => {
          wx.showModal({
            title: '已复制（本地回退版）',
            content: '服务端统一导出暂不可用，本次为本地基础数据（无 performance / benchmark 增强字段），已附加统一 AI 分析指令。建议稍后重试以获取完整授权 JSON。',
            showCancel: false
          });
        }
      });
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: '复制失败', icon: 'none' });
    } finally {
      this.setData({ externalCopyingJson: false });
    }
  },

  refreshData() {
    const activeAccountName = app.globalData.activeAccountName;
    const account = app.getActiveAccount();
    
    // Retrieve server settings
    // 体验版/真机：默认走 CloudBase 公网域名，避免使用 storage 里残留的 localhost:3000（域名拦截）
    let apiBaseUrl = '';
    try {
      const stored = wx.getStorageSync('api_base_url');
      if (stored && !/localhost|127\.0\.0\.1/i.test(stored)) {
        apiBaseUrl = stored;
      } else if (stored) {
        // 清理旧的 localhost 缓存，避免误用
        wx.removeStorageSync('api_base_url');
      }
    } catch (e) { /* ignore */ }
    if (!apiBaseUrl) apiBaseUrl = PUBLIC_API_BASE || '';
    const useCloudDb = wx.getStorageSync('use_cloud_db') || false;
    const cloudReady = Boolean(app.globalData.cloudReady);

    // Retrieve AI configurations（P3.18：API Key 不回填明文；配置过则显示占位并保留）
    const aiProvider = wx.getStorageSync('ai_provider') || 'OpenAI';
    const aiProviders = ['OpenAI', 'DeepSeek', 'Google Gemini', 'Moonshot Kimi', 'Claude', '自定义 OpenAI Compatible'];
    const aiProviderIndex = aiProviders.indexOf(aiProvider) >= 0 ? aiProviders.indexOf(aiProvider) : 0;
    const aiBaseUrl = wx.getStorageSync('ai_base_url_config') || '';
    const storedApiKey = wx.getStorageSync('ai_api_key') || '';
    const aiApiKeyConfigured = Boolean(storedApiKey);
    const aiModelName = wx.getStorageSync('ai_model_name') || 'gpt-5-mini';
    const aiEngine = wx.getStorageSync('ai_engine') || '';

    const openid = wx.getStorageSync('user_openid') || 'mock_openid_guest';
    // 已登录 = 正式用户（邮箱登录）；游客 = user_id=0
    const authUser = (app.globalData.auth && app.globalData.auth.user) || null;
    const isLoggedIn = Boolean(authUser);
    // 冷启动后端未就绪时，authUser 暂时为 null，但不应渲染成「未登录」
    const authRestoring = app.globalData.authRestoring === true;
    // 真实微信身份（云端自动写入的 _openid）优先用于展示
    const cloudOpenId = app.globalData.cloudOpenId || '';
    const displayOpenId = cloudOpenId || (openid !== 'mock_openid_guest' ? openid : '');
    const maskedId = displayOpenId ? (displayOpenId.slice(0, 6) + '****' + displayOpenId.slice(-4)) : '';

    this.setData({
      activeAccountName,
      strategy: account.strategy || [],
      apiBaseUrl,
      useCloudDb,
      cloudReady,
      aiProvider,
      aiProviderIndex,
      aiBaseUrl,
      aiApiKey: '',
      aiApiKeyConfigured,
      aiModelName,
      aiEngine,
      openid,
      cloudOpenId,
      maskedId,
      isLoggedIn,
      authUser,
      authRestoring
    });
  },

  // 进入账号二级页面（同步云端/恢复本地/退出）
  goProfile() {
    wx.navigateTo({ url: '/pages/profile/profile' });
  },

  // 跳转正式登录页（邮箱+密码）
  goLogin() {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  // 云端同步登录（原微信授权登录已移除：不再获取头像/昵称）
  _doCloudLogin() {
    app.enableCloudSync()
      .then(() => {
        wx.hideLoading();
        wx.setStorageSync('use_cloud_db', true);
        this.setData({ useCloudDb: true });
        wx.showToast({ title: app.globalData.cloudOpenId ? '微信账号已连接' : '已开启云端同步', icon: 'success' });
        this.refreshData();
      })
      .catch((err) => {
        // 云端不可用（未开通云开发 / 未创建环境）：回退本机登录，并明确告知
        wx.hideLoading();
        console.warn('[Login] cloud unavailable, fallback local:', err && err.message);
        this._mockLogin(true);
      });
  },

  _mockLogin(cloudUnavailable) {
    wx.showLoading({ title: '授权登录中...', mask: true });
    setTimeout(() => {
      wx.hideLoading();
      const mockOpenId = 'openid_mp_' + Math.random().toString(36).substring(2, 10);
      wx.setStorageSync('user_openid', mockOpenId);
      if (cloudUnavailable) {
        wx.showModal({
          title: '云端未启用',
          content: '当前小程序未开通微信云开发（或未创建云环境），已使用本机登录，账户数据仅保存在本机。\n\n如需跨设备同步，请在微信开发者工具中开通「云开发」并创建环境后重新登录。',
          showCancel: false,
          confirmText: '我知道了'
        });
      } else {
        wx.showToast({ title: '已登录（本机）', icon: 'success' });
      }
      this.refreshData();
    }, 600);
  },

  onInputApiBase(e) {
    const val = e.detail.value.trim();
    wx.setStorageSync('api_base_url', val);
    this.setData({ apiBaseUrl: val });
  },

  onInputAiBaseUrl(e) {
    this.setData({ aiBaseUrl: e.detail.value.trim() });
  },

  onInputAiApiKey(e) {
    this.setData({ aiApiKey: e.detail.value.trim() });
  },

  onInputAiModelName(e) {
    this.setData({ aiModelName: e.detail.value.trim() });
  },

  // 与 Web (app-refactor.js) ai-provider-select change handler 对齐：
  // 切换服务商时同步覆盖 Base URL + Model 默认值（Key 保持不动）。
  // 来源：app-refactor.js:3793-3800；服务端 /api/ai/models 返回相同的模型清单。
  onAiProviderChange(e) {
    const idx = Number(e.detail.value);
    const selected = this.data.aiProviders[idx];
    const defaults = {
      'OpenAI': { url: 'https://api.openai.com/v1', model: 'gpt-5-mini' },
      'DeepSeek': { url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
      'Google Gemini': { url: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-pro' },
      'Moonshot Kimi': { url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
      'Claude': { url: 'https://api.anthropic.com', model: 'claude-3-5-sonnet-latest' },
      '自定义 OpenAI Compatible': { url: '', model: '' }
    };
    const def = defaults[selected] || { url: '', model: '' };
    this.setData({
      aiProviderIndex: idx,
      aiProvider: selected,
      aiBaseUrl: def.url,
      aiModelName: def.model
    });
  },

  onSaveAiConfig() {
    const provider = this.data.aiProvider;
    const baseURL = this.data.aiBaseUrl;
    const inputKey = (this.data.aiApiKey || '').trim();
    const modelName = this.data.aiModelName;
    // P3.18：Key 留空且原已配置 → 保留原 Key（输入框不回填明文）；否则用新值
    const apiKey = inputKey || wx.getStorageSync('ai_api_key') || '';

    wx.setStorageSync('ai_provider', provider);
    wx.setStorageSync('ai_base_url_config', baseURL);
    wx.setStorageSync('ai_model_name', modelName);
    if (apiKey) wx.setStorageSync('ai_api_key', apiKey);
    else wx.removeStorageSync('ai_api_key');
    wx.removeStorageSync('ai_engine'); // 保存外部配置 = 退出本地引擎

    wx.showToast({
      title: '天才接口配置保存成功',
      icon: 'success'
    });
  },

  // P3.18：本地引擎 —— 清空 AI 配置输入框与存储，engine=local（分析/评估理由完全不依赖外部 AI）
  onUseLocalEngine() {
    const hadKey = Boolean(wx.getStorageSync('ai_api_key'));
    this.setData({ aiBaseUrl: '', aiApiKey: '', aiApiKeyConfigured: false, aiEngine: 'local' });
    wx.removeStorageSync('ai_base_url_config');
    wx.removeStorageSync('ai_api_key');
    wx.setStorageSync('ai_engine', 'local');
    // 清理历史 AI 分析缓存（避免切换后仍显示旧 AI 胡编的摘要/理由）
    const activeName = app.globalData.activeAccountName || '';
    wx.removeStorageSync('LAST_AI_ANALYSIS_' + activeName);
    wx.removeStorageSync('LAST_AI_ANALYSIS_TIME_' + activeName);
    wx.removeStorageSync('LAST_AI_ANALYSIS_MODEL_' + activeName);
    wx.showToast({
      title: hadKey ? '已切换本地引擎，AI 配置已清空' : '已切换本地引擎',
      icon: 'success'
    });
  },

  onInputTestFundCode(e) {
    this.setData({ testFundCode: e.detail.value.trim() });
  },

  onInputTestAiQuestion(e) {
    this.setData({ testAiQuestion: e.detail.value.trim() });
  },

  onTestApi() {
    const testCode = this.data.testFundCode || '000001';
    // 体验版/真机：默认走 CloudBase 公网域名（已 curl 实测 200），避开 localhost:3000 的域名拦截。
    // 用户手动填了 baseUrl 才用填的（用于本地开发指向其他服务器）。
    const manualBase = this.data.apiBaseUrl.replace(/\/+$/, '');
    const baseUrl = manualBase || PUBLIC_API_BASE || getApiBase();

    this.setData({
      isTestingApi: true,
      testApiResult: '正在连接接口进行连通性测试...'
    });

    const targetUrl = `${baseUrl}/api/fund/${testCode}`;
    
    const startTime = Date.now();
    wx.request({
      url: targetUrl,
      method: 'GET',
      success: (res) => {
        const duration = Date.now() - startTime;
        if (res.statusCode >= 200 && res.statusCode < 300) {
          this.setData({
            testApiResult: `✓ 接口连接成功 (耗时: ${duration}ms)\n请求地址: ${targetUrl}\n返回数据预览:\n${JSON.stringify(res.data, null, 2).substring(0, 300)}...`,
            isTestingApi: false
          });
        } else {
          this.setData({
            testApiResult: `✗ 接口响应失败 (HTTP 状态码: ${res.statusCode})\n请求地址: ${targetUrl}\n请检查接口地址配置是否正确。`,
            isTestingApi: false
          });
        }
      },
      fail: (err) => {
        this.setData({
          testApiResult: `✗ 接口连接异常: ${err.errMsg || '未知网络错误'}\n请求地址: ${targetUrl}\n请检查您的网络，或确保服务端已允许小程序域名请求。`,
          isTestingApi: false
        });
      }
    });
  },

  onTestAi() {
    const provider = this.data.aiProvider;
    const baseURL = this.data.aiBaseUrl;
    const apiKey = this.data.aiApiKey;
    const modelName = this.data.aiModelName;
    const question = this.data.testAiQuestion || '现在几点了';

    this.setData({
      isTestingAi: true,
      testAiResult: '正在发起天才服务连接测试，请稍候...'
    });

    const appBaseUrl = this.data.apiBaseUrl.replace(/\/+$/, '') || getApiBase();
    const startTime = Date.now();

    wx.request({
      url: `${appBaseUrl}/api/ai/chat`,
      method: 'POST',
      header: {
        'content-type': 'application/json',
        'X-AI-API-Key': apiKey
      },
      data: {
        message: question,
        config: {
          provider,
          baseURL,
          model: modelName
        }
      },
      success: (res) => {
        const duration = Date.now() - startTime;
        if (res.statusCode >= 200 && res.statusCode < 300 && res.data && res.data.success) {
          this.setData({
            testAiResult: `✓ 天才接口调用成功 (耗时: ${duration}ms)\n使用模型: ${modelName}\n天才原始回复：\n${res.data.reply}`,
            isTestingAi: false
          });
        } else {
          const errMsg = (res.data && res.data.error) || '未知网络或网关错误';
          this.setData({
            testAiResult: `✗ 天才接口响应失败 (HTTP 状态码: ${res.statusCode})\n错误详情: ${errMsg}\n排查建议：\n1. 确保已在后端或上方输入框正确配置 API Key；\n2. 检查网络或代理是否通畅。`,
            isTestingAi: false
          });
        }
      },
      fail: (err) => {
        this.setData({
          testAiResult: `✗ 天才接口调用异常: ${err.errMsg}\n请检查网络连接或后端服务器是否正常运行。`,
          isTestingAi: false
        });
      }
    });
  },

  // ── Third-party provider sync (养基宝 / 小倍养基) ──
  loadProviderStatus() {
    const fetch = (key) => http.get(`/api/provider/${key}/status`, null, { silent: true })
      .then(res => {
        const connected = Boolean(res && res.logged_in);
        const last = (res && res.last_sync_at) ? formatShanghaiTime(res.last_sync_at) : '—';
        return { connected, last };
      })
      .catch(() => ({ connected: false, last: '—' }));

    Promise.all([fetch('yangjibao'), fetch('xiaobeiyangji')])
      .then(([yjb, xbyj]) => {
        const status = {
          yjbConnected: yjb.connected,
          yjbLastSync: yjb.last,
          xbyjConnected: xbyj.connected,
          xbyjLastSync: xbyj.last
        };
        this.setData(status);
        app.updateProviderStatus(status);
      })
      .catch(() => {});
  },

  // 第三方同步：按钮级 busy + 全局遮罩（Web runProviderImport 的 setBusy 语义对齐）
  // busyKey: 'yjbSyncing' | 'xbyjSyncing'
  syncProvider(source, overwrite) {
    const busyKey = source === 'yangjibao' ? 'yjbSyncing' : 'xbyjSyncing';
    const pctKey = source === 'yangjibao' ? 'yjbSyncPct' : 'xbyjSyncPct';
    if (this.data[busyKey]) return; // 防重复点击：同一数据源的同步进行中则忽略
    // 2026-12-01（二轮）：真实进度——body 携带 jobId，服务端按真实节点写进度
    // （拉取第三方持仓 → 逐账户写入 → 更新同步状态），按钮内 0→100 单向推进。
    const jobId = 'bp-sync-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    this.setData({ [busyKey]: true, [pctKey]: 0 });
    const pollP = this._bpPoll(jobId, pctKey, snap => {
      if (snap.status === 'success') return 100;
      const steps = {};
      (snap.steps || []).forEach(s => { steps[s.key] = s.status; });
      const cnt = snap.fundProgress || { done: 0, total: 0 };
      if (steps.touch === 'done') return 95;
      if (steps.persist === 'done') return 90;
      if (steps.persist === 'running') return 60 + 30 * (cnt.total > 0 ? cnt.done / cnt.total : 0);
      if (steps.fetch === 'done') return 60;
      if (steps.fetch === 'running') return 5;
      return 2;
    });
    const finishBusy = () => this.setData({ [busyKey]: false, [pctKey]: 0 });
    http.post(`/api/provider/${source}/import`, { overwrite: !!overwrite, jobId }, { silent: true, timeout: 90000 })
      .then(res => {
        pollP
          .catch(() => {})
          .then(() => new Promise(r => setTimeout(r, 350))) // 让 100% 填充可见
          .then(() => {
            finishBusy();
            const accounts = (res && res.accounts) || [];
            const accountCount = accounts.length;
            const fundCount = accounts.reduce((sum, a) => sum + (a.funds || []).length, 0);
            const msg = (res && res.message)
              || `同步完成：成功导入 ${fundCount} 个基金、${accountCount} 个账户`;
            wx.showModal({ title: '同步结果', content: msg, showCancel: false });
            if (accountCount) {
              this._mergeImportedAccounts(accounts, !!overwrite, source);
            }
            this.loadProviderStatus();
          });
      })
      .catch(() => {
        this._bpStopPoll(jobId);
        finishBusy();
        wx.showToast({ title: '同步失败', icon: 'none' });
      });
  },

  // 将后端返回的账户数组（[{name, funds}]）合并进 globalData.accounts 对象
  _mergeImportedAccounts(imported, overwrite, source) {
    const serverNames = new Set((imported || []).map(a => a.name).filter(Boolean));
    const baseAccounts = overwrite ? {} : { ...app.globalData.accounts };
    // 删除「本地 sync 账户但服务端已不存在」的账户（对齐 Web refreshSyncedAccounts:1241）
    // 仅删 accountType==='sync' 的第三方账户；已转 local（convertedFromSync）与本地自建账户不删，
    // 保证改名/移动转本地后的账户不会被同步「复活」覆盖。
    Object.keys(baseAccounts).forEach(name => {
      const acc = baseAccounts[name];
      if (app.isSyncAccount(acc) && !serverNames.has(name)) {
        delete baseAccounts[name];
      }
    });
    for (const acc of imported) {
      if (!acc || !acc.name) continue;
      const prev = baseAccounts[acc.name];
      baseAccounts[acc.name] = {
        name: acc.name,
        portfolioDataVersion: 'imported-v1',
        snapshotDate: app.globalData.shanghaiToday,
        strategy: (prev && prev.strategy) || [],
        closedPositions: (prev && prev.closedPositions) || [],
        funds: acc.funds || [],
        // 同步标识：第三方导入的账户标记 sync，账户管理列表显示「同步」徽章
        accountType: 'sync',
        syncSource: source || (prev && prev.syncSource) || null
      };
    }
    app.globalData.accounts = baseAccounts;
    app.globalData.activeAccountName = imported[0] && imported[0].name
      ? imported[0].name
      : (Object.keys(baseAccounts)[0] || '主账户');
    app.saveState();
  },

  onYjbQrcode() {
    this.fetchYjbQrcode();
  },

  // 获取养基宝登录二维码并内联展示（与网页端一致：qr_url 需现场生成二维码图片）
  fetchYjbQrcode() {
    this._stopQrPoll();
    this.setData({ yjbQrShow: true, yjbQrUrl: '', yjbQrStatus: 'loading', yjbQrError: '' });
    http.post('/api/provider/yangjibao/qrcode', {}, { silent: true })
      .then(res => {
        const qrUrl = res && res.qr_url;
        const qrId = res && (res.qr_id || res.qrId);
        if (!qrUrl) {
          this.setData({ yjbQrStatus: 'error', yjbQrError: '后端未返回二维码内容' });
          wx.showToast({ title: '获取二维码失败', icon: 'none' });
          return;
        }
        // 养基宝登录二维码是给「养基宝 App」扫的（微信长按识别只会打开公众号、无法登录）。
        // 后端已用 qrcode 包生成 base64 data URI（qr_data_url），小程序直接展示，不依赖任何第三方图片域名。
        const imgUrl = (res && res.qr_data_url) || '';
        this.setData({ yjbQrUrl: imgUrl, yjbQrId: qrId || '', yjbQrStatus: '', yjbQrError: '' });
        console.log('[YJB QR] generate qr_id=' + (qrId || ''));
        this._startQrPoll(qrId);
      })
      .catch(err => {
        const raw = String((err && (err.errMsg || err.message)) || '');
        let userMsg = raw || '网络或后端服务异常';
        let toastMsg = userMsg;
        // 常见根因识别：域名白名单拦截 → 提示配置 Render request 合法域名
        if (/INVALID_HOST|-501000|url not in domain/i.test(raw)) {
          userMsg = '请求域名未配置。请在微信公众平台 → 开发设置 → 服务器域名 → request 合法域名，添加：https://genius-trader.onrender.com';
          toastMsg = '请求域名未配置，请添加 request 合法域名';
        }
        console.error('[养基宝二维码]', err);
        this.setData({ yjbQrStatus: 'error', yjbQrError: userMsg });
        wx.showToast({ title: toastMsg, icon: 'none', duration: 3500 });
      });
  },

  // 轮询扫码状态（每 1.5s，最长 120s，与网页端一致；P3.19-F：90s→120s 给公众号确认留时间）
  _startQrPoll(qrId) {
    if (!qrId) return;
    this._stopQrPoll(); // 防御：清除旧 timer，保证最多一个 polling timer（P3.19-F 十三）
    this._qrStartedAt = Date.now();
    this._qrPollErrors = 0;
    console.log('[YJB QR] polling start qr_id=' + qrId);
    this._qrTimer = setInterval(() => {
      if (Date.now() - this._qrStartedAt > 120000) {
        this._markExpired();
        return;
      }
      this._checkQrOnce();
    }, 1500);
  },

  _stopQrPoll() {
    if (this._qrTimer) {
      clearInterval(this._qrTimer);
      this._qrTimer = null;
    }
  },

  // P3.19-F：120s 超时 → 停止轮询并标记 expired（禁止继续复用旧 qr_id）
  _markExpired() {
    this._stopQrPoll();
    if (this.data.yjbQrStatus !== 'expired') {
      this.setData({ yjbQrStatus: 'expired' });
      console.log('[YJB QR] status=expired (120s timeout)');
    }
  },

  _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },

  // P3.19-F：返回小程序时的扫码状态恢复
  // 规则：无 qr_id / expired → 重新生成新二维码（禁止复用旧 qr_id）；
  //       waiting → 连续 3 次快速检查（800ms 间隔，严格串行）后仍 waiting 才恢复 1500ms polling
  _resumeQrPoll() {
    if (!this.data.yjbQrShow) return;
    if (this.data.yjbQrStatus === 'confirmed') return;
    const qrId = this.data.yjbQrId;
    if (!qrId || this.data.yjbQrStatus === 'expired') {
      console.log('[YJB QR] lifecycle=show, expired/no-qr -> regenerate');
      this.fetchYjbQrcode();
      return;
    }
    console.log('[YJB QR] lifecycle=show, fast check x3');
    this._fastCheckChain(qrId, 3);
  },

  // P3.19-F：连续最多 3 次快速检查（严格串行：await check → sleep 800 → check …）
  // 不是 3 个 timer；同一时刻最多一个 status 请求
  async _fastCheckChain(qrId, times) {
    this._stopQrPoll(); // 快查期间不跑定时轮询，避免重复请求
    for (let i = 0; i < times; i++) {
      if (this.data.yjbQrStatus === 'confirmed' || this.data.yjbQrStatus === 'expired') return;
      if (this.data.yjbQrId !== qrId) return; // 旧二维码异步结果不污染新二维码
      const done = await this._checkQrOnce(qrId);
      if (done) return;
      if (i < times - 1) await this._sleep(800);
    }
    // 仍 waiting → 恢复 1500ms polling（仅当 qr_id 未变化且未终结）
    if (this.data.yjbQrId === qrId &&
        this.data.yjbQrStatus !== 'confirmed' &&
        this.data.yjbQrStatus !== 'expired') {
      this._startQrPoll(qrId);
    }
  },

  // 查一次扫码状态；confirmed 时自动收起面板并刷新连接状态
  // P3.19-F：旧 qr_id 的异步结果不得污染新二维码状态（返回 true=已终结）
  async _checkQrOnce(qrId) {
    const targetQrId = qrId || this.data.yjbQrId;
    if (!targetQrId || !this.data.yjbQrShow) return false;
    if (this.data.yjbQrStatus === 'confirmed') return true;
    try {
      const st = await http.get('/api/provider/yangjibao/status?qr_id=' + encodeURIComponent(targetQrId), null, { silent: true });
      // 异步结果隔离：二维码已被刷新（yjbQrId 变化）时丢弃旧结果
      if (this.data.yjbQrId !== targetQrId) return false;
      if (st && st.state === 'confirmed') {
        this._stopQrPoll();
        this.setData({ yjbQrStatus: 'confirmed', yjbQrUrl: '' });
        console.log('[YJB QR] status=confirmed -> refresh provider status');
        wx.showToast({ title: '养基宝登录成功', icon: 'success' });
        this.loadProviderStatus();
        // 1.2 秒后自动收起二维码面板
        setTimeout(() => this.closeYjbQr(), 1200);
        return true;
      }
      if (st && st.state === 'expired') {
        this._stopQrPoll();
        this.setData({ yjbQrStatus: 'expired' });
        console.log('[YJB QR] status=expired');
        return true;
      }
      console.log('[YJB QR] status=waiting');
    } catch (e) { /* 静默：轮询仍会继续尝试 */ }
    return false;
  },

  closeYjbQr() {
    this._stopQrPoll();
    this.setData({ yjbQrShow: false, yjbQrUrl: '', yjbQrStatus: '', yjbQrId: '' });
  },

  onUnload() {
    this._stopQrPoll();
    this._stopSmsCountdown();
    this._bpStopAll();
  },
  // P3.19-F：onHide 必须停止轮询（微信后台 setInterval 被节流/挂起，不能假设前台节奏）
  // 不清除 qr_id：用户只是暂时进入公众号/H5；onShow 恢复时按状态机处理（waiting→快查/expired→换新码）
  onHide() {
    this._stopQrPoll();
    console.log('[YJB QR] lifecycle=hide, stop polling');
  },

  onYjbImport() { this.syncProvider('yangjibao', false); },
  onYjbOverwrite() { this.syncProvider('yangjibao', true); },

  onYjbLogout() {
    if (this.data.yjbLoggingOut) return;
    this.setData({ yjbLoggingOut: true });
    const done = () => this.setData({ yjbLoggingOut: false });
    http.post('/api/provider/yangjibao/logout', {}, { silent: true })
      .then(() => {
        done();
        wx.showToast({ title: '已退出养基宝', icon: 'none' });
        app.updateProviderStatus({ yjbConnected: false, yjbLastSync: '—' });
        this.loadProviderStatus();
      })
      .catch(() => {
        done();
        wx.showToast({ title: '退出失败', icon: 'none' });
      });
  },

  onInputXbyjPhone(e) { this.setData({ xbyjPhone: e.detail.value }); },
  onInputXbyjCode(e) { this.setData({ xbyjCode: e.detail.value }); },

  onXbyjSms() {
    const phone = this.data.xbyjPhone.trim();
    if (!/^1\d{10}$/.test(phone)) {
      wx.showToast({ title: '请输入正确的手机号', icon: 'none' });
      return;
    }
    if (this.data.xbyjSmsSending || this.data.xbyjSmsCountdown > 0) return;
    this.setData({ xbyjSmsSending: true });
    const done = () => this.setData({ xbyjSmsSending: false });
    http.post('/api/provider/xiaobeiyangji/sendSMS', { phone }, { silent: true })
      .then(() => {
        done();
        wx.showToast({ title: '验证码已发送，请注意查收', icon: 'none' });
        this._startSmsCountdown(60); // 与 Web 一致：发送成功后 60s 内禁止重发
      })
      .catch(err => {
        done();
        const msg = (err && err.message) || '验证码发送失败';
        wx.showToast({ title: msg, icon: 'none', duration: 3000 });
      });
  },

  // 验证码重发倒计时（与 Web xbyjSmsBtn 的 60s 倒计时对齐）
  _startSmsCountdown(seconds) {
    this._stopSmsCountdown();
    this.setData({ xbyjSmsCountdown: seconds });
    this._smsTimer = setInterval(() => {
      const next = this.data.xbyjSmsCountdown - 1;
      if (next <= 0) {
        this._stopSmsCountdown();
        this.setData({ xbyjSmsCountdown: 0 });
        return;
      }
      this.setData({ xbyjSmsCountdown: next });
    }, 1000);
  },

  _stopSmsCountdown() {
    if (this._smsTimer) {
      clearInterval(this._smsTimer);
      this._smsTimer = null;
    }
  },

  onXbyjLogin() {
    const phone = this.data.xbyjPhone.trim();
    const code = this.data.xbyjCode.trim();
    if (!/^1\d{10}$/.test(phone)) {
      wx.showToast({ title: '请输入正确的手机号', icon: 'none' });
      return;
    }
    if (!code) {
      wx.showToast({ title: '请输入验证码', icon: 'none' });
      return;
    }
    if (this.data.xbyjLogging) return;
    this.setData({ xbyjLogging: true });
    wx.showLoading({ title: '登录中...', mask: true });
    const done = () => {
      wx.hideLoading();
      this.setData({ xbyjLogging: false });
    };
    http.post('/api/provider/xiaobeiyangji/login', { phone, code }, { silent: true })
      .then(() => {
        done();
        wx.showToast({ title: '登录成功', icon: 'success' });
        this.loadProviderStatus();
      })
      .catch(() => {
        done();
        wx.showToast({ title: '登录失败', icon: 'none' });
      });
  },

  onXbyjImport() { this.syncProvider('xiaobeiyangji', false); },
  onXbyjOverwrite() { this.syncProvider('xiaobeiyangji', true); },

  onXbyjLogout() {
    if (this.data.xbyjLoggingOut) return;
    this.setData({ xbyjLoggingOut: true });
    const done = () => this.setData({ xbyjLoggingOut: false });
    http.post('/api/provider/xiaobeiyangji/logout', {}, { silent: true })
      .then(() => {
        done();
        wx.showToast({ title: '已退出小倍养基', icon: 'none' });
        app.updateProviderStatus({ xbyjConnected: false, xbyjLastSync: '—' });
        this.loadProviderStatus();
      })
      .catch(() => {
        done();
        wx.showToast({ title: '退出失败', icon: 'none' });
      });
  },

  onCloudDbChange(e) {
    const val = e.detail.value;
    wx.setStorageSync('use_cloud_db', val);
    this.setData({ useCloudDb: val });

    if (!val) {
      wx.showToast({ title: '已切回本地存储', icon: 'none' });
      return;
    }

    // 已移除 cloudReady 判断，直接走 enableCloudSync（内部 GET/PUT /api/account/state）
    wx.showLoading({ title: '正在同步云端...', mask: true });
    app.enableCloudSync()
      .then(synced => {
        wx.hideLoading();
        wx.showToast({
          title: synced ? '已从云端同步账户' : '已备份到云端',
          icon: 'none'
        });
        this.refreshData();
        this.onShow();
      })
      .catch(() => {
        wx.hideLoading();
        wx.showToast({ title: '云端同步失败', icon: 'none' });
      });
  },

  onInputNewStrategy(e) {
    this.setData({ newStrategyText: e.detail.value });
  },

  onAddStrategy() {
    const val = this.data.newStrategyText.trim();
    if (!val) return;

    const account = app.getActiveAccount();
    if (!account.strategy) account.strategy = [];
    account.strategy.push(val);

    app.saveState();
    this.setData({ newStrategyText: '' });
    this.refreshData();
    wx.showToast({ title: '已新增策略', icon: 'none' });
  },

  onDeleteStrategy(e) {
    const index = e.currentTarget.dataset.index;
    const account = app.getActiveAccount();
    if (account.strategy) {
      account.strategy.splice(index, 1);
      app.saveState();
      this.refreshData();
      wx.showToast({ title: '策略已删除', icon: 'none' });
    }
  },

  onInputClosedFundName(e) { this.setData({ closedFundName: e.detail.value }); },
  onInputClosedFundCode(e) { this.setData({ closedFundCode: e.detail.value }); },
  onInputClosedFundReasons(e) { this.setData({ closedFundReasons: e.detail.value }); },

  onSubmitClosedFund() {
    const name = this.data.closedFundName.trim();
    const code = this.data.closedFundCode.trim();
    const reasonsStr = this.data.closedFundReasons.trim();

    if (!name || !code || code.length !== 6) {
      wx.showToast({ title: '请输入正确的名称与6位代码', icon: 'none' });
      return;
    }

    const reasons = reasonsStr ? reasonsStr.split(/[,;，；]/).map(r => r.trim()).filter(Boolean) : ['调仓清算'];

    const account = app.getActiveAccount();
    if (!account.closedPositions) account.closedPositions = [];

    // Capture the holding amount at liquidation (web records closed amount)
    const fund = (account.funds || []).find(f => String(f.code) === String(code));
    const amount = fund ? (Number(fund.amount) || 0) : 0;

    account.closedPositions.push({
      name,
      code,
      amount,
      closedBefore: app.globalData.shanghaiToday,
      reason: reasons
    });

    app.saveState();
    
    this.setData({
      closedFundName: '',
      closedFundCode: '',
      closedFundReasons: ''
    });

    wx.showToast({
      title: '清仓记录已归档',
      icon: 'success'
    });

    this.refreshData();
  },

  // 导出备份：P1 支持范围选择（全部数据 / 投资策略），调起微信分享文件消息（shareFileMessage）
  onCopyBackup() {
    wx.showActionSheet({
      itemList: ['全部数据', '投资策略'],
      success: (res) => {
        if (res.tapIndex === 0) this._exportBackup('all');
        else if (res.tapIndex === 1) this._exportBackup('strategy');
      },
      fail: () => { /* 用户取消 */ }
    });
  },

  _exportBackup(kind) {
    const accounts = app.globalData.accounts || {};
    let backupObj;
    if (kind === 'strategy') {
      // 仅投资策略（不含持仓/交易等明细），与网页端「导出策略」一致
      backupObj = {
        version: 1,
        kind: 'strategy',
        exportedAt: new Date().toISOString(),
        strategies: Object.keys(accounts).map(name => ({
          name,
          strategy: (accounts[name] && accounts[name].strategy) || []
        }))
      };
    } else {
      backupObj = {
        version: 1,
        exportedAt: new Date().toISOString(),
        accounts,
        active: app.globalData.activeAccountName,
        providerStatus: app.globalData.providerStatus || {}
      };
    }
    const str = JSON.stringify(backupObj, null, 2);
    const fileName = `genius-trader-backup-${kind === 'strategy' ? 'strategy' : 'all'}-${app.globalData.shanghaiToday}.json`;
    const filePath = `${wx.env.USER_DATA_PATH}/${fileName}`;
    const fs = wx.getFileSystemManager();
    // 导出统一降级：分享面板不可用/取消时，直接复制备份内容到剪贴板（用户粘贴保存为本地 .json 文件），
    // 与网页版「导出即得文件」一致 —— 不再弹失败提示（UI 一致性：无失败噪音，数据始终到手）
    const copyToClipboard = () => {
      wx.setClipboardData({
        data: str,
        success: () => wx.showToast({ title: '已复制备份内容，可粘贴保存为文件', icon: 'none' })
      });
    };
    fs.writeFile({
      filePath,
      data: str,
      encoding: 'utf8',
      success: () => {
        if (typeof wx.shareFileMessage === 'function') {
          wx.shareFileMessage({
            filePath,
            fileName,
            success: () => wx.showToast({ title: '请选择发送/保存位置', icon: 'none' }),
            fail: () => copyToClipboard()
          });
        } else {
          copyToClipboard();
        }
      },
      fail: () => wx.showToast({ title: '导出失败', icon: 'none' })
    });
  },

  // 从手机文件导入备份（wx.chooseMessageFile 从聊天会话选 json 文件）
  onImportBackup() {
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['json', 'txt'],
      success: (res) => {
        const file = res.tempFiles && res.tempFiles[0];
        if (!file) return;
        const fs = wx.getFileSystemManager();
        fs.readFile({
          filePath: file.path,
          encoding: 'utf8',
          success: (r) => {
            const str = (r.data || '').trim();
            if (!str || !str.startsWith('{')) {
              wx.showModal({
                title: '导入失败',
                content: '所选文件不是合法的备份 JSON，请重新选择。',
                showCancel: false
              });
              return;
            }
            this._applyBackupJson(str);
          },
          fail: () => wx.showToast({ title: '读取文件失败', icon: 'none' })
        });
      },
      fail: () => { /* 用户取消 */ }
    });
  },

  // 解析并确认覆盖导入备份 JSON（P1：兼容「投资策略」专用导出，只合并策略不覆盖持仓）
  _applyBackupJson(str) {
    let parsed;
    try {
      parsed = JSON.parse(str);
    } catch (e) {
      wx.showModal({
        title: '导入解析失败',
        content: '备份 JSON 数据格式有误或缺少有效账户，导入失败。',
        showCancel: false
      });
      return;
    }
    if (parsed && parsed.kind === 'strategy' && Array.isArray(parsed.strategies)) {
      // 投资策略专用备份：仅逐账户合并 strategy（不覆盖持仓/账户结构）
      wx.showModal({
        title: '导入策略确认',
        content: '导入将覆盖对应账户的「投资策略」，持仓与交易记录不受影响。是否导入？',
        confirmText: '导入覆盖',
        confirmColor: '#e62c3b',
        success: (res) => {
          if (!res.confirm) return;
          const accounts = app.globalData.accounts || {};
          let applied = 0;
          parsed.strategies.forEach(item => {
            const acc = accounts[item.name];
            if (acc && Array.isArray(item.strategy)) {
              acc.strategy = item.strategy;
              applied++;
            }
          });
          if (applied === 0) {
            wx.showModal({
              title: '导入失败',
              content: '备份中未找到可匹配的账户（账户名需与当前一致），导入失败。',
              showCancel: false
            });
            return;
          }
          app.saveState();
          wx.showToast({ title: `已导入 ${applied} 个账户策略`, icon: 'success' });
          this.refreshData();
        }
      });
      return;
    }
    wx.showModal({
      title: '导入覆盖确认',
      content: '继续导入将永久覆盖当前小程序内所有持仓与历史账户。是否导入？',
      confirmText: '导入覆盖',
      confirmColor: '#e62c3b',
      success: (res) => {
        if (res.confirm) {
          try {
            if (parsed && parsed.accounts && typeof parsed.accounts === 'object') {
              // 逐账户格式校验（与网页端 validData 对齐）：仅接受 name:string + funds:array 的账户，
              // 过滤掉随机文本/畸形条目，避免导入后程序崩溃
              const validAccounts = {};
              Object.keys(parsed.accounts).forEach(name => {
                const acc = parsed.accounts[name];
                if (acc && typeof acc === 'object' && typeof acc.name === 'string' && Array.isArray(acc.funds)) {
                  validAccounts[name] = acc;
                }
              });
              if (Object.keys(validAccounts).length === 0) throw new Error('无有效账户');
              app.globalData.accounts = validAccounts;
              app.globalData.activeAccountName = (parsed.active && validAccounts[parsed.active])
                ? parsed.active
                : Object.keys(validAccounts)[0];
              if (parsed.providerStatus && typeof parsed.providerStatus === 'object') {
                app.globalData.providerStatus = { ...app.globalData.providerStatus, ...parsed.providerStatus };
              }
              app.saveState();
              wx.showToast({ title: '备份数据导入成功', icon: 'success' });
              this.refreshData();
            } else {
              throw new Error('格式不规范');
            }
          } catch (e) {
            wx.showModal({
              title: '导入解析失败',
              content: '备份 JSON 数据格式有误或缺少有效账户，导入失败。',
              showCancel: false
            });
          }
        }
      }
    });
  }
});
