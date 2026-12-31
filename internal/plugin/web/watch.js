"use strict";
let watchState = null;
const watchExpanded = new Set();
const watchBusy = () => watchState?.channels.some(c => c.entries.some(e => e.running));
const watchPaused = () => watchState.budget === 0 || watchState.spent >= watchState.budget;

function setWatch(state) {
  if (!state) resetArchive();
  watchState = state && Number.isInteger(state.revision) ? {
    ...state, channels: (state.channels || []).map(c => ({ ...c, entries: c.entries || [] })),
  } : null;
  const ids = new Set(watchState?.channels.flatMap(c => c.entries.map(e => e.id)));
  for (const id of watchExpanded) if (!ids.has(id)) watchExpanded.delete(id);
}

function watchHost(base) {
  try { return new URL(base).host; } catch (_) { return "地址无效"; }
}

function watchButton(action, label, blocked = false) {
  return `<button class="btn ${action === "run" ? "" : "ghost"}" type="button" data-watch="${action}" ${pending || blocked || (watchState.error && action !== "cancel") ? "disabled" : ""}>${label}</button>`;
}

function watchRow(c, e, accountBlocked) {
  const open = watchExpanded.has(e.id), records = e.fingerprints || [], last = records.at(-1);
  const api = c.kind === "api", running = e.running;
  const tags = [e.effort, api && (e.has_key ? `Key 已配置 · ×${e.multiplier ?? 1}` : "缺少 Key"), e.tg && "TG", e.streak > 0 && `连续异常 ${e.streak} 轮`, !e.enabled && "已停用"];
  const auto = e.auto, busy = e.mode === "schedule-busy", lane = busy ? auto?.busy : auto?.idle;
  const scheduled = auto ? auto.idle.enabled || auto.busy.enabled : !!e.every;
  const paused = c.kind !== "oauth" && watchPaused();
  const schedule = !e.enabled ? "已停用" : !scheduled ? "仅手动" : paused ? "预算暂停" : !auto ? `每 ${e.every} 小时` :
    `${busy ? "有流量" : "闲时"} · ${lane.enabled ? lane.minutes + " 分钟" : "已关"}`;
  if (auto) {
    for (const [title, setting] of [["闲时", auto.idle], ["有流量", auto.busy]]) {
      if (setting.enabled) tags.push(`${title}每 ${setting.minutes} 分钟`);
    }
    if (auto.target.auth_id && !credentials.some(a => a.id === auto.target.auth_id)) tags.push("流量凭据已移除");
  }
  return `<div class="row ${open ? "open" : ""}" data-entry="${esc(e.id)}"><div class="list-row row-main">
    <div class="credential"><button type="button" class="toggle" aria-expanded="${open}">${icon("chevron-right", "chev")}<span class="entry-model fingerprint-private">${esc(e.name || e.request_model || e.model)}</span></button>
      <div class="api-key mono">${esc(e.request_model || e.model)}${e.request_model && e.request_model !== e.model ? ` · 按 ${esc(e.model)} 判` : ""}</div>
      <div class="tags">${tags.filter(Boolean).map(t => `<span class="tag"><span>${esc(t)}</span></span>`).join("")}</div></div>
    <div class="latest">${running ? collectionOutcome(running) : fingerprintOutcome(last)}</div>
    <div class="row-meta"><div class="fingerprint-source">${esc(schedule)}${e.enabled && scheduled && e.next_run && !paused ? `<div>下次 ${esc(fmtTime(e.next_run, false))}</div>` : ""}<div>${esc(fingerprintSource(last))}</div></div>${listTime(e.last_run || last?.time)}
      <label class="switch"><input type="checkbox" role="switch" aria-label="启用此条目" ${e.enabled ? "checked" : ""} ${pending || running || watchState.error ? "disabled" : ""}></label></div>
    <div class="list-actions">${running ? watchButton("cancel", "停止", running.cancelling) : watchButton("run", "测试", !e.enabled || accountBlocked || (api && !e.has_key))}${watchButton("entry", "编辑", running)}${watchButton("delete_entry", "删除", running)}</div>
    </div>${open ? fingerprintHistory(e.id, e.id, [...records].reverse()) : ""}</div>`;
}

function watchChannel(c) {
  const api = c.kind === "api", account = credentials.find(a => a.id === c.auth_id);
  const blocked = !api && (!account || account.disabled || account.unavailable || account.running);
  const target = api ? watchHost(c.base_url) : account?.email || account?.name || (account ? account.id : "账号已移除");
  return `<section class="card fingerprint-channel" data-channel="${esc(c.id)}">
    <div class="section-head channel-head"><h2 class="fingerprint-private">${esc(c.name)}</h2><div class="channel-tags">
      <span class="tag">${icon(api ? "key" : "file-key")}<span>${watchKind(c.kind)}</span></span>
      <span class="tag fingerprint-private"><span>${esc(target)}</span></span>${blocked && account ? `<span class="tag warn"><span>${account.running ? "账号测试中" : "账号不可用"}</span></span>` : ""}</div>
      <div class="list-actions">${watchButton("entry", "添加模型")}${watchButton("channel", "编辑渠道")}${watchButton("delete_channel", "删除渠道", c.entries.some(e => e.running))}</div></div>
    ${c.entries.length ? `<div class="list-head"><div>条目</div><div>最新结果</div><div>定时 / 来源</div><div>测试时间</div><div>启用</div><div></div></div>${c.entries.map(e => watchRow(c, e, blocked)).join("")}` : '<div class="empty">这个渠道还没有模型，点「添加模型」开始</div>'}</section>`;
}

function renderWatch() {
  $("watch").hidden = !watchState;
  renderObservations();
  if (!watchState) {
    $("watch-rows").innerHTML = $("watch-stats").innerHTML = "";
    renderedLists.delete($("watch-rows"));
    return;
  }
  const { channels, spent, budget, telegram_configured, error } = watchState;
  const status = budget === 0 ? "API 定时已暂停" : watchPaused() ? "今日预算已用完" : "含已有巡检";
  $("watch-stats").innerHTML = `<span>${icon("wallet")}API 今日估算 <b class="mono">$${spent.toFixed(3)}</b> / $${budget} · ${status}</span><span>${icon("bell")}TG ${telegram_configured ? "已配置" : "未配置"}</span>${error ? `<span class="detail-warning" role="alert">${esc(error)}</span>` : ""}`;
  for (const b of document.querySelectorAll("#watch > .fingerprint-controls [data-watch]")) b.disabled = pending || !!error;
  renderList("watch", watchChannel, channels, "还没有独立渠道，点「添加渠道」开始。");
}

function watchEntryFields(e = {}) {
  return { name: e.name || "", model: e.model || "", request_model: e.request_model || "", effort: e.effort || "",
    every: e.every ?? 0, ...(e.auto ? {auto: e.auto} : {}), tg: !!e.tg, enabled: e.enabled ?? true, key: "", multiplier: e.multiplier ?? 1 };
}

function watchOptions(values, selected) {
  return values.map(([value, label]) => `<option value="${esc(value)}" ${value === selected ? "selected" : ""}>${esc(label)}</option>`).join("");
}

function watchKind(kind) {
  return {api: "独立 API", oauth: "CPA OAuth", provider: "CPA API"}[kind];
}

function watchAccounts(kind, selected) {
  const options = credentials.filter(a => a.provider !== "unknown" && (!kind || a.source === (kind === "oauth" ? "auth_files" : "ai_providers")))
    .map(a => [a.id, [a.provider_name || a.provider, a.prefix, a.email || a.name || a.id, a.disabled && "停用"].filter(Boolean).join(" · ")]);
  return watchOptions(options, selected);
}

function watchChannelForm(c) {
  const kind = c?.kind || "api";
  return `<label class="field"><span class="field-label">渠道名称</span><input id="watch-name" required pattern=".*\\S.*" value="${esc(c?.name || "")}"></label>
    ${c ? `<p class="meta">${kind === "api" ? "API · " + esc(watchHost(c.base_url)) : watchKind(kind)} · 仅可修改名称，换地址或账号请重建渠道。</p>` : `
    <label class="field"><span class="field-label">渠道类型</span><span class="native-select"><select id="watch-kind"><option value="api">独立 API</option><option value="oauth">CPA 里的 OAuth 账号</option><option value="provider">CPA 里的 API 凭据</option></select></span></label>
    <label class="field"><span class="field-label">API 地址</span><input id="watch-base" type="url" required placeholder="https://api.example.com/v1"><span class="field-label">使用公网 HTTPS 地址，独立 Key 不进入业务分流。</span></label>
    <label class="field" hidden><span class="field-label">CPA 账号</span><span class="native-select"><select id="watch-account" required disabled><option value="">请选择账号</option></select></span></label>`}`;
}

function watchPlanForm(e, api) {
  const plan = e.auto || { idle: {enabled: !!e.every, minutes: e.every * 60 || 180}, busy: {enabled: !!e.every, minutes: e.every * 60 || 30}, window: 10, target: {} };
  if (!e.auto && api) plan.busy.enabled = false;
  const lane = (id, label) => `<div class="watch-lane"><label class="switch"><input id="watch-${id}" type="checkbox" role="switch" ${plan[id].enabled ? "checked" : ""}>${label}</label>
    <label class="field"><span class="field-label">间隔（分钟）</span><input required type="number" min="5" max="10080" id="watch-${id}-minutes" value="${esc(plan[id].minutes)}"></label></div>`;
  return `<section class="watch-plan"><h3>自动跑指纹</h3><div class="watch-pair">${lane("idle", "闲时指纹")}${lane("busy", "有流量时指纹")}</div>
    ${api ? `<label class="field"><span class="field-label">关联 CPA 业务凭据</span><span class="native-select"><select id="watch-traffic"><option value="">不关联 · 始终按闲时</option>${watchAccounts(null, plan.target.auth_id)}</select></span></label>` : ""}
    <div class="watch-pair"><label class="field"><span class="field-label">业务模型名</span><input id="watch-traffic-model" list="watch-models" value="${esc(plan.target.model || "")}" placeholder="默认同请求模型"></label>
    <label class="field"><span class="field-label">流量窗口（分钟）</span><input required type="number" min="1" max="1440" id="watch-window" value="${esc(plan.window)}"></label></div>
    <p class="meta">窗口内该凭据和模型有成功的业务请求时用「有流量时」设置，否则用「闲时」设置。两项都关则只手动测试。</p></section>`;
}

function watchEntryForm(c, entry, creating = false) {
  const e = watchEntryFields(entry || {}), api = c.kind === "api";
  const models = FINGERPRINT_CONFIG.models.map(m => [m, m]);
  const efforts = [["", "不指定"], ...["none", "minimal", "low", "medium", "high", "xhigh"].map(v => [v, v])];
  return `${creating ? "<h3>首个测试模型</h3>" : `<div class="meta fingerprint-private">${esc(c.name)} · ${api ? esc(watchHost(c.base_url)) : watchKind(c.kind)}</div>`}
    ${creating ? "" : `<label class="field"><span class="field-label">条目名称</span><input id="watch-name" value="${esc(e.name)}" placeholder="默认使用模型名"></label>`}
    ${c.kind !== "oauth" ? `<div class="watch-pair">${api ? `<label class="field"><span class="field-label">独立 Key</span><input type="password" id="watch-key" maxlength="4096" autocomplete="new-password" ${entry?.has_key ? 'placeholder="已配置，留空沿用"' : "required"}></label>` : ""}
      <label class="field"><span class="field-label">估算计费倍率</span><input id="watch-multiplier" type="number" required min="0" max="1000" step="any" value="${esc(e.multiplier)}"></label></div>` : ""}
    <div class="watch-pair"><label class="field"><span class="field-label">参考模型</span><span class="native-select"><select required id="watch-model"><option value="">请选择参考模型</option>${watchOptions(models, e.model)}</select></span></label>
      <label class="field"><span class="field-label">请求用的模型名</span><input id="watch-request" value="${esc(e.request_model)}" placeholder="留空使用参考模型名"></label></div>
    <label class="field"><span class="field-label">推理强度</span><span class="native-select"><select id="watch-effort">${watchOptions(efforts, e.effort)}</select></span></label>
    <datalist id="watch-models">${watchOptions((catalogCache.models?.ids || []).map(id => [id, id]))}</datalist>
    ${watchPlanForm(e, api)}
    <label class="switch"><input type="checkbox" role="switch" id="watch-enabled" ${e.enabled ? "checked" : ""}>启用条目</label>
    <label class="switch"><input type="checkbox" role="switch" id="watch-tg" ${e.tg ? "checked" : watchState.telegram_configured ? "" : "disabled"}>TG 通知${watchState.telegram_configured ? "（定时测试连续两轮异常时推送一次）" : "（服务端尚未配置）"}</label>`;
}

function watchPayload(action, c, e) {
  const value = id => $("watch-" + id).value.trim();
  if (action === "observe") return observationPayload();
  if (action === "budget") return { action, budget: Number(value("budget")) };
  const body = { action, channel_id: c?.id || "" };
  if (action === "channel") {
    const kind = c?.kind || value("kind");
    body.channel = { name: value("name"), kind, base_url: c ? c.base_url || "" : kind === "api" ? value("base") : "",
      auth_id: c ? c.auth_id || "" : kind === "oauth" ? value("account") : "" };
    if (!c && kind === "api") {
      const url = new URL(body.channel.base_url);
      if (url.protocol !== "https:" || url.username || url.password || /[?#\\]/.test(body.channel.base_url)) throw new Error();
    }
    if (!c) body.action = "create";
  } else if (action !== "delete_channel") {
    body.entry_id = e?.id || "";
  }
  if (body.action === "create" || action === "entry") {
    const kind = c?.kind || body.channel.kind, api = kind === "api";
    const lane = id => ({enabled: $("watch-" + id).checked, minutes: Number(value(id + "-minutes"))});
    const auto = {idle: lane("idle"), busy: lane("busy"), window: Number(value("window")), target: {auth_id: api ? value("traffic") : "", model: value("traffic-model")}};
    if (api && auto.busy.enabled && !auto.target.auth_id) throw new Error("有流量时指纹需要关联 CPA 业务凭据。");
    body.entry = { name: c ? value("name") : "", model: value("model"), request_model: value("request"), effort: value("effort"),
      auto, enabled: $("watch-enabled").checked, tg: $("watch-tg").checked,
      key: api ? value("key") : "", multiplier: kind !== "oauth" ? Number(value("multiplier")) : 1 };
    if ((api && ((!body.entry.key && !e?.has_key) || /\s/.test(body.entry.key))) || body.entry.multiplier <= 0) throw new Error("请填写有效的 Key 和大于 0 的倍率。");
  }
  return body;
}

function watchError(message) {
  $("watch-error").textContent = message;
  $("watch-error").hidden = !message;
}

function saveWatch(body, revision, dialog) {
  return update("独立渠道操作失败", async () => {
    try {
      const data = await api(BASE + "/watch", { method: "POST", body: { revision, ...body } });
      setWatch(data.watch);
      dialog?.close();
    } catch (err) {
      if (err instanceof AuthError) throw err;
      const conflict = body.action === "run" ? "无法开始测试，请检查条目、账号和运行状态后重试。" : "配置已更新，请重新打开后操作。";
      const message = err.status === 409 ? conflict : `操作失败${err.status ? `（HTTP ${err.status}）` : ""}，请检查配置或刷新后重试。`;
      if (!dialog?.open) throw new Error(message);
      watchError(message);
    } finally {
      if (dialog) $("watch-save").disabled = false;
    }
  });
}

function openWatch(action, c, e) {
  const dialog = $("watch-dialog"), revision = watchState.revision, deleting = action.startsWith("delete_");
  const titles = { observe: "长会话观测设置", budget: "每日预算", channel: c ? "编辑渠道" : "添加渠道", entry: e ? "编辑模型与自动指纹" : "添加模型", delete_channel: "删除渠道", delete_entry: "删除条目" };
  $("watch-title").textContent = titles[action];
  watchError("");
  const save = $("watch-save");
  save.textContent = deleting ? "确认删除" : "保存";
  save.classList.toggle("danger", deleting);
  $("watch-fields").innerHTML = deleting ? `<p>确认删除「${esc(e ? e.name || e.model : c.name)}」${e ? "" : "及全部条目"}？相关独立历史将一并清除，无法恢复。不会删除 CPA 正式账号。</p>`
    : action === "budget" ? `<p>所有 API 定时测试（含已有巡检）共用每日预算。填 0 暂停 API 定时测试。手动测试和 OAuth 账号不受此限制。</p><label class="field"><span class="field-label">美元 / 天</span><input id="watch-budget" type="number" required min="0" max="100000" step="any" value="${esc(watchState.budget)}"></label>`
    : action === "observe" ? observationForm()
    : action === "channel" ? watchChannelForm(c) + (c ? "" : `<div id="watch-first">${watchEntryForm({kind:"api"}, null, true)}</div>`) : watchEntryForm(c, e);
  if (action === "observe") bindObservationForm();
  if (action === "channel" && !c) $("watch-kind").onchange = () => {
    const kind = $("watch-kind").value, api = kind === "api";
    $("watch-account").innerHTML = `<option value="">请选择凭据</option>` + watchAccounts(kind);
    $("watch-first").innerHTML = watchEntryForm({kind}, null, true);
    $("watch-name").required = api;
    $("watch-name").placeholder = api ? "" : "默认使用账号名称";
    $("watch-base").closest("label").hidden = $("watch-base").disabled = !api;
    $("watch-account").closest("label").hidden = $("watch-account").disabled = api;
  };
  $("watch-form").onsubmit = event => {
    event.preventDefault();
    if (pending) return;
    let body;
    try { body = watchPayload(action, c, e); } catch (err) {
      return watchError(err instanceof TypeError || !err.message ? "请填写不含凭据、查询参数或片段的 HTTPS 地址。" : err.message);
    }
    save.disabled = true;
    saveWatch(body, revision, dialog);
  };
  dialog.showModal();
}

function initializeWatch() {
  $("observe-toggle").onclick = () => {
    const box = $("observe-results");
    box.hidden = !box.hidden;
    renderObservations();
  };
  $("observe-session").onchange = renderObservations;
  $("observe-search").onclick = () => queryArchive();
  $("observe-next").onclick = () => queryArchive(true);
  $("observe-reset").onclick = () => { resetArchive(); renderObservations(); };
  $("observe-body").onclick = event => {
    const record = event.target.closest("[data-cache-record]")?.dataset.cacheRecord;
    if (record) {
      switchTab("cache");
      return cacheTab.openDiffDrawer(record);
    }
    const id = event.target.closest("[data-session]")?.dataset.session;
    if (!id) return;
    $("observe-id").value = id;
    queryArchive();
  };
  const dialog = $("watch-dialog");
  for (const id of ["watch-close", "watch-cancel"]) $(id).onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    $("watch-fields").replaceChildren();
    $("watch-form").onsubmit = null;
  });
  $("watch").addEventListener("click", event => {
    const target = event.target;
    if (!watchState || target.closest("label")) return;
    const detail = target.closest("[data-fingerprint-detail]")?.dataset;
    if (detail) return openResultDetail("fingerprint", detail.fingerprintCredential, detail.fingerprintDetail, showFingerprintDetail);
    const c = watchState.channels.find(c => c.id === target.closest("[data-channel]")?.dataset.channel);
    const e = c?.entries.find(e => e.id === target.closest("[data-entry]")?.dataset.entry);
    const action = target.closest("[data-watch]")?.dataset.watch;
    if (action && !pending) {
      if (action === "cancel") return update("停止测试失败", () => api(BASE + "/cancel", { method: "POST", body: { credential_ids: [e.id] } }));
      if (action === "run") return saveWatch(watchPayload(action, c, e), watchState.revision);
      return openWatch(action, c, e);
    }
    if (e && target.closest(".row-main")) {
      watchExpanded.has(e.id) ? watchExpanded.delete(e.id) : watchExpanded.add(e.id);
      renderFingerprint();
    }
  });
  $("watch-rows").addEventListener("change", event => {
    const input = event.target;
    if (input.type !== "checkbox" || pending) return;
    const c = watchState.channels.find(c => c.id === input.closest("[data-channel]").dataset.channel);
    const e = c.entries.find(e => e.id === input.closest("[data-entry]").dataset.entry);
    const entry = { ...watchEntryFields(e), enabled: input.checked };
    saveWatch({ action: "entry", channel_id: c.id, entry_id: e.id, entry }, watchState.revision);
  });
}
