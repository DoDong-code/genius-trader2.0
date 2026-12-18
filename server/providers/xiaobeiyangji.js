/**
 * 小倍养基 Provider（手机号 + 短信验证码登录）
 *
 * 参考 FundVal-Live 的 XiaoBeiYangJiSource 接口语义实现：
 * - /yangji-api/api/send-sms                发送短信验证码
 * - /yangji-api/api/login/phone             验证码登录（返回 accessToken + unionId）
 * - /yangji-api/api/get-account-list        账户分组列表
 * - /yangji-api/api/get-hold-list           全部持仓（按 accountId 分组）
 * - /yangji-api/api/get-optional-change-nav 批量估值（用于推算份额）
 */
const BaseProvider = require('./baseProvider');
const { fetchWithTimeout } = require('../utils/httpClient');
// Phase 3.3-H：provider 出站请求经全局并发闸门（与股票行情/Yahoo 共享同一把锁），
// 封住"第二条无界外部 HTTP 路径"——providerEstimate 的 per-fund 兜底 tryProviderEstimate
// 在冷缓存/批量预取失败时可能 fan-out 至 2×基金数且不受限。
const { withLimit } = require('../services/concurrencyLimit');

class XiaoBeiYangJiProvider extends BaseProvider {
  constructor() {
    super();
    this.sourceName = 'xiaobeiyangji';
    this.displayName = '小倍养基';
    this.BASE_URL = process.env.XBYJ_BASE_URL || 'https://api.xiaobeiyangji.com';
    this.VERSION = process.env.XBYJ_VERSION || '3.5.7.0';
    this._unionId = null;
  }

  getLoginType() {
    return 'phone';
  }

  setToken(token) {
    this._token = token;
    this._unionId = this._parseUnionId(token);
  }

  _parseUnionId(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    try {
      const payload = token.split('.')[1];
      const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return json.unionId || null;
    } catch (e) {
      return null;
    }
  }

  _commonBody() {
    return {
      unionId: this._unionId,
      version: this.VERSION,
      clientType: 'APP'
    };
  }

  async _request(method, path, body, signal) {
    // Phase 3.3-H：provider 出站请求经全局并发闸门（与股票行情/Yahoo 共享同一把锁），
    // 封住"第二条无界外部 HTTP 路径"——providerEstimate 的 per-fund 兜底 tryProviderEstimate
    // 在冷缓存/批量预取失败时可能 fan-out 至 2×基金数且不受限。
    // 2026-12-18：支持外部 signal（估值层 2.5s/8s 超时真实取消，僵尸请求不再占用并发闸门）。
    const result = await withLimit(async () => {
      const response = await fetchWithTimeout(this.BASE_URL + path, {
        timeout: 30000,
        method,
        signal: signal || undefined,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this._token || ''}`,
          // 贴近官方 App 的客户端指纹，部分接口会校验
          'User-Agent': 'okhttp/4.9.0',
          Accept: 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined
      });
      if (!response.ok) {
        const err = new Error(`小倍养基接口请求失败 (HTTP ${response.status})`);
        if (response.status === 401) err.statusCode = 401;
        throw err;
      }
      return response.json();
    });
    if (result.code !== 200) {
      const err = new Error(result.msg || '小倍养基接口返回错误');
      console.error(`[xiaobeiyangji] ${path} 返回错误: code=${result.code} msg=${result.msg}`);
      if (/未登录|登录已过期|token/i.test(err.message)) err.statusCode = 401;
      throw err;
    }
    return result.data;
  }

  async sendSMS(phone) {
    await this._request('POST', '/yangji-api/api/send-sms', {
      phoneNumber: String(phone),
      isBind: false,
      version: this.VERSION,
      clientType: 'APP'
    });
  }

  async verifySMS(phone, code) {
    const data = await this._request('POST', '/yangji-api/api/login/phone', {
      phone: String(phone),
      code: String(code),
      clientType: 'PHONE',
      version: this.VERSION
    });
    if (!data || !data.accessToken) throw new Error('小倍养基登录返回数据缺少 accessToken');
    this.setToken(data.accessToken);
    return {
      token: data.accessToken,
      user_info: data.user || null
    };
  }

  async fetchAccounts(signal) {
    this._requireLogin();
    const data = await this._request('POST', '/yangji-api/api/get-account-list', this._commonBody(), signal);
    const list = (data && data.accountList) || [];
    if (!Array.isArray(list)) return [];
    return list
      .filter(item => item)
      .map(item => ({
        account_id: item.accountId === null || item.accountId === undefined ? '' : String(item.accountId),
        name: String(item.name || '默认账户')
      }));
  }

  async fetchHoldings() {
    this._requireLogin();
    const data = await this._request('POST', '/yangji-api/api/get-hold-list', this._commonBody());
    const items = ((data && data.list) || []).filter(item => item && item.money);
    if (!items.length) return [];

    const codes = items.map(item => String(item.code));
    let navMap = new Map();
    try {
      const navList = await this._getOptionalChangeNav(codes);
      navMap = new Map(
        (navList || [])
          .filter(item => item && item.nav)
          .map(item => [String(item.code), Number(item.nav)])
      );
    } catch (e) {
      // 估值接口失败时份额按 0 处理
    }

    return items.map(item => {
      const code = String(item.code || '');
      const money = Number(item.money);
      const earnings = Number(item.earnings || 0);
      const nav = navMap.get(code) || 0;
      const share = nav > 0 ? money / nav : 0;
      return {
        fund_code: code,
        fund_name: String((item.data && item.data.name) || ''),
        share,
        nav,
        amount: money,
        earnings,
        operation_date: item.headDate ? String(item.headDate) : new Date().toISOString().slice(0, 10),
        account_id: item.accountId === null || item.accountId === undefined || item.accountId === 0 || item.accountId === '0'
          ? null
          : String(item.accountId)
      };
    });
  }

  async _getOptionalChangeNav(codes, signal) {
    const today = new Date();
    const yesterday = new Date(Date.now() - 86400000);
    const toDate = d => d.toISOString().slice(0, 10);
    const body = {
      dataResources: '4',
      dataSourceSwitch: true,
      valuationDate: toDate(today),
      navDate: toDate(yesterday),
      isTD: true,
      codeArr: codes,
      ...this._commonBody()
    };
    return this._request('POST', '/yangji-api/api/get-optional-change-nav', body, signal);
  }

  async _getFundDetail(fundCode, signal) {
    const body = {
      code: String(fundCode),
      accountId: 0,
      dataResources: '4',
      dataSourceSwitch: true,
      isHasPosition: true,
      fromType: 'home',
      ...this._commonBody()
    };
    return this._request('POST', '/yangji-api/api/get-fund-detail-v310', body, signal);
  }

  async fetch_estimate(fundCode, options = {}) {
    const signal = options.signal || undefined;
    this._requireLogin();
    try {
      const navList = await this._getOptionalChangeNav([String(fundCode)], signal);
      const item = (navList || []).find(x => String(x.code) === String(fundCode));
      if (!item) return null;
      const valuation = Number(item.valuation);
      const valuationY = Number(item.valuationY);
      const nav = Number(item.nav);
      const navY = Number(item.navY);

      let estimateNav;
      let estimateGrowth;
      // 优先使用 get-optional-change-nav 的盘中估值（valuation）
      if (Number.isFinite(valuation) && valuation !== 0) {
        estimateNav = valuation;
        estimateGrowth = Number.isFinite(valuationY) ? valuationY * 100 : null;
      } else {
        // valuation=0 时，尝试从持仓详情(get-fund-detail)拿 dailyYield
        // 小倍 APP 的"估算"值就来自这个字段，比本地引擎准确得多
        try {
          const detail = await this._getFundDetail(fundCode, signal);
          const dailyYield = Number(detail && detail.dailyYield);
          if (Number.isFinite(dailyYield) && dailyYield !== 0) {
            // dailyYield 是小数（如 0.0201 = +2.01%），转为百分比
            estimateGrowth = dailyYield * 100;
            estimateNav = Number(detail.nav) || nav; // 用最新净值作为基准
          } else {
            return null; // 真的没数据才回退本地引擎
          }
        } catch (e) {
          if (e && e.statusCode) throw e; // 2026-12-18：登录过期/HTTP 错误上抛（估值层熔断+断凭证），不再吞成 null
          return null;
        }
      }
      if (!Number.isFinite(estimateNav) || estimateGrowth === null || !Number.isFinite(estimateGrowth)) {
        return null;
      }

      let fundName = '';
      try {
        const detail = await this._getFundDetail(fundCode, signal);
        fundName = String((detail && detail.name) || '');
      } catch (e) { /* 名称获取失败不影响估值 */ }

      const todayStr = new Date().toISOString().slice(0, 10);
      // 有盘中估值(valuation)或实时估算(dailyYield)→今天；否则不应到达这里（已return null）
      const tradeDate = todayStr;

      return {
        fund_code: String(fundCode),
        fund_name: fundName,
        estimate_nav: estimateNav,
        estimate_time: new Date().toISOString(),
        estimate_growth: estimateGrowth,
        trade_date: tradeDate
      };
    } catch (e) {
      // 2026-12-18：登录过期（401）与 HTTP/接口错误上抛——估值层据此熔断并断开凭证，
      // 提示用户重新登录；「该基金无数据」仍返回 null 走本地引擎兜底。
      if (e && (e.statusCode || /abort|timeout/i.test(String(e.message || '')))) throw e;
      return null;
    }
  }

  logout() {
    this._token = null;
    this._unionId = null;
  }
}

module.exports = XiaoBeiYangJiProvider;
