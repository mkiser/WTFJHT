import { boot, canonicalPayload, createAnnouncer, createApiAdapter, fillTokens, makeKey, readConfig } from '../collect/kit.js';
import { createTurnstileGate } from '../collect/turnstile.js';
import { ID_PATTERN, bookState, codePoints, draftProblem, hasVisible, normalizeBody, publishOutcome, readNote, wasTidied, watchReader } from './core.js';
import { mountMailbag } from './mailbag.js';

const MAX_EMPTY_BATCHES = 5;
const MAX_MODERATION_PAGES = 5;
const REFRESH_MS = 60_000;

export function mountBook(win = globalThis.window) {
  const document = win.document;
  const html = document.documentElement;
  const byId = id => document.getElementById(id);
  const config = readConfig(document);
  const words = JSON.parse(byId('gb-config').textContent);
  const { form: formWords, notes: noteWords, errors } = words;
  const facts = { edition: config.edition, origin: new URL(config.apiBase).origin, path: words.pagePath };
  const limits = { note: config.limits.noteCharacters, name: config.limits.nameCharacters };
  const announce = createAnnouncer(byId('gb-announce'));
  const adapter = createApiAdapter({
    baseUrl: config.apiBase,
    fetchImpl: win.fetch.bind(win),
    early: win.collectEarly,
  });

  const book = byId('gb-book');
  const own = byId('gb-own');
  const linked = byId('gb-linked');
  const list = byId('gb-notes');
  const missing = byId('gb-missing');
  const sign = byId('gb-sign');
  const signAgain = byId('gb-sign-again');
  const root = byId('guestbook');
  const actions = byId('gb-actions');
  const stateLine = byId('gb-state');
  const form = byId('gb-form');
  const problem = byId('gb-problem');
  const publish = byId('gb-publish');
  const unblock = byId('gb-unblock');
  const check = byId('gb-check');
  const arrivals = byId('gb-arrivals');
  const cancel = byId('gb-cancel');
  const fields = { body: byId('gb-body'), name: byId('gb-name') };

  let state = null;
  let cursor = null;
  let loaded = false;
  let failed = false;
  let linkFailed = false;
  let ownFailed = false;
  let ownSeq = null;
  let arrived = false;
  let loading = false;
  let modSeq = null;
  let generation = 0;
  let writing = false;
  let opener = null;
  let sending = false;
  let locked = false;
  let signed = false;
  let ownId = null;
  let lockedFor = '';
  let pending = null;
  let gate = null;
  let blocked = false;
  let stateCheck = null;
  let pulseSeq = null;
  let pulseLatest = null;
  let newest = null;
  let waiting = [];
  let refreshing = null;
  const usedCursors = new Set();
  const readerMoved = watchReader(win);
  const hiddenIds = new Set();

  const isOffline = () => state === 'offline';
  const shownNotes = () => [...root.querySelectorAll('.gb-note[data-id]')];
  const isShown = id => shownNotes().some(node => node.dataset.id === id);

  function noteNode(note) {
    const node = byId('gb-note').content.firstElementChild.cloneNode(true);
    const slot = name => node.querySelector(`[data-slot="${name}"]`);
    node.dataset.id = note.id;
    node.dataset.size = note.body.length;
    node.classList.toggle('is-short', note.body.length < 70);
    slot('body').append(...note.body.split(/(?:\r\n|\r|\n){2,}/u).filter(hasVisible).map(part => {
      const paragraph = document.createElement('p');
      paragraph.textContent = part;
      return paragraph;
    }));
    slot('name').textContent = note.handle || noteWords.anonymous;
    const link = slot('link');
    link.href = `${words.pagePath}?id=${note.id}`;
    link.textContent = note.date || noteWords.link;
    if (note.date) link.setAttribute('aria-label', fillTokens(noteWords.link_label, { date: note.date, name: note.handle || noteWords.anonymous }));
    return node;
  }

  function renderBook() {
    const offline = isOffline();
    const ownNote = own.querySelector('.gb-note');
    if (ownNote) ownNote.hidden = offline;
    own.hidden = !ownId || (!offline && !ownNote);
    byId('gb-thanks').textContent = offline ? noteWords.thanks_offline : noteWords.thanks;
    linked.hidden = offline || !linked.querySelector('.gb-note');
    list.hidden = offline;
    byId('gb-copywrap').hidden = offline;
    const any = shownNotes().length > 0;
    byId('gb-empty').hidden = Boolean(byId('gb-mail')) || offline || !loaded || failed || any || Boolean(cursor) || state !== 'open';
    byId('gb-failed').hidden = offline || !(failed || linkFailed || ownFailed);
    byId('gb-morewrap').hidden = offline || failed || !loaded || !cursor;
    byId('gb-report').hidden = !byId('gb-mail') && (offline || !any);
    const end = byId('gb-end');
    end.hidden = Boolean(byId('gb-mail')) || offline || failed || !loaded || Boolean(cursor) || !any;
    end.textContent = noteWords.end;
    renderArrivals();
  }

  function renderArrivals() {
    waiting = waiting.filter(note => note.id !== ownId && !hiddenIds.has(note.id) && !isShown(note.id));
    const count = waiting.length;
    if (count) {
      const text = count === 1 ? noteWords.new_one : fillTokens(noteWords.new_many, { count: count.toLocaleString('en-US') });
      const label = byId('gb-arrivals-text');
      if (label.textContent !== text) label.textContent = text;
    }
    arrivals.hidden = !count || writing || isOffline();
  }

  function showArrivals() {
    const nodes = waiting.map(noteNode);
    waiting = [];
    list.prepend(...nodes);
    renderBook();
    if (!nodes.length) return;
    nodes[0].scrollIntoView({ block: 'start' });
    nodes[0].focus({ preventScroll: true });
  }

  async function checkArrivals() {
    if (!loaded || !newest || !pulseLatest || pulseLatest === newest) return;
    const run = generation;
    for (let page = 0; page < MAX_MODERATION_PAGES; page += 1) {
      const result = await adapter.listAfter(newest);
      if (run !== generation || !result.ok || !Array.isArray(result.data?.items)) return;
      waiting = [...result.data.items.map(item => readNote(item, facts)).filter(Boolean), ...waiting];
      newest = result.data.latest || newest;
      renderArrivals();
      if (!result.data.hasMore) return;
    }
  }

  function renderForm() {
    actions.hidden = writing || signed || state === 'paused' || state === 'before' || isOffline();
    sign.setAttribute('aria-expanded', String(writing));
    if (signAgain) {
      signAgain.hidden = actions.hidden;
      signAgain.setAttribute('aria-expanded', String(writing));
    }
    root.classList.toggle('is-writing', writing);
    form.hidden = !writing;
    const frozen = sending || locked || Boolean(pending?.unconfirmed);
    fields.body.readOnly = frozen;
    fields.name.readOnly = frozen;
    const stuck = blocked && !locked && !pending?.unconfirmed;
    byId('gb-blocked').hidden = !stuck;
    unblock.setAttribute('aria-disabled', String(sending));
    unblock.textContent = sending ? formWords.publishing : formWords.blocked_retry;
    publish.hidden = stuck || locked || Boolean(pending?.unconfirmed);
    publish.setAttribute('aria-disabled', String(sending));
    publish.textContent = sending ? formWords.publishing : formWords.publish;
    check.hidden = !pending?.unconfirmed;
    check.setAttribute('aria-disabled', String(sending));
    byId('gb-check-hint').hidden = !pending?.unconfirmed;
    cancel.hidden = sending || locked || Boolean(pending?.unconfirmed);
    renderArrivals();
  }

  function clearNotes({ keepOwn = false } = {}) {
    for (const node of shownNotes()) if (!keepOwn || node.dataset.id !== ownId) node.remove();
  }

  function applyState(next) {
    if (!next) return;
    const changed = next !== state;
    state = next;
    html.dataset.d40State = next === 'before' ? 'paused' : next === 'offline' ? (html.dataset.d40State || 'open') : next;
    const line = words.states[next];
    stateLine.hidden = !line;
    if (changed) stateLine.textContent = line || '';
    if (next === 'offline') {
      generation += 1;
      stateCheck = null;
      book.setAttribute('aria-busy', 'false');
      clearNotes();
      cursor = null;
      waiting = [];
      newest = null;
      loaded = false;
      loading = false;
      failed = false;
      linkFailed = false;
      ownFailed = false;
      missing.hidden = true;
      usedCursors.clear();
    }
    if (writing && !sending && !pending?.unconfirmed) {
      if (next !== 'open') lockForm(lockReason(next));
      else if (locked && lockedFor !== 'removed') {
        locked = false;
        lockedFor = '';
        problem.textContent = '';
      }
    }
    renderForm();
    renderBook();
  }

  function checkState() {
    const check = adapter.pulseCounts().then(result => {
      if (stateCheck !== check) return stateCheck || state;
      const next = bookState(result);
      pulseSeq = Number.isSafeInteger(result.data?.modSeq) ? result.data.modSeq : null;
      pulseLatest = result.data?.latestSeq ?? null;
      applyState(next);
      return next;
    });
    stateCheck = check;
    return check;
  }

  function takeBatch(items) {
    let added = null;
    for (const item of Array.isArray(items) ? items : []) {
      const note = readNote(item, facts);
      if (!note || isShown(note.id) || hiddenIds.has(note.id)) continue;
      const node = noteNode(note);
      list.append(node);
      added ||= node;
    }
    return added;
  }

  async function loadNotes({ focus = false } = {}) {
    if (loading || isOffline()) return;
    loading = true;
    failed = false;
    book.setAttribute('aria-busy', 'true');
    const run = generation;
    let added = null;
    for (let batch = 0; batch < MAX_EMPTY_BATCHES && !added; batch += 1) {
      const result = await adapter.list(cursor
        ? { cursor, limit: config.limits.morePageSize } : { limit: config.limits.pageSize });
      if (run !== generation) return;
      if (result.status === 503 && result.error === 'OFFLINE') {
        applyState('offline');
        break;
      }
      const next = result.data?.nextCursor ?? null;
      if (!result.ok || !Array.isArray(result.data?.items) || (next && usedCursors.has(next))) {
        failed = true;
        break;
      }
      const seq = result.data.modSeq;
      if (!loaded && Number.isSafeInteger(seq)) modSeq = Math.min(modSeq ?? Infinity, seq);
      if (!loaded) newest = result.data.latest ?? null;
      added = takeBatch(result.data.items);
      if (next) usedCursors.add(next);
      cursor = next;
      loaded = true;
      if (!next) break;
    }
    loading = false;
    book.setAttribute('aria-busy', 'false');
    renderBook();
    if (!focus || isOffline()) return;
    if (failed) byId('gb-retry').focus();
    else if (added) added.focus({ preventScroll: true });
    if (!byId('gb-end').hidden) announce(byId('gb-end').textContent);
  }

  function dropNote(id) {
    hiddenIds.add(id);
    for (const node of shownNotes()) if (node.dataset.id === id) node.remove();
  }

  async function loadLinked() {
    const params = new URLSearchParams(win.location.search);
    if (!params.has('id')) return;
    const id = params.get('id');
    const run = generation;
    linkFailed = false;
    const result = ID_PATTERN.test(id) ? await adapter.get(id) : { status: 404 };
    if (run !== generation) return;
    if (result.status === 503 && result.error === 'OFFLINE') {
      applyState('offline');
      return;
    }
    const note = result.ok ? readNote(result.data?.letter, facts) : null;
    if (!note) {
      if (result.ok || result.status === 404 || result.status === 410) {
        missing.hidden = false;
        dropNote(id);
      }
      else linkFailed = true;
      renderBook();
      return;
    }
    if (Number.isSafeInteger(result.data.modSeq)) modSeq = Math.min(modSeq ?? Infinity, result.data.modSeq);
    if (hiddenIds.has(note.id) || own.querySelector(`[data-id="${note.id}"]`)) return;
    list.querySelector(`[data-id="${note.id}"]`)?.remove();
    const node = noteNode(note);
    linked.append(node);
    byId('gb-intro').before(linked);
    renderBook();
    if (arrived || writing || readerMoved()) return;
    arrived = true;
    root.scrollIntoView({ block: 'start' });
    node.focus({ preventScroll: true });
  }

  async function loadOwn() {
    if (!ownId) return;
    const run = generation;
    const result = await adapter.get(ownId);
    if (run !== generation) return;
    const shownOwn = own.querySelector('.gb-note');
    const note = result.ok ? readNote(result.data?.letter, facts) : null;
    if (note && !shownOwn) {
      for (const node of shownNotes()) if (node.dataset.id === ownId) node.remove();
      byId('gb-copywrap').before(noteNode(note));
    } else if (result.status === 404 || result.status === 410) dropNote(ownId);
    ownFailed = !note && result.status !== 404 && result.status !== 410;
    if (!ownFailed) ownSeq = null;
    renderBook();
  }

  function reload({ focus = false } = {}) {
    generation += 1;
    const run = generation;
    clearNotes({ keepOwn: true });
    cursor = null;
    waiting = [];
    newest = null;
    loaded = false;
    loading = false;
    ownSeq ??= modSeq;
    modSeq = null;
    usedCursors.clear();
    hiddenIds.clear();
    missing.hidden = true;
    return Promise.all([loadOwn(), loadLinked(), loadNotes({ focus })]).then(() => {
      if (run === generation && ownSeq !== null && modSeq !== null) modSeq = Math.min(modSeq, ownSeq);
    });
  }

  function revalidate() {
    refreshing ??= refresh().then(async fresh => {
      if (fresh) await checkArrivals();
      return fresh;
    }).catch(() => false).finally(() => { refreshing = null; });
    return refreshing;
  }

  async function refresh() {
    const wasOffline = isOffline();
    const next = await checkState();
    if (next === 'offline') return true;
    if (!next) return false;
    if (wasOffline || modSeq === null) {
      await reload();
      return !failed && !linkFailed && !ownFailed;
    }
    if (pulseSeq !== null && pulseSeq <= modSeq) return true;
    const run = generation;
    let restored = false;
    for (let page = 0; page < MAX_MODERATION_PAGES; page += 1) {
      const result = await adapter.moderation(modSeq);
      if (run !== generation) return true;
      if (result.status === 503 && result.error === 'OFFLINE') {
        applyState('offline');
        return true;
      }
      if (!result.ok || !Array.isArray(result.data?.items)) return false;
      for (const item of result.data.items) {
        if (item?.visible === false) dropNote(item.id);
        else if (item?.visible === true) restored = hiddenIds.delete(item.id) || restored;
      }
      if (Number.isSafeInteger(result.data.latest)) modSeq = Math.max(modSeq, result.data.latest);
      if (!result.data.hasMore) {
        ownSeq = null;
        renderBook();
        if (restored) await reload();
        return true;
      }
    }
    await reload();
    return !failed;
  }

  function showProblem(message, field = null, tokens = {}) {
    clearProblems();
    const text = fillTokens(errors[message], tokens);
    if (!field) {
      problem.textContent = text;
      problem.focus();
      return;
    }
    const control = fields[field];
    byId(`gb-${field}-error`).textContent = text;
    control.setAttribute('aria-invalid', 'true');
    control.focus();
    announce(text);
  }

  function clearProblems() {
    problem.textContent = '';
    for (const [name, control] of Object.entries(fields)) {
      control.removeAttribute('aria-invalid');
      byId(`gb-${name}-error`).textContent = '';
    }
  }

  function renderCount() {
    const used = codePoints(normalizeBody(fields.body.value));
    const line = byId('gb-count');
    line.textContent = fillTokens(formWords.counting, { used, limit: limits.note });
    line.classList.toggle('is-over', used > limits.note);
  }

  const isDirty = () => writing && !signed && Boolean(fields.body.value.trim() || fields.name.value.trim());

  function warnBeforeLeaving(event) {
    event.preventDefault();
    event.returnValue = '';
  }

  function watchLeaving() {
    if (isDirty()) win.addEventListener('beforeunload', warnBeforeLeaving);
    else win.removeEventListener('beforeunload', warnBeforeLeaving);
  }

  function edited() {
    clearProblems();
    renderCount();
    watchLeaving();
    if (!blocked) return;
    blocked = false;
    renderForm();
  }

  const lockReason = next => (next === 'offline' ? 'offline' : 'paused');

  function lockIfNotOpen() {
    if (!state || state === 'open') return false;
    lockForm(lockReason(state));
    return true;
  }

  function lockForm(message) {
    if (locked && (lockedFor === message || lockedFor === 'removed')) return;
    locked = true;
    lockedFor = message;
    pending = null;
    showProblem(message);
    renderForm();
  }

  function placeForm(anchor) {
    if (anchor.nextElementSibling === form) return;
    anchor.after(form);
    restartGate();
  }

  function openForm(event) {
    if (state && state !== 'open') return;
    opener = event?.currentTarget === signAgain ? signAgain : sign;
    placeForm(opener === sign ? stateLine : byId('gb-next'));
    writing = true;
    renderForm();
    renderCount();
    watchLeaving();
    fields.body.focus();
    if (!gate && config.turnstileSiteKey) {
      gate = createTurnstileGate({ siteKey: config.turnstileSiteKey, document });
      byId('gb-gate').append(gate.container);
      gate.start();
    }
  }

  function closeForm() {
    writing = false;
    blocked = false;
    locked = false;
    lockedFor = '';
    clearProblems();
    renderForm();
    watchLeaving();
    if (!actions.hidden) opener.focus();
  }

  function takeToken() {
    if (!gate) return Promise.resolve(null);
    return new Promise(resolve => {
      let timer = null;
      const settle = value => {
        if (timer !== null) win.clearTimeout(timer);
        resolve(value);
      };
      const arm = () => {
        gate.container.scrollIntoView({ block: 'nearest' });
        timer ??= win.setTimeout(() => settle(null), config.limits.challengeWaitMs);
      };
      gate.onInteractive(arm);
      if (gate.interactive) arm();
      gate.take().then(settle, () => settle(null));
    });
  }

  function restartGate() {
    if (!gate) return;
    gate.destroy();
    gate = createTurnstileGate({ siteKey: config.turnstileSiteKey, document });
    byId('gb-gate').append(gate.container);
    gate.start();
  }

  function draft() {
    return {
      body: normalizeBody(fields.body.value),
      handle: hasVisible(normalizeBody(fields.name.value)) ? normalizeBody(fields.name.value) : null,
      since: null,
      publicAck: true,
    };
  }

  async function submit() {
    if (sending || locked || !writing || pending?.unconfirmed) return;
    clearProblems();
    const value = draft();
    for (const [name, normalized] of [['body', value.body], ['name', value.handle || '']]) {
      if (!wasTidied(fields[name].value, normalized)) continue;
      fields[name].value = normalized;
      renderCount();
      showProblem(hasVisible(value.body) ? 'tidied' : 'note_length', name);
      return;
    }
    const found = draftProblem(value, limits);
    if (found) {
      showProblem(found.message, found.field);
      return;
    }
    const submission = {
      schemaVersion: 2, editionId: config.edition, ...value, noticeVersion: words.noticeVersion,
    };
    const payload = canonicalPayload(submission);
    if (pending?.payload !== payload) pending = { payload, submission, key: makeKey(win.crypto), unconfirmed: false };
    await send();
  }

  async function send() {
    sending = true;
    problem.textContent = '';
    announce(formWords.publishing);
    renderForm();
    const recheck = pending.unconfirmed;
    if (!recheck && state !== 'open') {
      const next = await checkState();
      if (next !== 'open') {
        sending = false;
        if (next) lockForm(lockReason(next));
        else {
          blocked = false;
          showProblem('state');
          renderForm();
        }
        return;
      }
    }
    const token = await takeToken();
    if (!token && !recheck) {
      sending = false;
      restartGate();
      if (lockIfNotOpen()) return;
      blocked = true;
      renderForm();
      announce(formWords.blocked);
      unblock.focus();
      return;
    }
    blocked = false;
    const result = await adapter.publish(pending.submission, pending.key, { turnstileToken: token });
    if (token) gate.reset();
    else restartGate();
    sending = false;
    await settle(publishOutcome(result, facts));
  }

  async function settle(outcome) {
    if (outcome.kind === 'posted') {
      posted(outcome.note);
      return;
    }
    if (outcome.kind === 'unconfirmed' || (outcome.kind === 'offline' && pending.unconfirmed)) {
      if (outcome.kind === 'offline') applyState('offline');
      pending.unconfirmed = true;
      showProblem('unconfirmed');
      renderForm();
      return;
    }
    if (outcome.kind === 'refused' && pending.unconfirmed && !outcome.retire) {
      renderForm();
      showProblem(outcome.message, null, { minutes: outcome.minutes });
      return;
    }
    pending.unconfirmed = false;
    if (outcome.kind === 'closed') {
      pending = null;
      sending = true;
      const next = await checkState();
      sending = false;
      lockForm(lockReason(next));
    } else if (outcome.kind === 'offline') {
      applyState('offline');
      if (!locked) lockForm('offline');
    } else if (outcome.kind === 'removed') {
      lockForm('removed');
      reload();
    } else {
      if (outcome.retire) pending = null;
      if (lockIfNotOpen()) return;
      renderForm();
      showProblem(outcome.message, outcome.field, { minutes: outcome.minutes });
    }
  }

  function posted(note) {
    root.classList.remove('is-random');
    signed = true;
    ownId = note.id;
    writing = false;
    pending = null;
    form.reset();
    renderCount();
    clearProblems();
    watchLeaving();
    gate?.destroy();
    gate = null;
    placeForm(stateLine);
    for (const node of shownNotes()) if (node.dataset.id === note.id) node.remove();
    if (!hiddenIds.has(note.id)) byId('gb-copywrap').before(noteNode(note));
    renderForm();
    renderBook();
    byId('gb-thanks').focus({ preventScroll: true });
    own.scrollIntoView({ block: 'start' });
    pulseSeq = null;
    revalidate();
  }

  async function copyLink() {
    const button = byId('gb-copy');
    const link = own.querySelector('.gb-byline a');
    if (!link) return;
    const done = await Promise.resolve().then(() => win.navigator.clipboard.writeText(link.href)).then(() => true, () => false);
    button.textContent = done ? noteWords.copied : noteWords.copy_failed;
    announce(button.textContent);
  }

  sign.addEventListener('click', openForm);
  signAgain?.addEventListener('click', openForm);
  byId('gb-copy').addEventListener('click', copyLink);
  arrivals.addEventListener('click', showArrivals);
  cancel.addEventListener('click', closeForm);
  form.addEventListener('submit', event => {
    event.preventDefault();
    submit();
  });
  form.addEventListener('input', edited);
  unblock.addEventListener('click', () => {
    if (sending) return;
    restartGate();
    submit();
  });
  check.addEventListener('click', () => { if (!sending && pending?.unconfirmed) send(); });
  byId('gb-more').addEventListener('click', event => loadNotes({ focus: event.detail === 0 || !cursor }));
  byId('gb-retry').addEventListener('click', () => {
    byId('gb-failed').hidden = true;
    if (loaded && !linkFailed && !ownFailed) loadNotes({ focus: true });
    else reload({ focus: true });
  });
  win.addEventListener('pagehide', () => { for (const node of [linked, own, book, ...shownNotes()]) node.dataset.stale = ''; });
  win.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    revalidate().then(fresh => {
      if (!fresh) {
        generation += 1;
        clearNotes();
        ownFailed = Boolean(ownId);
        cursor = null;
        waiting = [];
        newest = null;
        loaded = false;
        loading = false;
        failed = true;
        usedCursors.clear();
        renderBook();
      }
      for (const node of [linked, own, book, ...shownNotes()]) delete node.dataset.stale;
    });
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) revalidate(); });
  win.setInterval(() => { if (!document.hidden) revalidate(); }, REFRESH_MS);

  renderForm();
  const ready = checkState();
  if (win.location.hash === '#sign') {
    ready.then(next => {
      win.history.replaceState(win.history.state, '', words.pagePath);
      if (next === 'open' && !writing && !signed) openForm();
    });
  }
  return Promise.all([ready, loadLinked(), loadNotes()]);
}

boot(() => {
  mountMailbag();
  return mountBook();
});
