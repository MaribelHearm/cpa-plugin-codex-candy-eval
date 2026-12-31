"use strict";

function observationTarget(target = {}) {
  return `<div class="watch-plan" data-target><label class="field"><span class="field-label">CPA 渠道 / 凭据</span><span class="native-select"><select required><option value="">请选择业务凭据</option>${watchAccounts(null, target.auth_id)}</select></span></label>
    <label class="field"><span class="field-label">业务模型名</span><input required list="watch-models" maxlength="200" placeholder="选择或填写模型名" value="${esc(target.model || "")}"></label>
    <label class="field"><span class="field-label">当前完整分组名（手动）</span><input data-group maxlength="160" placeholder="不确定请留空" value="${esc(watchState.observe?.groups?.[target.auth_id] || "")}"></label>
    <button class="btn ghost" type="button" data-remove>移除目标</button></div>`;
}

function observationForm() {
  const o = watchState.observe || {};
  return `<label class="switch"><input id="observe-enabled" type="checkbox" role="switch" ${o.enabled ? "checked" : ""}>开启长会话观测</label>
    <label class="switch"><input id="observe-persist" type="checkbox" role="switch" ${o.persist ? "checked" : ""}>保存匿名业务历史</label>
    <p class="meta">只观测选中目标，不发请求，不保存正文。默认只在内存保留最近 300 条。勾选后另存 30 天，最多约 20 万条。停止或移除目标不删除已有历史。分组按凭据手动标注，切组后请更新，不回填过去的记录。</p>
    <datalist id="watch-models">${watchOptions((catalogCache.models?.ids || []).map(id => [id, id]))}</datalist>
    <div id="observe-targets">${(o.targets || []).map(observationTarget).join("")}</div>
    <button id="observe-add" class="btn ghost" type="button">添加观测目标</button>`;
}

function bindObservationForm() {
  const targets = $("observe-targets");
  $("observe-add").onclick = () => {
    targets.insertAdjacentHTML("beforeend", observationTarget());
    targets.lastElementChild.querySelector("select").focus();
  };
  targets.onchange = event => {
    if (event.target.tagName === "SELECT") event.target.closest("[data-target]").querySelector("[data-group]").value = watchState.observe?.groups?.[event.target.value] || "";
  };
  targets.onclick = event => event.target.closest("[data-remove]")?.closest("[data-target]").remove();
  $("observe-enabled").onchange = event => {
    if (event.target.checked && !targets.childElementCount) $("observe-add").click();
  };
}

function observationPayload() {
  const groups = Object.create(null);
  const targets = [...$("observe-targets").querySelectorAll("[data-target]")].map(row => {
    const auth_id = row.querySelector("select").value, group = row.querySelector("[data-group]").value.trim();
    if (auth_id in groups && groups[auth_id] !== group) throw new Error("同一业务凭据请填写相同的分组名。");
    groups[auth_id] = group;
    return {auth_id, model:row.querySelector("input").value.trim()};
  });
  const enabled = $("observe-enabled").checked;
  if (enabled && !targets.length) throw new Error("请添加观测目标。");
  if (new Set(targets.map(t => JSON.stringify(t))).size !== targets.length) throw new Error("同一个凭据和模型只需添加一次。");
  return {action:"observe", observe:{enabled, targets, groups, persist:$("observe-persist").checked}};
}

function observationProbes() {
  const probes = new Map();
  function add(id, records, fallback) {
    for (const r of records || []) {
      if (!r.attribution?.prediction || r.status !== "completed") continue;
      const t = r.traffic_target || (fallback && {auth_id:id, model:r.model});
      if (!t) continue;
      const k = JSON.stringify([t.auth_id, t.model]);
      if (!probes.has(k)) probes.set(k, []);
      probes.get(k).push({id, r});
    }
  }
  for (const a of credentials) add(a.id, a.fingerprints, true);
  for (const c of watchState.channels) for (const e of c.entries) add(e.id, e.fingerprints, false);
  return probes;
}

function observationMatch(probes, x) {
  const list = probes.get(JSON.stringify([x.auth_id, x.model])) || [];
  let nearest, distance = Infinity;
  for (const p of list) {
    const dt = Math.abs(Date.parse(p.r.time) - Date.parse(x.at));
    if (dt <= 30 * 60000 && dt < distance) { nearest = p; distance = dt; }
  }
  if (!nearest) return "无同期探针";
  const {id, r} = nearest;
  return `<button type="button" class="btn ghost" data-fingerprint-credential="${esc(id)}" data-fingerprint-detail="${esc(r.id)}">${r.independent ? "关联 API · " : ""}${esc(r.attribution.prediction)} · ${esc(fmtTime(r.time, false))}</button>`;
}

let archivePage = null, archiveRequest = null;

function resetArchive() {
  archiveRequest?.abort();
  archiveRequest = archivePage = null;
  for (const id of ["observe-id", "observe-from", "observe-until"]) $(id).value = "";
  $("observe-message").textContent = "";
}

async function queryArchive(older = false) {
  archiveRequest?.abort();
  const controller = archiveRequest = new AbortController();
  const message = $("observe-message");
  message.textContent = "查询中…";
  try {
    const query = new URLSearchParams();
    const id = $("observe-id").value.trim();
    if (id) query.set("session", id);
    for (const name of ["from", "until"]) {
      const value = $("observe-" + name).value;
      if (value) query.set(name, new Date(value).toISOString());
    }
    const filter = query.toString();
    if (older && archivePage?.next && archivePage.filter === filter) query.set("before", archivePage.next);
    const page = await api(BASE + "/observations?" + query, {signal:controller.signal});
    if (controller.signal.aborted) return;
    archivePage = {...page, filter};
    message.textContent = `历史 · 本页 ${page.samples.length} 条`;
    renderObservations();
    $("observe-body").closest(".patrol-table").scrollTop = 0;
  } catch (err) {
    if (controller.signal.aborted) return;
    if (err instanceof AuthError) return showLogin(err.message);
    message.textContent = "查询失败，表格未更新：" + err.message;
  }
}

function observationHint(x) {
  if (x.lag) return `前 ${x.lag} 轮 · 差 ${x.delta || 0} Token<br>${esc(fmtTime(x.candidate_at))}`;
  const labels = {start:"分段起点", target:"凭据、分组或模型档位变化", gap:"间隔过长", prompt:"系统提示或工具变化", options:"协议或参数变化", prefix:"前缀未延长", no_match:"未找到附近边界", multiple:"多个边界吻合", unmatched:"无对应请求", ambiguous:"请求配对不唯一", failed:"请求失败", overlap:"并发、乱序或重试", incomplete:"计量不足", fork:"会话分支", compact:"上下文压缩", truncated:"摘要截断", partial:"增量请求", missing:"缺少完整前缀"};
  return labels[x.boundary] || "—";
}

function renderObservations() {
  const o = watchState?.observe, box = $("observe-results"), toggle = $("observe-toggle");
  const j = watchState?.journal, live = watchState?.samples || [];
  if (!j?.available && archivePage) resetArchive();
  const rows = archivePage?.samples || live;
  const status = o?.enabled ? `已开启 · ${o.targets.length} 个目标 · ${live.length} 条指标 · ${o.persist ? "保存历史" : "仅内存"}` : "未开启";
  const warning = j?.unavailable || j?.dropped || j?.errors ? ` · ${j.unavailable ? "历史库不可用 · " : ""}丢弃 ${j.dropped} · 存储错误 ${j.errors}` : "";
  $("observe-status").textContent = status + warning;
  toggle.hidden = !o?.enabled && !j?.available;
  $("observe-archive").hidden = !j?.available;
  $("observe-next").hidden = !archivePage?.next;
  $("observe-reset").hidden = !archivePage;
  $("observe-live").hidden = !!archivePage || !o?.enabled;
  if (toggle.hidden) {
    box.hidden = true;
    $("observe-session").innerHTML = "";
  }
  toggle.setAttribute("aria-expanded", !box.hidden);
  toggle.textContent = box.hidden ? "展开指标" : "收起指标";
  if (box.hidden) {
    $("observe-body").innerHTML = "";
    return;
  }
  const select = $("observe-session"), current = select.value;
  const sessions = [...new Set(live.map(x => x.session))].reverse();
  const options = watchOptions([["", "全部会话"], ...sessions.map(id => [id, id.slice(0, 10)])]);
  if (select.innerHTML !== options) {
    select.innerHTML = options;
    select.value = sessions.includes(current) ? current : "";
  }
  const probes = observationProbes();
  const html = rows.filter(x => archivePage || !select.value || x.session === select.value).sort((a,b) => Date.parse(b.at) - Date.parse(a.at)).map(x => {
    const a = credentials.find(a => a.id === x.auth_id);
    const label = a ? [a.provider_name || a.provider, a.email || a.name].filter(Boolean).join(" · ") : x.auth_id;
    const short = esc(x.session.slice(0,10));
    const session = j?.available && x.session.length === 24 ? `<button type="button" class="btn ghost" data-session="${esc(x.session)}">${short}</button>` : short;
    const diff = x.cache_id ? `<br><button type="button" class="btn ghost" data-cache-record="${esc(x.cache_id)}">缓存 Diff</button>` : "";
    const group = x.group ? esc(x.group) + "（手动）" : "分组未知";
    const model = x.upstream_model && x.upstream_model !== x.model ? x.model + " / " + x.upstream_model : x.model;
    const low = ["candidate", "no_match", "multiple"].includes(x.boundary) && x.input > 20000 && x.cached < x.input / 2;
    return `<tr><td>${esc(fmtTime(x.at))}<br>${x.failed ? "失败 " + (x.status || "") : "成功"}</td><td class="mono">${session}</td><td class="fingerprint-private">${esc(label)}<br>${group}</td><td>${esc(model)}<br>${esc(x.effort || "未知")}</td>
      <td>${x.input || "—"}</td><td>${x.cached ?? "—"} / ${x.write ?? "—"}</td><td>${x.input ? (100*x.cached/x.input).toFixed(1)+"%" : "—"}</td>
      <td class="${x.lag > 1 || x.failed || low ? "detail-warning" : ""}">${observationHint(x)}${low ? "<br>续接命中低" : ""}${diff}</td>
      <td>${x.first_ms ? Math.round(x.first_ms)+" ms" : "—"} / ${x.latency_ms ? Math.round(x.latency_ms)+" ms" : "—"}</td><td>${x.output ?? "—"} / ${x.reasoning}</td><td>${x.speed ? x.speed.toFixed(1) : "—"}</td><td>未知</td><td>${observationMatch(probes,x)}</td></tr>`;
  }).join("");
  $("observe-body").innerHTML = html || `<tr><td colspan="13">${archivePage ? "没有符合条件的历史记录。" : "暂无最近记录。"}</td></tr>`;
}
