(function () {
  'use strict';
  var moreButton = document.querySelector('.more-button');
  var fileInput = document.createElement('input');
  fileInput.type = 'file'; fileInput.accept = 'application/json,.json'; fileInput.hidden = true;
  document.body.appendChild(fileInput);

  function snapshot() {
    var state = window.portfolioState;
    return { version: 1, exportedAt: new Date().toISOString(), accounts: state.accounts, active: state.getActive() };
  }
  function closeMenu() { document.querySelector('.data-menu')?.remove(); }
  // P3.18：导出范围（全部/策略）改为「导出数据」按钮上方的两个可切换小 tab（记忆上次选择，去掉范围弹窗）
  var exportKind = null;
  try { exportKind = localStorage.getItem('data_export_kind') || 'all'; } catch (err) { exportKind = 'all'; }
  if (exportKind !== 'all' && exportKind !== 'strategy') exportKind = 'all';
  function exportSnapshot(kind) {
    var payload;
    if (kind === 'strategy') {
      var state = window.portfolioState;
      payload = {
        version: 1,
        kind: 'strategy',
        exportedAt: new Date().toISOString(),
        strategies: Object.keys(state.accounts).map(function (name) {
          return { name: name, strategy: state.accounts[name].strategy || [] };
        })
      };
    } else {
      payload = snapshot();
    }
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    var link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'genius-trader-' + (kind === 'strategy' ? 'strategy' : 'data') + '-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(link.href); }, 0);
  }
  function downloadData() {
    // P3.18：不再弹范围选择弹窗，直接用上方 tab 选中的范围导出
    exportSnapshot(exportKind === 'strategy' ? 'strategy' : 'all');
  }
  function validData(data) {
    if (!data || typeof data !== 'object' || !data.accounts || typeof data.accounts !== 'object') return null;
    var entries = Object.entries(data.accounts).filter(function (entry) {
      return entry[1] && typeof entry[1].name === 'string' && Array.isArray(entry[1].funds);
    });
    return entries.length ? { accounts: Object.fromEntries(entries), active: data.active } : null;
  }
  function dialog(title, copy, actions) {
    var overlay = document.createElement('div');
    overlay.className = 'confirm-overlay data-dialog-overlay';
    // 单按钮弹窗（如「知道了」）居中且给按钮加最小宽度，避免 flex 收缩到内容宽；双按钮保持原排布
    var singleAction = (String(actions).match(/<button/g) || []).length === 1;
    var actionHtml = singleAction ? actions.replace(/<button/g, '<button style="min-width:159px;"') : actions;
    overlay.innerHTML = '<section class="confirm-dialog data-dialog" role="dialog" aria-modal="true"><h2>' + title + '</h2><p>' + copy + '</p><div class="confirm-actions"' + (singleAction ? ' style="display:flex;justify-content:center;"' : '') + '>' + actionHtml + '</div></section>';
    document.body.appendChild(overlay); requestAnimationFrame(function () { overlay.classList.add('visible'); });
    return overlay;
  }
  function closeDialog(overlay) { overlay.classList.remove('visible'); window.setTimeout(function () { overlay.remove(); }, 180); }
  function restore(payload) {
    var state = window.portfolioState;
    Object.keys(state.accounts).forEach(function (name) { delete state.accounts[name]; });
    Object.entries(payload.accounts).forEach(function (entry) {
      var acc = entry[1];
      if (acc && typeof acc === 'object' && acc.accountType !== 'sync' && acc.accountType !== 'local') {
        acc.accountType = acc.__source ? 'sync' : 'local';
        if (acc.accountType === 'sync') acc.syncSource = acc.syncSource || acc.__source;
        else acc.syncSource = acc.syncSource || null;
      }
      state.accounts[entry[0]] = acc;
    });
    var active = state.accounts[payload.active] ? payload.active : Object.keys(state.accounts)[0];
    if (active) state.setActive(active);
    window.savePortfolioState?.();
    document.querySelector('.nav-tab.active')?.click();
  }
  function confirmImport(payload) {
    var overlay = dialog('导入数据', '将用备份中的 ' + Object.keys(payload.accounts).length + ' 个账户替换当前本地数据。此操作不可撤销。', '<button type="button" data-cancel>取消</button><button type="button" class="confirm-delete" data-confirm>确认导入</button>');
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay || event.target.closest('[data-cancel]')) closeDialog(overlay);
      if (event.target.closest('[data-confirm]')) { restore(payload); closeDialog(overlay); }
    });
  }
  // P2：导入「投资策略」专用备份（kind='strategy'）：仅合并对应账户的 strategy，不覆盖持仓
  function confirmImportStrategy(payload) {
    var overlay = dialog('导入策略确认', '导入将覆盖对应账户的「投资策略」，持仓与交易记录不受影响。是否导入？', '<button type="button" data-cancel>取消</button><button type="button" class="confirm-delete" data-confirm>确认导入</button>');
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay || event.target.closest('[data-cancel]')) closeDialog(overlay);
      if (event.target.closest('[data-confirm]')) {
        closeDialog(overlay);
        var state = window.portfolioState;
        var count = 0;
        payload.strategies.forEach(function (item) {
          if (state.accounts[item.name] && Array.isArray(item.strategy)) {
            state.accounts[item.name].strategy = item.strategy;
            count++;
          }
        });
        if (count === 0) {
          var fail = dialog('导入失败', '策略备份只向当前已存在的同名账户合并策略（不创建账户）。当前无匹配账户：若账户已清空，请先用「全部」范围导出的备份导入账户，再导入策略。', '<button type="button" data-cancel>知道了</button>');
          fail.addEventListener('click', function (e) { if (e.target.closest('[data-cancel]')) closeDialog(fail); });
          return;
        }
        window.savePortfolioState?.();
        if (typeof window.showToast === 'function') window.showToast('已导入 ' + count + ' 个账户策略', 'success');
      }
    });
  }
  function restoreDefaults() {
    var defaultPayload = {
      accounts: {
        '主账户': {
          name: '主账户',
          funds: [
            {
              name: '国泰半导体设备ETF联接C',
              code: '019633',
              category: '基金',
              amount: 10000,
              today: -0.015,
              hold: 0.052,
              history: [0.02, 0.06, 0.04, 0.12, 0.1, 0.15, 0.2, 0.18, 0.23, 0.31, 0.28, 0.34],
              holdings: [['兆易创新', '8.31%'], ['北方华创', '7.86%'], ['中微公司', '6.42%']],
              transactions: [['2026-07-13', '买入', '10,000']]
            },
            {
              name: '华夏黄金ETF联接C',
              code: '008702',
              category: '基金',
              amount: 15000,
              today: 0.008,
              hold: 0.124,
              history: [0.04, 0.06, 0.03, 0.08, 0.12, 0.1, 0.15, 0.18, 0.22, 0.2, 0.24, 0.29],
              holdings: [['黄金现货', '92.40%'], ['现金及其他', '7.60%']],
              transactions: [['2026-07-05', '买入', '15,000']]
            }
          ]
        }
      },
      active: '主账户'
    };

    var overlay = dialog('恢复默认状态', '确定要清空所有数据并恢复到默认状态吗？此操作将清除您所有的自定义账户和持仓数据，且无法恢复。', '<button type="button" data-cancel>取消</button><button type="button" class="confirm-delete" data-confirm>确认恢复</button>');
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay || event.target.closest('[data-cancel]')) closeDialog(overlay);
      if (event.target.closest('[data-confirm]')) {
        restore(defaultPayload);
        closeDialog(overlay);
      }
    });
  }
  function openBackupManager() {
    var token = window.auth && window.auth.state && window.auth.state.token;
    if (!token) {
      var loginDialog = dialog('备份管理', '云端备份需要先登录账号。', '<button type="button" data-cancel>知道了</button>');
      loginDialog.addEventListener('click', function (event) { if (event.target.closest('[data-cancel]')) closeDialog(loginDialog); });
      return;
    }
    var overlay = document.createElement('div');
    overlay.className = 'confirm-overlay data-dialog-overlay backup-manager-overlay';
    overlay.innerHTML = '<section class="confirm-dialog data-dialog backup-manager" role="dialog" aria-modal="true">' +
      '<h2>备份管理</h2>' +
      '<p style="margin-top:-6px;font-size:12px;color:#86868b;">云端快照，最多保留 5 份</p>' +
      '<div style="margin:10px 0;"><button type="button" data-backup-create style="background:#1764ff;color:#fff;border:none;border-radius:8px;padding:8px 16px;font-size:13px;cursor:pointer;">立即备份</button></div>' +
      '<div class="backup-manager-list" style="max-height:320px;overflow:auto;border-top:1px solid #e8e8ed;"></div>' +
      '<div class="confirm-actions"><button type="button" data-backup-close>关闭</button></div>' +
      '</section>';
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('visible'); });

    function renderBackups(backups) {
      var list = overlay.querySelector('.backup-manager-list');
      if (!list) return;
      if (!Array.isArray(backups) || backups.length === 0) {
        list.innerHTML = '<p style="padding:14px 4px;color:#86868b;font-size:13px;">暂无备份，点击「立即备份」创建。</p>';
        return;
      }
      list.innerHTML = backups.map(function (b) {
        var reasonLabel = b.reason === 'manual' ? '手动备份' : b.reason === 'logout' ? '退出前' : (b.reason || '备份');
        var time = b.created_at ? new Date(b.created_at).toLocaleString() : '';
        return '<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 4px;border-bottom:1px solid #f2f2f7;">' +
          '<div><div style="font-size:13px;color:#1d1d1f;">' + escapeHtml(reasonLabel) + ' <span style="color:#86868b;">#' + b.id + '</span></div>' +
          '<div style="font-size:12px;color:#86868b;">' + (b.account_count || 0) + ' 个账户 · ' + escapeHtml(time || '') + '</div></div>' +
          '<div style="display:flex;gap:8px;flex-shrink:0;">' +
          '<button type="button" data-backup-restore="' + b.id + '" style="background:#f5f5f7;color:#1764ff;border:none;border-radius:6px;padding:5px 10px;font-size:12px;cursor:pointer;">恢复</button>' +
          '<button type="button" data-backup-delete="' + b.id + '" style="background:#f5f5f7;color:#e62c3b;border:none;border-radius:6px;padding:5px 10px;font-size:12px;cursor:pointer;">删除</button>' +
          '</div></div>';
      }).join('');
    }
    function loadBackups() {
      fetch('/api/account/backups', { headers: window.auth.authHeaders() })
        .then(function (r) { return r.json(); })
        .then(function (data) { renderBackups(data && data.backups); })
        .catch(function () { renderBackups([]); });
    }
    function createBackupNow() {
      window.createCloudBackup('manual')
        .then(function () {
          if (typeof window.showToast === 'function') window.showToast('已创建云端备份', 'success');
          loadBackups();
        })
        .catch(function (err) {
          if (typeof window.showToast === 'function') window.showToast('备份失败：' + ((err && err.message) || '网络错误'), 'error');
        });
    }
    function confirmRestore(id) {
      var confirm = dialog('恢复备份', '将用该备份替换当前本地账户数据（保留同步账户）。此操作不可撤销。', '<button type="button" data-cancel>取消</button><button type="button" class="confirm-delete" data-confirm>确认恢复</button>');
      confirm.addEventListener('click', function (event) {
        if (event.target === confirm || event.target.closest('[data-cancel]')) closeDialog(confirm);
        if (event.target.closest('[data-confirm]')) {
          closeDialog(confirm);
          window.restoreCloudBackup(id)
            .then(function (ok) {
              if (typeof window.showToast === 'function') window.showToast(ok ? '已恢复备份' : '恢复失败', ok ? 'success' : 'error');
            })
            .catch(function (err) {
              if (typeof window.showToast === 'function') window.showToast('恢复失败：' + ((err && err.message) || '网络错误'), 'error');
            });
        }
      });
    }
    function confirmDelete(id) {
      var confirm = dialog('删除备份', '确定删除该备份快照吗？删除后不可恢复。', '<button type="button" data-cancel>取消</button><button type="button" class="confirm-delete" data-confirm>确认删除</button>');
      confirm.addEventListener('click', function (event) {
        if (event.target === confirm || event.target.closest('[data-cancel]')) closeDialog(confirm);
        if (event.target.closest('[data-confirm]')) {
          closeDialog(confirm);
          fetch('/api/account/backups/' + id, { method: 'DELETE', headers: window.auth.authHeaders() })
            .then(function (r) { return r.json(); })
            .then(function () {
              if (typeof window.showToast === 'function') window.showToast('已删除备份', 'success');
              loadBackups();
            })
            .catch(function () {
              if (typeof window.showToast === 'function') window.showToast('删除失败', 'error');
            });
        }
      });
    }
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay || event.target.closest('[data-backup-close]')) closeDialog(overlay);
      if (event.target.closest('[data-backup-create]')) createBackupNow();
      var restoreBtn = event.target.closest('[data-backup-restore]');
      if (restoreBtn) confirmRestore(Number(restoreBtn.dataset.backupRestore));
      var deleteBtn = event.target.closest('[data-backup-delete]');
      if (deleteBtn) confirmDelete(Number(deleteBtn.dataset.backupDelete));
    });
    loadBackups();
  }
  function openMenu() {
    closeMenu();
    var menu = document.createElement('div');
    menu.className = 'data-menu';
    var isLoggedIn = !!(window.auth && window.auth.state && window.auth.state.user);
    var authLabel = isLoggedIn ? escapeHtml(window.auth.state.user.email) : '登录 / 注册';
    var logoutHtml = isLoggedIn ? '<button type="button" data-data-menu="logout"><span><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="transform: translateY(2px);" aria-hidden="true"><line x1="3" y1="12" x2="21" y2="12"/><polyline points="15 6 21 12 15 18"/></svg></span>退出登录</button>' : '';
    // P2：右上角三点移除「备份管理」，备份功能移入账号弹窗（openBackupManager 由 auth.js 复用）
    // P3.18：导出范围做成「全部/策略」两个可切换小 tab，置于「导出数据」按钮上方；选中态高亮，点击即切换
    menu.innerHTML = '<button type="button" data-data-menu="auth"><span><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="transform: translateY(1px);" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-3.9 3.6-6 8-6s8 2.1 8 6"/></svg></span>' + authLabel + '</button><span class="data-menu-separator"></span>'
      + '<div class="data-export-tabs"><button type="button" data-export-tab="all" class="' + (exportKind === 'all' ? 'active' : '') + '">全部</button><button type="button" data-export-tab="strategy" class="' + (exportKind === 'strategy' ? 'active' : '') + '">策略</button></div>'
      + '<button type="button" data-data-menu="export"><span>⇧</span>导出数据</button><button type="button" data-data-menu="import"><span style="display: inline-block; transform: rotate(180deg);">⇧</span>导入数据</button><span class="data-menu-separator"></span><button type="button" data-data-menu="restore"><span>↺</span>恢复默认</button>' + logoutHtml;
    document.body.appendChild(menu);
    var rect = moreButton.getBoundingClientRect();
    menu.style.top = (rect.bottom + 10) + 'px'; menu.style.right = Math.max(16, window.innerWidth - rect.right) + 'px';
  }
  function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  moreButton?.addEventListener('click', function (event) { event.stopPropagation(); document.querySelector('.data-menu') ? closeMenu() : openMenu(); });
  document.addEventListener('click', function (event) {
    var exportTab = event.target.closest('[data-export-tab]');
    if (exportTab) {
      // P3.18：切换导出范围 tab（不关闭菜单，选中态立即更新）
      exportKind = exportTab.dataset.exportTab === 'strategy' ? 'strategy' : 'all';
      try { localStorage.setItem('data_export_kind', exportKind); } catch (err) { /* ignore */ }
      var menuEl = document.querySelector('.data-menu');
      if (menuEl) menuEl.querySelectorAll('[data-export-tab]').forEach(function (btn) {
        btn.classList.toggle('active', btn.dataset.exportTab === exportKind);
      });
      event.stopPropagation();
      return;
    }
    var action = event.target.closest('[data-data-menu]');
    if (action) {
      var type = action.dataset.dataMenu; closeMenu();
      if (type === 'auth') {
        if (window.auth && window.auth.state && window.auth.state.user) window.auth.openAccountMenu();
        else if (window.auth) window.auth.openModal();
        return;
      }
      if (type === 'export') downloadData();
      if (type === 'import') fileInput.click();
      if (type === 'restore') restoreDefaults();
      if (type === 'logout') {
        if (window.auth && window.auth.logout) window.auth.logout();
        closeMenu(); // 退出后立即关闭数据菜单，避免残留遮罩拦截设置页点击
      }
      return;
    }
    if (!event.target.closest('.data-menu') && !event.target.closest('.more-button')) closeMenu();
  });
  // P2：备份管理移入账号弹窗（auth.js 调用）
  window.openBackupManager = openBackupManager;
  fileInput.addEventListener('change', function () {
    var file = fileInput.files && fileInput.files[0]; fileInput.value = '';
    if (!file) return;
    file.text().then(JSON.parse).then(function (payload) {
      // P2：投资策略专用导出（kind='strategy'）→ 仅合并策略，不覆盖持仓
      if (payload && payload.kind === 'strategy' && Array.isArray(payload.strategies)) {
        confirmImportStrategy(payload);
        return;
      }
      var valid = validData(payload);
      if (!valid) throw new Error('invalid');
      confirmImport(valid);
    }).catch(function () { dialog('无法导入', '请选择由 Genius trader 导出的有效 JSON 备份文件。', '<button type="button" data-cancel>知道了</button>').addEventListener('click', function (event) { if (event.target.closest('[data-cancel]')) closeDialog(event.currentTarget); }); });
  });
}());
