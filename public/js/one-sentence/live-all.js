import { startSky } from '../collect/base.js';
import { boot, clearLoadFailure, releaseHold } from '../collect/kit.js';
import { parseLinkedNumber } from './shared.js';
import {
  editionProblem,
  fill,
  formatCount,
  pulsePhase,
  rowFromLetter,
  createAdapter,
  createDialog,
  createOwnStore,
  createPrinter,
  createSheets,
  justKey,
  readJson,
} from './live-shared.js';

export function mountAll(win = globalThis.window) {
  const document = win.document;
  const html = document.documentElement;
  const root = document.getElementById('one-sentence');
  const ED = readJson(document, 'os-edition');
  const CONFIG = readJson(document, 'os-live-config') || {};
  if (!root || !ED) return null;
  const BROKEN = Boolean(editionProblem(ED));
  const EDGE_WINDOW_MS = 5000;
  const SCAN_PAGES = 4;
  const COPY = ED.copy;
  const PAGE_SIZE = Number(CONFIG.limits?.pageSize) || 24;
  const MAX_PAGE = Number(CONFIG.limits?.maxPageSize) || PAGE_SIZE;
  const POLL_MS = Number(CONFIG.limits?.pollIntervalMs) > 0 ? Number(CONFIG.limits.pollIntervalMs) : 30000;
  const byId = id => document.getElementById(id);
  const h1 = byId('os-h1');
  const finePointer = win.matchMedia('(hover: hover) and (pointer: fine)');

  const adapter = createAdapter(win, CONFIG);
  const own = createOwnStore(win, ED.edition);
  const printer = createPrinter({ window: win, document, edition: ED });
  const dialog = createDialog({ document, edition: ED });
  const sheetFor = createSheets({
    document, template: byId('os-tpl-sheet'), edition: ED, onShare: (row, trigger) => dialog.open(row, trigger), printer,
    printable: row => Boolean(row.own) && finePointer.matches,
  });

  let session = null;
  try { session = win.sessionStorage; } catch { session = null; }
  function readJust() {
    try {
      const value = JSON.parse(session?.getItem(justKey(ED.edition)) || 'null');
      return value && typeof value === 'object' ? value : null;
    } catch {
      return null;
    }
  }

  const linked = parseLinkedNumber(win.location.search);
  const just = readJust();
  const justRow = rowFromLetter(just?.letter);
  const P = {
    n: linked.kind === 'number' ? linked.n : null,
    row: null,
    mode: 'all',
    missing: linked.kind === 'invalid',
    arrived: false,
    receipt: false,
    stale: false,
    gone: null,
  };
  if (justRow && P.n !== null && justRow.n === P.n) {
    P.row = { ...justRow, own: true };
    P.mode = 'own';
    P.receipt = true;
    P.arrived = !just.seen;
    try { session?.setItem(justKey(ED.edition), JSON.stringify({ ...just, seen: true })); } catch { }
  }

  const W = { rows: [], cursor: null, total: null, totalPage: null, goneCounted: false, shown: PAGE_SIZE, failed: false, loaded: false, loading: null, moreFailed: false, recheck: null, refreshing: false };
  const S = { phase: html.dataset.d40State === 'closed' ? 'closed' : 'open', ready: false };
  const A = { base: null, published: null, live: true, closed: false, showing: false, timer: null, polling: false, lastStart: 0, ownAtMount: new Set(readOwnIds()) };

  function readOwnIds() {
    try {
      const value = JSON.parse(win.localStorage?.getItem(own.key) || '[]');
      return Array.isArray(value) ? value.filter(id => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  async function fetchPage(limit) {
    const result = await adapter.list({ cursor: W.cursor || undefined, limit });
    if (!result?.ok || !Array.isArray(result.data?.items)) return false;
    const known = new Set(W.rows.map(row => row.id));
    let listsGone = false;
    for (const item of result.data.items) {
      const row = rowFromLetter(item);
      if (row && row.id === P.gone) listsGone = true;
      else if (row && !known.has(row.id)) W.rows.push(row);
    }
    W.cursor = typeof result.data.nextCursor === 'string' ? result.data.nextCursor : null;
    W.pageCount = Number.isSafeInteger(result.data.publishedCount) ? result.data.publishedCount : null;
    if (Number.isSafeInteger(result.data.publishedCount)) {
      W.total = result.data.publishedCount;
      W.totalPage = result.data.items.map(item => item?.id);
      W.goneCounted = listsGone;
    }
    return true;
  }
  function others() {
    const pinId = P.row?.id;
    return W.rows.filter(row => row.id !== pinId).map(row => ({ ...row, own: own.has(row.id) }));
  }
  async function ensureRows(target) {
    let fetches = 0;
    while (others().length < target && W.cursor && fetches < 20) {
      fetches += 1;
      if (!(await fetchPage(PAGE_SIZE))) return false;
    }
    return true;
  }
  async function resolvePin() {
    if (P.n === null || P.row) return;
    let found = W.rows.find(row => row.n === P.n);
    let scans = 0;
    while (!found && W.cursor && scans < SCAN_PAGES) {
      const oldest = W.rows.length ? Math.min(...W.rows.map(row => row.n ?? Infinity)) : Infinity;
      if (oldest < P.n) break;
      scans += 1;
      if (!(await fetchPage(MAX_PAGE))) break;
      found = W.rows.find(row => row.n === P.n);
    }
    if (!found) {
      P.missing = true;
      return;
    }
    P.row = { ...found, own: own.has(found.id) };
    P.mode = P.row.own ? 'own' : 'pin';
  }
  function judgeStale() {
    if (P.mode !== 'own' || !P.row) return false;
    if (W.rows.some(row => row.id === P.row.id)) return false;
    const newest = W.rows.reduce((max, row) => Math.max(max, row.n ?? 0), 0);
    return !Number.isSafeInteger(P.row.n) || P.row.n > newest;
  }

  let chain = Promise.resolve();
  function serial(task) {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  }
  function dropCards(id) {
    const active = document.activeElement;
    let lostFocus = false;
    for (const card of root.querySelectorAll('li[data-id]')) {
      if (card.dataset.id !== id) continue;
      if (active && card.contains(active)) lostFocus = true;
      card.remove();
    }
    const ownList = byId('os-own');
    if (!ownList.children.length) {
      ownList.hidden = true;
      byId('os-ownpanel').hidden = true;
      ownList.dataset.key = '';
    }
    if (lostFocus) h1.focus({ preventScroll: true });
  }
  async function verifyReceipt() {
    if (!P.receipt || !P.row?.id) return;
    const result = await adapter.get(P.row.id);
    if (result?.ok) {
      const row = rowFromLetter(result.data?.letter);
      if (row) P.row = { ...row, own: true };
    } else if (result?.status === 404 || result?.status === 410) {
      P.gone = P.row.id;
      if (W.totalPage?.includes(P.gone)) W.goneCounted = true;
      W.rows = W.rows.filter(row => row.id !== P.gone);
      dialog.withdraw(P.gone);
      dropCards(P.gone);
      try { session?.removeItem(justKey(ED.edition)); } catch { }
      P.row = null;
      P.mode = 'all';
      P.receipt = false;
      P.missing = true;
    }
  }
  async function refreshWall() {
    W.refreshing = true;
    W.failed = false;
    W.moreFailed = false;
    W.goneCounted = false;
    W.totalPage = null;
    W.rows = [];
    W.cursor = null;
    const [listed] = await Promise.all([fetchPage(PAGE_SIZE + (/^\d+$/.test(new URLSearchParams(win.location.search).get('n') || '') ? 1 : 0)), verifyReceipt()]);
    const firstCount = listed ? W.pageCount : null;
    if (listed) await resolvePin();
    W.failed = !listed;
    W.loaded = listed;
    P.stale = listed && judgeStale();
    if (listed && Number.isSafeInteger(firstCount)) {
      A.base = firstCount;
      A.published = null;
    }
    if (listed && W.shown > PAGE_SIZE && !(await ensureRows(W.shown))) W.moreFailed = true;
    if (P.stale && !W.recheck) W.recheck = win.setTimeout(() => { loadWall(); }, EDGE_WINDOW_MS + 1000);
    W.refreshing = false;
    render();
  }
  function loadWall() {
    if (W.loading) return W.loading;
    W.loading = serial(refreshWall).finally(() => {
      W.refreshing = false;
      W.loading = null;
    });
    return W.loading;
  }

  function counts() {
    if (!Number.isSafeInteger(W.total)) return null;
    const total = Math.max(W.rows.length, W.goneCounted ? W.total - 1 : W.total);
    const all = P.stale ? total + 1 : total;
    const rest = P.row ? Math.max(0, all - 1) : all;
    return { all, rest };
  }
  function renderTop() {
    const writable = S.phase === 'open' && !BROKEN;
    const c = W.loaded ? counts() : null;
    if (!(P.receipt && P.mode === 'own')) delete html.dataset.d40Arrival;

    const ownList = byId('os-own');
    ownList.hidden = P.mode !== 'own';
    byId('os-ownpanel').hidden = ownList.hidden;
    const ownKey = P.mode === 'own' ? `${P.row.id}:${P.row.ending}` : '';
    if (ownList.dataset.key !== ownKey) {
      ownList.dataset.key = ownKey;
      ownList.replaceChildren(...(ownKey ? [sheetFor(P.row, 1, true)] : []));
    }

    const frame = byId('os-frame');
    const frameCount = c ? (P.mode === 'own' ? c.rest : c.all) : null;
    frame.hidden = !Number.isSafeInteger(frameCount) || frameCount === 0;
    if (!frame.hidden) {
      byId('os-frame-text').textContent = fill(P.mode === 'own' ? COPY.wallFrameOwn : COPY.wallFrame, { count: formatCount(frameCount) });
    }

    byId('os-write-p').hidden = !W.loaded || P.mode === 'own' || !writable;
    byId('os-notfound').hidden = !(W.loaded && P.missing);

    const pinned = byId('os-pinned');
    pinned.hidden = P.mode !== 'pin' || !c;
    if (!pinned.hidden) {
      byId('os-pinned-label').textContent = fill(COPY.pinnedLabel, { total: formatCount(c.all), title: ED.title });
      byId('os-pinned-more').textContent = fill(COPY.pinnedMore, { total: formatCount(c.all) });
      const list = byId('os-pinned-list');
      if (list.firstElementChild?.dataset.id !== P.row.id) list.replaceChildren(sheetFor(P.row, 1, true));
    }

    const head = byId('os-wallhead');
    head.hidden = ownList.hidden && pinned.hidden;
    if (head.hidden) {
      if (frame.nextElementSibling !== byId('os-write-p')) byId('os-write-p').before(frame);
    } else if (frame.previousElementSibling !== head) {
      head.after(frame);
    }
  }
  function render() {
    if (!S.ready || W.refreshing) return;
    renderTop();
    paintArrivals();
    const unavailable = byId('os-unavailable');
    const list = byId('os-list');
    const failed = W.failed || S.phase === 'paused' || BROKEN;
    byId('os-retry').hidden = BROKEN;
    unavailable.hidden = !failed;
    if (failed || !W.loaded) {
      list.replaceChildren();
      byId('os-none').hidden = true;
      byId('os-more-p').hidden = true;
      byId('os-more-err').hidden = true;
      byId('os-end').hidden = true;
      return;
    }
    const view = others();
    const shown = view.slice(0, W.shown);
    const have = new Map([...list.children].map(li => [li.dataset.id, li]));
    list.replaceChildren(...shown.map(row => have.get(row.id) || sheetFor(row, (row.n ?? 0) % 4, true)));
    const more = view.length > shown.length || Boolean(W.cursor);
    byId('os-none').hidden = !(view.length === 0 && !more && !P.row);
    byId('os-more-p').hidden = !more;
    byId('os-more-err').hidden = !W.moreFailed;
    byId('os-end').hidden = more || shown.length === 0;
  }

  const arrivals = byId('os-arrivals');
  function arrivalCount() {
    if (!A.live || A.closed || S.phase !== 'open' || BROKEN || !W.loaded || W.failed) return 0;
    if (!Number.isSafeInteger(A.published) || !Number.isSafeInteger(A.base)) return 0;
    const onWall = new Set(W.rows.map(row => row.id));
    const ownNew = new Set(readOwnIds().filter(id => !A.ownAtMount.has(id) && !onWall.has(id)));
    if (P.stale && P.row?.id) ownNew.add(P.row.id);
    return Math.max(0, A.published - A.base - ownNew.size);
  }
  function paintArrivals() {
    const count = arrivalCount();
    if (count > 0) {
      const text = count === 1 ? COPY.heldCountOne : fill(COPY.heldCount, { count: formatCount(count) });
      const label = byId('os-arrivals-t');
      if (label.textContent !== text) label.textContent = text;
      arrivals.hidden = false;
    } else if (!arrivals.hidden) {
      if (document.activeElement === arrivals && !A.showing) h1.focus({ preventScroll: true });
      arrivals.hidden = true;
    }
  }
  function stopPolling() {
    if (A.timer !== null) win.clearTimeout(A.timer);
    A.timer = null;
  }
  function schedulePoll() {
    stopPolling();
    if (!S.ready || A.closed || S.phase !== 'open' || BROKEN || document.visibilityState === 'hidden') return;
    A.timer = win.setTimeout(pollArrivals, Math.max(0, A.lastStart + POLL_MS - Date.now()));
  }
  async function pollArrivals() {
    A.timer = null;
    if (A.polling || !S.ready || A.closed || S.phase !== 'open' || BROKEN || document.visibilityState === 'hidden') return;
    if (Date.now() - A.lastStart < POLL_MS) return schedulePoll();
    A.polling = true;
    A.lastStart = Date.now();
    let result = null;
    try { result = await adapter.pulseCounts(); } catch { result = null; }
    A.polling = false;
    if (result?.ok && result.data) {
      if (result.data.closed === true) {
        A.closed = true;
        A.published = null;
        paintArrivals();
        return;
      }
      A.live = result.data.live !== false;
      if (Number.isSafeInteger(result.data.publishedCount)) A.published = result.data.publishedCount;
      if (!W.loading) paintArrivals();
    }
    schedulePoll();
  }
  arrivals.addEventListener('click', async () => {
    if (arrivals.getAttribute('aria-busy') === 'true') return;
    const list = byId('os-list');
    const before = new Set([...list.children].map(li => li.dataset.id));
    arrivals.setAttribute('aria-busy', 'true');
    A.showing = true;
    await loadWall();
    arrivals.removeAttribute('aria-busy');
    for (const li of list.children) if (!before.has(li.dataset.id)) li.classList.add('os-arrived');
    const first = list.firstElementChild;
    const top = list.getBoundingClientRect().top;
    if (top < 0 || top > win.innerHeight) win.scrollTo(0, Math.max(0, top + win.scrollY - 8));
    if (first) first.focus({ preventScroll: true });
    else h1.focus({ preventScroll: true });
    A.showing = false;
    paintArrivals();
  });
  document.addEventListener('visibilitychange', () => {
    stopPolling();
    pollArrivals();
  });

  byId('os-more').addEventListener('click', async () => {
    const button = byId('os-more');
    if (button.getAttribute('aria-busy') === 'true') return;
    const before = byId('os-list').children.length;
    button.setAttribute('aria-busy', 'true');
    const ok = await serial(async () => {
      const target = W.shown + PAGE_SIZE;
      W.moreFailed = false;
      const done = await ensureRows(target);
      if (done) W.shown = target;
      else W.moreFailed = true;
      return done;
    });
    button.removeAttribute('aria-busy');
    render();
    const first = byId('os-list').children[before];
    if (ok && first) first.focus({ preventScroll: true });
  });
  byId('os-retry').addEventListener('click', async () => {
    if (BROKEN) return;
    if (S.phase === 'paused' || S.phase === 'unknown') {
      const result = await adapter.pulseCounts();
      const phase = pulsePhase(result);
      if (phase) applyPhase(phase);
      if (S.phase === 'paused') return;
    }
    loadWall();
  });

  function applyPhase(phase) {
    S.phase = BROKEN && phase !== 'closed' ? 'unknown' : phase;
    html.dataset.d40State = S.phase;
    render();
    if (S.phase === 'open') { if (A.timer === null) schedulePoll(); } else stopPolling();
  }

  if (P.arrived) {
    win.scrollTo(0, Math.max(0, root.getBoundingClientRect().top + win.scrollY - 8));
    h1.focus({ preventScroll: true });
  }
  if (BROKEN) applyPhase('unknown');
  A.lastStart = Date.now();
  const phaseReady = adapter.pulseCounts().then(result => applyPhase(pulsePhase(result) || 'unknown'));
  const ready = Promise.all([phaseReady, BROKEN ? null : loadWall()]).then(() => {
    clearLoadFailure(win);
    S.ready = true;
    render();
    releaseHold(document);
    schedulePoll();
  });
  try { startSky(win); } catch { }
  return { ready };
}

boot(() => {
  const mounted = mountAll();
  return mounted ? mounted.ready : null;
});
