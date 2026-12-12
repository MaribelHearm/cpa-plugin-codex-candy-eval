"use strict";
const FINGERPRINT_CONFIG = /*FINGERPRINT_CONFIG*/{};
const fingerprintSelected = new Set();
const fingerprintExpanded = new Set();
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
    titleHTML: `<span class="fingerprint-prediction"><span>${esc(a.prediction_name)}</span>${probability}</span>`,
    detailHTML: `${label}${r.status === "partial" ? " · 部分结果" : ""}${r.verdicts?.length ? ` · 逐条 ${esc(fingerprintVerdictList(r).join(" · "))}` : ""}`,
  });
}

function renderFingerprintRow(a) {
  const records = a.fingerprints, last = records.at(-1), p = a.running?.test === "fingerprint" ? a.running : null;
  return credentialRow({
    test: "fingerprint", credential: a, selected: fingerprintSelected.has(a.id), open: fingerprintExpanded.has(a.id), selectable: runnable("fingerprint", a),
    button: collectionButton("fingerprint", a, p, "测试"), result: p ? collectionOutcome(p) : fingerprintOutcome(last), tested: !!(last || p),
    meta: `<div class="fingerprint-test-model mono">${esc(p?.model || last?.model || "—")}</div>${listTime(!p && last?.time)}`,
    history: () => [...records].reverse().map((r) => historyEntry("fingerprint", a.id, r, fingerprintOutcome(r))).join(""),
  });
}

function renderPatrol() {
  const p = patrolStatus, box = $("fingerprint-patrol");
  if (!p) { box.hidden = true; return; }
  box.hidden = false;
  const c = p.config || {}, names = new Map(credentials.map((a) => [a.id, a.name]));
  const lane = { busy: "有流量时", idle: "空闲定时" };
  const minutes = (ns) => Math.round((ns || 0) / 6e10);
  const rows = (p.rounds || []).slice(-12).reverse().map((r) => `<tr><td class="mono">${esc(fmtTime(r.time))}</td><td>${esc(r.name || r.credential)}${r.group ? `<span class="meta"> · ${esc(r.group)}</span>` : ""}</td><td>${lane[r.lane] || esc(r.lane)}</td>
    <td>${esc(fingerprintVerdictList(r).join(" · ") || r.status)}</td><td class="mono">${(r.reasoning_tokens || []).join(" / ")}</td><td class="mono">$${Number(r.cost_usd || 0).toFixed(4)}</td></tr>`).join("");
  const busy = (p.busy_credentials || []).map((id) => names.get(id) || id);
  box.innerHTML = `<div class="section-head"><h2>定时巡检</h2><span class="verdict ${c.enabled ? "ok" : "skip"}">${c.enabled ? "已开启" : "未开启"}</span></div>
    <p class="meta patrol-line">今日估算 $${Number(p.spent_usd || 0).toFixed(3)} / $${Number(c.daily_budget_usd || 0).toFixed(2)} · 空闲每 ${minutes(c.idle_interval)} 分钟 · 有流量时每 ${minutes(c.busy_interval)} 分钟 · 备选每 ${minutes(c.probe_interval)} 分钟 · 参考库 ${esc((p.bank_built_at || "").slice(0, 10))}${p.telegram_configured ? " · TG 已配置" : " · TG 未配置"}</p>
    <p class="meta patrol-line">正在有流量：${busy.length ? esc(busy.join("、")) : "无"}${p.last_idle_run ? ` · 上次空闲巡检 ${esc(fmtTime(p.last_idle_run))}` : ""}</p>
    ${p.config_error ? `<p class="detail-warning">配置有误，巡检已停用：${esc(p.config_error)}</p>` : ""}${p.last_error ? `<p class="detail-note">${esc(p.last_error)}</p>` : ""}
    ${rows ? `<div class="patrol-table"><table><thead><tr><th>时间</th><th>凭证</th><th>时段</th><th>逐条结果</th><th>思考 token</th><th>估算</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="meta patrol-line">还没有巡检记录</p>`}`;
}

function renderFingerprint() {
  renderPatrol();
  renderSelection("fingerprint", fingerprintSelected, "测试");
  const selected = selectedCredentials(fingerprintSelected).filter(availableCredential);
  $("fingerprint-cost").textContent = `每个凭证 ${FINGERPRINT_CONFIG.requests} 次请求（失败或数字不足时重试）${selected.length ? ` · 已选 ${selected.length} 个，共 ${FINGERPRINT_CONFIG.requests * selected.length} 次` : ""}`;
  $("fingerprint-clear").disabled = pending || !credentials.some((a) => a.fingerprints.length);
  renderList("fingerprint", renderFingerprintRow);
}

function runFingerprint(body) {
  if (!$("fingerprint-toolbar").reportValidity()) return;
  return startTest("fingerprint", { ...body, model: $("fingerprint-model").value, concurrency: fingerprintConcurrency() });
}

function fingerprintResultHTML(r) {
  const a = r.attribution, comparison = fingerprintComparison(r), scored = a.probability != null;
  if (a.decision === "not_model") return `${fingerprintOutcome(r)}<p class="detail-note">评分会检查相邻数字的变化，以及最多相隔三位的数字有多接近。程序生成、排序或打乱顺序的数字可能触发这项判定。</p>`;
  return `<dl class="fingerprint-summary ${comparison.tone}"><div><dt>${comparison.label ? `${icon(comparison.symbol)}${comparison.label}` : "最接近的模型"}</dt><dd class="mono">${esc(a.prediction_name)}${scored ? `<small>${fmtPercent(a.probability)}</small>` : ""}</dd></div><div><dt>模型家族</dt><dd>${esc(a.family_prediction_name)}</dd></div><div><dt>有效回答</dt><dd class="mono">${a.used_outputs} / ${FINGERPRINT_CONFIG.requests}</dd></div></dl>
    <div class="fingerprint-heading"><h3>候选模型排行</h3><span class="meta">${scored ? "归因概率" : "有效回答不足三条，不计算归因概率"}</span></div>
    <div class="fingerprint-ranking">${(a.results || []).map((c, i) => `<div class="fingerprint-rank"><span class="meta mono">${String(i + 1).padStart(2, "0")}</span><span class="mono fingerprint-rank-name">${esc(c.display_name)}</span><div class="fingerprint-bar" aria-hidden="true"><span style="width:${Math.max(0, Math.min(100, (c.probability || 0) * 100))}%"></span></div><span class="mono">${fmtPercent(c.probability)}</span></div>`).join("")}</div>`;
}

const fingerprintSamplePart = (label, text, mono = false) => `<div class="fingerprint-sample-part"><div class="meta">${label}</div><pre${mono ? ' class="mono"' : ""}>${esc(text)}</pre></div>`;

function showFingerprintDetail(r) {
  const samples = r.samples || [];
  const sampleEntries = samples.map((s, i) => `<details class="fingerprint-sample">
    <summary>${icon("chevron-right", "chev")}挑战 ${i + 1}<span class="meta">${LANGUAGE_TEXT[s.language] || esc(s.language || "")}${s.language ? " · " : ""}${s.parsed_numbers} / ${s.expected_count} 个数字${s.usage ? ` · 思考 ${s.usage.reasoning_tokens} token` : ""}${s.attempts > 1 ? ` · 重试 ${s.attempts - 1} 次` : ""}</span>${s.verdict ? `<span class="verdict ${s.verdict.kind === "match" ? "ok" : s.verdict.kind === "other" ? "bad" : "err"}">${esc(s.verdict.kind === "other" ? s.verdict.top_name : VERDICT_TEXT[s.verdict.kind] || s.verdict.kind)}</span>` : `<span class="verdict ${s.accepted ? "ok" : "err"}">${s.accepted ? "有效" : "未计入"}</span>`}</summary>
    ${s.instructions ? fingerprintSamplePart("开发者指令", s.instructions) : ""}${fingerprintSamplePart("提示词", s.prompt)}${s.text ? fingerprintSamplePart("回答", s.text, true) : ""}${s.error ? `<p class="detail-warning">${esc(s.error)}</p>` : ""}
  </details>`).join("");
  const source = { manual: "手动", "patrol-busy": "巡检·有流量时", "patrol-idle": "巡检·空闲定时" }[r.source] || "";
  $("fingerprint-detail-body").innerHTML = `<p class="result-dialog-meta"><span class="mono">${esc(r.model)}</span> · ${esc(fmtTime(r.time))} · ${fmtSec(r.duration_ms)}${r.concurrency ? ` · 并发 ${esc(r.concurrency)}` : ""}${source ? ` · ${source}` : ""}${r.style ? ` · ${r.style === "codex" ? "Codex 样式" : "工作台样式"}${r.effort ? " " + esc(r.effort) : ""}` : ""}${r.bank_built_at ? ` · 参考库 ${esc(r.bank_built_at.slice(0, 10))}` : ""}</p>
    ${r.attribution && r.status !== "completed" ? `<p class="detail-note">${{ partial: "部分结果", cancelled: "测试已停止" }[r.status]}</p>` : ""}
    ${r.attribution ? fingerprintResultHTML(r) : fingerprintOutcome(r)}
    ${r.error ? `<p class="detail-note detail-warning">${esc(r.error)}</p>` : ""}
    ${samples.length ? `<div class="fingerprint-heading"><h3>挑战记录</h3><span class="meta">${samples.reduce((n, s) => n + s.attempts, 0)} 次请求</span></div>${sampleEntries}` : ""}`;
}

function initializeFingerprint() {
  $("fingerprint-concurrency").max = FINGERPRINT_CONFIG.requests;
  $("fingerprint-concurrency").value = preference("fingerprint-concurrency", FINGERPRINT_CONFIG.requests);
  $("fingerprint-concurrency").value = fingerprintConcurrency();
  $("fingerprint-model").addEventListener("change", renderFingerprint);
  $("fingerprint-concurrency").addEventListener("change", () => { $("fingerprint-concurrency").value = fingerprintConcurrency(); });
  bindTestActions({ test: "fingerprint", expanded: fingerprintExpanded, renderRows: renderFingerprint, run: runFingerprint, showDetail: showFingerprintDetail });
}
