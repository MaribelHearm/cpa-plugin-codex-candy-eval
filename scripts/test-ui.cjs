const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const webFile = name => fs.readFileSync(path.join(__dirname, '../internal/plugin/web', name), 'utf8');
const elements = new Map();
const noticeTimers = new Map();
const browserStorage = new Map();
let now = Date.now(), storageBlocked = false, storageWrites = 0;
let timerID = 0;
// Just enough of a node tree for keyed list rendering; nodes differ by markup, so a changed row is swapped whole.
const fakeNode = html => ({
  html, nodeName: html, parentNode: null,
  isEqualNode(other) { return other.html === html; },
  replaceWith(node) { const siblings = this.parentNode.childNodes; siblings[siblings.indexOf(this)] = node; node.parentNode = this.parentNode; this.parentNode = null; },
  get nextSibling() { const siblings = this.parentNode?.childNodes || []; return siblings[siblings.indexOf(this) + 1] ?? null; },
  get isConnected() { return !!this.parentNode; },
  remove() { if (this.parentNode) this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1); this.parentNode = null; },
});
function element(id) {
  if (!elements.has(id)) elements.set(id, {
    value: '', innerHTML: '', hidden: true, dataset: {}, childNodes: [],
    get firstChild() { return this.childNodes[0] ?? null; },
    insertBefore(node, ref) { node.remove(); const i = this.childNodes.indexOf(ref); this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, node); node.parentNode = this; },
    setAttribute(name, value) { this[name] = value; }, querySelector(selector) { return element(id + ' ' + selector); }, listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; },
    contains() { return false; }, focus() {}, showModal() { this.open = true; },
  });
  return elements.get(id);
}
const context = vm.createContext({
  TextEncoder, TextDecoder, Uint8Array, Uint32Array, DataView, atob, console, AbortController, AbortSignal, URL, URLSearchParams,
  location: { host: 'cpa.test', href: 'https://cpa.test/v0/resource/plugins/cpa-codex-candy-eval/ui' }, navigator: { userAgent: 'test-agent' },
  addEventListener() {},
  Date: class extends Date { static now() { return now; } },
  setTimeout(callback, delay) { const id = ++timerID; noticeTimers.set(id, { callback, delay }); return id; },
  clearTimeout(id) { noticeTimers.delete(id); },
  window: { crypto: {} }, // Verify the HTTP fallback, not just SubtleCrypto.
  document: { compatMode: 'CSS1Compat', documentElement: {style:{}}, getElementById: element, querySelectorAll: () => [], createElement: () => ({ set innerHTML(html) { this.content = { firstElementChild: fakeNode(html) }; } }) },
  sessionStorage: { getItem: () => null },
  localStorage: {
    getItem(key) { if (storageBlocked) throw new Error('Storage unavailable'); return browserStorage.get(key) || null; },
    setItem(key, value) { if (storageBlocked) throw new Error('Storage unavailable'); storageWrites++; browserStorage.set(key, value); },
  },
});
let source = ['vendor/markdown-it.min.js', 'vendor/markdown-it-cjk-friendly.min.js', 'vendor/texmath.js', 'vendor/temml.min.js', 'storage.js', 'host.js', 'providers.js', 'credentials.js', 'catalog.js', 'components.js', 'candy.js', 'siwc.js', 'fingerprint.js', 'watch.js', 'observe.js', 'pelican.js', 'app.js']
  .map(file => webFile(file).split('// Events and initialization.')[0]).join('\n');
source = source.replace('/*FINGERPRINT_CONFIG*/{}', JSON.stringify({requests:3,models:['gpt-6-astra','gpt-test'],aliases:{'gpt-6.1-sol':'gpt-6-astra'}}));
source = source.replace('/*PELICAN_VARIANTS*/[]', JSON.stringify([{id:'original',label:'原版',prompt:'p'},{id:'all-in-one',label:'多合一版',prompt:'q'}]));
vm.runInContext(source, context);
const run = code => vm.runInContext(code, context);
const plain = value => JSON.parse(JSON.stringify(value));
const filter = change => run(`Object.assign(credentialFilter, ${JSON.stringify(change)})`);
const visible = () => plain(run(`visibleCredentials().map(a => a.id)`));
const stableID = (kind, parts) => kind + ':' + crypto.createHash('sha256').update(kind + parts.map(x => '\0' + (x || '').trim()).join('')).digest('hex').slice(0, 12);

(async () => {
  let finishAPI;
  context.fetch = () => new Promise(resolve => { finishAPI = resolve; });
  run(`key='old-login'`);
  const previousLogin = run(`api('/test')`);
  run(`key='new-login'`);
  finishAPI({status:401,ok:false,text:async () => '{"error":"Expired login"}'});
  await assert.rejects(previousLogin, error => !(error instanceof run(`AuthError`)) && error.status === 401, 'a stale key must not sign out a newer login');
  delete context.fetch;
  for (const input of ['', 'abc', '中文配置', 'a'.repeat(1000)]) {
    assert.equal(await run(`sha256Hex(${JSON.stringify(input)})`), crypto.createHash('sha256').update(input).digest('hex'));
  }
  const panelRecord = (version, scope, state) => {
    const secret = Buffer.from('cli-proxy-api-webui::secure-storage|' + scope);
    const data = Buffer.from(JSON.stringify({ state }));
    return `enc::v${version}::` + data.map((byte, i) => byte ^ secret[i % secret.length]).toString('base64');
  };
  for (const [panel, version, scope] of [
    ['CPAMC v1', 1, 'cpa.test|test-agent'],
    ['CPAMC v2', 2, 'cpa.test'],
    ['CPAMP v2', 2, 'v2|cpa.test'],
  ]) {
    const managementKey = ' 面板-key-' + 'x'.repeat(64);
    browserStorage.set('cli-proxy-auth', panelRecord(version, scope, { managementKey }));
    assert.equal(run(`initialKey()`), managementKey.trim(), `${panel} saved login must be reused`);
    browserStorage.set('cli-proxy-theme', panelRecord(version, scope, { theme: 'dark' }));
    assert.equal(run(`panelValue('cli-proxy-theme').state.theme`), 'dark', `${panel} theme uses the same storage format`);
  }
  browserStorage.set('cli-proxy-auth', JSON.stringify({ state: { managementKey: ' plain-key ' } }));
  assert.equal(run(`initialKey()`), 'plain-key');
  for (const invalid of ['not JSON', 'enc::v2::!', 'enc::v2::e30=', JSON.stringify({ state: { managementKey: 123 } })]) {
    browserStorage.set('cli-proxy-auth', invalid);
    assert.equal(run(`initialKey()`), '', 'unreadable panel logins must fall back to manual login');
  }
  storageBlocked = true;
  assert.equal(run(`initialKey()`), '', 'blocked storage must not prevent manual login');
  storageBlocked = false;
  browserStorage.delete('cli-proxy-auth');
  browserStorage.delete('cli-proxy-theme');
  assert.equal(run(`initialKey()`), '');
  const nativeURL = context.location.href;
  context.location.href = 'https://cpa.test/console/api/v1/plugin-host/v0/resource/plugins/cpa-codex-candy-eval/ui';
  browserStorage.set('cli-proxy-auth', JSON.stringify({ state: { managementKey: 'stale-panel-key' } }));
  context.sessionStorage = { getItem: () => 'stale-plugin-key' };
  assert.equal(run(`key = initialKey()`), null, 'OMC uses its session even when saved CPA logins exist');
  const requests = [];
  context.fetch = async (url, init) => { requests.push({url, ...init}); return {ok:true, status:200, text:async () => '{}'}; };
  await run(`api(BASE + '/state')`);
  await run(`api('/v1/models', {apiKey:'client-key'})`);
  assert.equal(requests[0].headers.Authorization, undefined, 'OMC management requests must not send an explicit key');
  assert.equal(requests[1].headers.Authorization, 'Bearer client-key', 'model discovery still uses the client key');
  const writesBeforeSession = storageWrites;
  await run(`openCatalogCache(key)`);
  run(`saveCatalogCache()`);
  assert.equal(storageWrites, writesBeforeSession, 'session catalog data must not persist across logins');
  context.fetch = async () => ({ok:false, status:401, text:async () => '{}'});
  await assert.rejects(run(`api(BASE + '/state')`), /面板登录已过期/);
  run(`showLogin('Expired')`);
  assert.equal(element('login-form').hidden, true, 'an expired host session must not prompt for a management key');
  delete context.fetch;
  context.location.href = nativeURL;
  context.sessionStorage = { getItem: () => null };
  browserStorage.delete('cli-proxy-auth');
  run(`key = initialKey()`);

  const themeRoot = (dataset = {}, values = {}) => {
    const props = new Map(Object.entries(values));
    return { dataset, style: { getPropertyValue: key => props.get(key) || '', setProperty: (key, value) => props.set(key, value), removeProperty: key => props.delete(key) },
      hasAttribute(name) { return name === 'data-cpamp-plugin-host' && this.cpamp; },
      ownerDocument: { defaultView: { getComputedStyle: element => element.style }, fonts: new Set() } };
  };
  const root = themeRoot(), shell = themeRoot({theme:'light'});
  const omc = themeRoot({theme:'paper', themeMode:'light'}, {'--bg':'#fff', '--fg':'#222', '--font-ui':'Custom Sans'});
  const font = {}; omc.ownerDocument.fonts.add(font);
  const top = { document: {documentElement:omc} }; top.parent = top;
  const media = { matches:false, addEventListener() {} };
  let syncTheme;
  const theming = vm.createContext({ ...context,
    window: { parent: { document: {documentElement:shell}, parent:top } },
    document: {documentElement:root, fonts:new Set()}, matchMedia: () => media,
    MutationObserver: class { constructor(callback) { syncTheme = callback; } observe() {} },
  });
  vm.runInContext(webFile('host.js') + '\nfollowPanelTheme();', theming);
  assert.equal(root.dataset.host, 'omc', 'the theme shell must not hide the outer OMC palette');
  assert(theming.document.fonts.has(font), 'custom font faces must be available in the plugin document');
  omc.dataset.themeMode = 'dark'; omc.style.setProperty('--bg', '#111'); omc.style.setProperty('--font-ui', 'Other Sans'); syncTheme();
  assert.equal(root.dataset.theme, 'dark', 'OMC mode takes precedence over a stale intermediate shell');
  assert.equal(root.style.getPropertyValue('--omc-bg'), '#111');
  assert.equal(root.style.getPropertyValue('--omc-font-ui'), 'Other Sans');
  delete omc.dataset.themeMode; root.cpamp = true; shell.dataset.theme = 'dark'; syncTheme();
  assert.equal(root.dataset.host, 'cpamp');
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.style.getPropertyValue('--omc-bg'), '', 'detached OMC tokens must not leak into other panels');
  root.cpamp = false; delete shell.dataset.theme;
  browserStorage.set('cli-proxy-theme', panelRecord(2, 'cpa.test', {theme:'light'})); syncTheme();
  assert.equal(root.dataset.host, 'cpamc');
  assert.equal(root.dataset.theme, 'light', 'CPAMC retains its paper theme');
  browserStorage.delete('cli-proxy-theme'); media.matches = true; syncTheme();
  assert.equal(root.dataset.theme, 'dark', 'standalone pages follow the system when no panel theme exists');
  theming.window = { get parent() { throw new Error('Cross-origin frame'); } };
  assert.doesNotThrow(() => vm.runInContext('followPanelTheme()', theming));
  const key = 'synthetic-private-api-key';
  const config = {
    'codex-api-key': [{ 'api-key': key, prefix: 'prefix', headers: { Z: 'z', A: 'a' }, weight: 0, priority: 99 }, { 'api-key': key, prefix: 'prefix', headers: { A: 'a', Z: 'z' }, 'excluded-models': ['gpt-test', ' * '] }],
    'claude-api-key': [{ 'base-url': 'https://example.test' }],
    'meta-api-key': [{ 'api-key': 'meta-test-key' }],
    'vertex-api-key': [{ 'api-key': 'vertex-key', 'excluded-models': ['*'], priority: -3 }],
    'openai-compatibility': [{ name: 'Demo', disabled: true, 'api-key-entries': [{ 'api-key': key }] }, { name: 'Demo', priority: 7, 'api-key-entries': [{ 'api-key': key, priority: 100 }] }, { name: 'No-key', priority: 9, 'base-url': 'https://example.test' }],
  };
  const credentials = plain(await run(`configuredCredentials(${JSON.stringify(config)})`));
  const codexID = stableID('codex:apikey', [key, '', '', 'prefix', 'A\0a\0Z\0z\0']);
  const codex = credentials.filter(x => x.provider === 'codex');
  assert.equal(codex[0].id, codexID);
  assert.equal(codex[0].name, 'synthe…-key');
  assert.equal(run(`previewCredential('short-key')`), '*********');
  assert.equal(run(`previewCredential('  1234567890123  ')`), '123456…0123');
  assert.equal(codex[1].id, codexID + '-1');
  assert.deepEqual(codex.map(x => x.disabled), [false, true], 'only the exclude-all rule disables a config key');
  assert.deepEqual(codex.map(x => x.priority), [99, 0]);
  assert.equal(credentials.find(x => x.provider === 'vertex').priority, -3);
  assert.equal(credentials.find(x => x.provider === 'openai-compatible-demo').priority, 7, 'OpenAI-compatible keys inherit the provider priority');
  assert.equal(credentials.find(x => x.provider === 'openai-compatible-no-key').priority, 9);
  assert.equal(credentials.find(x => x.provider === 'claude').id, stableID('claude:apikey', ['', 'https://example.test', '', '', '']));
  assert.equal(credentials.find(x => x.provider === 'openai-compatible-demo').id, stableID('openai-compatibility:demo', [key, '', '']));
  assert.equal(credentials.find(x => x.provider === 'openai-compatible-no-key').id, stableID('openai-compatibility:no-key', ['https://example.test']));
  assert.equal(credentials.find(x => x.provider === 'vertex').disabled, true);
  assert(!JSON.stringify(credentials).includes(key));
  assert.equal(credentials.find(x => x.provider === 'claude').base_url, 'https://example.test');
  assert.equal(credentials.find(x => x.provider === 'openai-compatible-demo').provider_name, 'Demo');
  for (const [field, family] of [['gemini-api-key','gemini'],['claude-api-key','claude'],['meta-api-key','meta'],['vertex-api-key','vertex']]) {
    const runtime = {[field]:[{'api-key':key,'base-url':'https://a.test'},{'api-key':key,'base-url':'https://a.test'}]};
    const groups = {[family]:[{name:' First ','base-url':'https://a.test',keys:[{'api-key':key}]},{name:'Second','base-url':'https://a.test',keys:[{'api-key':key}]}]};
    const named = plain(await run(`configuredCredentials(${JSON.stringify(runtime)}, ${JSON.stringify(groups)})`));
    assert.deepEqual(named.map(a => a.id), plain(await run(`configuredCredentials(${JSON.stringify(runtime)})`)).map(a => a.id), 'names must not change CPA identities');
    assert.deepEqual(named.map(a => a.provider_name), ['First','Second'], family + ' names must follow source order');
  }
  const groupNames = (runtime, groups) => run(`configuredCredentials(${JSON.stringify(runtime)}, ${JSON.stringify(groups)})`).then(list => plain(list.map(a => a.provider_name)));
  assert.deepEqual(await groupNames({'meta-api-key':[{'api-key':'k','base-url':'https://default.test'}]}, {meta:[{name:'Default',keys:[{'api-key':'k'}]}]}), ['Default'], 'URLs CPA fills in must keep the group name');
  assert.deepEqual(await groupNames({'gemini-api-key':[{'api-key':'k',prefix:'a',headers:{A:'a'}},{'api-key':'k',prefix:'b',headers:{B:'b'}}]}, {gemini:[
    {name:'First',prefix:'/a/',headers:{' A ':' a ','':'x'},keys:[{'api-key':'k',headers:null}]},
    {name:'Duplicate',prefix:'a',headers:{A:'a'},keys:[{'api-key':'k'}]},
    {name:'Override',prefix:'group',keys:[{'api-key':'k',prefix:'b',headers:{B:'b'}}]},
  ]}), ['First','Override'], 'deduplicated keys and key overrides must not shift names');

  const configuredView = run(`credentialView({id:'c',source:'ai_providers',provider:'claude',provider_name:'DeepSeek',name:'synthe…-key',base_url:'https://api.example.test/anthropic'}, false)`);
  assert(configuredView.includes('<span class="name">api.example.test/anthropic</span>'));
  assert(configuredView.includes('<div class="api-key name mono">synthe…-key</div>'));
  assert(configuredView.includes('<span>DeepSeek</span>'));
  assert(run(`credentialView({id:'c',source:'ai_providers',provider:'gemini',name:'k'}, false)`).includes('默认地址'));
  run(`credentials = [{id:'a',source:'ai_providers',provider:'openai-compatible-demo'},{id:'b',source:'ai_providers',provider:'openai-compatibility'}]; renderCredentialFilters()`);
  assert.equal(element('candy-credential-type').innerHTML.match(/value="ai_providers:openai-compatibility"/g).length, 1, 'OpenAI-compatible providers share one type');
  filter({type:'ai_providers:openai-compatibility'});
  assert.equal(visible().length, 2);
  filter({type:'auth_files:codex'});
  run(`credentials = []`);

  assert.equal(run(`HIDDEN_MODEL('vendor/IMAGE-preview')`), true);
  run(`initializeCandy(); catalogCache.models = {time:Date.now(),ids:['prefix/model','gpt-5.6-sol','claude-sonnet','gpt-6.1-sol']}; fillModels()`);
  assert.equal(element('candy-model').value, 'gpt-6.1-sol');
  assert.equal(element('candy-effort').value, 'low');
  assert.equal(element('candy-model').innerHTML, '<option value="gpt-6.1-sol">gpt-6.1-sol</option><option value="gpt-5.6-sol">gpt-5.6-sol</option><option value="claude-sonnet">claude-sonnet</option><option value="prefix/model">prefix/model</option>');
  assert.equal(element('fingerprint-model').innerHTML, element('candy-model').innerHTML);
  const sortedModels = ['gpt-6.1-astra','gpt-6.1-sol','gpt-6.1-terra','gpt-6.1-luna','gpt-6-astra','gpt-6-sol','gpt-6-terra','gpt-6-luna','gpt-5.6-sol','codex-auto-review(high)','codex-auto-review','claude-sonnet-4.6','claude-opus-4.6','claude-opus-4.5','gemini-pro','qwen'];
  assert.deepEqual(plain(run(`${JSON.stringify([...sortedModels].reverse())}.sort(compareModels)`)), sortedModels);
  assert.deepEqual(plain(run(`['gpt-6.9-sol','gpt-6.10-sol','gpt-7-sol'].sort(compareModels)`)), ['gpt-7-sol','gpt-6.10-sol','gpt-6.9-sol']);
  assert.deepEqual(plain(run(`['gpt-6-luna','vendor/gpt-6.1-sol','gpt-6-astra','vendor/claude-sonnet','other'].sort(compareModels)`)), ['vendor/gpt-6.1-sol','gpt-6-astra','gpt-6-luna','vendor/claude-sonnet','other']);
  element('candy-model').value = '';
  run(`savePreference('candy-model', 'gpt-5.6-sol'); savePreference('candy-effort', 'high'); fillModels(); initializeCandy()`);
  assert.equal(element('candy-model').value, 'gpt-5.6-sol', 'saved selections survive the new default');
  assert.equal(element('candy-effort').value, 'high');
  run(`savePreference('candy-effort', 7); initializeCandy()`);
  assert.equal(element('candy-effort').value, 'low', 'saved values of the wrong type fall back');
  assert.equal(run(`availableCredential({running:{test:'fingerprint'}})`), false);
  assert.equal(run(`fmtPercent(0.12345)`), '12.3%');
  assert.equal(run(`fingerprintConcurrency()`), 3);
  element('fingerprint-concurrency').value = '10';
  assert.equal(run(`fingerprintConcurrency()`), 3, 'concurrency is capped at the request count');
  assert(run(`fingerprintOutcome({status:'partial',attribution:{prediction:'gpt-test',prediction_name:'<script>',family_prediction_name:'GPT',used_outputs:2}})`).includes('&lt;script&gt;'));
  assert(run(`fingerprintOutcome({status:'cancelled'})`).includes('测试已停止'));
  assert(!run(`fingerprintOutcome({status:'failed',error:'<error>'})`).includes('&lt;error&gt;'), 'raw failures belong in the detail dialog, not the result table');
  assert(run(`fingerprintOutcome({status:'completed',attribution:{prediction:'gpt-test',prediction_name:'gpt-test',family_prediction_name:'GPT',used_outputs:3,probability:0.834}})`).includes('83.4%'));
  assert.equal(run(`fingerprintComparison({status:'completed',model:'openai/GPT-6.1-sol',attribution:{prediction:'gpt-6-astra'}}).tone`), 'ok', 'gpt-6.1-sol shares the gpt-6-astra candidate');
  assert.equal(run(`fingerprintComparison({status:'completed',model:'constructor',attribution:{prediction:'other-model'}}).tone`), 'warn');
  assert.equal(run(`fingerprintComparison({status:'cancelled',model:'gpt-test',attribution:{prediction:'gpt-test'}}).tone`), 'neutral');
  const notModel = run(`fingerprintOutcome({status:'completed',model:'gpt-test',attribution:{decision:'not_model',prediction:'',probability:null,used_outputs:3}})`);
  assert(notModel.includes('不像语言模型回答') && !notModel.includes('fingerprint-probability'));
  const partial = run(`fingerprintResultHTML({status:'partial',model:'gpt-6.1-sol',attribution:{decision:'partial',prediction:'gpt-6-astra',prediction_name:'gpt-6-astra/6.1-sol',probability:null,family_prediction_name:'GPT',used_outputs:2,results:[{model:'gpt-6-astra',display_name:'gpt-6-astra/6.1-sol',probability:null,score:2.1}]}})`);
  assert(partial.includes('不计算归因概率') && !partial.includes('NaN'));
  run(`refreshing = true; renderPageActions()`);
  assert.equal(element('refresh').disabled, true);
  assert.equal(element('refresh')['aria-busy'], true);
  run(`refreshing = false; renderPageActions()`);
  assert.equal(element('refresh').disabled, false);
  run(`var detailPaths = []; api = async (path) => { detailPaths.push(path); return {id:'failed',time:'2026-09-28T00:00:00Z',status:'failed',model:'<model>',error:'<request failed>',duration_ms:0}; }`);
  await run(`openResultDetail('fingerprint', 'cred/1', 'failed', showFingerprintDetail)`);
  assert.equal(element('fingerprint-detail').open, true);
  assert.deepEqual(plain(run(`detailPaths`)), [run(`BASE`) + '/fingerprint/record?credential_id=cred%2F1&id=failed'], 'details load on demand');
  assert.equal(element('fingerprint-detail-body').innerHTML.match(/&lt;request failed&gt;/g).length, 1);
  assert(!element('fingerprint-detail-body').innerHTML.includes('<model>'));
  assert(run(`renderFingerprintRow({id:'progress',name:'Test',source:'auth_files',provider:'codex',running:{test:'fingerprint',model:'gpt-test',done:2,total:3},fingerprints:[]})`).includes('2/3'));
  const historyRecord = {id:'record',time:'2026-09-28T00:00:00Z',model:'<model>',effort:'low',status:'correct',answer:'21',duration_ms:1200,input_tokens:1234,output_tokens:567,reasoning_tokens:89,attribution:{prediction:'<model>',prediction_name:'<model>',probability:0.9}};
  const answer = run(`answerHTML({answer:String.raw\`**答案：**21 <img src=x onerror=alert(1)> [a](javascript:alert(1)) ![b](https://example.com/b.png) \\(r\\le8\\) \\(\\href{javascript:alert(1)}{x}\\)\`})`);
  assert(answer.includes('<strong>答案：</strong>21 &lt;img') && answer.includes('<math') && !/<(img|a)\b|\shref=/.test(answer), 'answers render Markdown and TeX, never HTML, links or images');
  const frame = run(`pelicanFrame('<script>top.location = "x"</script>')`);
  assert(frame.startsWith('<iframe sandbox="allow-scripts" srcdoc="&lt;script&gt;top.location = &quot;x&quot;'), 'model pages run in an opaque origin, inside their srcdoc');
  assert(run(`pelicanHistory({id:'cred'}, {id:'drawn',time:'2026-09-28T00:00:00Z',model:'m',variant:'all-in-one',status:'failed',error:'e'})`).includes('aria-label="版本 多合一版"'), 'pelican records show their variant');
  const channel = {id:'c',kind:'api',name:'<channel>',base_url:'https://example.org/private/path',auth_id:'',entries:[]};
  const entry = {id:'independent',model:'gpt-test',request_model:'alias',name:'<entry>',effort:'high',every:3,tg:true,enabled:true,has_key:true,key:'never-render',next_run:'2026-12-18T12:00:00Z'};
  channel.entries.push(entry);
  run(`setWatch({revision:0,budget:0,spent:0,channels:[${JSON.stringify(channel)}],error:'<config>'}); renderWatch()`);
  const watchHTML = element('watch-rows').firstChild.html;
  assert(watchHTML.includes('预算暂停') && watchHTML.includes('&lt;entry&gt;') && !watchHTML.includes('private/path') && !watchHTML.includes('never-render'));
  assert(element('watch-stats').innerHTML.includes('&lt;config&gt;'));
  assert.deepEqual(plain(run('watchEntryFields(watchState.channels[0].entries[0])')), {name:'<entry>',model:'gpt-test',request_model:'alias',effort:'high',every:3,tg:true,enabled:true,key:'',multiplier:1});
  element('watch-name').value = 'renamed';
  element('watch-base').value = 'https://changed.example';
  assert.deepEqual(plain(run(`watchPayload('channel',watchState.channels[0])`)),{action:'channel',channel_id:'c',channel:{kind:'api',name:'renamed',base_url:channel.base_url,auth_id:''}});
  assert.deepEqual(plain(run(`watchPayload('run',watchState.channels[0],watchState.channels[0].entries[0])`)),{action:'run',channel_id:'c',entry_id:'independent'});
  assert(!run(`watchEntryForm({kind:'oauth'}, {})`).includes('watch-key'));
  const createForm = run(`watchEntryForm({kind:'api'}, null, true)`);
  for (const id of ['watch-key','watch-busy','watch-idle','watch-traffic','watch-window']) assert(createForm.includes('id="'+id+'"'));
  assert(!createForm.includes('watch-every'));
  assert(run(`watchEntryForm({kind:'provider'}, null, true)`).includes('watch-multiplier'));
  for (const id of ['observe-enabled','observe-persist']) assert(run(`observationForm()`).includes(id));
  assert.match(run(`observationHint({lag:2,delta:8,candidate_at:'2026-09-28T00:00:00Z'})`), /前 2 轮 · 差 8 Token/);
  assert.equal(run(`observationHint({boundary:'multiple'})`), '多个边界吻合');
  assert(!run(`watchEntryForm(watchState.channels[0],watchState.channels[0].entries[0])`).includes('never-render'));
  run(`watchState.budget=2; renderWatch()`);
  assert(element('watch-rows').firstChild.html.includes('下次'));
  run(`initializeWatch(); watchState.observe={enabled:true,targets:[{}]};
    watchState.samples=['first','second'].map(session=>({session,at:'2026-09-28T00:00:00Z',model:'m',reasoning:0})); renderWatch()`);
  assert(element('observe-results').hidden && !element('observe-toggle').hidden);
  assert.match(element('observe-status').textContent, /2 条指标/);
  element('observe-toggle').onclick();
  assert.equal(element('observe-body').innerHTML.match(/<tr>/g).length, 2);
  element('observe-session').value = 'first';
  element('observe-toggle').onclick();
  run('renderWatch()');
  assert(element('observe-results').hidden && !element('observe-body').innerHTML);
  element('observe-toggle').onclick();
  run('renderWatch()');
  assert(!element('observe-results').hidden && !element('observe-body').innerHTML.includes('second'));
  assert.match(element('observe-body').innerHTML, /first/);
  run(`watchState.journal={available:true}; archivePage={next:12,samples:[{...watchState.samples[1],group:'<group>',effort:'high',boundary:'compact'}]}; renderWatch()`);
  assert(!element('observe-next').hidden && element('observe-live').hidden);
  assert.match(element('observe-body').innerHTML, /second.*&lt;group&gt;.*high[\s\S]*上下文压缩/);
  run('setWatch(null); renderWatch()');
  assert.equal(run('archivePage'), null);
  assert(element('watch').hidden && element('observe-toggle').hidden && element('observe-results').hidden);
  const fingerprintRecord = {...historyRecord,id:'fingerprint',status:'completed'};
  const historyCredential = {id:'history',name:'Test',source:'auth_files',provider:'codex',candies:[historyRecord,{...historyRecord,id:'second'}],fingerprints:[fingerprintRecord,{...fingerprintRecord,id:'second'}],pelicans:[]};
  run(`candyExpanded.add('history'); fingerprintExpanded.add(JSON.stringify(['history', '<model>'])); fingerprintExpanded.add(JSON.stringify(['history', fingerprintModelID($('fingerprint-model').value)]))`);
  for (const renderer of ['renderCandyRow','renderFingerprintRow']) {
    const markup = run(`${renderer}(${JSON.stringify(historyCredential)})`);
    assert.equal((markup.match(/<article class="history-card">/g) || []).length, 2);
    assert(markup.includes('aria-label="推理 Token 89"') && !markup.includes('<model>'));
    assert(run(`${renderer}(${JSON.stringify({...historyCredential,siwc:[],candies:[],fingerprints:[]})})`).includes('暂无记录'));
  }
  const historyMarkup = (r) => run(`historyCard(${JSON.stringify(r)}, '')`);
  assert(historyMarkup({duration_ms:1200,input_tokens:null}).includes('输入 Token —'));
  const zeroCard = historyMarkup({duration_ms:0,input_tokens:0,output_tokens:0,reasoning_tokens:0});
  assert(zeroCard.includes('输入 Token 0') && !zeroCard.includes('推理 Token') && !zeroCard.includes('重试'));
  assert(historyMarkup({duration_ms:0,attempts:3}).includes('aria-label="重试 2 次"'));
  const stopping = run(`renderFingerprintRow(${JSON.stringify({...historyCredential,running:{test:'fingerprint',cancelling:true,model:'test',done:2,total:3}})})`);
  assert(stopping.includes('正在停止') && /data-fingerprint-cancel="history"[^>]*disabled/.test(stopping));
  assert(!run(`renderCandyRow(${JSON.stringify({...historyCredential,id:'skipped',candies:[{...historyRecord,status:'skipped'}]})})`).includes('输入 Token'));
  run(`savePreference('font-size', 999); initializeFontSize()`);
  assert.equal(element('font-reset').textContent, '100%');
  for (let i = 0; i < 5; i++) element('font-larger').onclick();
  assert.equal(element('font-larger').disabled, true);
  run(`initializeFontSize()`);
  assert.equal(run('document.documentElement.style.fontSize'), '150%');
  for (let i = 0; i < 7; i++) element('font-smaller').onclick();
  assert.equal(element('font-smaller').disabled, true);
  assert.equal(run(`preference('font-size', 100)`), 80);
  element('font-reset').onclick();
  assert.equal(run('document.documentElement.style.fontSize'), '100%');
  run(`switchTab('fingerprint')`);
  assert.equal(element('candy-panel').hidden, true);
  run(`switchTab('candy')`);
  run(`credentials = ${JSON.stringify([
    {id:'free',source:'auth_files',provider:'codex',plan_type:'free'},
    {id:'premium',source:'auth_files',provider:'codex',plan_type:'self_serve_business_prolite'},
    {id:'plus',source:'auth_files',provider:'codex',plan_type:' PLUS '},
    {id:'pro',source:'auth_files',provider:'codex',plan_type:'pro'},
    {id:'lite',source:'auth_files',provider:'codex',plan_type:'prolite'},
    {id:'max',source:'auth_files',provider:'codex',plan_type:'promax'},
    {id:'team',source:'auth_files',provider:'codex',plan_type:'team'},
    {id:'go',source:'auth_files',provider:'codex',plan_type:'go'},
    {id:'k12',source:'auth_files',provider:'codex',plan_type:'k12'},
    {id:'codex:apikey:1',source:'ai_providers',provider:'codex'},
  ])}`);
  filter({type:'all'});
  run(`renderCredentialFilters()`);
  assert.deepEqual([...element('candy-credential-plan').innerHTML.matchAll(/value="([^"]*)"/g)].map(m => m[1]), ['all','Pro ALL','Pro 500','Pro 200','Pro 100','Plus','Go','Business Premium','Business','Free','k12']);
  assert.equal(element('candy-plan-filter').hidden, false);
  assert.deepEqual(visible(), ['max','pro','lite','plus','go','premium','team','free','k12','codex:apikey:1']);
  filter({plan:'Pro 200'});
  assert.deepEqual(visible(), ['pro']);
  filter({plan:'Pro ALL'});
  assert.deepEqual(visible(), ['max','pro','lite']);
  run(`credentials = credentials.filter(a => a.id !== 'pro' && a.id !== 'max')`);
  assert(!run(`planChoices('all')`).includes('Pro ALL'), 'a single Pro plan needs no group');
  filter({type:'ai_providers:codex', plan:'all'});
  run(`renderCredentialFilters()`);
  assert.equal(element('candy-plan-filter').hidden, true, 'lists without Codex files have no plan filter');
  filter({type:'all'});
  const view = (id) => run(`credentialView(credentials.find(a => a.id === '${id}'), false)`);
  assert(view('lite').includes('plan-premium') && !view('k12').includes('plan-') && !view('codex:apikey:1').includes('plan-'));
  assert(view('codex:apikey:1').includes('<span>P0</span>'), 'priority defaults to 0');
  const cooling = {id:'cooling',source:'auth_files',provider:'codex',plan_type:'promax',unavailable:true,status_message:'quota exhausted',next_retry_after:'2026-10-01T08:00:00Z'};
  const coolingView = run(`credentialView(${JSON.stringify(cooling)}, false)`);
  assert(coolingView.includes('<span class="tag plan-elite"><span>Pro 500'));
  assert(/class="tag warn" data-tip="quota exhausted\n预计 \d\d-\d\d \d\d:\d\d 恢复"><span>不可用/.test(coolingView));
  assert.equal(run(`availableCredential(${JSON.stringify(cooling)})`), false, 'unavailable credentials cannot be tested');
  const enableSwitchInput = (a) => run(`credentialSwitch(${JSON.stringify(a)}, "disabled")`).match(/<input[^>]*>/)[0];
  assert.match(enableSwitchInput({id:'on',source:'auth_files',provider:'codex'}), /checked(?! disabled)/);
  assert.doesNotMatch(enableSwitchInput({id:'off',source:'auth_files',provider:'codex',disabled:true}), /checked|\sdisabled(?=[ >])/, 'disabled files must be re-enabled');
  assert.match(enableSwitchInput({id:'busy',source:'auth_files',provider:'codex',running:{test:'fingerprint'}}), /\sdisabled(?=[ >])/);
  assert.equal(run(`unavailableReason({status_message:'{"error":{"message":"The usage limit has been reached"}}'})`), 'The usage limit has been reached', 'upstream JSON errors show only their message');
  assert.doesNotMatch(enableSwitchInput({id:'claude:apikey:1',source:'ai_providers',provider:'claude'}), /\sdisabled(?=[ >])/, 'config API keys are switchable');
  assert.match(enableSwitchInput({id:'openai-compatibility:demo:1',source:'ai_providers',provider:'openai-compatible-demo'}), /\sdisabled(?=[ >])/);
  for (const [renderer, rows, expanded] of [['renderCandyRow','candy-rows','candyExpanded'], ['renderFingerprintRow','fingerprint-rows','fingerprintExpanded']]) {
    assert(run(`${renderer}({...credentials[0], siwc:[],candies:[], fingerprints:[], pelicans:[]})`).includes('data-credential="free" data-credential-field="disabled"'));
    if (rows === 'fingerprint-rows') run(`initializeFingerprint()`);
    element(rows).listeners.click({target:{closest: (selector) => selector === 'label' ? {} : selector === '[data-row]' ? {dataset:{row:'free'}} : null}});
    assert.equal(run(`${expanded}.has('free')`), false, 'row controls must not expand history');
  }
  // Cards are derived from filtered credentials. Only the selected model owns batch
  // and enable controls. A historical model can run independently on the same credential.
  const apiCredential = {id:'one/&',source:'ai_providers',provider:'codex',provider_name:'<group>',name:'<masked>',base_url:'https://user:ignored@provider.test/v1?hidden=1',fingerprints:[
    {...fingerprintRecord,id:'old',model:'prefix/GPT-6-astra',source:'manual'},
    {...fingerprintRecord,id:'different',model:'another',source:'patrol-probe'},
    {...fingerprintRecord,id:'new',model:'gpt-6.1-sol',source:'patrol-idle'},
  ]};
  const inventory = [
    apiCredential, {...apiCredential,id:'two',provider_name:'second',disabled:true,fingerprints:[]},
    {...apiCredential,id:'third',base_url:'https://provider.test/v2',fingerprints:[]},
    {...apiCredential,id:'fourth',provider:'claude',fingerprints:[]},
    ...['file-a','file-b'].map(id => ({id,source:'auth_files',provider:'codex',plan_type:'plus',email:'<account>',fingerprints:[]})),
  ];
  run(`const savedFingerprintState = {credentials, models:catalogCache.models, filter:credentialFilter.type, model:$('fingerprint-model').value};
    credentials=${JSON.stringify(inventory)}; credentialFilter.type='all';
    catalogCache.models={ids:['gpt-6.1-sol','another']}; $('fingerprint-model').value='gpt-6.1-sol';
    fingerprintExpanded.clear(); renderFingerprint();`);
  const channels = () => plain(run('fingerprintChannels(visibleCredentials("fingerprint")).map(c=>c.members.map(a=>a.id))'));
  assert.deepEqual(channels(), [['file-a'],['file-b'],['one/&','two'],['third'],['fourth']]);
  const firstCard = () => run('fingerprintChannel(fingerprintChannels([credentials[0],credentials[1]])[0])');
  const channelHTML = firstCard();
  assert(channelHTML.includes('provider.test') && channelHTML.includes('&lt;group&gt;') && channelHTML.includes('&lt;masked&gt;'));
  assert(!/hidden=1|ignored|<masked>|<group>/.test(channelHTML));
  assert.equal((channelHTML.match(/data-fingerprint-select=/g)||[]).length, 2);
  assert.equal((channelHTML.match(/data-credential-field="disabled"/g)||[]).length, 2);
  assert(!channelHTML.includes('data-fingerprint-detail'));
  assert.match(channelHTML, /data-fingerprint-run="two"[^>]+disabled/);
  assert.match(channelHTML, /data-fingerprint-run="one\/&amp;" data-fingerprint-model="another"/);
  assert.equal(element('fingerprint-run-batch').innerHTML.includes('全部 (5)'), true);
  assert.deepEqual(plain(run('fingerprintEntries(credentials[0]).map(e=>e.records.map(r=>r.id))')), [['new','old'],['different']]);
  const fingerprintClick = (attrs, row) => element('fingerprint-rows').listeners.click({target:{closest(selector) {
    if (selector === '[data-row]') return row && {dataset:{row}};
    const attr = selector.slice(1,-1);
    return attr in attrs ? {getAttribute:()=>attrs[attr]} : null;
  }}});
  const entryKey = JSON.stringify(['one/&','gpt-6-astra']);
  fingerprintClick({},entryKey);
  const opened = firstCard();
  assert(opened.includes('data-fingerprint-credential="one/&amp;"') && opened.includes('巡检·空闲定时'));
  assert(opened.indexOf('data-fingerprint-detail="new"') < opened.indexOf('data-fingerprint-detail="old"'));
  assert(!opened.includes('data-fingerprint-detail="different"'));
  run('pruneFingerprintEntries(); renderFingerprint()');
  assert.equal(firstCard(), opened, 'polling keeps the right history expanded');
  const historyIDs = html => [...html.matchAll(/data-fingerprint-detail="([^"]+)"/g)].map(m => m[1]);
  const toggleHistory = historyToggle => element('fingerprint-panel').listeners.click({target:{closest: () => ({
    dataset:{historyToggle}, closest:() => element('history-panel'),
  })}});
  const history = ['a','b','c','d','e'].map(id => ({...fingerprintRecord,id,model:'gpt-6-astra'}));
  const independent = {...channel,entries:[{...entry,fingerprints:history}]};
  const refreshWatch = `setWatch({revision:1,budget:2,spent:0,channels:[${JSON.stringify(independent)}]})`;
  const watchCard = () => element('watch-rows').firstChild.html;
  run(`credentials[0].fingerprints.unshift(...${JSON.stringify(history.slice(0,1))}); renderFingerprint()`);
  assert(!firstCard().includes('data-history-toggle'), 'three records need no toggle');
  run(`credentials[0].fingerprints.push(...${JSON.stringify(history.slice(1))});
    ${refreshWatch}; watchExpanded.add('independent'); renderFingerprint()`);
  assert.deepEqual(historyIDs(firstCard()), ['e','d','c']);
  assert.deepEqual(historyIDs(watchCard()), ['e','d','c']);
  assert.match(firstCard(), /共 7 条.*data-history-toggle="\[&quot;one\/&amp;.*aria-expanded="false"/);
  toggleHistory(entryKey);
  assert.deepEqual(historyIDs(firstCard()), ['e','d','c','b','new','old','a']);
  assert.equal(firstCard().match(/data-history-toggle=/g).length, 2, 'collapse is available at either end');
  assert.deepEqual(historyIDs(watchCard()), ['e','d','c']);
  toggleHistory(entry.id);
  run(`${refreshWatch}; pruneFingerprintEntries(); renderFingerprint()`);
  assert.deepEqual(historyIDs(watchCard()), ['e','d','c','b','a']);
  assert.equal(historyIDs(firstCard()).length, 7);
  toggleHistory(entry.id);
  assert.deepEqual(historyIDs(watchCard()), ['e','d','c']);
  fingerprintClick({},entryKey);
  fingerprintClick({},entryKey);
  assert.deepEqual(historyIDs(firstCard()), ['e','d','c'], 'reopening a model resets its preview');
  toggleHistory(entry.id);
  run(`setWatch(null); credentials[0].fingerprints=${JSON.stringify(apiCredential.fingerprints)}; renderFingerprint()`);
  assert.equal(run('fullFingerprintHistory.size'), 0);
  assert.equal(firstCard(), opened);
  run(`credentials[0].running={test:'fingerprint',model:'another',done:1,total:3}`);
  assert.equal(firstCard().match(/data-fingerprint-cancel=/g).length, 1);
  assert.match(firstCard(), /data-fingerprint-run="one\/&amp;"[^>]*disabled/);
  run(`delete credentials[0].running; catalogCache.models.ids.pop()`);
  assert.match(firstCard(), /data-fingerprint-model="another"[^>]*disabled/);
  run(`catalogCache.models.ids.push('another'); credentialFilter.type='auth_files:codex'; renderFingerprint()`);
  assert.deepEqual(channels(), [['file-a'],['file-b']]);
  assert(run(`fingerprintChannel(fingerprintChannels(visibleCredentials('fingerprint'))[0])`).includes('plan-plus'));
  run(`patrolStatus={config:{enabled:true,model:'gpt-6-astra',daily_budget_usd:0,probe_interval:3600000000000},spent_usd:0.123,telegram_configured:true,
    bank_built_at:'2026-01-02T00:00:00Z',rounds:[{lane:'probe',name:'<probe>',verdicts:['other','match'],others:['<other>'],cost_usd:0.04}]}; renderPatrol()`);
  assert.match(element('fingerprint-stats').innerHTML, /\$0\.123.*不限额.*2026-01-02.*2 个模型.*TG 已配置/);
  element('fingerprint-patrol-toggle').listeners.click();
  run('renderPatrol()');
  assert.equal(element('fingerprint-patrol').hidden,false);
  assert.match(element('fingerprint-patrol').innerHTML, /备选每 60 分钟.*[\s\S]*&lt;probe&gt;.*备选[\s\S]*&lt;other&gt; · 一致/);
  run(`patrolStatus=null; renderPatrol()`);
  assert.equal(element('fingerprint-patrol-toggle').hidden,true);
  assert(!element('fingerprint-stats').innerHTML.includes('TG'));
  run(`showFingerprintDetail({...credentials[0].fingerprints[1],style:'workbench',samples:[{
    language:'zh',attempts:2,parsed_numbers:100,expected_count:100,instructions:'<instruction>',prompt:'<prompt>',text:'<answer>',
    verdict:{kind:'close',top:'<top>',margin:0.12,expected_rank:2}}]})`);
  const detail = element('fingerprint-detail-body').innerHTML;
  for (const part of ['巡检·备选','工作台样式','分不开','&lt;instruction&gt;','&lt;prompt&gt;','&lt;answer&gt;','&lt;top&gt;','0.120 分','第 2 名','2 次请求']) assert(detail.includes(part),part);
  assert(!/NaN|undefined|<answer>/.test(detail));
  run(`credentials=savedFingerprintState.credentials; catalogCache.models=savedFingerprintState.models;
    credentialFilter.type=savedFingerprintState.filter; $('fingerprint-model').value=savedFingerprintState.model;
    pruneFingerprintEntries()`);
  assert.equal(run('fingerprintExpanded.size'),0);
  filter({type:'auth_files:codex'});
  run(`credentials = [
    {id:'codex',source:'auth_files',provider:'codex'},
    {id:'claude',source:'ai_providers',provider:'claude'},
    {id:'config',source:'ai_providers',provider:'codex'}
  ].map(a => ({...a, siwc:[],candies:[], fingerprints:[], pelicans:[]})); renderCredentialFilters(); candySelected.add('claude'); candySelected.add('codex')`);
  assert(element('candy-credential-type').innerHTML.startsWith('<option value="all">全部凭证'));
  assert.equal(element('candy-credential-type').value, 'auth_files:codex');
  assert.deepEqual(plain(run(`selectedCredentials(candySelected).map(a => a.id)`)), ['codex']);
  filter({type:'all'});
  assert.deepEqual(visible(), ['codex', 'claude', 'config']);
  run(`fingerprintSelected.add('codex'); setCredentialFilter({type:'ai_providers:codex', enabledOnly:true})`);
  assert.deepEqual(visible(), ['config']);
  for (const test of ['candy', 'fingerprint', 'pelican']) {
    assert.equal(element(test + '-credential-type').value, 'ai_providers:codex', 'every tab shows the shared filter');
    assert.equal(element(test + '-enabled-only').checked, true);
  }
  assert.equal(run(`candySelected.size + fingerprintSelected.size`), 0, 'a filter change clears every selection');
  assert.equal(run(`preference('credential-filter.type', '')`), 'ai_providers:codex');
  run(`var listedCredentials = credentials; credentials = []; renderCredentialFilters()`);
  assert.equal(element('fingerprint-credential-type').value, 'ai_providers:codex', 'a chosen type stays listed before credentials load');
  run(`credentials = listedCredentials; setCredentialFilter({type:'auth_files:codex', enabledOnly:false})`);
  const filterCredentials = [
    {id:'enabled',source:'auth_files',provider:'codex',plan_type:'plus'},
    {id:'disabled',source:'auth_files',provider:'codex',plan_type:'plus',disabled:true},
    {id:'cooling',source:'auth_files',provider:'codex',plan_type:'plus',unavailable:true},
    {id:'other-plan',source:'auth_files',provider:'codex',plan_type:'free'},
    {id:'provider',source:'ai_providers',provider:'codex'},
  ];
  run(`var unfilteredCredentials = credentials; credentials = ${JSON.stringify(filterCredentials)}`);
  filter({type:'all'});
  assert.equal(visible().length, 5);
  filter({enabledOnly:true});
  assert.deepEqual(visible(), ['enabled','cooling','other-plan','provider']);
  filter({type:'auth_files:codex', plan:'Plus'});
  assert.deepEqual(visible(), ['enabled','cooling'], 'enabled filter combines with type and plan without hiding cooldowns');
  filter({enabledOnly:false});
  assert.deepEqual(visible(), ['enabled','disabled','cooling']);
  filter({plan:'all'});
  run(`credentials = unfilteredCredentials`);
  filter({type:'all'});
  run(`candySelected.clear(); candySelected.add('codex'); credentials[0].running = {test:'candy',done:0,total:1}`);
  assert.deepEqual(plain(run(`batchCredentials(candySelected)`)), []);
  run(`renderSelection('candy', candySelected, '测试')`);
  assert.equal(element('candy-run-batch').disabled, true);
  assert(element('candy-run-batch').innerHTML.includes('测试所选 (0)'));
  assert.equal(element('candy-select-all').checked, false);
  run(`candySelected.clear()`);
  assert.deepEqual(plain(run(`batchCredentials(candySelected).map(a => a.id)`)), ['claude', 'config']);
  const priorCredentials = run(`credentials`);
  run(`credentials = [
    {id:'on',provider:'codex',source:'auth_files',siwc_bound:true,use_siwc:true,siwc:[]},
    {id:'off',provider:'codex',source:'auth_files',siwc_bound:true,use_siwc:false,siwc:[]},
    {id:'unbound',provider:'codex',source:'auth_files',siwc_bound:false,use_siwc:true,siwc:[]},
    {id:'other',provider:'claude',source:'auth_files',siwc_bound:true,use_siwc:true,siwc:[]}
  ]; credentialFilter.siwcPlan = 'all'`);
  filter({type:'auth_files:claude',plan:'Business',enabledOnly:false});
  assert.deepEqual(plain(run(`visibleCredentials('siwc').map(a => a.id)`)), ['on','off','unbound'], 'SIWC lists all Codex auth files independently of the other tab filters');
  assert.deepEqual(plain(run(`batchCredentials(siwcSelected, 'siwc').map(a => a.id)`)), ['on']);
  assert.match(run(`runBlocker('siwc', credentials[1])`), /使用 SIWC/);
  run(`renderCredentialFilters()`);
  assert.equal(element('siwc-type-filter').hidden, true);
  assert.equal(element('candy-type-filter').hidden, false);
  assert.match(run(`renderSIWCRow(credentials[1])`), /data-credential="off" data-credential-field="use_siwc"/);
  assert.match(run(`renderSIWCRow(credentials[1])`), /data-credential="off" data-credential-field="disabled"/);
  assert.match(run(`renderSIWCRow(credentials[2])`), /需先绑定 SIWC/);
  assert.match(run(`credentialSwitch(credentials[2], "use_siwc")`), /\sdisabled(?=[ >])/);
  const savedRender = run(`render`);
  run(`render = () => {}; var switchWrites = []; api = async (path, options) => switchWrites.push({path,...options})`);
  element('app').hidden = true;
  await run(`setCredentialField('off', 'use_siwc', true)`);
  assert.equal(run(`credentials[1].use_siwc`), true);
  assert.deepEqual(plain(run(`switchWrites[0]`)), {path:'/v0/management/auth-files/fields',method:'PATCH',body:{name:'off',use_siwc:true}});
  run(`api = async () => { throw new Error('Save failed'); }`);
  await run(`setCredentialField('off', 'use_siwc', false)`);
  assert.equal(run(`credentials[1].use_siwc`), true, 'a failed switch must retain the persisted value');
  run(`credentials[1].running = {test:'siwc'}; switchWrites = []; api = async () => switchWrites.push(1)`);
  await run(`setCredentialField('off', 'use_siwc', false)`);
  assert.equal(run(`switchWrites.length`), 0, 'cannot switch a credential while testing');
  await run(`setCredentialField('unbound', 'use_siwc', false)`);
  assert.equal(run(`switchWrites.length`), 0, 'cannot switch an unbound credential');
  context.savedRender = savedRender; context.priorCredentials = priorCredentials;
  run(`render = savedRender; credentials = priorCredentials`);
  filter({type:'all',plan:'all'});

  for (const malformed of [[], {'codex-api-key': [null]}, {'openai-compatibility': [{'api-key-entries': [null]}]}]) {
    await assert.rejects(run(`configuredCredentials(${JSON.stringify(malformed)})`), /CPA 凭证配置格式无效/);
  }

  run(`api = async (path) => {
    if (path.endsWith('unknown')) throw new Error('unavailable');
    if (path.endsWith('invalid')) return {models: null};
    return {models: path.endsWith('empty') ? [] : [{id:'prefix/alias'}]};
  }`);
  const catalog = plain(await run(`modelCatalog(['supported','empty','unknown','invalid'])`));
  assert.deepEqual(catalog, {supported:['prefix/alias'], empty:[]});

  run(`key = 'synthetic-management-key'; credentials = ['a','b'].map(id => ({id,source:'auth_files',provider:'codex'})); pruneCredentialCatalog()`);
  await run(`openCatalogCache(key)`);
  run(`let lookupCalls = 0; api = async () => { lookupCalls++; return {models:[{id:'alias'}]}; }`);
  await Promise.all([run(`modelCatalog(['a','a','b'])`), run(`modelCatalog(['a'])`)]);
  assert.equal(run(`lookupCalls`), 2, 'duplicate and concurrent lookups should share requests');
  const writesBeforeReload = storageWrites;
  await run(`openCatalogCache(key)`);
  assert.equal(storageWrites - writesBeforeReload, 1, 'restoring the cache should not write an empty intermediate state');
  await run(`modelCatalog(['a','b'])`);
  assert.equal(run(`lookupCalls`), 2, 'reload should reuse the persisted directory');
  assert(![...browserStorage.values()].join('').includes('synthetic-management-key'));
  run(`credentials[0].disabled = true; pruneCredentialCatalog()`);
  await run(`modelCatalog(['a','b'])`);
  assert.equal(run(`lookupCalls`), 3, 'credential changes should invalidate only that entry');

  now += 5 * 60000;
  run(`api = async () => { lookupCalls++; throw new Error('Temporary failure'); }`);
  assert.deepEqual(plain(await run(`modelCatalog(['a'])`)), {}, 'expired support must not survive a failed lookup');
  assert.deepEqual(plain(await run(`modelCatalog(['a'])`)), {});
  assert.equal(run(`lookupCalls`), 4, 'failed lookups should briefly back off');
  now += 15000;
  run(`api = async () => { lookupCalls++; return {models:[]}; }`);
  assert.deepEqual(plain(await run(`modelCatalog(['a'])`)), {a:[]});
  assert.deepEqual(plain(await run(`modelCatalog(['a'])`)), {a:[]});
  assert.equal(run(`lookupCalls`), 5, 'confirmed empty directories should be cached');

  run(`let finishLookup, lookupStarted; const lookupWaiting = new Promise(resolve => {lookupStarted=resolve});
    api = () => new Promise(resolve => { finishLookup=resolve; lookupStarted(); })`);
  const interrupted = run(`modelCatalog(['a','b'])`);
  await run(`lookupWaiting`);
  run(`resetCatalogCache(); finishLookup({models:[{id:'stale'}]})`);
  assert.deepEqual(plain(await interrupted), {}, 'manual refresh must discard both cached and in-flight results from the old batch');
  run(`api = async () => { throw new AuthError('Expired login'); }`);
  await assert.rejects(run(`modelCatalog(['a'])`), /Expired login/);
  run(`api = async () => { lookupCalls++; return {models:[{id:'alias'}]}; }`);
  storageBlocked = true;
  await run(`modelCatalog(['a'])`);
  await run(`modelCatalog(['a'])`);
  storageBlocked = false;
  assert.equal(run(`lookupCalls`), 6, 'memory cache should work when storage is blocked');

  run(`resetCatalogCache(); api = async path => {
    if (path.endsWith('/config/api-keys')) throw Object.assign(new Error('Not found'), {status:404});
    if (path.endsWith('/v1/models')) return {data:[{id:'alias'}]};
    return {};
  }`);
  await run(`refreshCatalog()`);
  assert.deepEqual(plain(run(`catalogCache.models.ids`)), ['alias'], 'CPA without v8 groups must still load the catalog');

  run(`catalogRefreshedAt = 0; let configVersion = 1, modelVersion = 'alias', configCalls = 0, modelCalls = 0;
    api = async path => {
      if (path.endsWith('/config')) { configCalls++; return {version:configVersion,'api-keys':['synthetic-client-key']}; }
      if (path.endsWith('/sync')) return {synced:0};
      if (path.endsWith('/v1/models')) { modelCalls++; return {data:[{id:modelVersion},{id:'hidden-image'}]}; }
      return {models:[{id:modelVersion}]};
    }`);
  await run(`refreshCatalog()`);
  await run(`modelCatalog(['a'])`);
  await run(`refreshCatalog()`);
  assert.equal(run(`configCalls`), 1);
  assert.equal(run(`modelCalls`), 1);
  assert.deepEqual(plain(run(`catalogCache.models.ids`)), ['alias']);
  await run(`openCatalogCache(key)`);
  await run(`refreshCatalog({force:true})`);
  assert.equal(run(`modelCalls`), 1, 'a fresh global model list should survive reload');
  assert(run(`!!catalogCache.credentials.a`));
  run(`configVersion++`);
  await run(`refreshCatalog({force:true})`);
  assert.equal(run(`catalogCache.credentials.a`), undefined, 'config changes must invalidate support');
  await run(`modelCatalog(['a'])`);
  now += 60000;
  await run(`openCatalogCache(key)`);
  await run(`modelVersion='new-model'; refreshCatalog({force:true})`);
  assert.equal(run(`catalogCache.credentials.a`), undefined, 'model list changes must invalidate support after reload');
  assert(![...browserStorage.values()].join('').includes('synthetic-client-key'));
  await run(`modelCatalog(['a'])`);
  await run(`key='different-management-key'; openCatalogCache(key)`);
  assert.equal(run(`catalogCache.credentials.a`), undefined, 'logins must not share directories');
  browserStorage.set(run(`CATALOG_STORE`), '{invalid');
  await run(`openCatalogCache(key)`);
  assert.equal(run(`catalogCache.models`), null);
  run(`let finishCatalog, catalogStarted; const catalogWaiting = new Promise(resolve => {catalogStarted=resolve});
    api = async path => {
      if (path.endsWith('/v1/models')) return new Promise(resolve => {finishCatalog=resolve; catalogStarted();});
      return {};
    }`);
  const staleRefresh = run(`refreshCatalog({force:true})`);
  await run(`catalogWaiting`);
  run(`resetCatalogCache(); finishCatalog({data:[{id:'outdated-model'}]})`);
  await assert.rejects(staleRefresh, /列表已更新/);
  assert.equal(run(`catalogCache.models`), null, 'a late response must not overwrite a reset catalog');
  run(`setNotice('flash', 'Read failed')`);
  assert.equal(element('flash').hidden, false);
  assert.equal(element('flash').role, 'alert');
  run(`hideNotice('flash'); setNotice('flash', 'Read failed')`);
  assert.equal(element('flash').hidden, true, 'polling must not reopen a dismissed notice');
  run(`setNotice('flash', 'Different error')`);
  [...noticeTimers.values()][0].callback();
  run(`setNotice('flash', 'Different error')`);
  assert.equal(element('flash').hidden, true, 'nor an expired one');
  run(`setNotice('flash', ''); setNotice('flash', 'Different error')`);
  assert.equal(element('flash').hidden, false);
  run(`setNotice('flash', 'Started', 'info')`);
  assert.equal(element('flash').role, 'status');

  const validState = {credentials:[{id:'valid-state',name:'Test',source:'auth_files',provider:'codex',siwc:[],candies:[],fingerprints:[],pelicans:[]}],storage_error:''};
  run(`resetCatalogCache(); let finishModels, finishSync, modelsStarted, syncStarted;
    const modelsWaiting = new Promise(resolve => {modelsStarted=resolve});
    const syncWaiting = new Promise(resolve => {syncStarted=resolve});
    api = async path => {
      if (path.endsWith('/config') || path.endsWith('/config/api-keys')) return {};
      if (path.endsWith('/v1/models')) return new Promise(resolve => {finishModels=resolve; modelsStarted();});
      if (path.endsWith('/sync')) return new Promise(resolve => {finishSync=resolve; syncStarted();});
      throw new Error('Unexpected endpoint');
    }`);
  const parallelCatalog = run(`refreshCatalog({force:true})`);
  await Promise.all([run(`modelsWaiting`), run(`syncWaiting`)]);
  run(`finishModels({data:[{id:'test-model'}]})`);
  await new Promise(setImmediate);
  assert.equal(run(`catalogCache.models`), null, 'a directory is ready only after credential sync');
  run(`finishSync({synced:0})`);
  await parallelCatalog;
  assert.deepEqual(plain(run(`catalogCache.models.ids`)), ['test-model']);
  run(`credentials = []; refreshCatalog = async () => {throw new Error('Directory unavailable')}; api = async () => (${JSON.stringify(validState)})`);
  await run(`load()`);
  assert.equal(run(`credentials[0].id`), 'valid-state', 'a directory failure should still allow viewing history');
  assert.equal(element('catalog-error').hidden, false);
  run(`refreshCatalog = async () => {}; api = async () => (${JSON.stringify(validState)})`);
  await run(`load()`);
  for (const invalid of [{credentials:null},{credentials:[null]},{credentials:[{id:'broken',candies:null,fingerprints:[],pelicans:[]}]},{credentials:[{...validState.credentials[0],candies:[null]}]}]) {
    run(`api = async () => (${JSON.stringify(invalid)})`);
    await run(`load()`);
    assert.equal(run(`credentials[0].id`), 'valid-state', 'invalid responses must not replace the last valid state');
    assert.equal(element('load-error').hidden, false);
    assert.equal(element('refresh')['aria-busy'], false);
    assert(run(`pollTimer > 0`), 'polling must recover after a bad response');
  }
  run(`api = async () => (${JSON.stringify(validState)})`);
  await run(`load()`);
  assert.equal(element('load-error').hidden, true);
  run(`let finishState, stateStarted; const stateWaiting = new Promise(resolve => {stateStarted=resolve});
    api = () => new Promise(resolve => {finishState=resolve;stateStarted();})`);
  const outdatedState = run(`load()`);
  await run(`stateWaiting`);
  run(`api = async () => (${JSON.stringify(validState)})`);
  await run(`load()`);
  run(`finishState({credentials:[]})`);
  await outdatedState;
  assert.equal(run(`credentials[0].id`), 'valid-state', 'an aborted refresh must not overwrite newer data');
  run(`catalogCache.models = {time:Date.now(),ids:['available-model']}; let submitted = false;
    api = async (path, options) => { if (path.endsWith('/run')) submitted = true; return ${JSON.stringify(validState)}; }`);
  await run(`startTest('fingerprint', {credential_ids:['valid-state'],model:'removed-model'})`);
  assert.equal(run(`submitted`), false);
  assert(element('flash .notice-message').textContent.includes('重新选择'));
  assert.equal(run(`pending`), false);
  element('fingerprint-toolbar').reportValidity = () => true;
  element('fingerprint-concurrency').value = '2';
  run(`const fingerprintCalls = [];
    catalogCache.models.ids.push('historical-model'); fillModels(); $('fingerprint-model').value='available-model';
    api = async (path, options = {}) => {
      if (path.startsWith('/v0/management/auth-files/models?')) return {models:[{id:'historical-model'},{id:'available-model'}]};
      if (path.endsWith('/state')) return ${JSON.stringify(validState)};
      if (path.endsWith('/patrol')) throw new Error('offline');
      fingerprintCalls.push([path,options.method,options.body]);
      return {started:1};
    };`);
  await fingerprintClick({'data-fingerprint-run':'valid-state','data-fingerprint-model':'historical-model'});
  await fingerprintClick({'data-fingerprint-cancel':'valid-state'});
  await fingerprintClick({'data-fingerprint-run':'valid-state'});
  const postRun = model => [run('BASE')+'/fingerprint/run','POST',{
    credential_ids:['valid-state'],model,concurrency:2,model_catalog:{'valid-state':['available-model','historical-model']},
  }];
  assert.deepEqual(plain(run('fingerprintCalls')), [
    postRun('historical-model'),[run('BASE')+'/cancel','POST',{credential_ids:['valid-state']}],postRun('available-model'),
  ], 'repeat, cancel and test use the real credential id and the intended model');
  assert.equal(element('fingerprint-model').value,'available-model');
  run(`var statusServer = ${JSON.stringify(validState)}, statusCalls = [];
    api = async (path, options = {}) => {
      if (path.endsWith('/state')) return JSON.parse(JSON.stringify(statusServer));
      if (path.endsWith('/patrol')) return {config: {}, rounds: []};
      statusCalls.push([path, options.method, options.body]);
      if (!options.body.disabled) throw new Error('Denied');
      statusServer.credentials[0].disabled = true;
      return {status:'ok'};
    }`);
  element('app').hidden = false;
  await run(`setCredentialField('valid-state', 'disabled', true)`);
  assert.deepEqual(plain(run(`statusCalls`)), [['/v0/management/auth-files/status','PATCH',{name:'valid-state',disabled:true}]]);
  assert.equal(run(`credentials[0].disabled`), true);
  await run(`setCredentialField('valid-state', 'disabled', false)`);
  assert.equal(run(`credentials[0].disabled`), true, 'a rejected change must reload the CPA state');
  assert(element('flash .notice-message').textContent.includes('保存凭证设置失败：Denied'));
  run(`let finishStatus; api = (path) => path.endsWith('/patrol') ? Promise.resolve({config: {}, rounds: []}) : path.endsWith('/state') ? Promise.resolve(JSON.parse(JSON.stringify(statusServer)))
    : new Promise(resolve => { finishStatus = () => { statusServer.credentials[0].disabled = false; resolve({status:'ok'}); }; })`);
  const enabling = run(`setCredentialField('valid-state', 'disabled', false)`);
  assert.equal(run(`pending`), false, 'switching one credential must not lock the page');
  await run(`load()`);
  assert.equal(run(`credentials[0].disabled`), true, 'in-flight changes do not alter confirmed credential state');
  assert.match(run(`credentialSwitch(credentials[0], 'disabled')`), /checked/, 'the switch displays its requested state while saving');
  assert.equal(run(`availableCredential(credentials[0])`), false, 'pending changes block model requests');
  assert.match(run(`credentialSwitch(credentials[0], "disabled")`), /aria-busy="true"[^>]*disabled/);
  run(`finishStatus()`);
  await enabling;
  assert.equal(run(`credentials[0].disabled || credentialChanges.has('valid-state')`), false);
  element('app').hidden = true;
  assert.equal(run(`fmtPercent(undefined)`), '—');
  assert(!run(`fingerprintResultHTML({status:'completed',model:'test',attribution:{prediction:'test',prediction_name:'test',probability:0.5,used_outputs:1,results:null}})`).includes('NaN'));
  run(`candySelected.add('a'); fingerprintSelected.add('a'); fingerprintExpanded.add('a'); showLogin('Expired')`);
  assert.equal(run(`credentials.length + candySelected.size + fingerprintSelected.size + fingerprintExpanded.size`), 0);
  assert.equal(element('app').hidden, true);
  assert.equal(element('login-error').textContent, 'Expired');
  assert.equal(element('login-form').hidden, false, 'an expired management key returns to manual login');
  assert(!element('fingerprint-rows').innerHTML.includes('data-fingerprint-run'));
  console.log('UI checks passed: identities, filters, plans, enable switches, catalog recovery, fingerprint channels, per-model history, details, patrol, run and cancel, refresh, panel authentication and themes, login reset, notices, metrics.');
})().catch(err => { console.error(err); process.exitCode = 1; });
