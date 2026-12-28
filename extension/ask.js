const id = new URLSearchParams(location.search).get('id');
const $ = x => document.getElementById(x);
chrome.storage.session.get('ask_' + id).then(r => {
  const q = r['ask_' + id];
  if (!q) { window.close(); return; }
  $('host').textContent = q.host;
  $('what').textContent = q.what;
  if (q.op === 'tabs') { $('always').hidden = true; }
  $('once').textContent = q.mode === 'each' ? 'Allow this time' : 'Allow for 30 minutes';
  $('note').textContent = q.mode === 'each'
    ? 'You chose “Ask before every action”. You can change this in the Digonto AI extension.'
    : 'It never types passwords or pays, and your Digonto AI still asks before it sends a form.';
});
const answer = a => chrome.runtime.sendMessage({ id, answer: a }).finally(() => window.close());
$('once').onclick = () => answer('once');
$('always').onclick = () => answer('always');
$('deny').onclick = () => answer('deny');
document.addEventListener('keydown', e => { if (e.key === 'Escape') answer('deny'); });
