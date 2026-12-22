"use strict";

function observationTarget(target = {}) {
  return `<div class="watch-plan" data-target><label class="field"><span class="field-label">CPA 渠道 / 凭据</span><span class="native-select"><select required><option value="">请选择业务凭据</option>${watchAccounts(null, target.auth_id)}</select></span></label>
    <label class="field"><span class="field-label">业务模型名</span><input required list="watch-models" maxlength="200" placeholder="选择或填写模型名" value="${esc(target.model || "")}"></label>
    <button class="btn ghost" type="button" data-remove>移除目标</button></div>`;
}

function observationForm() {
  const o = watchState.observe || {};
  return `<label class="switch"><input id="observe-enabled" type="checkbox" role="switch" ${o.enabled ? "checked" : ""}>开启长会话观测</label>
    <p class="meta">仅观测选中的 CPA 凭据和模型，不发额外请求，不保存业务正文。最近 300 条指标留在内存中，关闭或重启后清空，设置保留。移除目标会清空该目标的指标。</p>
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
  targets.onclick = event => event.target.closest("[data-remove]")?.closest("[data-target]").remove();
  $("observe-enabled").onchange = event => {
    if (event.target.checked && !targets.childElementCount) $("observe-add").click();
  };
}

function observationPayload() {
  const targets = [...$("observe-targets").querySelectorAll("[data-target]")].map(row => ({auth_id:row.querySelector("select").value, model:row.querySelector("input").value.trim()}));
  const enabled = $("observe-enabled").checked;
  if (enabled && !targets.length) throw new Error("请添加观测目标。");
  if (new Set(targets.map(t => JSON.stringify(t))).size !== targets.length) throw new Error("同一个凭据和模型只需添加一次。");
  return {action:"observe", observe:{enabled, targets}};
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

function renderObservations() {
  const o = watchState?.observe, box = $("observe-results"), toggle = $("observe-toggle");
  const rows = watchState?.samples || [];
  $("observe-status").textContent = o?.enabled ? `已开启 · ${o.targets.length} 个目标 · ${rows.length} 条指标` : "未开启";
  toggle.hidden = !o?.enabled;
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
  const sessions = [...new Set(rows.map(x => x.session))].reverse();
  const options = watchOptions([["", "全部会话"], ...sessions.map(id => [id, id.slice(0, 10)])]);
  if (select.innerHTML !== options) {
    select.innerHTML = options;
    select.value = sessions.includes(current) ? current : "";
  }
  const probes = observationProbes(), previous = new Map();
  const html = rows.filter(x => !select.value || x.session === select.value).sort((a,b) => Date.parse(a.at) - Date.parse(b.at)).map(x => {
    const a = credentials.find(a => a.id === x.auth_id);
    const label = a ? [a.provider_name || a.provider, a.email || a.name].filter(Boolean).join(" · ") : x.auth_id;
    const key = JSON.stringify([x.session, x.auth_id, x.model]), prev = previous.get(key);
    if (!x.failed) previous.set(key, x);
    const low = prev && Date.parse(x.at) - Date.parse(prev.at) < 300000 && x.input > 20000 && x.cached < x.input / 2;
    const hint = x.failed ? "请求失败" : low ? "续接命中低" : "—";
    return `<tr><td>${esc(fmtTime(x.at))}</td><td class="mono">${esc(x.session.slice(0,10))}</td><td class="fingerprint-private">${esc(label)}<br>${esc(x.model)}</td>
      <td>${x.input || "—"}</td><td>${x.input ? (100*x.cached/x.input).toFixed(1)+"%" : "—"}</td><td>${x.first_ms ? Math.round(x.first_ms)+" ms" : "—"}</td><td>${x.speed ? x.speed.toFixed(1) : "—"}</td><td>${x.reasoning}</td>
      <td class="${hint !== "—" ? "detail-warning" : ""}">${hint}</td><td>未知</td><td>${observationMatch(probes,x)}</td></tr>`;
  }).reverse().join("");
  $("observe-body").innerHTML = html || '<tr><td colspan="11">等待所选凭据和模型产生带会话标识的业务请求。</td></tr>';
}
