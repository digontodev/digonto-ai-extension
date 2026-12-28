// Digonto AI - page agent. Injected into a tab (Chrome extension: chrome.scripting; Digonto Browser: runJavaScript in
// its own JavaScript world). Defines window.__digontoAgent with read / describe / click / type / select / key / scroll.
// Safety lives here too, so every browser that uses this file gets it: no typing into password / card / code fields,
// no clicking pay / buy buttons.
(() => {
  if (window.__digontoAgent && window.__digontoAgent.v === 2) return;
  const PAY = /\b(pay|payment|buy|purchase|checkout|check out|place (the )?order|complete (the )?order|subscribe|donate|add funds|top ?up|kaufen|jetzt kaufen|bezahlen|zahlungspflichtig|kostenpflichtig|zur kasse|acquista|paga|ordina|কিনুন)\b/i;
  const SECRET_NAME = /pass|pwd|kennwort|passwort|card|cvc|cvv|ccnum|creditcard|security.?code|iban|\bpin\b|otp|one.?time|2fa|totp|verification.?code|tan\b/i;
  const SEL = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], ' +
              '[role=tab], [role=menuitem], [role=option], [role=switch], [role=textbox], [role=combobox], [contenteditable=""], ' +
              '[contenteditable=true], [onclick], [tabindex]:not([tabindex="-1"])';
  let refs = new Map(), next = 1;

  const visible = el => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && +st.opacity !== 0;
  };
  const clean = t => (t || '').replace(/\s+/g, ' ').trim();
  function label(el) {
    const al = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt');
    if (al) return clean(al);
    if (el.id) {
      const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (l) return clean(l.innerText);
    }
    const lab = el.closest('label');
    if (lab) return clean(lab.innerText);
    if (el.tagName === 'INPUT' && /^(submit|button|reset)$/i.test(el.type)) return clean(el.value);
    return clean(el.innerText || el.textContent || el.getAttribute('placeholder') || el.getAttribute('name') || '').slice(0, 120);
  }
  function secret(el) {
    if (el.tagName === 'INPUT' && /^(password)$/i.test(el.type)) return true;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (/cc-|one-time-code|current-password|new-password/.test(ac)) return true;
    return SECRET_NAME.test([el.name, el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label'), ac].join(' '));
  }
  function kind(el) {
    const t = el.tagName.toLowerCase(), role = el.getAttribute('role');
    if (t === 'input') return 'input ' + (el.type || 'text');
    if (t === 'a') return 'link';
    if (el.isContentEditable) return 'text box';
    return role || t;
  }
  function isSubmit(el) {
    const t = el.tagName;
    return (t === 'BUTTON' && (el.type || 'submit') === 'submit' && !!el.form) || (t === 'INPUT' && /^submit$/i.test(el.type));
  }
  function find(ref) {
    const el = refs.get(ref);
    if (!el || !el.isConnected) throw new Error('Element [' + ref + '] is gone - read the page again.');
    return el;
  }
  function info(el) {
    const l = label(el);
    return { label: l, kind: kind(el), secret: secret(el), submit: isSubmit(el), pay: PAY.test(l + ' ' + (el.value || '')),
             url: location.href, title: document.title, host: location.host };
  }
  function glow() {                              // a soft frame so the user sees the AI is working in this tab
    let g = document.getElementById('__digonto_glow');
    if (!g) {
      g = document.createElement('div');
      g.id = '__digonto_glow';
      g.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;box-shadow:inset 0 0 0 3px #D8456A,inset 0 0 28px #7B2A7466;border-radius:6px;transition:opacity .4s';
      const b = document.createElement('div');
      b.textContent = 'Digonto AI is working here';
      b.style.cssText = 'position:absolute;top:8px;right:10px;background:linear-gradient(90deg,#7B2A74,#D8456A);color:#fff;font:600 12px system-ui,sans-serif;padding:5px 10px;border-radius:99px;box-shadow:0 4px 14px #0004';
      g.appendChild(b);
      (document.body || document.documentElement).appendChild(g);
    }
    g.style.opacity = '1';
    clearTimeout(g._t);
    g._t = setTimeout(() => { g.style.opacity = '0'; }, 5000);
  }
  function flash(el) {
    const r = el.getBoundingClientRect(), f = document.createElement('div');
    f.style.cssText = `position:fixed;left:${r.left - 3}px;top:${r.top - 3}px;width:${r.width + 6}px;height:${r.height + 6}px;border:2px solid #D8456A;border-radius:6px;pointer-events:none;z-index:2147483647;transition:opacity .6s`;
    document.documentElement.appendChild(f);
    setTimeout(() => { f.style.opacity = '0'; setTimeout(() => f.remove(), 700); }, 700);
  }

  function read(max) {
    glow();
    refs = new Map(); next = 1;
    const els = [];
    for (const el of document.querySelectorAll(SEL)) {
      if (els.length >= 400) break;
      if (!visible(el) || el.closest('#__digonto_glow')) continue;
      if (el.disabled) continue;
      const ref = next++;
      refs.set(ref, el);
      const i = info(el);
      let line = `[${ref}] ${i.kind} "${i.label.slice(0, 90)}"`;
      if (el.tagName === 'A') { try { line += ' -> ' + new URL(el.href).pathname.slice(0, 60); } catch (e) { /* */ } }
      if (/^(INPUT|TEXTAREA)$/.test(el.tagName) && !i.secret && el.value && !/^(submit|button)$/i.test(el.type)) line += ` = "${clean(el.value).slice(0, 60)}"`;
      if (el.tagName === 'SELECT') line += ' options: ' + [...el.options].slice(0, 12).map(o => o.text.trim()).join(' | ');
      if (el.type === 'checkbox' || el.type === 'radio') line += el.checked ? ' (checked)' : ' (not checked)';
      if (el.type === 'file') line += ' (file field - use browser_upload)';
      if (i.secret) line += ' (password/card/code - the user types this)';
      if (i.pay) line += ' (pay/buy - not allowed)';
      els.push(line);
    }
    const text = clean(document.body ? document.body.innerText : '').slice(0, max || 8000);
    return { url: location.href, title: document.title, text, elements: els };
  }
  function describe(ref) { const el = find(ref); el.scrollIntoView({ block: 'center' }); return info(el); }
  function click(ref) {
    const el = find(ref), i = info(el);
    if (i.pay) throw new Error('Refused: this looks like paying or buying.');
    glow(); el.scrollIntoView({ block: 'center' }); flash(el);
    el.focus({ preventScroll: true });
    el.click();
    return { ok: true };
  }
  function setValue(el, text) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const set = Object.getOwnPropertyDescriptor(proto, 'value').set;   // works with React / Vue inputs too
    set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function type(ref, text, submit) {
    const el = find(ref), i = info(el);
    if (i.secret) throw new Error('Refused: password / card / code fields are typed by the user.');
    glow(); el.scrollIntoView({ block: 'center' }); flash(el); el.focus();
    if (el.isContentEditable) {
      el.textContent = '';
      document.execCommand('insertText', false, text);
    } else if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) {
      setValue(el, text);
    } else {
      throw new Error('That is not a text field.');
    }
    if (submit) key('Enter', el);
    return { ok: true };
  }
  function select(ref, option) {
    const el = find(ref);
    if (el.tagName !== 'SELECT') throw new Error('That is not a drop-down.');
    const o = [...el.options].find(x => x.text.trim().toLowerCase() === String(option).trim().toLowerCase() || x.value === option)
           || [...el.options].find(x => x.text.toLowerCase().includes(String(option).toLowerCase()));
    if (!o) throw new Error('No option “' + option + '”. Options: ' + [...el.options].map(x => x.text.trim()).join(' | '));
    glow(); flash(el);
    el.value = o.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }
  function key(k, target) {
    const el = target || document.activeElement || document.body;
    glow();
    const o = { key: k === 'Space' ? ' ' : k, code: k, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', o));
    el.dispatchEvent(new KeyboardEvent('keypress', o));
    el.dispatchEvent(new KeyboardEvent('keyup', o));
    if (k === 'Enter' && el.form && /^(INPUT)$/.test(el.tagName)) {
      if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit();
    }
    if (k === 'PageDown' || k === 'PageUp') window.scrollBy(0, (k === 'PageDown' ? 1 : -1) * innerHeight * 0.85);
    return { ok: true };
  }
  function upload(ref, files) {
    // files: [{name, mime, b64}] from the user's own Digonto AI chat -> put into a file field (or drop on a drop zone)
    const el = find(ref);
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = atob(f.b64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name, { type: f.mime || 'application/octet-stream' }));
    }
    glow(); el.scrollIntoView({ block: 'center' }); flash(el);
    const input = el.tagName === 'INPUT' && el.type === 'file' ? el
      : el.querySelector('input[type=file]') || (el.closest('form, label, div') || document).querySelector('input[type=file]');
    if (input) {
      if (!input.multiple && files.length > 1) throw new Error('This field takes only one file.');
      input.files = dt.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, how: 'file field', names: files.map(f => f.name) };
    }
    for (const t of ['dragenter', 'dragover', 'drop']) {
      el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt }));
    }
    return { ok: true, how: 'dropped', names: files.map(f => f.name) };
  }
  function scroll(dir) { glow(); window.scrollBy({ top: (dir === 'up' ? -1 : 1) * innerHeight * 0.85, behavior: 'instant' }); return { y: scrollY }; }

  window.__digontoAgent = { v: 2, read, describe, click, type, select, key, scroll, upload };
})();
