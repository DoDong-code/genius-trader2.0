/**
 * 第三方 Provider API
 *
 * 路由：
 *   POST /api/provider/:source/qrcode       获取二维码（养基宝）
 *   GET  /api/provider/:source/status       轮询扫码状态（?qr_id=）或查询凭证状态
 *   POST /api/provider/:source/sendSMS      发送短信验证码（小倍养基）
 *   POST /api/provider/:source/login        验证码登录（小倍养基）
 *   POST /api/provider/:source/import       一键导入持仓
 *   POST /api/provider/:source/logout       退出登录
 */
const { getProvider } = require('../providers/registry');
const { sendJson } = require('./fund');
const {
  getCredential,
  saveCredential,
  disconnectCredential
} = require('../services/sourceCredentials');
const { normalizeProviderAccounts } = require('../services/importProvider');
const { replaceSyncedAccount, clearSyncedAccountsBySource } = require('../services/portfolioService');
// 2026-12-18（二轮）：登录/同步成功后重置估值熔断器——否则 401 长冷却（内存态）
// 会把重新登录后的新凭证也掐死（0ms 静默跳过），表现为「凭证恢复了但同步/估值还是不行」。
const { resetProviderBreaker } = require('../services/providerEstimate');

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let chunkStr = '';
    request.on('data', chunk => { chunkStr += chunk; });
    request.on('end', () => {
      try {
        resolve(chunkStr ? JSON.parse(chunkStr) : {});
      } catch (e) {
        reject(Object.assign(new Error('Invalid JSON'), { statusCode: 400 }));
      }
    });
    request.on('error', err => reject(err));
  });
}

async function credentialStatus(sourceName, userId) {
  const credential = await getCredential(sourceName, userId);
  const loggedIn = Boolean(credential && credential.status === 'connected' && credential.token);
  return {
    logged_in: loggedIn,
    status: credential ? credential.status : 'disconnected',
    last_sync_at: loggedIn ? credential.updated_at : null,
    source_name: sourceName
  };
}

async function handleProviderApi(request, response, url, userId = 0) {
  const match = url.pathname.match(/^\/api\/provider\/([^/]+)\/([^/]+)\/?$/);
  if (!match) return false;

  const [, sourceName, action] = match;
  const provider = getProvider(sourceName);
  if (!provider) {
    sendJson(response, 404, { success: false, error: `未知数据源: ${sourceName}` });
    return true;
  }

  const method = request.method;

  try {
    if (action === 'qrcode' && method === 'POST') {
      const qr = await provider.getQRCode();
      return sendJson(response, 200, { success: true, ...qr });
    }

    if (action === 'status' && method === 'GET') {
      const qrId = url.searchParams.get('qr_id');
      if (qrId) {
        const state = await provider.checkQRCode(qrId);
        if (state.state === 'confirmed' && state.token) {
          await saveCredential({ source_name: sourceName, token: state.token, status: 'connected' }, userId);
          resetProviderBreaker(sourceName, userId);
        }
        return sendJson(response, 200, { success: true, ...state });
      }
      return sendJson(response, 200, { success: true, ...(await credentialStatus(sourceName, userId)) });
    }

    if (action === 'sendSMS' && method === 'POST') {
      const body = await readJsonBody(request);
      if (!body.phone) {
        return sendJson(response, 400, { success: false, error: '缺少 phone 参数' });
      }
      await provider.sendSMS(body.phone);
      return sendJson(response, 200, { success: true, message: '验证码已发送' });
    }

    if (action === 'login' && method === 'POST') {
      const body = await readJsonBody(request);
      if (!body.phone || !body.code) {
        return sendJson(response, 400, { success: false, error: '缺少 phone 或 code 参数' });
      }
      const result = await provider.verifySMS(body.phone, body.code);
      await saveCredential({
        source_name: sourceName,
        token: result.token,
        user_info: result.user_info,
        status: 'connected'
      }, userId);
      resetProviderBreaker(sourceName, userId);
      return sendJson(response, 200, { success: true, message: '登录成功' });
    }

    if (action === 'import' && method === 'POST') {
      const credential = await getCredential(sourceName, userId);
      if (!credential || credential.status !== 'connected' || !credential.token) {
        return sendJson(response, 401, { success: false, error: `未登录${provider.displayName}，请先登录` });
      }
      // 按钮真实进度（2026-12-01 二轮，additive）：前端 body 携带 jobId 时注册进度任务——
      // 拉取第三方持仓 → 逐账户写入 → 更新同步状态，全为真实节点（账户写入真实计数）。
      // 不带 jobId 的旧调用方不受影响。
      let body = {};
      try { body = await readJsonBody(request); } catch (e) { body = {}; }
      const progressJobId = (body && typeof body.jobId === 'string' && body.jobId) ? body.jobId : null;
      const progress = progressJobId ? (() => {
        const svc = require('../services/aiProgressService');
        svc.createProgressJob(progressJobId, { label: '同步持仓' }, [
          { key: 'fetch', title: '拉取第三方持仓' },
          { key: 'persist', title: '写入账户持仓' },
          { key: 'touch', title: '更新同步状态' }
        ]);
        svc.setStepRunning(progressJobId, 'fetch');
        return {
          // 2026-12-02（三轮）：拉取阶段逐账户真实计数（与「生成」按钮逐基金计数同一规范，
          // 修复拉取第三方期间长时间停在 5% 的假停滞）；init 会重置计数，写入阶段重新 init。
          fetchInit(total) { svc.updateCountProgress(progressJobId, { type: 'init', total }); },
          fetchOne() {
            svc.updateCountProgress(progressJobId, { type: 'fund-done' });
            const snap = svc.getProgressSnapshot(progressJobId);
            if (snap && snap.fundProgress.total > 0) {
              svc.setStepDetail(progressJobId, 'fetch', `已拉取 ${snap.fundProgress.done}/${snap.fundProgress.total} 个账户`);
            }
          },
          fetchDone(detail) { svc.setStepDone(progressJobId, 'fetch', detail); svc.setStepRunning(progressJobId, 'persist'); },
          persistInit(total) { svc.updateCountProgress(progressJobId, { type: 'init', total }); },
          persistOne() {
            svc.updateCountProgress(progressJobId, { type: 'fund-done' });
            const snap = svc.getProgressSnapshot(progressJobId);
            if (snap && snap.fundProgress.total > 0) {
              svc.setStepDetail(progressJobId, 'persist', `已写入 ${snap.fundProgress.done}/${snap.fundProgress.total} 个账户`);
            }
          },
          touchDone() { svc.setStepDone(progressJobId, 'persist'); svc.setStepDone(progressJobId, 'touch'); },
          fail(detail) { svc.finishJob(progressJobId, 'failed'); },
          success() { svc.finishJob(progressJobId, 'success'); }
        };
      })() : null;
      provider.setToken(credential.token);
      try {
        // 拉取阶段进度回调（delta, total）：delta=本次新完成拉取的账户数（逐账户拉取为 1，
        // 一次性全量拉取为 total）。计数器在 fetch 阶段先行占用，进入写入阶段时
        // persistInit 会重置为账户写入计数。
        const onAccountFetched = progress ? (delta, total) => {
          if (Number(total) > 0 && progress._fetchTotal !== Number(total)) {
            progress._fetchTotal = Number(total);
            progress.fetchInit(total);
          }
          const n = Math.max(0, Number(delta) || 0);
          for (let i = 0; i < n; i++) progress.fetchOne();
        } : null;
        const payload = await normalizeProviderAccounts(provider, onAccountFetched);
        let persistIdx = 0;
        // 2026-12-21 墓碑过滤：用户删除过的同步账户不再被 import 写回（防复活）
        const { filterTombstonedAccounts } = require('../services/portfolioService');
        const tomb = await filterTombstonedAccounts(sourceName, payload.accounts, userId);
        if (tomb.skipped.length) {
          console.log(`[provider] import source=${sourceName} user=${userId} skipped tombstoned accounts: ${tomb.skipped.join(', ')}`);
        }
        // 阶段1：同步账户持仓写入服务端权威库（进度按过滤后的账户计数）
        if (progress) {
          progress.fetchDone(`${tomb.accounts.length} 个账户`);
          progress.persistInit(tomb.accounts.length);
        }
        for (const account of tomb.accounts) {
          await replaceSyncedAccount(account.name, account.funds, userId, sourceName);
          persistIdx += 1;
          if (progress) progress.persistOne();
        }
        // 导入成功即刷新最后同步时间
        await saveCredential({
          source_name: sourceName,
          token: credential.token,
          refresh_token: credential.refresh_token,
          cookie: credential.cookie,
          user_info: credential.user_info,
          status: 'connected'
        }, userId);
        // 同步成功 = 凭证实测有效，立即解除该源的估值熔断（新登录/换 token 后不再等冷却）
        resetProviderBreaker(sourceName, userId);
        if (progress) { progress.touchDone(); progress.success(); }
        return sendJson(response, 200, {
          success: true,
          provider: payload.provider,
          accounts: tomb.accounts,
          skipped_accounts: tomb.skipped,
          persisted: true,
          imported_at: new Date().toISOString()
        });
      } catch (importErr) {
        if (progress) progress.fail();
        if (importErr.statusCode === 401 || /未登录|登录已过期|401/i.test(importErr.message || '')) {
          await disconnectCredential(sourceName, userId);
          return sendJson(response, 401, {
            success: false,
            error: '登录已过期，请重新登录',
            token_expired: true
          });
        }
        throw importErr;
      }
    }

    if (action === 'logout' && method === 'POST') {
      // 仅断开当前登录账户的第三方凭证与同步账户，不影响其他账号
      await disconnectCredential(sourceName, userId);
      await clearSyncedAccountsBySource(sourceName, userId);
      // 2026-12-21：退出登录同时清除该源的删除墓碑——重新登录后 import 应完整恢复
      const { clearDeletedSyncAccountsBySource } = require('../services/portfolioService');
      await clearDeletedSyncAccountsBySource(sourceName, userId);
      provider.logout();
      return sendJson(response, 200, { success: true });
    }

    return sendJson(response, 404, { success: false, error: '接口不存在' });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    if (statusCode === 401) {
      await disconnectCredential(sourceName, userId);
      return sendJson(response, 401, {
        success: false,
        error: '登录已过期，请重新登录',
        token_expired: true
      });
    }
    return sendJson(response, statusCode, { success: false, error: err.message || '服务异常' });
  }
}

module.exports = { handleProviderApi };
