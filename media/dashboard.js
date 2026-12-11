/* The webview only receives the public account projection, never credentials. */
(() => {
  const vscode = acquireVsCodeApi();
  let state = { profiles: [], busy: false, intervalSeconds: 30 };
  const byId = id => document.getElementById(id);
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (text, action, id, className) => {
    const node = element('button', className, text);
    node.dataset.action = action;
    if (id) node.dataset.id = id;
    node.disabled = state.busy;
    return node;
  };
  const formatNumber = value => Number.isSafeInteger(value) && value >= 0 ? new Intl.NumberFormat('vi-VN').format(value) : 'Chưa có dữ liệu';
  const duration = minutes => {
    if (!Number.isFinite(minutes) || minutes <= 0) return 'Chu kỳ';
    if (minutes % 1440 === 0) return `${minutes / 1440} ngày`;
    if (minutes % 60 === 0) return `${minutes / 60} giờ`;
    return `${minutes} phút`;
  };
  const resetTime = seconds => {
    if (!Number.isFinite(seconds) || seconds <= 0) return 'Chưa có thời điểm reset';
    const date = new Date(seconds * 1000);
    return Number.isFinite(date.getTime()) ? `Reset ${date.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}` : 'Chưa có thời điểm reset';
  };
  const stat = (label, value) => {
    const row = element('div', 'stat');
    row.append(element('span', '', label), element('strong', '', value));
    return row;
  };
  const quotaWindow = (window, fallback) => {
    if (!window) return undefined;
    const block = element('div', 'window');
    const head = element('div', 'window-head');
    const known = Number.isFinite(window.usedPercent);
    const used = known ? Math.max(0, Math.min(100, window.usedPercent)) : undefined;
    const label = window.windowDurationMins ? duration(window.windowDurationMins) : fallback;
    head.append(element('span', '', label), element('strong', '', used === undefined ? 'Chưa có dữ liệu' : `${Math.round(used)}% đã dùng`));
    block.append(head);
    if (used !== undefined) {
      const bar = element('progress', used >= 95 ? 'critical' : used >= 80 ? 'warning' : '');
      bar.max = 100; bar.value = used;
      bar.setAttribute('aria-label', `${label}: ${Math.round(used)}% đã dùng`);
      block.append(bar);
    }
    block.append(element('div', 'reset', resetTime(window.resetsAt)));
    return block;
  };

  function card(profile) {
    const node = element('article', `card${profile.active ? ' active' : ''}`);
    const header = element('div', 'card-header');
    const identity = element('div', 'identity');
    identity.append(element('div', 'name', profile.label), element('div', 'email', profile.email || 'Tài khoản ChatGPT'));
    const initials = profile.label.trim().slice(0, 2).toUpperCase();
    header.append(element('div', 'avatar', initials), identity);
    node.append(header);
    const badges = element('div', 'badges');
    if (profile.plan && profile.plan !== 'unknown') badges.append(element('span', 'badge', profile.plan.toUpperCase()));
    if (profile.active) badges.append(element('span', 'badge active-label', state.pendingReload ? 'Chờ tải lại' : 'Đang chọn'));
    node.append(badges);

    const limits = profile.limits;
    let buckets = Object.entries(limits?.rateLimitsByLimitId || {}).filter(([, value]) => value);
    if (!buckets.length && limits?.rateLimits) buckets = [[limits.rateLimits.limitId || 'codex', limits.rateLimits]];
    if (!buckets.length) node.append(element('p', 'muted', state.busy ? 'Đang lấy quota…' : 'Chưa có dữ liệu quota.'));
    for (const [id, bucket] of buckets) {
      const group = element('div', 'quota');
      group.append(element('div', 'bucket-name', bucket.limitName || id));
      for (const window of [quotaWindow(bucket.primary, 'Chu kỳ chính'), quotaWindow(bucket.secondary, 'Chu kỳ phụ')]) {
        if (window) group.append(window);
      }
      if (!bucket.primary && !bucket.secondary) group.append(element('p', 'muted', 'Máy chủ chưa trả về hạn mức theo chu kỳ.'));
      if (bucket.credits) {
        const credits = bucket.credits;
        group.append(stat('Credits', credits.unlimited ? 'Không giới hạn' : credits.balance ?? (credits.hasCredits ? 'Có credits' : 'Không còn credits')));
      }
      if (bucket.rateLimitReachedType || bucket.spendControlReached) group.append(element('p', 'stale', 'Máy chủ báo đã chạm giới hạn sử dụng.'));
      node.append(group);
    }
    if (limits?.ordinaryUsageAllowed === false) node.append(element('p', 'stale', 'Máy chủ đang tạm chặn lượt sử dụng trong gói.'));
    if (profile.tokens?.summary) {
      const stats = element('div', 'stats');
      stats.append(stat('Tổng token đã sử dụng', formatNumber(profile.tokens.summary.lifetimeTokens)));
      stats.append(stat('Token / ngày cao nhất', formatNumber(profile.tokens.summary.peakDailyTokens)));
      node.append(stats);
    } else if (profile.usageUnavailable) node.append(element('p', 'muted', 'Máy chủ hoặc bản Codex này chưa cung cấp thống kê token.'));
    if (profile.error) node.append(element('div', 'banner error', profile.error));
    const stale = profile.error || (profile.updatedAt && Date.now() - profile.updatedAt > state.intervalSeconds * 2500);
    node.append(element('div', `updated${stale ? ' stale' : ''}`, profile.updatedAt
      ? `${stale ? 'Dữ liệu cũ · ' : 'Cập nhật '}${new Date(profile.updatedAt).toLocaleTimeString('vi-VN')}`
      : 'Chưa cập nhật'));
    const actions = element('div', 'actions');
    const use = button(profile.active && !state.pendingReload ? 'Đang chọn' : 'Dùng & tải lại', 'switch', profile.id, 'primary');
    if (profile.active && !state.pendingReload) use.disabled = true;
    actions.append(use, button('Đổi tên', 'rename', profile.id), button('Đăng nhập lại', 'relogin', profile.id), button('Xóa', 'remove', profile.id));
    node.append(actions);
    return node;
  }

  function render() {
    byId('count').textContent = `${state.profiles.length} / 5`;
    byId('schedule').textContent = state.busy ? 'Đang cập nhật tài khoản…' : state.autoRefresh ? `Tự cập nhật mỗi ${state.intervalSeconds} giây` : 'Tự cập nhật đang tắt';
    byId('activity').className = `dot${state.busy ? ' busy' : state.autoRefresh ? '' : ' paused'}`;
    byId('error').hidden = !state.error;
    byId('error').textContent = state.error || '';
    byId('reload').hidden = !state.pendingReload;
    byId('empty').hidden = state.profiles.length > 0;
    byId('capture').hidden = state.profiles.length === 0;
    byId('profiles').replaceChildren(...state.profiles.map(card));
    for (const control of document.querySelectorAll('button[data-action]')) {
      if (!control.closest('.card')) control.disabled = state.busy && !['settings', 'reload'].includes(control.dataset.action);
    }
    byId('add').disabled = state.busy || state.profiles.length >= 5;
  }

  document.addEventListener('click', event => {
    const control = event.target.closest('button[data-action]');
    if (control && !control.disabled) vscode.postMessage({ action: control.dataset.action, id: control.dataset.id });
  });
  window.addEventListener('message', event => { if (event.data?.type === 'state') { state = event.data.state; render(); } });
  vscode.postMessage({ action: 'ready' });
})();
