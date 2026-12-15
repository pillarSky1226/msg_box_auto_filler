'use strict';

const $ = (id) => document.getElementById(id);
const store = chrome.storage.local;

/* ------------------------------------------------------------------ mapping */
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

function findCol(header, patterns) {
  return header.findIndex((h) => patterns.some((p) => p.test(h.toLowerCase().trim())));
}

function mapContacts(rows) {
  if (!rows.length) return [];
  const header = rows[0];
  const hasHeader = !header.some((c) => EMAIL_RE.test(c));
  let emailCol = findCol(header, [/e-?mail/, /^mail$/, /address/]);
  let nameCol = findCol(header, [/name/, /contact/]);
  const data = hasHeader ? rows.slice(1) : rows;
  if (emailCol < 0) {
    const probe = data.find((r) => r.some((c) => EMAIL_RE.test(c))) || [];
    emailCol = probe.findIndex((c) => EMAIL_RE.test(c));
  }
  if (emailCol < 0) return [];
  if (nameCol < 0 || nameCol === emailCol) nameCol = emailCol === 0 ? 1 : 0;
  return data
    .map((r) => ({ name: r[nameCol] || '', email: (r[emailCol] || '').trim() }))
    .filter((c) => EMAIL_RE.test(c.email));
}

function mapMessages(rows) {
  if (!rows.length) return [];
  const header = rows[0];
  let titleCol = findCol(header, [/title/, /subject/, /heading/]);
  let descCol = findCol(header, [/desc/, /body/, /content/, /message/, /text/]);
  const hasHeader = titleCol >= 0 || descCol >= 0;
  if (titleCol < 0) titleCol = 0;
  if (descCol < 0 || descCol === titleCol) descCol = titleCol === 0 ? 1 : 0;
  const data = hasHeader ? rows.slice(1) : rows;
  return data
    .map((r) => ({ title: r[titleCol] || '', description: r[descCol] || '' }))
    .filter((m) => m.title || m.description);
}

/* -------------------------------------------------------------------- state */
async function getState() {
  const s = await store.get({ contacts: [], messages: [], index: 0, contactsFile: '', messagesFile: '', autoSend: false, repeat: false, delay: 20, running: false, runBeat: 0, runStatus: '', sentLog: [] });
  return s;
}

function setStatus(text, kind) {
  const el = $('status');
  el.textContent = text || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function detectProvider(url) {
  try {
    const h = new URL(url).hostname;
    if (h === 'mail.google.com') return 'Gmail';
    if (/^outlook\.(live|office|office365)\.com$/.test(h)) return 'Outlook';
    if (h === 'mail.proton.me' || h === 'mail.protonmail.com') return 'Proton Mail';
  } catch (e) { /* ignore */ }
  return null;
}

async function render() {
  const s = await getState();
  const nC = s.contacts.length, nM = s.messages.length;

  $('contactsName').textContent = s.contactsFile || 'Choose .xls / .xlsx / .csv';
  $('contactsCount').textContent = nC ? nC + ' contacts' : '';
  $('contactsFile').parentElement.querySelector('.file').classList.toggle('loaded', !!nC);
  $('messagesName').textContent = s.messagesFile || 'Choose .xls / .xlsx / .csv';
  $('messagesCount').textContent = nM ? nM + ' messages' : '';
  $('messagesFile').parentElement.querySelector('.file').classList.toggle('loaded', !!nM);

  const isRunning = s.running && Date.now() - s.runBeat < 15000;
  $('autoSend').checked = s.autoSend;
  $('repeat').checked = s.repeat;
  $('repeat').disabled = !s.autoSend;
  $('delay').disabled = !s.autoSend || !s.repeat;
  if (document.activeElement !== $('delay')) $('delay').value = s.delay;
  $('stop').hidden = !isRunning;
  if (isRunning || s.runStatus) setStatus(s.runStatus, isRunning ? '' : (/^Stopped:/.test(s.runStatus) ? 'err' : 'ok'));

  const ready = nC > 0 && nM > 0;
  const done = ready && s.index >= nC;
  const cur = ready && !done ? s.contacts[s.index] : null;
  const msg = ready && !done ? s.messages[s.index % nM] : null;

  $('progress').textContent = ready ? (done ? 'finished' : `#${s.index + 1} of ${nC} · message ${(s.index % nM) + 1}/${nM}`) : '';
  $('nTo').textContent = cur ? (cur.name ? `${cur.name} <${cur.email}>` : cur.email) : done ? 'All contacts done 🎉' : '—';
  $('nSubject').textContent = msg ? msg.title : '—';
  $('nBody').textContent = msg ? msg.description.replace(/\s+/g, ' ') : '—';

  $('submit').disabled = !cur || isRunning;
  $('prev').disabled = !ready || s.index <= 0;
  $('skip').disabled = !cur;
  $('reset').disabled = !ready || s.index === 0;
  $('clear').disabled = !nC && !nM && !(s.sentLog || []).length;

  // sent log + completion summary
  const log = s.sentLog || [];
  $('logCard').hidden = !log.length && !done;
  $('logCount').textContent = log.length ? `${log.length} of ${nC}` : '';
  const banner = $('doneBanner');
  banner.hidden = !done;
  if (done) {
    banner.textContent = `✅ Completed – all ${nC} contacts processed (${log.length} logged as sent).`;
    if (nM < nC) {
      const small = document.createElement('small');
      small.textContent = `Your ${nM} message(s) were reused from the beginning to cover all ${nC} contacts.`;
      banner.appendChild(small);
    }
  }
  const list = $('logList');
  list.textContent = '';
  log.slice(-100).reverse().forEach((e) => {
    const li = document.createElement('li');
    const n = document.createElement('b'); n.textContent = '#' + e.n;
    const a = document.createElement('span'); a.textContent = e.email;
    const t = document.createElement('i');
    t.textContent = `${new Date(e.time).toLocaleString()} · ${e.title}`;
    li.append(n, a, t);
    list.appendChild(li);
  });
}

/* -------------------------------------------------------------------- files */
async function loadFile(input, kind) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    setStatus('Reading ' + file.name + ' …');
    const rows = await SheetParser.parse(await file.arrayBuffer());
    if (kind === 'contacts') {
      const contacts = mapContacts(rows);
      if (!contacts.length) throw new Error('No valid e-mail addresses found. Use columns "name" and "email".');
      await store.set({ contacts, contactsFile: file.name, index: 0, filled: false, sentLog: [] });
    } else {
      const messages = mapMessages(rows);
      if (!messages.length) throw new Error('No messages found. Use columns "title" and "description".');
      await store.set({ messages, messagesFile: file.name, index: 0, filled: false, sentLog: [] });
    }
    setStatus('Loaded ' + file.name, 'ok');
  } catch (e) {
    setStatus(e.message || String(e), 'err');
  }
  render();
}

/* ------------------------------------------------------------------- submit */
async function submit() {
  const s = await getState();
  const contact = s.contacts[s.index];
  const message = s.messages[s.index % s.messages.length];
  if (!contact || !message) return;

  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const provider = tab && tab.url ? detectProvider(tab.url) : null;
  if (!provider) {
    setStatus('Switch to a Gmail, Outlook or Proton Mail tab first.', 'err');
    return;
  }

  const delay = Math.max(5, parseInt($('delay').value, 10) || 20);
  let payload = { type: 'MM_FILL', index: s.index, contact, message };
  if (s.autoSend) {
    const left = s.contacts.length - s.index;
    const q = s.repeat
      ? `Automatically SEND ${left} message(s), one every ${delay}s, starting now?\n\nYou can press Stop at any time.`
      : `Fill and SEND this message to ${contact.email} automatically?`;
    if (!confirm(q)) return;
    payload = { type: 'MM_RUN', repeat: s.repeat, delay };
    await store.set({ runStatus: '' });
  }
  setStatus(s.autoSend ? 'Starting…' : 'Filling…');
  let res;
  try {
    res = await chrome.tabs.sendMessage(tab.id, payload);
  } catch (e) {
    // page was open before the extension was installed – inject and retry
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      res = await chrome.tabs.sendMessage(tab.id, payload);
    } catch (e2) {
      setStatus('Could not reach the mail page. Reload the tab and try again.', 'err');
      return;
    }
  }
  if (res && res.ok) {
    if (!s.autoSend) setStatus(`Filled for ${contact.email}. Review and press Send.`, 'ok');
  } else {
    setStatus((res && res.error) || 'Something went wrong.', 'err');
  }
}

/* --------------------------------------------------------------- navigation */
async function move(delta, absolute) {
  const s = await getState();
  const idx = absolute !== undefined ? absolute : Math.max(0, Math.min(s.contacts.length, s.index + delta));
  await store.set({ index: idx, filled: false, ...(absolute === 0 ? { sentLog: [] } : {}) });
  setStatus('');
  store.set({ runStatus: '' });
  render();
}

async function clearAll() {
  await store.set({ contacts: [], messages: [], index: 0, contactsFile: '', messagesFile: '', filled: false, sentLog: [] });
  setStatus('Cleared.', 'ok');
  render();
}

/* --------------------------------------------------------------------- init */
document.addEventListener('DOMContentLoaded', async () => {
  $('ver').textContent = 'v' + chrome.runtime.getManifest().version;
  $('contactsFile').addEventListener('change', (e) => loadFile(e.target, 'contacts'));
  $('messagesFile').addEventListener('change', (e) => loadFile(e.target, 'messages'));
  $('submit').addEventListener('click', submit);
  $('prev').addEventListener('click', () => move(-1));
  $('skip').addEventListener('click', () => move(1));
  $('reset').addEventListener('click', () => move(0, 0));
  $('clear').addEventListener('click', clearAll);
  $('dl').addEventListener('click', downloadLog);
  $('stop').addEventListener('click', () => store.set({ running: false, runStatus: 'Stopping…' }));
  $('autoSend').addEventListener('change', (e) => store.set({ autoSend: e.target.checked }));
  $('repeat').addEventListener('change', (e) => store.set({ repeat: e.target.checked }));
  $('delay').addEventListener('change', (e) => store.set({ delay: Math.max(5, Math.min(600, parseInt(e.target.value, 10) || 20)) }));
  setInterval(render, 5000); // refresh "running" state if a page was closed mid-run

  chrome.storage.onChanged.addListener(render);

  updateProvider();
  chrome.tabs.onActivated.addListener(updateProvider);
  chrome.tabs.onUpdated.addListener((id, info) => { if (info.url || info.status === 'complete') updateProvider(); });
  chrome.windows.onFocusChanged.addListener(updateProvider);

  render();
});

async function updateProvider() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const provider = tab && tab.url ? detectProvider(tab.url) : null;
  const pill = $('provider');
  pill.textContent = provider || 'No mail tab';
  pill.classList.toggle('ok', !!provider);
}

async function downloadLog() {
  const { sentLog } = await store.get({ sentLog: [] });
  const q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const lines = ['#,name,email,subject,sent_at'].concat(
    sentLog.map((e) => [e.n, q(e.name), q(e.email), q(e.title), q(new Date(e.time).toISOString())].join(','))
  );
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'sent-log.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
