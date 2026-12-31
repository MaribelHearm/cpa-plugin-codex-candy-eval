"use strict";

function createCacheTab() {
  const host = $("cache-workspace"), root = host.attachShadow({mode:"open"});
  root.append($("cache-template").content.cloneNode(true));
  let active = null;

  // State
  const state = {
    status: null,
    summary: null,
    recordsTotal: 0,
    recordsLimit: 50,
    recordsOffset: 0,
    currentRange: "today",
    currentKind: "main",
    currentModel: "",
    currentProvider: "",
    currentStatus: "all",
    searchQuery: "",
    selectedChartModel: "",
    autoRefreshInterval: null,
    isPollingConfig: false,
  };


  const english = {"会话掉缓存":"Session drops","CPA 凭据发生变化。两次请求可能使用不同的缓存，无法确认供应商内部账号。":"CPA credential changed. Upstream account identity is unknown.","本次有缓存读取。仅凭命中量无法确定复用了哪一轮或哪个上游账号。":"Cache read reported. The source turn and upstream account are unknown.","缓存概览":"Cache overview","模型分析":"Models","请求记录":"Requests","存储与保留":"Storage & retention","管理凭据":"Credentials","监控工作台":"Dashboard","工作区":"Workspace","本地工作区":"Local workspace","数据保存在本机":"Data stays on this device","缓存监控":"Cache monitoring","实时观测":"Live monitoring","设置":"Settings","查看每一次请求的缓存表现，快速定位未命中原因。":"Monitor cache performance and investigate misses.","前缀追踪":"Fingerprint tracing","加载中...":"Loading...","重载配置":"Reload config","采集状态":"Collection","存储用量":"Storage","累计记录":"Records","今日":"Today","昨日":"Yesterday","1小时":"1 hour","24小时":"24 hours","7天":"7 days","14天":"14 days","30天":"30 days","主调用 (main)":"Main calls","全部类型 (all)":"All call types","压缩轮次 (compact)":"Compaction","内部子调用":"Internal calls","非生成调用":"Non-generation calls","全部模型 (All Models)":"All models","全部提供商 (All Providers)":"All providers","全部状态":"All statuses","仅命中 (Hit)":"Hits","仅未命中 (Miss)":"Misses","执行失败 (Failed)":"Failed","自动刷新 (10s)":"Auto-refresh (10s)","刷新数据":"Refresh","Token 命中率":"Token hit rate","缓存读取占比":"Cache read / input","缓存读取:":"Cache read:","有效输入:":"Effective input:","请求命中率":"Request hit rate","Hit 请求数":"Requests with cache hits","命中请求:":"Hits:","总请求数:":"Total requests:","有效输入":"Effective input","上下文记账":"Input breakdown","缓存写入 (Write):":"Cache write:","未命中输入 (Uncached):":"Uncached input:","暖请求命中率":"Warm request hit rate","首轮与续接":"Cold vs. warm","冷启动首轮:":"Cold starts:","暖会话续接:":"Warm requests:","0 (命中 0%)":"0 (0% hit rate)","平均响应时间":"Average latency","平均响应":"Response time","平均首字延迟 (TTFT):":"Average TTFT:","失败请求数:":"Failed requests:","命中率趋势":"Cache hit trend","全部模型曲线 (Overall)":"All models","Token 命中率 (%)":"Token hit rate (%)","请求量 (柱状)":"Requests","观察缓存命中率与请求量的变化":"Cache hit rate and request volume over time","未命中分析":"Miss analysis","从请求差异中寻找线索":"Investigate differences between requests","暂无未命中分析":"No miss analysis","点击模型以筛选":"Select a model to filter","模型 (Display Model)":"Model","提供商":"Provider","请求数":"Requests","命中数":"Hits","缓存读取":"Cache read","暂无模型数据":"No model data","选择记录，比较前后轮次":"Select a request to compare with its predecessor","共 0 条记录":"0 records","25 条/页":"25 / page","50 条/页":"50 / page","100 条/页":"100 / page","时间":"Time","状态":"Status","模型":"Model","会话标识":"Session","缓存读取 / 输入":"Cache read / input","响应 / 首字延迟":"Latency / TTFT","未命中原因":"Miss reason","类型":"Type","操作":"Action","暂无请求记录":"No requests","上一页":"Previous","下一页":"Next","第 1 页":"Page 1","会话请求对比":"Session comparison","✕ 关闭":"✕ Close","正在加载 Diff 详情...":"Loading comparison...","设置与数据保留":"Settings & retention","保留天数 (retention_days，0 表示永久保留):":"Retention days (0 means no age limit):","最大磁盘占用上限 (max_disk_mb，MB):":"Maximum disk usage (MB):","最大消息哈希截断数 (max_message_hashes):":"Maximum message hashes:","数据清理操作":"Data cleanup","🧹 清理过期数据":"Clear expired data","⚠️ 清空全部数据":"Delete all data","取消":"Cancel","保存配置":"Save settings","CPA 管理凭据设置":"CPA management credentials","请输入 CPA 管理密钥 (Management Key)。此密钥仅保存在当前浏览器 sessionStorage 中，不会泄露或外传。":"Enter the CPA management key. It is stored only in this browser session.","保存并连接":"Save and connect","主导航":"Main navigation","设置保留周期与存储上限":"Set retention and disk limits","查看或更新管理密钥":"View or update management credentials","开启内容指纹以比较同会话的请求差异":"Enable fingerprinting to compare requests within a session","重新加载并同步当前配置":"Reload and synchronize configuration","CPA请求拦截挂载状态：未开启追踪时将零拷贝忽略Body":"Request interception status; request bodies are omitted when tracing is off","磁盘占用 / 上限":"Disk usage / limit","记录数与持久化文件数":"Records and storage files","记录类型":"Call type","按模型筛选":"Filter by model","按提供商筛选":"Filter by provider","按请求状态筛选":"Filter by status","搜索请求、会话或 Trace ID":"Search request, session or trace ID","搜索请求记录":"Search requests","缓存趋势与未命中分析":"Cache trend and miss analysis","选择趋势模型":"Select model for trend","每页记录数":"Records per page","输入 Bearer 管理密钥":"Enter management key","已开启":"On","已关闭":"Off","仅采集用量":"Usage only","指纹与用量":"Fingerprints and usage","当前时段没有未命中请求":"No misses in this period","等待请求数据":"Waiting for request data","暂无模型统计数据":"No model statistics","未匹配到任何请求记录":"No matching requests","命中":"Hit","未命中":"Miss","失败":"Failed","查看对比 →":"Compare →","会话首轮冷启动":"Session cold start","历史对话前缀变更":"Conversation prefix changed","上游账号切换":"Upstream account changed","系统提示词变更":"System prompt changed","工具声明变更":"Tools changed","指纹追踪未启用":"Fingerprint tracing disabled","历史对话缩短":"Conversation history shortened","请求参数变更":"Request options changed","模型切换":"Model changed","上游缓存未命中":"Upstream cache miss","当前选定时段暂无请求时序数据":"No trend data for this period","正在加载 Diff 数据...":"Loading comparison...","加载 Diff 失败 (HTTP ":"Could not load comparison (HTTP ","Diff 请求异常: ":"Comparison request failed: ","未找到对应记录详情":"Record details not found","诊断归因与原因分析":"Diagnosis","轮次元数据对比 (Current vs Previous)":"Request metadata: current vs. previous","当前记录 ID":"Current record ID","前序记录 ID":"Previous record ID","(无前序，会话首轮)":"(No previous request; first turn)","当前时间":"Current time","前序时间":"Previous time","前序模型":"Previous model","会话标识 (Session Key)":"Session key","上游 Auth ID":"Upstream auth ID","账号切换":"Account changed","消息结构对齐指标":"Message alignment","相同前缀消息: ":"Matching prefix messages: "," 轮":" turns","✅ 严格仅追加 (Append-Only)":"✅ Append-only","⚠️ 前缀已分叉":"⚠️ Prefix diverged","❌ 上游账号已轮换":"❌ Upstream account changed","⚠️ 哈希序列超过上限已截断":"⚠️ Hash sequence truncated","变更顶层字段: ":"Changed fields: ","变更模型参数 (Options): ":"Changed options: ","消息哈希序列对比 (严格内容无害化摘要)":"Message hash comparison","绿色表示前序会话前缀完全匹配，黄色为首次分叉消息，蓝色为当前轮次新追加消息。":"Green: matching prefix. Yellow: first divergence. Blue: appended messages.","未提取到消息哈希指纹 (trace_enabled 可能未开启)":"No message fingerprints (tracing may be disabled)","新增轮次 (Appended)":"Appended","完全匹配 (Matched)":"Matched","前缀分叉点 (Diverged)":"Diverged","这是当前会话在监测期内的首轮交互（冷启动）。主流 LLM 提供商仅在后续且携带相同历史前缀的请求中提供缓存命中优惠。":"This is the first observed request in the session (cold start). Later requests can reuse matching cached prefixes.","CPA 凭据发生变化。两次请求可能使用不同的缓存，无法确认供应商内部账号。":"The upstream account changed. Cache entries are typically scoped to the original credential or tenant.","检测到系统提示词 (System Prompt) 发生了变更。系统提示词位于整个对话的最前端，一旦更改将导致全量历史缓存失效。":"The system prompt changed, altering the beginning of the request prefix.","检测到工具定义 (Tools/Function Definitions) 发生了变更，导致前置结构变化，无法复用上轮缓存。":"Tool definitions changed, altering the request prefix.","历史消息前缀已被编辑或缩减（分叉位于第 ":"The conversation prefix was edited or shortened (divergence at message "," 轮消息）。提供商无法匹配已有前缀，需要重新对分叉后的内容计算全量上下文。":"). The provider must process the changed portion again.","本次有缓存读取。仅凭命中量无法确定复用了哪一轮或哪个上游账号。":"Cache hit: the upstream provider reused the matching prefix.","请求前缀结构保持一致，但上游提供商未返回命中 Token。可能由于上游提供商缓存生命周期到期（TTL 超时），或上游节点负载较高导致缓存被驱逐。":"The prefix appears unchanged, but no cache hit was reported. The upstream cache may have expired or been evicted.","正在同步...":"Synchronizing...","PATCH config 失败: HTTP ":"Configuration update failed: HTTP ","运行时指纹追踪状态已更新为: ":"Fingerprint tracing updated: ","配置已提交，但挂载状态同步超时":"Configuration saved, but runtime synchronization timed out","更新配置失败: ":"Could not update configuration: ","正在重载插件配置...":"Reloading configuration...","读取配置失败: HTTP ":"Could not read configuration: HTTP ","配置已重载并与宿主进程同步！":"Configuration reloaded and synchronized.","配置已提交，运行时同步仍在等待中":"Configuration saved; waiting for runtime synchronization","重载配置异常: ":"Could not reload configuration: ","保留配置已保存":"Retention settings saved","保存配置失败: ":"Could not save settings: ","确认清空所有追踪记录吗？此操作无法撤销！":"Delete all tracking records? This cannot be undone.","确认清理所有过期数据吗？":"Delete expired records?","清理完成！已删除 ":"Cleanup complete. Deleted "," 条记录 (":" records ("," 个文件)":" files)","清理失败: ":"Cleanup failed: ","管理凭据已更新":"Management credentials updated","管理认证失败，请检查密钥后重新连接":"Authentication failed. Check the management key and reconnect.","请输入有效的管理密钥后连接":"Enter a valid management key to connect","共 ":""," 条记录":" records","第 ":"Page "," 页":""," 条 · ":" records · "," 个文件":" files"," 次 (":" requests ("," 次":" requests"," (命中 ":" (hit rate ","Token 命中率: ":"Token hit rate: ","请求命中率: ":"Request hit rate: ","请求量: ":"Requests: ","读取 Tokens: ":"Cache read: ","同会话掉缓存":"Session cache drops","同一凭据上，距上条不到 5 分钟、上文超过 2 万 token、命中不到一半":"Same credential, under 5 minutes after the previous turn, over 20k input tokens, under half cached","凭据":"Credential","掉缓存次数":"Drops","符合条件的续接":"Eligible turns","掉缓存比例":"Drop rate","涉及会话":"Sessions","未命中输入":"Uncached input","最近一次":"Last drop","换凭据续接":"Credential switches","暂无掉缓存数据":"No session drops"};
  let language = "zh";
  try { if (localStorage.getItem("cpa-cache-tracker-language") === "en") language = "en"; } catch (_) {}
  function tr(text) { return language === "en" ? (english[text] ?? text) : text; }
  function applyLanguage() {
    host.lang = language === "en" ? "en" : "zh-CN";
    root.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = tr(el.dataset.i18n); });
    ["title", "placeholder", "aria-label"].forEach(attr => {
      root.querySelectorAll("[data-i18n-attr-" + attr + "]").forEach(el => {
        el.setAttribute(attr, tr(el.getAttribute("data-i18n-attr-" + attr)));
      });
    });
    const selector = root.getElementById("language-select");
    if (selector) selector.value = language;
    renderStatus();
    renderSummary();
    if (state.recordItems) renderRecordsTable(state.recordItems);
    if (state.recordItems) renderPagination();
    const drawer = root.getElementById("diff-drawer");
    const body = root.getElementById("drawer-body");
    if (drawer?.classList.contains("open") && body && state.currentDiff) renderDiffContent(body, state.currentDiff);
    drawChart();
  }
  function setupLanguage() {
    const selector = root.getElementById("language-select");
    if (selector) selector.addEventListener("change", () => {
      language = selector.value === "en" ? "en" : "zh";
      try { localStorage.setItem("cpa-cache-tracker-language", language); } catch (_) {}
      applyLanguage();
    });
    applyLanguage();
  }

  // Helper: DOM creation without innerHTML
  function el(tag, attrs, ...children) {
    const element = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "className") {
          element.className = v;
        } else if (k.startsWith("on") && typeof v === "function") {
          element.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (k === "style" && typeof v === "object") {
          Object.assign(element.style, v);
        } else {
          element.setAttribute(k, v);
        }
      }
    }
    for (const child of children) {
      if (child === null || child === undefined) continue;
      if (typeof child === "string" || typeof child === "number") {
        element.appendChild(document.createTextNode(String(child)));
      } else if (child instanceof Node) {
        element.appendChild(child);
      } else if (Array.isArray(child)) {
        for (const c of child) {
          if (c instanceof Node) element.appendChild(c);
          else if (typeof c === "string" || typeof c === "number") element.appendChild(document.createTextNode(String(c)));
        }
      }
    }
    return element;
  }

  function safeSetText(id, text) {
    const elem = root.getElementById(id);
    if (elem) elem.textContent = text;
  }

  function showToast(msg, type) {
    const container = root.getElementById("toast-container");
    if (!container) return;
    const toast = el("div", { className: "toast " + (type === "error" ? "toast-error" : "toast-success") }, msg);
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3500);
  }

  // Formatters
  function formatNumber(num) {
    if (num === null || num === undefined) return "0";
    return Number(num).toLocaleString();
  }

  function formatShortTokens(num) {
    if (!num) return "0";
    if (num >= 1000000) return (num / 1000000).toFixed(1) + "M";
    if (num >= 1000) return (num / 1000).toFixed(1) + "K";
    return String(num);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
  }

  function formatDate(isoStr) {
    if (!isoStr) return "-";
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
           " " + (d.getMonth() + 1) + "/" + d.getDate();
  }


  async function apiFetch(path, options = {}) {
    const signal = active?.signal;
    if (!signal) throw new DOMException("Inactive", "AbortError");
    try {
      const data = await api(BASE + path, {method:options.method, body:options.body && JSON.parse(options.body), signal});
      return {ok:true, json:async () => data};
    } catch (err) {
      if (err instanceof AuthError) showLogin(err.message);
      if (signal.aborted) throw err;
      showToast(err.message, "error");
      return {ok:false,status:err.status || 500};
    }
  }

  function credentialLabel(alias) {
    const item = credentials.find(c => c.cache_alias === alias);
    if (!item || document.body.classList.contains("masked")) return alias || "—";
    return [item.provider_name || item.provider, item.name || item.email].filter(Boolean).join(" · ") || alias;
  }
  // API calls
  async function fetchStatus() {
    try {
      const resp = await apiFetch("/cache/status");
      if (!resp.ok) return null;
      const data = await resp.json();
      state.status = data;
      renderStatus();
      return data;
    } catch (e) {
      if (e.name !== "AbortError") console.error("fetchStatus error:", e);
      return null;
    }
  }

  async function fetchSummary() {
    try {
      const params = new URLSearchParams();
      if (state.currentRange) params.set("range", state.currentRange);
      if (state.currentKind) params.set("kind", state.currentKind);
      if (state.currentModel) params.set("model", state.currentModel);
      if (state.currentProvider) params.set("provider", state.currentProvider);

      const resp = await apiFetch("/cache/summary?" + params.toString());
      if (!resp.ok) return;
      const data = await resp.json();
      state.summary = data;
      renderSummary();
      updateFilterDropdowns();
      drawChart();
    } catch (e) {
      if (e.name !== "AbortError") console.error("fetchSummary error:", e);
    }
  }

  async function fetchRecords() {
    try {
      const params = new URLSearchParams();
      if (state.currentRange) params.set("range", state.currentRange);
      if (state.currentKind) params.set("kind", state.currentKind);
      if (state.currentModel) params.set("model", state.currentModel);
      if (state.currentProvider) params.set("provider", state.currentProvider);
      if (state.currentStatus && state.currentStatus !== "all") params.set("status", state.currentStatus);
      if (state.searchQuery) params.set("q", state.searchQuery);
      params.set("limit", String(state.recordsLimit));
      params.set("offset", String(state.recordsOffset));

      const resp = await apiFetch("/cache/records?" + params.toString());
      if (!resp.ok) return;
      const data = await resp.json();
      state.recordItems = data.items || [];
      state.recordsTotal = data.total || 0;
      renderRecordsTable(data.items || []);
      renderPagination();
    } catch (e) {
      if (e.name !== "AbortError") console.error("fetchRecords error:", e);
    }
  }

  // UI Rendering
  function renderStatus() {
    if (!state.status) return;
    const st = state.status;
    root.getElementById("disable-cache").textContent = language === "en" ? "Disable tracking" : "停用缓存追踪";
    root.getElementById("enable-cache").textContent = language === "en" ? "Enable tracking" : "开启缓存追踪";
    root.getElementById("purge-all-btn").textContent = language === "en" ? "Clear cache records" : "清空缓存明细";
    const warning = root.getElementById("cache-message");
    root.getElementById("enable-cache").hidden = st.cache_enabled || !!st.cache_error;
    root.getElementById("settings-btn").disabled = !st.cache_enabled;
    root.querySelector("main").hidden = !st.cache_enabled;
    warning.textContent = st.cache_error || (!st.cache_enabled ? "缓存追踪未开启。启用后会保存网关使用指标和前缀摘要，不保存正文。" : st.dropped || st.write_errors ? `缓存记录丢弃 ${st.dropped} 条，写入错误 ${st.write_errors} 次` : "");
    warning.hidden = !warning.textContent;

    // Toggle switch
    const toggle = root.getElementById("trace-toggle");
    const statusText = root.getElementById("trace-status-text");
    if (toggle && !state.isPollingConfig) {
      toggle.checked = Boolean(st.trace_enabled);
    }
    if (statusText) {
      statusText.textContent = st.trace_enabled ? tr("已开启") : tr("已关闭");
      statusText.className = "badge " + (st.trace_enabled ? "badge-success" : "badge-gray");
    }

    // Summary pills
    const omitEl = root.getElementById("stat-omit-body");
    if (omitEl) {
      omitEl.textContent = st.omit_body_after ? tr("仅采集用量") : tr("指纹与用量");
      omitEl.style.color = st.omit_body_after ? "var(--warning-ink)" : "var(--success-ink)";
    }

    const diskEl = root.getElementById("stat-disk-usage");
    if (diskEl) {
      const usedStr = formatBytes(st.used_bytes || 0);
      const maxMB = st.max_disk_mb || 200;
      const pct = ((st.used_bytes || 0) / (maxMB * 1024 * 1024) * 100).toFixed(1);
      diskEl.textContent = usedStr + " / " + maxMB + " MB (" + pct + "%)";
    }

    const countEl = root.getElementById("stat-record-count");
    if (countEl) {
      countEl.textContent = language === "en" ? (st.record_count || 0) + " records · " + (st.file_count || 0) + ((st.file_count || 0) === 1 ? " file" : " files") : (st.record_count || 0) + " 条 · " + (st.file_count || 0) + " 个文件";
    }
  }

  function renderSummary() {
    if (!state.summary) return;
    const sum = state.summary;
    const t = sum.totals || {};

    safeSetText("kpi-token-hit-rate", (t.token_hit_rate || 0).toFixed(1) + "%");
    safeSetText("kpi-cache-read-tokens", formatNumber(t.cache_read || 0));
    safeSetText("kpi-effective-input-tokens", formatNumber(t.effective_input || 0));

    safeSetText("kpi-request-hit-rate", (t.request_hit_rate || 0).toFixed(1) + "%");
    safeSetText("kpi-hit-requests", formatNumber(t.hit_requests || 0));
    safeSetText("kpi-total-requests", formatNumber(t.requests || 0));

    safeSetText("kpi-total-tokens-short", formatShortTokens(t.effective_input || 0));
    safeSetText("kpi-cache-write-tokens", formatNumber(t.cache_write || 0));
    safeSetText("kpi-uncached-tokens", formatNumber(t.uncached_input || 0));

    safeSetText("kpi-warm-hit-rate", (t.warm_hit_rate || 0).toFixed(1) + "%");
    safeSetText("kpi-cold-starts", (t.cold_starts || 0) + tr(" (命中 ") + (t.cold_hit_rate || 0).toFixed(1) + "%)");
    safeSetText("kpi-warm-requests", formatNumber(t.warm_requests || 0));

    safeSetText("kpi-avg-latency", (t.avg_latency_ms || 0).toFixed(0) + " ms");
    safeSetText("kpi-avg-ttft", (t.avg_ttft_ms || 0).toFixed(0) + " ms");
    safeSetText("kpi-failed-requests", formatNumber(t.failed_requests || 0));

    // Model breakdown table
    const tbody = root.getElementById("models-table-body");
    if (tbody) {
      while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
      if (!sum.models || sum.models.length === 0) {
        tbody.appendChild(el("tr", null, el("td", { colSpan: 8, className: "empty-state" }, tr("暂无模型统计数据"))));
      } else {
        sum.models.forEach(m => {
          const isSelected = state.currentModel === m.display_model;
          const row = el("tr", {
            className: "clickable-row " + (isSelected ? "active-row" : ""),
            onclick: () => toggleModelFilter(m.display_model)
          },
            el("td", { className: "mono" }, m.display_model),
            el("td", null, (m.providers || []).join(", ") || "-"),
            el("td", null, formatNumber(m.requests)),
            el("td", null, formatNumber(m.hit_requests)),
            el("td", null, (m.token_hit_rate || 0).toFixed(1) + "%"),
            el("td", null, (m.request_hit_rate || 0).toFixed(1) + "%"),
            el("td", null, formatNumber(m.cache_read)),
            el("td", null, formatNumber(m.effective_input))
          );
          tbody.appendChild(row);
        });
      }
    }

    // Session cache drops per credential
    const dropsBody = root.getElementById("session-drops-body");
    if (dropsBody) {
      while (dropsBody.firstChild) dropsBody.removeChild(dropsBody.firstChild);
      const drops = sum.session_drops || [];
      if (drops.length === 0) {
        dropsBody.appendChild(el("tr", null, el("td", { colSpan: 8, className: "empty-state" }, tr("暂无掉缓存数据"))));
      } else {
        drops.forEach(d => {
          dropsBody.appendChild(el("tr", null,
            el("td", { className: "mono auth-name" }, credentialLabel(d.auth_id)),
            el("td", null, formatNumber(d.drops || 0)),
            el("td", null, formatNumber(d.eligible || 0)),
            el("td", null, (d.drop_rate || 0).toFixed(1) + "%"),
            el("td", null, formatNumber(d.sessions || 0)),
            el("td", null, formatNumber(d.uncached_input || 0)),
            el("td", { className: "mono" }, d.last_drop_at ? new Date(d.last_drop_at).toLocaleString() : "-"),
            el("td", null, formatNumber(d.auth_switches || 0))
          ));
        });
      }
    }

    // Miss reasons list
    const mrContainer = root.getElementById("miss-reasons-list");
    if (mrContainer) {
      while (mrContainer.firstChild) mrContainer.removeChild(mrContainer.firstChild);
      if (!sum.miss_reasons || sum.miss_reasons.length === 0) {
        mrContainer.appendChild(el("div", { className: "empty-state" }, t.requests > 0 ? tr("当前时段没有未命中请求") : tr("等待请求数据")));
      } else {
        const maxCount = Math.max(...sum.miss_reasons.map(r => r.count || 1));
        sum.miss_reasons.forEach(r => {
          const pct = ((r.count / maxCount) * 100).toFixed(0);
          const label = formatMissReason(r.reason);
          const row = el("div", { style: { display: "flex", flexDirection: "column", gap: "2px" } },
            el("div", { className: "reason-row" },
              el("span", null, label),
              el("strong", { className: "mono" }, r.count + tr(" 次 (") + formatNumber(r.effective_input) + " tokens)")
            ),
            el("div", { className: "progress-bar-bg" },
              el("div", { className: "progress-bar-fill", style: { width: pct + "%" } })
            )
          );
          mrContainer.appendChild(row);
        });
      }
    }
  }

  function formatMissReason(reason) {
    switch (reason) {
      case "cold_start": return tr("会话首轮冷启动");
      case "prefix_modified":
      case "prefix_diverged": return tr("历史对话前缀变更");
      case "auth_switched":
      case "auth_changed": return language === "en" ? "CPA credential changed" : "CPA 凭据变化";
      case "system_changed":
      case "system_prompt_changed": return tr("系统提示词变更");
      case "tools_changed": return tr("工具声明变更");
      case "trace_disabled": return tr("指纹追踪未启用");
      case "history_shortened": return tr("历史对话缩短");
      case "options_changed": return tr("请求参数变更");
      case "model_changed": return tr("模型切换");
      case "upstream_cache_miss": return tr("上游缓存未命中");
      default: return reason || tr("未命中");
    }
  }

  function updateFilterDropdowns() {
    if (!state.summary) return;
    const sum = state.summary;

    // Model Select
    const mSelect = root.getElementById("model-select");
    const chartMSelect = root.getElementById("chart-model-select");
    if (mSelect) {
      const currentVal = state.currentModel;
      while (mSelect.options.length > 1) mSelect.remove(1);
      (sum.available_models || []).forEach(m => {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = m;
        mSelect.appendChild(opt);
      });
      mSelect.value = currentVal;
    }

    if (chartMSelect) {
      const curChart = state.selectedChartModel;
      while (chartMSelect.options.length > 1) chartMSelect.remove(1);
      (sum.available_models || []).forEach(m => {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = m;
        chartMSelect.appendChild(opt);
      });
      chartMSelect.value = curChart;
    }

    // Provider Select
    const pSelect = root.getElementById("provider-select");
    if (pSelect) {
      const currentProv = state.currentProvider;
      while (pSelect.options.length > 1) pSelect.remove(1);
      (sum.available_providers || []).forEach(p => {
        const opt = document.createElement("option");
        opt.value = p;
        opt.textContent = p;
        pSelect.appendChild(opt);
      });
      pSelect.value = currentProv;
    }
  }

  function toggleModelFilter(modelName) {
    if (state.currentModel === modelName) {
      state.currentModel = "";
    } else {
      state.currentModel = modelName;
    }
    const mSelect = root.getElementById("model-select");
    if (mSelect) mSelect.value = state.currentModel;
    state.recordsOffset = 0;
    fetchSummary();
    fetchRecords();
  }

  function renderRecordsTable(items) {
    const tbody = root.getElementById("records-table-body");
    if (!tbody) return;
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

    if (!items || items.length === 0) {
      tbody.appendChild(el("tr", null, el("td", { colSpan: 9, className: "empty-state" }, tr("未匹配到任何请求记录"))));
      return;
    }

    items.forEach(rec => {
      const isHit = rec.tokens && (rec.tokens.request_hit || rec.tokens.cache_read > 0);
      let statusBadge;
      if (rec.failed) {
        statusBadge = el("span", { className: "badge badge-danger" }, tr("失败"));
      } else if (isHit) {
        statusBadge = el("span", { className: "badge badge-success" }, tr("命中"));
      } else {
        statusBadge = el("span", { className: "badge badge-gray" }, tr("未命中"));
      }

      const hitRate = (rec.tokens && rec.tokens.effective_input > 0)
        ? ((rec.tokens.cache_read / rec.tokens.effective_input) * 100).toFixed(0) + "%"
        : "-";

      const sessKey = rec.effective_session_key || rec.session_id || "-";
      const shortSess = sessKey.length > 20 ? sessKey.slice(0, 18) + "..." : sessKey;

      const row = el("tr", { className: "clickable-row", onclick: () => openDiffDrawer(rec.id) },
        el("td", null, formatDate(rec.timestamp)),
        el("td", null, statusBadge),
        el("td", { className: "mono" }, rec.display_model || rec.model || "-"),
        el("td", null, el("span", { className: "mono truncate", title: sessKey }, shortSess)),
        el("td", null,
          el("span", { className: "mono" }, formatNumber(rec.tokens?.cache_read || 0) + " / " + formatNumber(rec.tokens?.effective_input || 0)),
          el("span", { style: { color: "var(--muted)", marginLeft: "6px" } }, "(" + hitRate + ")")
        ),
        el("td", null, (rec.latency_ms || 0) + " ms" + (rec.ttft_ms ? " (" + rec.ttft_ms + "ms)" : "")),
        el("td", null, rec.miss_reason ? el("span", { className: "badge badge-warning" }, rec.miss_reason) : "-"),
        el("td", null, el("span", { className: "badge badge-gray" }, rec.record_kind || "main")),
        el("td", null, el("button", {
          className: "btn ghost",
          onclick: (e) => { e.stopPropagation(); openDiffDrawer(rec.id); }
        }, tr("查看对比 →")))
      );

      tbody.appendChild(row);
    });
  }

  function renderPagination() {
    const total = state.recordsTotal;
    const limit = state.recordsLimit;
    const offset = state.recordsOffset;

    safeSetText("records-total-hint", tr("共 ") + total + tr(" 条记录"));

    const curPage = Math.floor(offset / limit) + 1;
    const totalPages = Math.ceil(total / limit) || 1;
    safeSetText("page-info", tr("第 ") + curPage + " / " + totalPages + tr(" 页"));

    const prevBtn = root.getElementById("prev-page-btn");
    const nextBtn = root.getElementById("next-page-btn");
    if (prevBtn) prevBtn.disabled = (offset <= 0);
    if (nextBtn) nextBtn.disabled = (offset + limit >= total);
  }

  // Chart Drawing Engine (Pure Canvas 2D)
  function drawChart() {
    const canvas = root.getElementById("trend-canvas");
    if (!canvas || !active) return;
    const ctx = canvas.getContext("2d");
    const theme = getComputedStyle(canvas);
    const color = name => theme.getPropertyValue("--chart-" + name).trim();
    const rect = canvas.getBoundingClientRect();

    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);

    const width = rect.width;
    const height = rect.height;

    ctx.font = `${theme.fontSize} ${theme.fontFamily}`;
    canvas._chartData = null;
    tooltipEl.style.display = "none";

    let series = [];
    if (state.selectedChartModel && state.summary?.model_series) {
      series = state.summary.model_series.filter(s => s.display_model === state.selectedChartModel);
    } else if (state.summary?.overall_series) {
      series = state.summary.overall_series;
    }

    if (!series || series.length === 0) {
      ctx.fillStyle = color("label");
      ctx.textAlign = "center";
      ctx.fillText(tr("当前选定时段暂无请求时序数据"), width / 2, height / 2, width);
      return;
    }

    // Find max requests for right axis
    let maxReq = 1;
    series.forEach(pt => {
      if (pt.requests > maxReq) maxReq = pt.requests;
    });
    maxReq = Math.ceil(maxReq * 1.15);
    const padLeft = Math.ceil(ctx.measureText("100%").width) + 10;
    const padRight = Math.ceil(ctx.measureText(String(maxReq)).width) + 10;
    const padTop = parseFloat(theme.fontSize);
    const chartW = width - padLeft - padRight;
    const chartH = height - padTop * 3.5;
    if (chartW <= 0 || chartH <= 0) return;

    // Draw horizontal grid lines (0%, 25%, 50%, 75%, 100%)
    ctx.strokeStyle = color("grid");
    ctx.lineWidth = 1;
    ctx.fillStyle = color("label");
    ctx.textBaseline = "middle";

    for (let i = 0; i <= 4; i++) {
      const y = padTop + chartH - (i / 4) * chartH;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(width - padRight, y);
      ctx.stroke();

      // Left label (% hit rate)
      ctx.textAlign = "right";
      ctx.fillText((i * 25) + "%", padLeft - 6, y);

      // Right label (request volume)
      ctx.textAlign = "left";
      const reqVal = Math.round((i / 4) * maxReq);
      ctx.fillText(String(reqVal), width - padRight + 6, y);
    }

    const n = series.length;
    const stepX = n > 1 ? chartW / (n - 1) : chartW / 2;

    // Draw request volume bars
    const barWidth = Math.max(2, Math.min(24, (chartW / n) * 0.5));
    ctx.fillStyle = color("bar");
    series.forEach((pt, idx) => {
      const x = padLeft + (n > 1 ? idx * stepX : chartW / 2) - barWidth / 2;
      const barH = (pt.requests / maxReq) * chartH;
      const y = padTop + chartH - barH;
      ctx.fillRect(x, y, barWidth, barH);
    });

    // Draw Hit Rate area & line
    ctx.beginPath();
    series.forEach((pt, idx) => {
      const x = padLeft + (n > 1 ? idx * stepX : chartW / 2);
      const y = padTop + chartH - ((pt.token_hit_rate || 0) / 100) * chartH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });

    // Stroke line
    ctx.strokeStyle = color("line");
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Fill gradient
    const lastX = padLeft + (n > 1 ? (n - 1) * stepX : chartW / 2);
    const firstX = padLeft + (n > 1 ? 0 : chartW / 2);
    ctx.lineTo(lastX, padTop + chartH);
    ctx.lineTo(firstX, padTop + chartH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padTop, 0, padTop + chartH);
    grad.addColorStop(0, color("area-top"));
    grad.addColorStop(1, color("area-bottom"));
    ctx.fillStyle = grad;
    ctx.fill();

    // Draw points
    series.forEach((pt, idx) => {
      const x = padLeft + (n > 1 ? idx * stepX : chartW / 2);
      const y = padTop + chartH - ((pt.token_hit_rate || 0) / 100) * chartH;
      ctx.fillStyle = color("line");
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    });

    // Draw X-axis timestamps (skip crowded labels)
    ctx.fillStyle = color("label");
    ctx.textAlign = "center";
    let rightEdge = width;
    for (let idx = n - 1; idx >= 0; idx--) {
      const bucket = series[idx].bucket;
      const label = bucket.length > 10 ? bucket.slice(11) : bucket;
      const half = ctx.measureText(label).width / 2;
      const x = Math.min(width - half, Math.max(half, padLeft + (n > 1 ? idx * stepX : chartW / 2)));
      if (x + half > rightEdge) continue;
      ctx.fillText(label, x, height - padTop);
      rightEdge = x - half - 12;
    }

    // Store positions for hover tooltip
    canvas._chartData = {
      series, padLeft, padTop, chartW, chartH, stepX, n
    };
  }

  // Chart Hover
  const canvasEl = root.getElementById("trend-canvas");
  const tooltipEl = root.getElementById("chart-tooltip");
  if (canvasEl && tooltipEl) {
    canvasEl.addEventListener("mousemove", (e) => {
      if (!canvasEl._chartData) return;
      const { series, padLeft, padTop, chartW, chartH, stepX, n } = canvasEl._chartData;
      const rect = canvasEl.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      if (mouseX < padLeft || mouseX > padLeft + chartW) {
        tooltipEl.style.display = "none";
        return;
      }

      let closestIdx = 0;
      if (n > 1) {
        closestIdx = Math.round((mouseX - padLeft) / stepX);
        closestIdx = Math.max(0, Math.min(n - 1, closestIdx));
      }

      const pt = series[closestIdx];
      if (!pt) return;

      tooltipEl.style.display = "block";

      while (tooltipEl.firstChild) tooltipEl.removeChild(tooltipEl.firstChild);
      tooltipEl.appendChild(el("div", { style: { fontWeight: "700", marginBottom: "4px" } }, pt.bucket));
      tooltipEl.appendChild(el("div", null, tr("Token 命中率: ") + (pt.token_hit_rate || 0).toFixed(1) + "%"));
      tooltipEl.appendChild(el("div", null, tr("请求命中率: ") + (pt.request_hit_rate || 0).toFixed(1) + "%"));
      tooltipEl.appendChild(el("div", null, tr("请求量: ") + formatNumber(pt.requests) + tr(" 次")));
      tooltipEl.appendChild(el("div", null, tr("读取 Tokens: ") + formatNumber(pt.cache_read)));
      tooltipEl.style.left = Math.max(0, Math.min(rect.width - tooltipEl.offsetWidth, mouseX + 10)) + "px";
      tooltipEl.style.top = Math.max(0, Math.min(rect.height - tooltipEl.offsetHeight, mouseY - 70)) + "px";
    });

    canvasEl.addEventListener("mouseleave", () => {
      tooltipEl.style.display = "none";
    });
  }

  // Diff Drawer
  async function openDiffDrawer(recordId) {
    const backdrop = root.getElementById("drawer-backdrop");
    const drawer = root.getElementById("diff-drawer");
    const body = root.getElementById("drawer-body");
    if (!drawer || !body) return;

    state.currentDiff = null;
    drawer.classList.add("open");
    if (backdrop) backdrop.style.display = "block";

    while (body.firstChild) body.removeChild(body.firstChild);
    body.appendChild(el("div", { className: "empty-state" }, tr("正在加载 Diff 数据...")));

    try {
      const resp = await apiFetch("/cache/records/diff?id=" + encodeURIComponent(recordId));
      if (!resp.ok) {
        body.replaceChildren(el("div", { className: "badge badge-danger" }, resp.status === 404 ? (language === "en" ? "Cache detail expired or missing" : "缓存明细已过期或不存在") : tr("加载 Diff 失败 (HTTP ") + resp.status + ")"));
        return;
      }
      const diffData = await resp.json();
      state.currentDiff = diffData;
      renderDiffContent(body, diffData);
    } catch (e) {
      while (body.firstChild) body.removeChild(body.firstChild);
      body.appendChild(el("div", { className: "badge badge-danger" }, tr("Diff 请求异常: ") + e.message));
    }
  }

  function closeDiffDrawer() {
    const backdrop = root.getElementById("drawer-backdrop");
    const drawer = root.getElementById("diff-drawer");
    if (drawer) drawer.classList.remove("open");
    if (backdrop) backdrop.style.display = "none";
  }

  function renderDiffContent(container, data) {
    while (container.firstChild) container.removeChild(container.firstChild);

    const rec = data.record;
    const prev = data.previous;
    const cmp = data.comparison || {};

    if (!rec) {
      container.appendChild(el("div", { className: "empty-state" }, tr("未找到对应记录详情")));
      return;
    }

    // Section 1: Overview & Diagnosis
    const diagCard = el("div", { className: "diff-section-card" },
      el("div", { className: "diff-section-title" }, tr("诊断归因与原因分析")),
      el("div", { className: "diff-section-title" },
        el("span", null, formatMissReason(cmp.miss_reason || rec.miss_reason))
      )
    );

    const explanation = getDiagnosisExplanation(cmp, rec, prev);
    diagCard.appendChild(el("div", { className: "diff-note" }, explanation));
    container.appendChild(diagCard);

    // Section 2: Metadata Comparison (Current vs Previous)
    const metaCard = el("div", { className: "diff-section-card" },
      el("div", { className: "diff-section-title" }, tr("轮次元数据对比 (Current vs Previous)")),
      el("div", { className: "diff-meta-grid" },
        el("div", { className: "diff-meta-item" },
          el("span", { className: "diff-meta-label" }, tr("当前记录 ID")),
          el("span", { className: "diff-meta-val" }, rec.id)
        ),
        el("div", { className: "diff-meta-item" },
          el("span", { className: "diff-meta-label" }, tr("前序记录 ID")),
          el("span", { className: "diff-meta-val" }, prev ? prev.id : tr("(无前序，会话首轮)"))
        ),
        el("div", { className: "diff-meta-item" },
          el("span", { className: "diff-meta-label" }, tr("当前时间")),
          el("span", { className: "diff-meta-val" }, formatDate(rec.timestamp))
        ),
        el("div", { className: "diff-meta-item" },
          el("span", { className: "diff-meta-label" }, tr("前序时间")),
          el("span", { className: "diff-meta-val" }, prev ? formatDate(prev.timestamp) : "-")
        ),
        el("div", { className: "diff-meta-item" },
          el("span", { className: "diff-meta-label" }, tr("模型")),
          el("span", { className: "diff-meta-val" }, rec.display_model || rec.model)
        ),
        el("div", { className: "diff-meta-item" },
          el("span", { className: "diff-meta-label" }, tr("前序模型")),
          el("span", { className: "diff-meta-val" }, prev ? (prev.display_model || prev.model) : "-")
        ),
        el("div", { className: "diff-meta-item" },
          el("span", { className: "diff-meta-label" }, tr("会话标识 (Session Key)")),
          el("span", { className: "diff-meta-val" }, rec.effective_session_key || rec.session_id || "-")
        ),
        el("div", { className: "diff-meta-item" },
          el("span", { className: "diff-meta-label" }, language === "en" ? "CPA credential" : "CPA 凭据"),
          el("span", { className: "diff-meta-val" },
            credentialLabel(rec.auth_id),
            cmp.auth_changed ? el("span", { className: "badge badge-danger", style: { marginLeft: "6px" } }, language === "en" ? "Changed" : "已变化") : null
          )
        )
      )
    );
    container.appendChild(metaCard);

    // Section 3: Structural Diff Metrics
    const structCard = el("div", { className: "diff-section-card" },
      el("div", { className: "diff-section-title" }, tr("消息结构对齐指标")),
      el("div", { style: { display: "flex", gap: "10px", flexWrap: "wrap" } },
        el("span", { className: "badge badge-primary" }, tr("相同前缀消息: ") + cmp.identical_leading_messages + tr(" 轮")),
        el("span", { className: "badge " + (cmp.append_only ? "badge-success" : "badge-warning") },
          cmp.append_only ? tr("✅ 严格仅追加 (Append-Only)") : tr("⚠️ 前缀已分叉")
        ),
        cmp.auth_changed ? el("span", { className: "badge badge-danger" }, language === "en" ? "CPA credential changed" : "CPA 凭据变化") : null,
        cmp.hashes_truncated ? el("span", { className: "badge badge-warning" }, tr("⚠️ 哈希序列超过上限已截断")) : null
      )
    );

    if (cmp.changed_fields && cmp.changed_fields.length > 0) {
      structCard.appendChild(el("div", { className: "diff-note warning" },
        tr("变更顶层字段: ") + cmp.changed_fields.join(", ")
      ));
    }

    if (cmp.changed_options && cmp.changed_options.length > 0) {
      structCard.appendChild(el("div", { className: "diff-note warning" },
        tr("变更模型参数 (Options): ") + cmp.changed_options.join(", ")
      ));
    }
    container.appendChild(structCard);

    // Section 4: Hash Sequence Visualization
    const hashCard = el("div", { className: "diff-section-card" },
      el("div", { className: "diff-section-title" }, tr("消息哈希序列对比 (严格内容无害化摘要)")),
      el("div", { className: "diff-note" },
        tr("绿色表示前序会话前缀完全匹配，黄色为首次分叉消息，蓝色为当前轮次新追加消息。")
      )
    );

    const hashList = el("div", { className: "hash-list" });
    const curHashes = rec.fingerprint?.message_hashes || [];
    const prevHashes = prev?.fingerprint?.message_hashes || [];
    const commonCount = cmp.identical_leading_messages || 0;

    if (curHashes.length === 0) {
      hashList.appendChild(el("div", { className: "empty-state" }, tr("未提取到消息哈希指纹 (trace_enabled 可能未开启)")));
    } else {
      curHashes.forEach((h, idx) => {
        let itemClass = "hash-append";
        let statusText = tr("新增轮次 (Appended)");

        if (idx < commonCount) {
          itemClass = "hash-match";
          statusText = tr("完全匹配 (Matched)");
        } else if (idx === commonCount && prevHashes.length > commonCount) {
          itemClass = "hash-diff";
          statusText = tr("前缀分叉点 (Diverged)");
        }

        const item = el("div", { className: "hash-item " + itemClass },
          el("span", null, "#" + (idx + 1) + " [" + statusText + "]"),
          el("span", { style: { letterSpacing: "0.5px" } }, h)
        );
        hashList.appendChild(item);
      });
    }

    hashCard.appendChild(hashList);
    container.appendChild(hashCard);
  }

  function getDiagnosisExplanation(cmp, cur, prev) {
    if (!prev) {
      return tr("这是当前会话在监测期内的首轮交互（冷启动）。主流 LLM 提供商仅在后续且携带相同历史前缀的请求中提供缓存命中优惠。");
    }
    if (cmp.auth_changed) {
      return tr("CPA 凭据发生变化。两次请求可能使用不同的缓存，无法确认供应商内部账号。");
    }
    if (cmp.changed_fields && cmp.changed_fields.includes("system_hash")) {
      return tr("检测到系统提示词 (System Prompt) 发生了变更。系统提示词位于整个对话的最前端，一旦更改将导致全量历史缓存失效。");
    }
    if (cmp.changed_fields && cmp.changed_fields.includes("tools_hash")) {
      return tr("检测到工具定义 (Tools/Function Definitions) 发生了变更，导致前置结构变化，无法复用上轮缓存。");
    }
    if (!cmp.append_only && cmp.identical_leading_messages < (prev.fingerprint?.message_count || 0)) {
      return tr("历史消息前缀已被编辑或缩减（分叉位于第 ") + (cmp.identical_leading_messages + 1) + tr(" 轮消息）。提供商无法匹配已有前缀，需要重新对分叉后的内容计算全量上下文。");
    }
    if (cur.tokens && cur.tokens.cache_read > 0) {
      return tr("本次有缓存读取。仅凭命中量无法确定复用了哪一轮或哪个上游账号。");
    }
    return tr("请求前缀结构保持一致，但上游提供商未返回命中 Token。可能由于上游提供商缓存生命周期到期（TTL 超时），或上游节点负载较高导致缓存被驱逐。");
  }

  // Approach B: Config Update & Polling
  async function updateTraceEnabled(enabled) {
    if (state.isPollingConfig) return;
    state.isPollingConfig = true;

    const toggle = root.getElementById("trace-toggle");
    if (toggle) toggle.disabled = true;
    safeSetText("trace-status-text", tr("正在同步..."));

    try {
      const patchResp = await apiFetch("/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trace_enabled: enabled })
      });

      if (!patchResp.ok) {
        throw new Error(tr("PATCH config 失败: HTTP ") + patchResp.status);
      }

      // Poll status until omit_body_after === !enabled
      const expectedOmit = !enabled;
      const startTime = Date.now();
      let synced = false;

      while (Date.now() - startTime < 5000) {
        await new Promise(r => setTimeout(r, 300));
        const curStatus = await fetchStatus();
        if (curStatus && curStatus.omit_body_after === expectedOmit) {
          synced = true;
          break;
        }
      }

      if (synced) {
        showToast(tr("运行时指纹追踪状态已更新为: ") + (enabled ? "ON" : "OFF"), "success");
      } else {
        showToast(tr("配置已提交，但挂载状态同步超时"), "warning");
      }
    } catch (e) {
      showToast(tr("更新配置失败: ") + e.message, "error");
      if (toggle && state.status) {
        toggle.checked = Boolean(state.status.trace_enabled);
      }
    } finally {
      state.isPollingConfig = false;
      if (toggle) toggle.disabled = false;
      renderStatus();
    }
  }

  async function reloadConfig() {
    showToast(tr("正在重载插件配置..."), "info");
    try {
      const resp = await apiFetch("/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });

      if (!resp.ok) {
        throw new Error("HTTP " + resp.status);
      }

      const configResp = await apiFetch("/config");
      if (!configResp.ok) throw new Error(tr("读取配置失败: HTTP ") + configResp.status);
      const expected = await configResp.json();
      const deadline = Date.now() + 5000;
      let synced = false;
      do {
        const active = await fetchStatus();
        synced = active && ["trace_enabled", "retention_days", "max_disk_mb", "max_message_hashes"]
          .every(key => expected[key] === undefined || active[key] === expected[key])
          && active.omit_body_after === !active.trace_enabled;
        if (synced) break;
        await new Promise(resolve => setTimeout(resolve, 300));
      } while (Date.now() < deadline);
      await fetchSummary();
      await fetchRecords();
      showToast(synced ? tr("配置已重载并与宿主进程同步！") : tr("配置已提交，运行时同步仍在等待中"), synced ? "success" : "warning");
    } catch (e) {
      showToast(tr("重载配置异常: ") + e.message, "error");
    }
  }

  // Settings Modal
  function openSettingsModal() {
    const modal = root.getElementById("settings-modal-backdrop");
    if (!modal) return;
    if (state.status) {
      const ret = root.getElementById("setting-retention-days");
      const disk = root.getElementById("setting-max-disk-mb");
      const hashes = root.getElementById("setting-max-message-hashes");
      if (ret) ret.value = state.status.retention_days ?? 14;
      if (disk) disk.value = state.status.max_disk_mb ?? 200;
      if (hashes) hashes.value = state.status.max_message_hashes ?? 512;
    }
    modal.style.display = "flex";
  }

  function closeSettingsModal() {
    const modal = root.getElementById("settings-modal-backdrop");
    if (modal) modal.style.display = "none";
  }

  async function saveSettings() {
    for (const input of root.querySelectorAll("#settings-modal-backdrop input")) {
      if (!input.reportValidity()) return;
    }
    const ret = parseInt(root.getElementById("setting-retention-days")?.value || "14", 10);
    const disk = parseInt(root.getElementById("setting-max-disk-mb")?.value || "200", 10);
    const hashes = parseInt(root.getElementById("setting-max-message-hashes")?.value || "512", 10);

    try {
      const resp = await apiFetch("/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          retention_days: ret,
          max_disk_mb: disk,
          max_message_hashes: hashes
        })
      });

      if (!resp.ok) throw new Error("HTTP " + resp.status);

      closeSettingsModal();
      showToast(tr("保留配置已保存"), "success");
      await fetchStatus();
    } catch (e) {
      showToast(tr("保存配置失败: ") + e.message, "error");
    }
  }

  async function purgeData(all) {
    if (!all && state.status?.retention_days === 0) return showToast(language === "en" ? "Age-based retention is disabled" : "未设置按天清理，请先设置保留天数。", "warning");
    const msg = all ? (language === "en" ? "Delete all cache details? Session history and evaluation records will be kept." : "永久删除全部缓存明细？长会话历史和模型测试记录会保留。") : tr("确认清理所有过期数据吗？");
    if (!confirm(msg)) return;

    try {
      const body = all ? { all: true } : { older_than_days: state.status?.retention_days || 14 };
      const resp = await apiFetch("/cache/purge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });

      if (!resp.ok) throw new Error("HTTP " + resp.status);
      const res = await resp.json();

      showToast(tr("清理完成！已删除 ") + res.deleted_records + tr(" 条记录 (") + res.deleted_files + tr(" 个文件)"), "success");
      closeSettingsModal();
      await fetchStatus();
      await fetchSummary();
      await fetchRecords();
    } catch (e) {
      showToast(tr("清理失败: ") + e.message, "error");
    }
  }

  // Event Wiring
  function setupEventListeners() {


    root.querySelectorAll("header a.nav-link").forEach(link => link.addEventListener("click", event => {
      event.preventDefault();
      root.getElementById(link.hash.slice(1))?.scrollIntoView({block:"start"});
      root.querySelectorAll("header a.nav-link").forEach(item => item.classList.remove("active"));
      link.classList.add("active");
    }));
    // Range buttons
    const rangeContainer = root.getElementById("range-selector");
    if (rangeContainer) {
      rangeContainer.addEventListener("click", (e) => {
        const btn = e.target.closest(".range-btn");
        if (!btn) return;
        rangeContainer.querySelectorAll(".range-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        state.currentRange = btn.dataset.range || "today";
        state.recordsOffset = 0;
        fetchSummary();
        fetchRecords();
      });
    }

    // Kind Select
    const kSelect = root.getElementById("kind-select");
    if (kSelect) {
      kSelect.addEventListener("change", (e) => {
        state.currentKind = e.target.value;
        state.recordsOffset = 0;
        fetchSummary();
        fetchRecords();
      });
    }

    // Model Select
    const mSelect = root.getElementById("model-select");
    if (mSelect) {
      mSelect.addEventListener("change", (e) => {
        state.currentModel = e.target.value;
        state.recordsOffset = 0;
        fetchSummary();
        fetchRecords();
      });
    }

    // Chart Model Select
    const chartMSelect = root.getElementById("chart-model-select");
    if (chartMSelect) {
      chartMSelect.addEventListener("change", (e) => {
        state.selectedChartModel = e.target.value;
        drawChart();
      });
    }

    // Provider Select
    const pSelect = root.getElementById("provider-select");
    if (pSelect) {
      pSelect.addEventListener("change", (e) => {
        state.currentProvider = e.target.value;
        state.recordsOffset = 0;
        fetchSummary();
        fetchRecords();
      });
    }

    // Status Select
    const sSelect = root.getElementById("status-select");
    if (sSelect) {
      sSelect.addEventListener("change", (e) => {
        state.currentStatus = e.target.value;
        state.recordsOffset = 0;
        fetchRecords();
      });
    }

    // Search Input
    const searchInput = root.getElementById("search-input");
    if (searchInput) {
      searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          state.searchQuery = searchInput.value.trim();
          state.recordsOffset = 0;
          fetchRecords();
        }
      });
    }

    // Refresh Button
    const refreshBtn = root.getElementById("refresh-btn");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => {
        if (searchInput) state.searchQuery = searchInput.value.trim();
        fetchStatus();
        fetchSummary();
        fetchRecords();
      });
    }

    // Auto Refresh Toggle
    const autoRef = root.getElementById("autorefresh-toggle");
    if (autoRef) {
      autoRef.addEventListener("change", (e) => {
        if (e.target.checked) startAutoRefresh();
        else stopAutoRefresh();
      });
    }

    // Fingerprint Toggle
    const traceToggle = root.getElementById("trace-toggle");
    if (traceToggle) {
      traceToggle.addEventListener("change", (e) => {
        updateTraceEnabled(e.target.checked);
      });
    }

    // Reload Config Button
    const reloadBtn = root.getElementById("reload-btn");
    if (reloadBtn) {
      reloadBtn.addEventListener("click", reloadConfig);
    }

    // Settings Modal
    const settingsBtn = root.getElementById("settings-btn");
    if (settingsBtn) settingsBtn.addEventListener("click", openSettingsModal);
    const settingsCancelBtn = root.getElementById("settings-cancel-btn");
    if (settingsCancelBtn) settingsCancelBtn.addEventListener("click", closeSettingsModal);
    const settingsSaveBtn = root.getElementById("settings-save-btn");
    if (settingsSaveBtn) settingsSaveBtn.addEventListener("click", saveSettings);

    const purgeExpBtn = root.getElementById("purge-expired-btn");
    if (purgeExpBtn) purgeExpBtn.addEventListener("click", () => purgeData(false));
    const purgeAllBtn = root.getElementById("purge-all-btn");
    if (purgeAllBtn) purgeAllBtn.addEventListener("click", () => purgeData(true));

    // Drawer Close
    const drawerCloseBtn = root.getElementById("drawer-close-btn");
    if (drawerCloseBtn) drawerCloseBtn.addEventListener("click", closeDiffDrawer);
    const drawerBackdrop = root.getElementById("drawer-backdrop");
    if (drawerBackdrop) drawerBackdrop.addEventListener("click", closeDiffDrawer);

    // Pagination
    const prevBtn = root.getElementById("prev-page-btn");
    if (prevBtn) {
      prevBtn.addEventListener("click", () => {
        if (state.recordsOffset > 0) {
          state.recordsOffset = Math.max(0, state.recordsOffset - state.recordsLimit);
          fetchRecords();
        }
      });
    }
    const nextBtn = root.getElementById("next-page-btn");
    if (nextBtn) {
      nextBtn.addEventListener("click", () => {
        if (state.recordsOffset + state.recordsLimit < state.recordsTotal) {
          state.recordsOffset += state.recordsLimit;
          fetchRecords();
        }
      });
    }
    const limitSelect = root.getElementById("records-limit-select");
    if (limitSelect) {
      limitSelect.addEventListener("change", (e) => {
        state.recordsLimit = parseInt(e.target.value, 10) || 50;
        state.recordsOffset = 0;
        fetchRecords();
      });
    }

    new ResizeObserver(drawChart).observe(canvasEl);

    // ESC key to close modal/drawer
    window.addEventListener("keydown", (e) => {
      if (active && e.key === "Escape") {
        closeDiffDrawer();
        closeSettingsModal();
      }
    });
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    state.autoRefreshInterval = setInterval(() => {
      refresh();
    }, 10000);
  }

  function stopAutoRefresh() {
    if (state.autoRefreshInterval) {
      clearInterval(state.autoRefreshInterval);
      state.autoRefreshInterval = null;
    }
  }


  async function refresh() {
    if (!active || document.hidden) return;
    const status = await fetchStatus();
    if (active && status?.cache_enabled) await Promise.all([fetchSummary(), fetchRecords()]);
  }
  const observer = new MutationObserver(drawChart);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-host", "style"] });
  root.getElementById("disable-cache").onclick = async () => {
    if (!confirm(language === "en" ? "Stop cache tracking? Existing details will be available after re-enabling it. Session history is independent." : "停用网关缓存追踪？重新启用后仍可查询原有明细。长会话观测不受影响。")) return;
    const result = await apiFetch("/config", {method:"PATCH", body:JSON.stringify({cache_enabled:false})});
    if (result.ok) { closeSettingsModal(); await refresh(); }
  };
  root.getElementById("enable-cache").onclick = async () => {
    const result = await apiFetch("/config", {method:"PATCH", body:JSON.stringify({cache_enabled:true})});
    if (result.ok) await refresh();
  };
  setupLanguage();
  setupEventListeners();
  return {
    refresh,
    openDiffDrawer,
    show() {
      if (active) return;
      active = new AbortController();
      drawChart();
      refresh();
      if (root.getElementById("autorefresh-toggle").checked) startAutoRefresh();
    },
    hide() {
      stopAutoRefresh();
      active?.abort();
      active = null;
      closeDiffDrawer();
      closeSettingsModal();
    }
  };
}
