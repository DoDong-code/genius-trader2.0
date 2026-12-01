// pages/pnl/pnl.js
// 盈亏分析页（2026-12-01 从底部抽屉改为独立页面）：
// 与基金详情页 /pages/fund 同构 —— navigateTo 右滑推入 + 相同 topbar（‹返回 / Genius trader）
// + 系统边缘内滑原生返回。UI 由 pnlDrawer 组件承载。
// 数据经 globalData.__pnlPayload 一次性传递（funds 数组过大，不走 query），
// account 同时放在 query 里做兜底。Portfolio 页每次打开前重写 payload。
const app = getApp();

Page({
  data: {
    accountName: '',
    funds: [],
    todayProfit: 0,
    todayRate: 0,
    visible: false,
    statusBarHeight: 20,
    navBarHeight: 44
  },

  onLoad(options) {
    const payload = app.globalData.__pnlPayload || null;
    // query 里的中文账户名是 percent-encoded（onLoad options 不自动 decode），必须手动还原；
    // payload.accountName 是干净真值，优先采用
    let decodedAccount = (options && options.account) || '';
    try {
      decodedAccount = decodeURIComponent(decodedAccount);
    } catch (e) { /* 非法编码则保留原值 */ }
    const accountName = (payload && payload.accountName) ||
      decodedAccount ||
      app.globalData.activeAccountName || '';
    if (!accountName) {
      wx.showToast({ title: '参数错误', icon: 'error' });
      setTimeout(() => wx.navigateBack(), 1500);
      return;
    }
    this.setData({
      accountName,
      funds: (payload && payload.funds) || [],
      todayProfit: (payload && payload.todayProfit) || 0,
      todayRate: (payload && payload.todayRate) || 0,
      statusBarHeight: app.globalData.statusBarHeight || 20,
      navBarHeight: app.globalData.navBarHeight || 44
    });
    // 用完即清，避免脏数据被下一次深链误用
    app.globalData.__pnlPayload = null;
  },

  // 组件 visible observer 依赖从 false → true 的跳变，onReady 里统一触发加载
  onReady() {
    this.setData({ visible: true });
  },

  onBackClick() {
    wx.navigateBack({
      fail() {
        wx.switchTab({ url: '/pages/index/index' });
      }
    });
  }
});
