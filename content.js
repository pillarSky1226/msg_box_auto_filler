/*
 * Mail Merge Filler – content script
 * Runs on Gmail, Outlook (web) and Proton Mail.
 *
 * Mail sites change their markup from time to time. If a field stops being filled,
 * only the SELECTORS below need to be adjusted.
 */
(() => {
  'use strict';
  if (window.__mmFillerLoaded) return;
  window.__mmFillerLoaded = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const host = location.hostname;
  const provider =
    host === 'mail.google.com' ? 'gmail' :
    /^outlook\.(live|office|office365)\.com$/.test(host) ? 'outlook' :
    host === 'mail.proton.me' || host === 'mail.protonmail.com' ? 'proton' : null;
  if (!provider) return;

  /* ---------------------------------------------------------------- selectors */
  const first = (root, list) => {
    for (const sel of list) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  };
  const last = (root, sel) => {
    const all = root.querySelectorAll(sel);
    return all.length ? all[all.length - 1] : null;
  };

  const SELECTORS = {
    gmail: {
      compose: ['div[gh="cm"]', 'div.T-I.T-I-KE[role="button"]'],
      send: 'div.aoO[role="button"], div[role="button"][data-tooltip^="Send"]:not([data-tooltip*="options" i])',
      find() {
        const dialogs = [...document.querySelectorAll('div[role="dialog"]')]
          .filter((d) => d.querySelector('input[name="subjectbox"]'));
        const root = dialogs.length ? dialogs[dialogs.length - 1] : document;
        const subject = root.querySelector('input[name="subjectbox"]');
        if (!subject) return null;
        const to = first(root, [
          'input[aria-label="To recipients"]',
          'input[peoplekit-id]',
          'input[aria-label*="recipients" i]',
          'textarea[name="to"]',
          'div[name="to"] input',
        ]);
        const body = first(root, [
          'div[role="textbox"][g_editable="true"]',
          'div[aria-label="Message Body"]',
          'div[contenteditable="true"][aria-multiline="true"]',
        ]);
        if (!to || !body) return null;
        return { to, subject, body, toKind: 'input', doc: document };
      },
    },
    outlook: {
      compose: ['button[aria-label="New mail"]', 'button[aria-label^="New mail"]', 'button[title="New mail"]', 'button[id^="newMessageButton"]'],
      send: 'button[aria-label="Send"], button[title="Send"], button[aria-label^="Send"]:not([aria-label*="options" i])',
      find() {
        const subject = first(document, [
          'input[aria-label="Add a subject"]',
          'input[placeholder="Add a subject"]',
          'input[aria-label="Subject"]',
        ]);
        if (!subject) return null;
        const to = first(document, [
          'div[role="textbox"][aria-label="To"]',
          'div[contenteditable="true"][aria-label^="To"]',
          '[aria-label="To"] div[contenteditable="true"]',
          'input[aria-label="To"]',
        ]);
        const body = first(document, [
          'div[role="textbox"][aria-label^="Message body"]',
          'div[contenteditable="true"][aria-label*="Message body" i]',
          'div[id^="editorParent"] div[contenteditable="true"]',
        ]);
        if (!to || !body) return null;
        return { to, subject, body, toKind: to.tagName === 'INPUT' ? 'input' : 'editable', doc: document };
      },
    },
    proton: {
      compose: ['button[data-testid="sidebar:compose"]'],
      send: 'button[data-testid="composer:send-button"]',
      find() {
        const subject = last(document, 'input[data-testid="composer:subject"]');
        const to = last(document, 'input[data-testid="composer:to"]');
        const frame = last(document, 'iframe[data-testid="rooster-iframe"]');
        if (!subject || !to || !frame) return null;
        const doc = frame.contentDocument;
        if (!doc || !doc.body) return null;
        const body = doc.querySelector('#rooster-editor') || doc.body;
        return { to, subject, body, toKind: 'input', doc };
      },
    },
  };
  const CFG = SELECTORS[provider];

  /* ------------------------------------------------------------------ helpers */
  function setInput(el, value) {
    el.focus();
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function pressKey(el, key, code, keyCode) {
    for (const type of ['keydown', 'keypress', 'keyup']) {
      el.dispatchEvent(new KeyboardEvent(type, { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true }));
    }
  }

  function setEditable(el, text, doc) {
    el.focus();
    const win = doc.defaultView || window;
    const sel = win.getSelection();
    const range = doc.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    doc.execCommand('delete');
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    lines.forEach((line, i) => {
      if (i > 0) doc.execCommand('insertLineBreak');
      if (line) doc.execCommand('insertText', false, line);
    });
  }

  async function waitFor(fn, timeout = 5000) {
    const t0 = Date.now();
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() - t0 > timeout) return null;
      await sleep(200);
    }
  }

  /* -------------------------------------------------------------------- toast */
  let toastEl = null, toastTimer = null;
  function toast(text) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      Object.assign(toastEl.style, {
        position: 'fixed', right: '16px', bottom: '16px', zIndex: 2147483647, maxWidth: '340px',
        padding: '10px 14px', borderRadius: '10px', color: '#fff', font: '13px/1.4 system-ui,sans-serif',
        background: 'linear-gradient(135deg,#5b5bf0,#8b5cf6)', boxShadow: '0 6px 24px rgba(0,0,0,.25)',
      });
      document.documentElement.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.display = 'none'; }, 6000);
  }

  /* ---------------------------------------------------------------- sent log */
  async function logSent(contact, message, index) {
    const s = await chrome.storage.local.get({ sentLog: [] });
    const log = s.sentLog || [];
    log.push({ n: index + 1, email: contact.email, name: contact.name || '', title: message.title || '', time: Date.now() });
    await chrome.storage.local.set({ sentLog: log.slice(-5000) });
  }

  /* --------------------------------------------------------------------- fill */
  let lastSubject = null;

  async function fillCompose({ index, contact, message, auto }) {
    const f = await waitFor(() => CFG.find(), auto ? 9000 : 5000);
    if (!f) {
      return { ok: false, error: 'No open "New message" window found. Click Compose / New mail first, then press Submit.' };
    }

    // recipient
    if (f.toKind === 'input') {
      setInput(f.to, contact.email);
      await sleep(150);
      pressKey(f.to, 'Enter', 'Enter', 13);
    } else {
      setEditable(f.to, contact.email, f.doc);
      await sleep(150);
      pressKey(f.to, ';', 'Semicolon', 186);
    }
    await sleep(350);

    // subject (moving focus also turns the typed address into a recipient chip)
    f.subject.focus();
    setInput(f.subject, message.title);
    await sleep(250);

    // body
    setEditable(f.body, message.description, f.doc);

    lastSubject = f.subject;
    if (f.doc !== document && !f.doc.__mmKeys) {
      f.doc.__mmKeys = true;
      f.doc.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') handleSend();
      }, true);
    }
    await chrome.storage.local.set({ filled: true, filledIndex: index });
    if (!auto) toast(`Filled for ${contact.email} (#${index + 1}). Review it and press Send.`);
    return { ok: true };
  }

  /* --------------------------------------------------------------- send hook */
  let handling = false;

  async function handleSend() {
    if (handling) return;
    handling = true;
    try {
      const st = await chrome.storage.local.get(['filled', 'filledIndex', 'contacts', 'messages']);
      if (!st.filled) return;
      const subj = lastSubject;

      // The message counts as sent once its compose box has closed.
      let closed = false;
      const t0 = Date.now();
      while (Date.now() - t0 < 6000) {
        await sleep(300);
        if (!subj || !subj.isConnected || subj.getClientRects().length === 0) { closed = true; break; }
      }
      if (!closed) return; // validation error / user cancelled – keep the same contact

      const next = st.filledIndex + 1;
      await chrome.storage.local.set({ index: next, filled: false });
      if (st.contacts && st.messages && st.messages.length && st.contacts[st.filledIndex]) {
        await logSent(st.contacts[st.filledIndex], st.messages[st.filledIndex % st.messages.length], st.filledIndex);
      }
      lastSubject = null;
      const sent = st.contacts && st.contacts[st.filledIndex];
      const upcoming = st.contacts && st.contacts[next];
      toast(
        (sent ? `Sent to ${sent.email}. ` : 'Sent. ') +
        (upcoming ? `Next: ${upcoming.email} (#${next + 1}). Click New message, then Submit in the extension.` : 'That was the last contact. 🎉')
      );
    } finally {
      handling = false;
    }
  }

  document.addEventListener('click', (e) => {
    if (e.isTrusted && e.target && e.target.closest && e.target.closest(CFG.send)) handleSend();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.isTrusted && (e.ctrlKey || e.metaKey) && e.key === 'Enter') handleSend();
  }, true);


  /* ------------------------------------------------------------- automation */
  let running = false;

  function realClick(el) {
    for (const type of ['mousedown', 'mouseup', 'click']) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
  }

  async function setRun(text, on) {
    await chrome.storage.local.set({ runStatus: text, running: on, runBeat: Date.now() });
  }
  async function stopped() {
    const s = await chrome.storage.local.get('running');
    return !s.running;
  }

  function openNewCompose() {
    for (const sel of CFG.compose) {
      const el = document.querySelector(sel);
      if (el) { realClick(el); return true; }
    }
    if (provider === 'gmail') { location.hash = '#inbox?compose=new'; return true; }
    return false;
  }

  async function waitClosed(subj, ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      await sleep(300);
      if (!subj || !subj.isConnected || subj.getClientRects().length === 0) return true;
    }
    return false;
  }

  // fill -> send -> open a new message window (-> optionally repeat for the next contact)
  async function runLoop({ repeat, delay }) {
    if (running) return;
    running = true;
    await setRun('Starting…', true);
    try {
      for (;;) {
        const st = await chrome.storage.local.get(['contacts', 'messages', 'index']);
        const n = st.contacts.length, i = st.index;
        if (i >= n) { await setRun('Finished – all contacts done 🎉', false); toast('All contacts done 🎉'); break; }
        if (await stopped()) { await setRun('Stopped.', false); break; }

        const contact = st.contacts[i];
        const message = st.messages[i % st.messages.length];
        await setRun(`Filling #${i + 1} of ${n}: ${contact.email}`, true);
        if (!CFG.find() && !openNewCompose()) throw new Error('Could not open a new message window.');
        const r = await fillCompose({ index: i, contact, message, auto: true });
        if (!r.ok) throw new Error(r.error);

        await sleep(800);
        if (await stopped()) { await setRun('Stopped before sending.', false); break; }

        const btn = last(document, CFG.send);
        if (!btn) throw new Error('Could not find the Send button.');
        await setRun(`Sending #${i + 1} of ${n}: ${contact.email}`, true);
        realClick(btn);
        if (!(await waitClosed(lastSubject, 8000))) throw new Error('The message was not sent (check the message window).');

        await chrome.storage.local.set({ index: i + 1, filled: false });
        await logSent(contact, message, i);
        lastSubject = null;
        toast(`Sent to ${contact.email} (#${i + 1} of ${n}).`);
        if (i + 1 >= n) { await setRun('Finished – all contacts done 🎉', false); break; }

        await sleep(1500);
        openNewCompose();                       // open the next, empty message window
        if (!repeat) { await setRun(`Sent #${i + 1}. A new message is open – press Submit for the next one.`, false); break; }

        for (let s = delay; s > 0; s--) {
          if (await stopped()) break;
          await setRun(`Sent #${i + 1}. Next message in ${s}s…`, true);
          await sleep(1000);
        }
      }
    } catch (e) {
      await setRun('Stopped: ' + (e.message || e), false);
      toast('Stopped: ' + (e.message || e));
    } finally {
      running = false;
      const s = await chrome.storage.local.get('running');
      if (s.running) await chrome.storage.local.set({ running: false });
    }
  }

  /* ------------------------------------------------------------- popup bridge */
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'MM_FILL') {
      fillCompose(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: e.message || String(e) }));
      return true;
    }
    if (msg && msg.type === 'MM_RUN') {
      runLoop(msg);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
})();
