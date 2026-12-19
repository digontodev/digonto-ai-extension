const $ = id => document.getElementById(id);
$('ver').textContent = 'version ' + chrome.runtime.getManifest().version;
async function draw() {
  const c = await chrome.storage.local.get(['server', 'token', 'on']);
  const s = await chrome.storage.session.get(['status', 'user', 'error', 'log']).catch(() => ({}));
  const paired = !!(c.server && c.token);
  $('on').checked = c.on !== false;
  $('pair').hidden = paired;
  $('main').hidden = !paired;
  const st = !paired ? 'Not connected yet' : c.on === false ? 'Switched off – the AI can’t use this browser'
    : s.status === 'connected' ? 'Connected – Digonto AI can use this browser' : s.status === 'not paired' ? 'Key not accepted – connect again'
    : 'Waiting for your server… ' + (s.error ? '(' + s.error + ')' : '');
  $('stxt').textContent = st;
  $('stat').className = 'stat ' + (paired && c.on !== false && s.status === 'connected' ? 'ok' : paired && s.status !== 'connected' && c.on !== false ? 'bad' : '');
  $('who').textContent = paired ? 'Server: ' + c.server + (s.user ? ' · ' + s.user : '') : '';
  const L = s.log || [];
  $('log').innerHTML = '';
  for (const e of L) {
    const li = document.createElement('li');
    if (!e.ok) li.className = 'err';
    const t = document.createElement('time'); t.textContent = new Date(e.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const sp = document.createElement('span'); sp.textContent = e.text;
    li.append(t, sp); $('log').append(li);
  }
  if (!L.length) $('log').innerHTML = '<li class="muted">Nothing yet.</li>';
}
$('on').onchange = async () => { await chrome.storage.local.set({ on: $('on').checked }); chrome.runtime.sendMessage('kick'); setTimeout(draw, 300); };
$('save').onclick = async () => {
  let server = $('server').value.trim().replace(/\/+$/, ''), token = $('token').value.trim();
  if (!/^https?:\/\//.test(server)) server = 'https://' + server;
  if (!token.startsWith('dgb_')) { $('token').focus(); return; }
  await chrome.storage.local.set({ server, token, on: true });
  chrome.runtime.sendMessage('kick');
  setTimeout(draw, 1500);
};
$('unpair').onclick = async () => { await chrome.storage.local.remove(['token']); await chrome.storage.session.set({ status: 'not paired', log: [] }); draw(); };
chrome.storage.onChanged.addListener(draw);
draw();
