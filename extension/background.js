// Digonto AI extension - background worker.
// Asks your Digonto AI server for work (long poll, device token), runs it in this browser, sends the answer back.
// Only talks to the server you paired with. Works in your own tabs ("Digonto AI" tab group) unless the AI is told to
// use another tab. Never types passwords / card numbers, never pays (page-agent.js refuses; the server refuses too).
const VERSION = chrome.runtime.getManifest().version;
const GROUP_TITLE = 'Digonto AI';
let running = false, lastTab = null;
const aiTabs = new Set();

const cfg = async () => Object.assign({ server: '', token: '', on: true, name: '' }, await chrome.storage.local.get(['server', 'token', 'on', 'name']));
const state = patch => chrome.storage.session.set(patch).catch(() => {});

async function log(text, ok = true) {
  const { log = [] } = await chrome.storage.session.get('log').catch(() => ({ log: [] }));
  log.unshift({ t: Date.now(), text, ok });
  await chrome.storage.session.set({ log: log.slice(0, 40) }).catch(() => {});
}

function browserName() {
  const ua = navigator.userAgent;
  const b = /Edg\//.test(ua) ? 'Edge' : /Brave/.test(ua) ? 'Brave' : /Digonto/.test(ua) ? 'Digonto Browser' : 'Chrome';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : 'Linux';
  return b + ' on ' + os;
}

// ---------------------------------------------------------------- tabs
async function remember(tab) {
  aiTabs.add(tab.id);
  lastTab = tab.id;
  await chrome.storage.session.set({ aiTabs: [...aiTabs], lastTab }).catch(() => {});
  try {
    const groups = await chrome.tabGroups.query({ title: GROUP_TITLE, windowId: tab.windowId });
    const gid = await chrome.tabs.group(groups.length ? { groupId: groups[0].id, tabIds: [tab.id] } : { tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
    if (!groups.length) await chrome.tabGroups.update(gid, { title: GROUP_TITLE, color: 'pink' });
  } catch (e) { /* tab groups are optional (Digonto Browser) */ }
}

async function target(id) {
  let tid = id || lastTab;
  if (tid) {
    try { const t = await chrome.tabs.get(tid); return t; } catch (e) { /* closed */ }
  }
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!t) throw new Error('No tab to work in - open one with browser_open.');
  return t;
}

function waitLoaded(tabId, ms = 30000) {
  return new Promise(resolve => {
    const done = () => { chrome.tabs.onUpdated.removeListener(on); clearTimeout(tm); setTimeout(resolve, 400); };
    const on = (id, ch) => { if (id === tabId && ch.status === 'complete') done(); };
    const tm = setTimeout(done, ms);
    chrome.tabs.onUpdated.addListener(on);
    chrome.tabs.get(tabId).then(t => { if (t.status === 'complete') done(); }).catch(done);
  });
}

async function inPage(tab, fn, args = []) {
  if (!/^https?:|^file:/.test(tab.url || '')) throw new Error('The AI can only work on normal web pages (this is ' + (tab.url || 'an empty tab') + ').');
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['page-agent.js'] });
  const [r] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (fn, args) => { try { return { ok: true, v: window.__digontoAgent[fn](...args) }; } catch (e) { return { ok: false, v: String(e.message || e) }; } },
    args: [fn, args],
  });
  if (!r || !r.result) throw new Error('The page did not answer.');
  if (!r.result.ok) throw new Error(r.result.v);
  return r.result.v;
}

// ---------------------------------------------------------------- commands
const OPS = {
  async tabs() {
    const tabs = await chrome.tabs.query({});
    return tabs.filter(t => /^https?:/.test(t.url || '') || aiTabs.has(t.id))
      .map(t => ({ id: t.id, title: t.title, url: t.url, active: t.active, ai: aiTabs.has(t.id) }));
  },
  async open({ url, new: isNew }) {
    if (!/^https?:\/\//i.test(url)) throw new Error('only http(s) addresses');
    let tab;
    if (!isNew && lastTab) {
      try { tab = await chrome.tabs.update(lastTab, { url, active: true }); } catch (e) { tab = null; }
    }
    if (!tab) tab = await chrome.tabs.create({ url, active: true });
    await remember(tab);
    await waitLoaded(tab.id);
    tab = await chrome.tabs.get(tab.id);
    await log('Opened ' + url);
    return { id: tab.id, title: tab.title, url: tab.url };
  },
  async read({ tab, max }) {
    const t = await target(tab);
    lastTab = t.id;
    const r = await inPage(t, 'read', [max || 8000]);
    await log('Read ' + (t.title || t.url).slice(0, 60));
    return Object.assign(r, { tab: t.id });
  },
  async describe({ tab, ref }) { return inPage(await target(tab), 'describe', [ref]); },
  async click({ tab, ref }) {
    const t = await target(tab);
    const d = await inPage(t, 'describe', [ref]);
    if (d.pay) throw new Error('Refused: paying or buying is never done by the AI.');
    await inPage(t, 'click', [ref]);
    await log('Clicked “' + d.label.slice(0, 50) + '”');
    await new Promise(r => setTimeout(r, 700));
    await waitLoaded(t.id, 15000);
    const now = await chrome.tabs.get(t.id);
    return { title: now.title, url: now.url };
  },
  async type({ tab, ref, text, submit }) {
    const t = await target(tab);
    await inPage(t, 'type', [ref, text, !!submit]);
    await log('Typed into a field' + (submit ? ' and sent' : ''));
    if (submit) { await new Promise(r => setTimeout(r, 700)); await waitLoaded(t.id, 15000); }
    const now = await chrome.tabs.get(t.id);
    return { title: now.title, url: now.url };
  },
  async select({ tab, ref, option }) { const r = await inPage(await target(tab), 'select', [ref, option]); await log('Chose “' + option + '”'); return r; },
  async key({ tab, key }) { const r = await inPage(await target(tab), 'key', [key]); await log('Pressed ' + key); return r; },
  async scroll({ tab, dir }) { return inPage(await target(tab), 'scroll', [dir]); },
  async upload({ tab, ref, files }) {
    const t = await target(tab);
    const r = await inPage(t, 'upload', [ref, files || []]);
    await log('Added ' + (files || []).map(f => f.name).join(', ') + ' to a form');
    return r;
  },
  async back({ tab }) {
    const t = await target(tab);
    await chrome.tabs.goBack(t.id);
    await waitLoaded(t.id, 15000);
    const now = await chrome.tabs.get(t.id);
    await log('Went back');
    return { title: now.title, url: now.url };
  },
  async shot({ tab }) {
    const t = await target(tab);
    await chrome.tabs.update(t.id, { active: true });
    await chrome.windows.update(t.windowId, { focused: true });
    await new Promise(r => setTimeout(r, 350));
    const data = await chrome.tabs.captureVisibleTab(t.windowId, { format: 'jpeg', quality: 70 });
    await log('Took a screenshot');
    return { data, title: t.title };
  },
  async close({ tab }) {
    if (!aiTabs.has(tab)) throw new Error('Only tabs the AI opened can be closed by it.');
    await chrome.tabs.remove(tab);
    aiTabs.delete(tab);
    if (lastTab === tab) lastTab = null;
    return { ok: true };
  },
};

// ---------------------------------------------------------------- your permission
// mode 'site' (default): ask the first time the AI works on a site (allow for 30 min, or always);
// mode 'each': ask before every action that changes something (reading an allowed site is fine);
// mode 'full': never ask. In every mode: no passwords, no paying, and the server still asks before sending forms.
const CHANGES = new Set(['click', 'type', 'select', 'key', 'upload', 'back']);
const ONCE_MS = 30 * 60 * 1000;
const perms = async () => Object.assign({ mode: 'site', sites: {} }, (await chrome.storage.local.get('perm')).perm || {});
const hostOf = u => { try { return new URL(u).host; } catch (e) { return ''; } };
const waiters = new Map();

async function whatFor(op, a) {
  if (op === 'tabs') return { host: 'your open tabs', what: 'See the list of your open tabs' };
  if (op === 'open') return { host: hostOf(a.url), what: 'Open ' + a.url };
  if (op === 'close') return null;
  const t = await target(a.tab);
  const host = hostOf(t.url);
  let label = '';
  if (a.ref) { try { label = (await inPage(t, 'describe', [a.ref])).label || ''; } catch (e) { /* page changed */ } }
  const q = s => '“' + String(s || '').slice(0, 80) + '”';
  const what = {
    read: 'Read this page' + (t.title ? ' (' + t.title.slice(0, 60) + ')' : ''),
    describe: 'Look at an element on this page', scroll: 'Scroll the page',
    click: 'Click ' + q(label), type: 'Type ' + q(a.text) + ' into ' + q(label),
    select: 'Choose ' + q(a.option) + ' in ' + q(label), key: 'Press ' + a.key, back: 'Go back one page',
    upload: 'Upload ' + (a.files || []).map(f => f.name).join(', ') + ' into ' + q(label), shot: 'Take a screenshot of this tab',
  }[op] || op;
  return { host, what };
}

async function permit(op, a) {
  const p = await perms();
  if (p.mode === 'full') return;
  const w = await whatFor(op, a);
  if (!w || !w.host || op === 'describe') return;
  if (p.sites[w.host] === 'always') return;
  const { once = {} } = await chrome.storage.session.get('once').catch(() => ({}));
  const okNow = (once[w.host] || 0) > Date.now();
  if (okNow && (p.mode === 'site' || !CHANGES.has(op))) return;
  const ans = await askUser(Object.assign({ op, mode: p.mode }, w));
  if (ans === 'deny') throw new Error('The user said no: ' + w.what + ' on ' + w.host + '. Ask them in the chat what to do instead.');
  if (ans === 'always') { p.sites[w.host] = 'always'; await chrome.storage.local.set({ perm: p }); }
  once[w.host] = Date.now() + ONCE_MS;
  await chrome.storage.session.set({ once }).catch(() => {});
}

async function askUser(req) {
  const id = Math.random().toString(36).slice(2);
  await chrome.storage.session.set({ ['ask_' + id]: req }).catch(() => {});
  const win = await chrome.windows.create({ url: 'ask.html?id=' + id, type: 'popup', width: 440, height: 360, focused: true });
  await log('Asked you: ' + req.what);
  return new Promise(resolve => {
    const done = ans => { if (!waiters.has(id)) return; waiters.delete(id); clearTimeout(tm); chrome.windows.onRemoved.removeListener(closed);
                          chrome.storage.session.remove('ask_' + id).catch(() => {}); resolve(ans); };
    const closed = wid => { if (wid === win.id) done('deny'); };
    const tm = setTimeout(() => { chrome.windows.remove(win.id).catch(() => {}); done('deny'); }, 180000);
    waiters.set(id, done);
    chrome.windows.onRemoved.addListener(closed);
  });
}

// ---------------------------------------------------------------- talking to the server
async function api(c, path, opts = {}) {
  const r = await fetch(c.server.replace(/\/+$/, '') + path, Object.assign({}, opts, {
    headers: Object.assign({ Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' }, opts.headers || {}),
    cache: 'no-store',
  }));
  const j = await r.json().catch(() => ({ error: 'server error ' + r.status }));
  if (!r.ok || j.error) throw Object.assign(new Error(j.error || 'HTTP ' + r.status), { status: r.status });
  return j;
}

async function loop() {
  if (running) return;
  running = true;
  let wait = 1000;
  try {
    for (;;) {
      const c = await cfg();
      if (!c.server || !c.token || !c.on) { await state({ status: c.on ? 'not paired' : 'off' }); break; }
      chrome.runtime.getPlatformInfo();                        // an extension call keeps the worker awake
      try {
        const q = new URLSearchParams({ wait: '20', version: VERSION, name: c.name || browserName(), on: '1' });
        const j = await api(c, '/api/bridge/poll?' + q);
        await state({ status: 'connected', user: j.user || '', since: Date.now(), error: '' });
        wait = 1000;
        if (j.cmd) handle(c, j.cmd);                           // run it, keep listening
      } catch (e) {
        await state({ status: e.status === 401 ? 'not paired' : 'offline', error: String(e.message || e) });
        if (e.status === 401) break;
        await new Promise(r => setTimeout(r, wait));
        wait = Math.min(wait * 2, 30000);
      }
    }
  } finally {
    running = false;
  }
}

async function handle(c, cmd) {
  let ok = true, data;
  try {
    const f = OPS[cmd.op];
    if (!f) throw new Error('unknown command ' + cmd.op);
    if (!(await cfg()).on) throw new Error('The user switched the extension off.');
    await permit(cmd.op, cmd.args || {});
    data = await f(cmd.args || {});
  } catch (e) {
    ok = false;
    data = String(e.message || e);
    await log(data, false);
  }
  try {
    await api(c, '/api/bridge/result', { method: 'POST', body: JSON.stringify({ id: cmd.id, ok, data }) });
  } catch (e) { /* the server will time out and tell the AI */ }
}

// keep going: start at install / browser start, an alarm restarts the loop if the worker was stopped
chrome.runtime.onInstalled.addListener(() => { chrome.alarms.create('dg', { periodInMinutes: 0.5 }); loop(); });
chrome.runtime.onStartup.addListener(() => { chrome.alarms.create('dg', { periodInMinutes: 0.5 }); loop(); });
chrome.alarms.onAlarm.addListener(() => loop());
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local') loop(); });
chrome.tabs.onRemoved.addListener(id => { aiTabs.delete(id); if (lastTab === id) lastTab = null; });
chrome.storage.session.get(['aiTabs', 'lastTab']).then(s => { (s.aiTabs || []).forEach(t => aiTabs.add(t)); lastTab = s.lastTab || null; }).catch(() => {});
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m === 'kick') { loop(); reply(true); }
  if (m && m.answer && waiters.has(m.id)) { waiters.get(m.id)(m.answer); reply(true); }
  return false;
});
setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
loop();
