"use strict";
const FINGERPRINT_CONFIG = /*FINGERPRINT_CONFIG*/{};
const fingerprintSelected = new Set();
const fingerprintExpanded = new Set();
const fullFingerprintHistory = new Set();
const FINGERPRINT_PREVIEW = 3;
let patrolStatus = null;
const VERDICT_TEXT = { match: "一致", close: "分不开", not_model: "不像模型", invalid: "无效" };
const LANGUAGE_TEXT = { zh: "中文", en: "英语", ja: "日语", ko: "韩语", fr: "法语", ru: "俄语", de: "德语", es: "西语", pt: "葡语", it: "意语", vi: "越南语" };

// Each sample's verdict as text, e.g. 一致 · gpt-6-luna · 一致.
function fingerprintVerdictList(r) {
  let other = 0;
  return (r?.verdicts || []).map((v) => v === "other" ? (r.others?.[other++] || "其他") : VERDICT_TEXT[v] || v);
}
const fingerprintConcurrency = () => boundedInput("fingerprint-concurrency", FINGERPRINT_CONFIG.requests, FINGERPRINT_CONFIG.requests);

// The candidate a model name stands for, as fingerprintModelID compares them on the server.
function fingerprintModelID(model) {
  const id = String(model || "").trim().toLowerCase().split("/").pop();
  return Object.hasOwn(FINGERPRINT_CONFIG.aliases, id) ? FINGERPRINT_CONFIG.aliases[id] : id;
}

function fingerprintComparison(r) {
  const a = r?.attribution;
  if (!a || !["completed", "partial"].includes(r.status)) return { tone: "neutral", symbol: "chart", label: "" };
  if (a.decision === "not_model") return { tone: "warn", symbol: "circle-alert", label: "不像语言模型回答" };
  if (r.bank_built_at && r.bank_built_at === FINGERPRINT_CONFIG.builtAt && !FINGERPRINT_CONFIG.models.includes(fingerprintModelID(r.model))) {
    return { tone: "neutral", symbol: "chart", label: "测试模型未收录，仅供比较" };
  }
  return fingerprintModelID(r.model) === fingerprintModelID(a.prediction)
    ? { tone: "ok", symbol: "circle-check", label: "与测试模型一致" }
    : { tone: "warn", symbol: "shuffle", label: "与测试模型不一致" };
}

const FINGERPRINT_STATES = { failed: ["bad", "circle-x", "测试失败", "查看详情了解原因"], cancelled: ["neutral", "circle-pause", "测试已停止", ""], skipped: ["neutral", "ban", "已跳过", "此凭证不支持所选模型"] };

function fingerprintOutcome(r) {
  const a = r?.attribution, state = FINGERPRINT_STATES[r?.status];
  if (state || !a) {
    const [tone, symbol, title, detail] = state || ["idle", "fingerprint", "等待测试", ""];
    return resultOutcome({ tone, symbol, titleHTML: title, detailHTML: detail });
  }
  const { tone, symbol, label } = fingerprintComparison(r);
  if (a.decision === "not_model") return resultOutcome({ tone, symbol, titleHTML: label, detailHTML: "数字序列的变化方式与语言模型不同，未生成排名" });
  const probability = a.probability != null ? `<span class="fingerprint-probability mono">${fmtPercent(a.probability)}</span>` : "";
  return resultOutcome({
    tone, symbol,
    titleHTML: `<span class="fingerprint-prediction"><span>${esc(a.prediction_name || a.prediction || "—")}</span>${probability}</span>`,
    detailHTML: `${label}${r.status === "partial" ? " · 部分结果" : ""}${r.verdicts?.length ? ` · 逐条 ${esc(fingerprintVerdictList(r).join(" · "))}` : ""}`,
  });
}

// A provider can have several named key groups at one endpoint. The endpoint stays
// internal to the grouping key. Never print URL credentials, query strings or paths.
function fingerprintChannels(visible) {
  const channels = new Map();
  for (const a of visible) {
    const api = a.source === "ai_providers";
    const base = (a.base_url || "").trim().replace(/\/+$/, "");
    const id = JSON.stringify(api ? [a.source, a.provider, base] : [a.source, a.id]);
    if (!channels.has(id)) {
      let host = "";
      if (base) {
        try { host = new URL(/^https?:\/\//i.test(base) ? base : "https://" + base).host; } catch (_) {}
      }
      channels.set(id, { id, api, host, members: [] });
    }
    channels.get(id).members.push(a);
  }
  return [...channels.values()];
}

function fingerprintChannel({ api, host, members }) {
  const a = members[0], plan = credentialPlan(a);
  const title = api ? host || a.provider : a.email || a.name || a.id;
  const file = !api && a.name && a.name !== title ? `<span class="tag fingerprint-private"><span>${esc(a.name)}</span></span>` : "";
  const tags = api
    ? `<span class="tag">${icon("key")}<span>API 渠道 · ${esc(providerType(a))}</span></span><span class="tag"><span>${members.length} 个凭证</span></span>`
    : `<span class="tag">${icon("file-key")}<span>CPA · ${esc(a.provider)}</span></span>${plan ? `<span class="tag ${plan.badge ? "plan-" + plan.badge : ""}"><span>${esc(plan.label)}</span></span>` : ""}`;
  return `<section class="card fingerprint-channel">
    <div class="section-head channel-head"><h2 class="fingerprint-private">${esc(title)}</h2><div class="channel-tags">${tags}${file}</div></div>
    <div class="list-head"><div></div><div>条目</div><div>最新结果</div><div>最近来源</div><div>测试时间</div><div data-tip="开关作用于整个 CPA 凭证">启用</div><div></div></div>
    ${members.map(renderFingerprintRow).join("")}</section>`;
}

// A model entry is a view of CPA history, never a new credential or a stored schedule.
// The first row owns the credential controls and follows the batch model selector.
function fingerprintEntries(a) {
  const selected = $("fingerprint-model").value;
  const running = a.running?.test === "fingerprint" ? a.running : null;
  const entries = new Map();
  function entry(model) {
    const candidate = fingerprintModelID(model);
    if (!entries.has(candidate)) entries.set(candidate, {
      key: JSON.stringify([a.id, candidate]), model, candidate, records: [],
    });
    return entries.get(candidate);
  }
  if (selected) entry(selected);
  if (running) entry(running.model).progress = running;
  // The newest request name is the one offered for a repeat test.
  for (const r of [...(a.fingerprints || [])].reverse()) entry(r.model).records.push(r);
  if (!entries.size) entry("");
  return [...entries.values()];
}

function pruneFingerprintEntries() {
  if (!fingerprintExpanded.size) return;
  const keys = new Set(credentials.flatMap(a => fingerprintEntries(a).map(e => e.key)));
  for (const key of fingerprintExpanded) if (!keys.has(key)) fingerprintExpanded.delete(key);
}

const fingerprintSource = (r) => ({
  "schedule-idle": "闲时指纹", "schedule-busy": "有流量时指纹",
  manual: "手动", schedule: "定时", "patrol-probe": "巡检·备选", "patrol-busy": "巡检·有流量时", "patrol-idle": "巡检·空闲定时",
})[r?.source] || r?.source || "";

function fingerprintHistory(key, credentialID, records) {
  const more = records.length > FINGERPRINT_PREVIEW;
  const full = more && fullFingerprintHistory.has(key);
  const visible = full ? records : records.slice(0, FINGERPRINT_PREVIEW);
  const cards = visible.map(r => historyEntry("fingerprint", credentialID, r, fingerprintOutcome(r),
    r.source ? `<span class="tag"><span>${esc(fingerprintSource(r))}</span></span>` : "")).join("");
  if (!more) return historyPanel(cards);
  const toggle = `<button type="button" class="btn ghost" data-history-toggle="${esc(key)}" aria-expanded="${full}">${full ? "收起历史" : `展开更早的 ${records.length - FINGERPRINT_PREVIEW} 条`}${icon("chevron-right", "chev")}</button>`;
  return historyPanel(cards + (full ? toggle : ""), `历史记录 · 共 ${records.length} 条${toggle}`);
}

function renderFingerprintRow(a) {
  return fingerprintEntries(a).map((entry, i) => fingerprintEntryHTML(a, entry, i === 0)).join("");
}

function fingerprintEntryHTML(a, { key, model, candidate, records, progress }, primary) {
  const api = a.source === "ai_providers", open = fingerprintExpanded.has(key), last = records[0];
  const request = progress?.model || model;
  const name = api && (a.provider_name || a.prefix);
  const alias = candidate && candidate !== request ? `按 ${candidate} 判` : "";
  const subtitle = api
    ? `${name && request ? esc(request) + " · " : ""}<span class="fingerprint-private">${esc(a.name || a.id)}</span>`
    : esc(alias);
  const tags = [
    `<span class="tag"><span>P${esc(a.priority ?? 0)}</span></span>`,
    api && a.prefix && a.prefix !== name && `<span class="tag fingerprint-private"><span>${esc(a.prefix)}</span></span>`,
    !progress && last?.effort && `<span class="tag" data-tip="上次推理强度"><span>${esc(last.effort)}</span></span>`,
    a.disabled && '<span class="tag warn"><span>已停用</span></span>',
    a.unavailable && `<span class="tag warn" data-tip="${esc(unavailableReason(a))}"><span>不可用</span></span>`,
  ].filter(Boolean).join("");
  const select = primary ? `<label class="select-cell"><input type="checkbox" data-fingerprint-select="${esc(a.id)}" aria-label="选择此凭证" ${fingerprintSelected.has(a.id) ? "checked" : ""} ${disabledFor(runBlocker("fingerprint", a))}></label>` : '<span class="select-cell"></span>';
  let button;
  if (progress || primary) {
    button = collectionButton("fingerprint", a, progress, "测试");
  } else {
    const reason = runBlocker("fingerprint", a) || (!catalogCache.models?.ids.includes(model) || /[()]/.test(model) ? "此历史模型不在当前可测试列表中" : "");
    button = `<button class="btn ghost" type="button" data-fingerprint-run="${esc(a.id)}" data-fingerprint-model="${esc(model)}" ${reason ? disabledFor(reason) : `data-tip="使用当前并发复测 ${esc(model)}"`}>${icon("repeat")}复测</button>`;
  }
  const source = progress ? "进行中" : fingerprintSource(last) || "—";
  return `<div class="row ${open ? "open" : ""}"><div class="list-row row-main" data-row="${esc(key)}">
    ${select}<div class="credential">
      <button class="toggle" type="button" aria-expanded="${open}">${icon("chevron-right", "chev")}<span class="${name ? "name" : "entry-model"}">${esc(name || request || "未选择模型")}</span></button>
      ${subtitle ? `<div class="api-key mono">${subtitle}</div>` : ""}
      <div class="tags">${tags}</div>
    </div>
    <div class="latest">${progress ? collectionOutcome(progress) : fingerprintOutcome(last)}</div>
    <div class="row-meta"><div class="fingerprint-source">${esc(source)}${last && last.model !== request && !progress ? `<div class="meta mono">${esc(last.model)}</div>` : ""}</div>
      ${listTime(!progress && last?.time)}${primary ? credentialSwitch(a, "disabled") : '<span class="switch-placeholder"></span>'}</div>
    ${button}</div>${open ? fingerprintHistory(key, a.id, records) : ""}</div>`;
}

function renderPatrol() {
  const p = patrolStatus, c = p?.config, box = $("fingerprint-patrol"), toggle = $("fingerprint-patrol-toggle");
  const bank = (p?.bank_built_at || FINGERPRINT_CONFIG.builtAt || "").slice(0, 10);
  const stats = [`<span>${icon("fingerprint")}参考库 ${esc(bank)} · ${FINGERPRINT_CONFIG.models.length} 个模型</span>`];
  const money = (value, digits) => Number.isFinite(value) ? "$" + value.toFixed(digits) : "—";
  if (c && !watchState) {
    const budget = c.daily_budget_usd === 0 ? "不限额" : money(c.daily_budget_usd, 2);
    const state = p.config_error ? "配置有误" : c.enabled == null ? "状态未知" : !c.enabled ? "未开启" : c.daily_budget_usd > 0 && p.spent_usd >= c.daily_budget_usd ? "预算已用完" : "已开启";
    stats.unshift(`<span data-tip="仅统计巡检估算费用，按北京时间每日重置">${icon("wallet")}今日估算 <b class="mono">${money(p.spent_usd, 3)}</b> / ${budget}</span>`,
      `<span>${icon("clock")}定时巡检 · ${state}</span>`);
    if (typeof p.telegram_configured === "boolean") stats.push(`<span>${icon("bell")}TG ${p.telegram_configured ? "已配置" : "未配置"}</span>`);
    if (p.last_error) stats.push('<span class="detail-warning">巡检异常</span>');
  } else if (c) {
    const state = p.config_error ? "配置有误" : !c.enabled ? "未开启" : watchPaused() ? "预算暂停" : "已开启";
    stats.unshift(`<span>${icon("clock")}定时巡检 · ${state}</span>`);
    if (p.last_error) stats.push('<span class="detail-warning">巡检异常</span>');
  } else {
    stats.push(`<span>${icon("clock")}${loadController && !credentials.length ? "正在读取巡检状态…" : "巡检状态不可用"}</span>`);
  }
  const overview = $("fingerprint-stats");
  if (overview.innerHTML !== stats.join("")) overview.innerHTML = stats.join("");
  toggle.hidden = !c;
  if (!c) {
    toggle.setAttribute("aria-expanded", "false");
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const names = new Map(credentials.map((a) => [a.id, a.name]));
  const lane = { busy: "有流量时", idle: "空闲定时", probe: "备选" };
  const minutes = ns => ns > 0 ? Math.round(ns / 6e10) + " 分钟" : "—";
  const rows = (p.rounds || []).slice(-12).reverse().map((r) => `<tr><td class="mono">${esc(fmtTime(r.time))}</td><td class="fingerprint-private">${esc([r.name || r.credential, r.group, r.prefix].filter(Boolean).join(" · "))}</td><td>${esc(lane[r.lane] || r.lane)}</td>
    <td>${esc(fingerprintVerdictList(r).join(" · ") || r.status)}</td><td class="mono">${esc((r.reasoning_tokens || []).join(" / "))}</td><td class="mono">${money(r.cost_usd, 4)}</td></tr>`).join("");
  const busy = (p.busy_credentials || []).map((id) => names.get(id) || id);
  const html = `<p class="meta patrol-line">巡检模型 ${c.model ? esc(modelName(c)) : "—"} · 空闲每 ${minutes(c.idle_interval)} · 有流量时每 ${minutes(c.busy_interval)} · 备选每 ${minutes(c.probe_interval)}</p>
    <p class="meta patrol-line">正在有流量：${busy.length ? `<span class="fingerprint-private">${esc(busy.join("、"))}</span>` : "无"}${p.last_idle_run ? ` · 上次空闲巡检 ${esc(fmtTime(p.last_idle_run))}` : ""}${p.last_probe_run ? ` · 上次备选巡检 ${esc(fmtTime(p.last_probe_run))}` : ""}</p>
    ${p.config_error ? `<p class="detail-warning fingerprint-private">配置有误，巡检已停用：${esc(p.config_error)}</p>` : ""}${p.last_error ? `<p class="detail-warning fingerprint-private">${esc(p.last_error)}</p>` : ""}
    ${rows ? `<div class="patrol-table"><table><thead><tr><th>时间</th><th>凭证</th><th>时段</th><th>逐条结果</th><th>思考 token</th><th>估算</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="meta patrol-line">还没有巡检记录</p>`}`;
  if (box.innerHTML !== html) box.innerHTML = html;
}

function renderFingerprint() {
  for (const key of fullFingerprintHistory) {
    if (!fingerprintExpanded.has(key) && !watchExpanded.has(key)) fullFingerprintHistory.delete(key);
  }
  renderWatch();
  renderPatrol();
  renderSelection("fingerprint", fingerprintSelected, "测试");
  const targets = batchCredentials(fingerprintSelected, "fingerprint");
  const n = FINGERPRINT_CONFIG.requests, model = $("fingerprint-model").value;
  const unknown = model && !FINGERPRINT_CONFIG.models.includes(fingerprintModelID(model));
  $("fingerprint-cost").textContent = `每个凭证 ${n} 次请求，失败或数字不足时重试${targets.length ? ` · 批量共 ${n * targets.length} 次` : ""}${unknown ? " · 此模型不在参考库中，仅供比较" : ""}`;
  $("fingerprint-clear").disabled = pending || !credentials.some((a) => a.fingerprints.length);
  renderList("fingerprint", fingerprintChannel, fingerprintChannels(visibleCredentials("fingerprint")));
}

function runFingerprint(body, model = $("fingerprint-model").value) {
  if (!$("fingerprint-toolbar").reportValidity()) return;
  return startTest("fingerprint", { ...body, model, concurrency: fingerprintConcurrency() });
}

function fingerprintResultHTML(r) {
  const a = r.attribution, comparison = fingerprintComparison(r), scored = Number.isFinite(a.probability);
  if (a.decision === "not_model") return `${fingerprintOutcome(r)}<p class="detail-note">评分会检查相邻数字的变化，以及最多相隔三位的数字有多接近。程序生成、排序或打乱顺序的数字可能触发这项判定。</p>`;
  return `<dl class="fingerprint-summary ${comparison.tone}"><div><dt>${comparison.label ? `${icon(comparison.symbol)}${comparison.label}` : "最接近的模型"}</dt><dd class="mono">${esc(a.prediction_name || a.prediction || "—")}${scored ? `<small>${fmtPercent(a.probability)}</small>` : ""}</dd></div><div><dt>模型家族</dt><dd>${esc(a.family_prediction_name || "—")}</dd></div><div><dt>有效回答</dt><dd class="mono">${esc(a.used_outputs ?? "—")} / ${FINGERPRINT_CONFIG.requests}</dd></div></dl>
    <div class="fingerprint-heading"><h3>候选模型排行</h3><span class="meta">${scored ? "归因概率" : "有效回答不足三条，不计算归因概率"}</span></div>
    <div class="fingerprint-ranking">${(a.results || []).map((c, i) => `<div class="fingerprint-rank"><span class="meta mono">${String(i + 1).padStart(2, "0")}</span><span class="mono fingerprint-rank-name">${esc(c.display_name || c.model)}</span><div class="fingerprint-bar" aria-hidden="true"><span style="width:${Number.isFinite(c.probability) ? Math.max(0, Math.min(100, c.probability * 100)) : 0}%"></span></div><span class="mono">${fmtPercent(c.probability)}</span></div>`).join("")}</div>`;
}

const fingerprintSamplePart = (label, text, mono = false) => `<div class="fingerprint-sample-part"><div class="meta">${label}</div><pre${mono ? ' class="mono"' : ""}>${esc(text)}</pre></div>`;

function showFingerprintDetail(r) {
  const samples = r.samples || [];
  const sampleEntries = samples.map((s, i) => `<details class="fingerprint-sample">
    <summary>${icon("chevron-right", "chev")}挑战 ${i + 1}<span class="meta">${LANGUAGE_TEXT[s.language] || esc(s.language || "")}${s.language ? " · " : ""}${esc(s.parsed_numbers ?? "—")} / ${esc(s.expected_count ?? "—")} 个数字${s.usage?.reasoning_tokens != null ? ` · 思考 ${esc(s.usage.reasoning_tokens)} token` : ""}${s.attempts > 1 ? ` · 重试 ${s.attempts - 1} 次` : ""}</span>${s.verdict ? `<span class="verdict ${s.verdict.kind === "match" ? "ok" : s.verdict.kind === "other" ? "bad" : "err"}">${esc(s.verdict.kind === "other" ? s.verdict.top_name || s.verdict.top || "其他" : VERDICT_TEXT[s.verdict.kind] || s.verdict.kind)}</span>` : `<span class="verdict ${s.accepted ? "ok" : "err"}">${s.accepted ? "有效" : "未计入"}</span>`}</summary>
    ${s.verdict?.top ? `<p class="detail-note">最接近 ${esc(s.verdict.top_name || s.verdict.top)}${s.verdict.expected_rank ? ` · 测试模型第 ${esc(s.verdict.expected_rank)} 名` : ""}${s.verdict.margin > 0 ? ` · 相差 ${Number(s.verdict.margin).toFixed(3)} 分` : ""}</p>` : ""}
    ${s.verdict?.error ? `<p class="detail-warning">${esc(s.verdict.error)}</p>` : ""}
    ${s.instructions ? fingerprintSamplePart("开发者指令", s.instructions) : ""}${fingerprintSamplePart("提示词", s.prompt)}${s.text ? fingerprintSamplePart("回答", s.text, true) : ""}${s.error ? `<p class="detail-warning">${esc(s.error)}</p>` : ""}
  </details>`).join("");
  const source = fingerprintSource(r);
  const style = { codex: "Codex 样式", workbench: "工作台样式" }[r.style] || r.style;
  const meta = [
    modelName(r), fmtTime(r.time), r.concurrency && `并发 ${r.concurrency}`, source, style,
    r.bank_built_at && "参考库 " + r.bank_built_at.slice(0, 10),
  ].filter(Boolean);
  const attempts = samples.every(s => Number.isInteger(s.attempts)) ? samples.reduce((n, s) => n + s.attempts, 0) : null;
  const note = { partial: "部分结果", cancelled: "测试已停止", failed: "测试失败" }[r.status];
  $("fingerprint-detail-body").innerHTML = `<div class="result-dialog-meta"><div>${meta.map(esc).join(" · ")}</div><div class="metrics">${metrics(r)}</div></div>
    ${r.attribution && note ? `<p class="detail-note">${esc(note)}</p>` : ""}
    ${r.attribution ? fingerprintResultHTML(r) : fingerprintOutcome(r)}
    ${r.error ? `<p class="detail-note detail-warning">${esc(r.error)}</p>` : ""}
    ${samples.length ? `<div class="fingerprint-heading"><h3>挑战记录</h3><span class="meta">${attempts == null ? "" : attempts + " 次请求"}</span></div>${sampleEntries}` : ""}`;
}

function initializeFingerprint() {
  $("fingerprint-concurrency").max = FINGERPRINT_CONFIG.requests;
  $("fingerprint-concurrency").value = preference("fingerprint-concurrency", FINGERPRINT_CONFIG.requests);
  $("fingerprint-concurrency").value = fingerprintConcurrency();
  $("fingerprint-patrol-toggle").addEventListener("click", () => {
    const panel = $("fingerprint-patrol");
    panel.hidden = !panel.hidden;
    $("fingerprint-patrol-toggle").setAttribute("aria-expanded", !panel.hidden);
  });
  $("fingerprint-panel").addEventListener("click", event => {
    const button = event.target.closest("[data-history-toggle]");
    if (!button) return;
    const key = button.dataset.historyToggle, panel = button.closest(".history-panel");
    const closing = fullFingerprintHistory.delete(key);
    if (!closing) fullFingerprintHistory.add(key);
    renderFingerprint();
    if (closing) panel.querySelector("[data-history-toggle]").focus();
  });
  $("fingerprint-model").addEventListener("change", renderFingerprint);
  $("fingerprint-concurrency").addEventListener("change", () => { $("fingerprint-concurrency").value = fingerprintConcurrency(); });
  bindTestActions({ test: "fingerprint", expanded: fingerprintExpanded, renderRows: renderFingerprint, run: runFingerprint, showDetail: showFingerprintDetail });
}
