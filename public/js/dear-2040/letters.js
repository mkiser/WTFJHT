import { cursorSeq } from '../collect/kit.js';
import {
  bootPage,
  closeTokens,
  dayHeadingParts,
  block,
  cloneTemplate,
  fillCopy,
  formatCount,
  hideBlock,
  showBlock,
  showOnly,
  slot,
  stripHooks,
  letterHref,
} from './shared.js';
import { bindLetterShareControl, createShareActions } from './share.js';
import {
  createPrintControls,
  idleTask,
  loadLetterhead,
  printButtonOf,
  renderNumberLine,
  renderSheet,
  renderTombstone,
  shareButtonOf,
} from './sheet.js';

export function dotRun(document, parts, { className = '' } = {}) {
  const paragraph = document.createElement('p');
  paragraph.className = ['d40-runbox', className].filter(Boolean).join(' ');
  const run = document.createElement('span');
  run.className = 'd40-run';
  parts.filter(part => part != null).forEach((part, index) => {
    if (index) run.appendChild(document.createElement('wbr'));
    const segment = document.createElement('span');
    segment.className = 'd40-rs';
    if (index) {
      const dot = document.createElement('span');
      dot.className = 'd40-rd';
      dot.textContent = '\u00a0·\u00a0';
      segment.appendChild(dot);
    }
    if (part?.nodeType) segment.appendChild(part);
    else segment.appendChild(document.createTextNode(String(part)));
    run.appendChild(segment);
  });
  paragraph.appendChild(run);
  return paragraph;
}

const EMPTY_COUNTS = Object.freeze({ publishedCount: 0, dayCounts: Object.freeze({}) });

function actions(extra = {}) {
  return {
    stale: false, fetchModeration: null, fetchAfter: null, restore: [], edit: [], tombstone: [],
    insert: [], append: [], flush: false, deferred: false, closeSwap: false, rowNow: false,
    openSwap: false, arrived: 0, gathered: 0, gatheredIds: [], asked: false, counts: null, ...extra,
  };
}

const numberOf = letter => (Number.isSafeInteger(letter?.letterNumber) ? letter.letterNumber : 0);
const byNumber = (a, b) => numberOf(a) - numberOf(b);

function countsOf(data) {
  if (!data || !Number.isSafeInteger(data.publishedCount)) return null;
  const dayCounts = {};
  for (const [day, count] of Object.entries(data.dayCounts || {})) {
    if (Number.isSafeInteger(count) && count > 0) dayCounts[day] = count;
  }
  return { publishedCount: data.publishedCount, dayCounts };
}

export function createLiveModel({
  isOwn = () => false,
  queueMax = 240,
  gapLimit = 10,
  stallMs = 30_000,
  justInMs = 60_000,
  closesAt = null,
  closed = false,
} = {}) {
  const s = {};

  function reset(nowMs = 0) {
    s.cursor = 0;
    s.cursorText = null;
    s.modSeq = 0;
    s.lastPulse = null;
    s.shown = new Map();
    s.gone = new Set();
    s.removed = new Set();
    s.pendingEdits = new Set();
    s.queue = [];
    s.held = [];
    s.uncounted = new Set();
    s.hold = Boolean(s.hold);
    s.live = s.live ?? true;
    s.closed = Boolean(s.closed ?? closed);
    s.cutAt = s.cutAt ?? null;
    s.closesAt = s.closesAt === undefined ? closesAt : s.closesAt;
    s.stalled = false;
    s.lastOkAt = nowMs;
    s.newerAbove = false;
    s.overflow = false;
    s.nextCursor = null;
    s.justIn = null;
    s.newest = null;
    s.counts = EMPTY_COUNTS;
  }
  s.hold = false;
  s.live = true;
  s.closed = Boolean(closed);
  s.cutAt = null;
  s.closesAt = closesAt;
  reset(0);

  const flowing = () => s.live || s.closed;

  const known = id => s.shown.has(id) || s.queue.some(l => l.id === id) || s.held.some(l => l.id === id);

  function noteNewest(letter) {
    if (!letter || s.removed.has(letter.id)) return;
    if (!s.newest || numberOf(letter) > numberOf(s.newest)) s.newest = letter;
  }

  function recomputeNewest() {
    s.newest = null;
    for (const letter of s.shown.values()) if (!s.gone.has(letter.id)) noteNewest(letter);
    for (const letter of [...s.queue, ...s.held]) noteNewest(letter);
  }

  function setCounts(data) {
    const counts = countsOf(data);
    if (!counts) return;
    s.counts = counts;
    s.uncounted.clear();
  }

  function addCount(letter) {
    const dayCounts = { ...s.counts.dayCounts, [letter.dayKey]: (s.counts.dayCounts[letter.dayKey] || 0) + 1 };
    s.counts = { publishedCount: s.counts.publishedCount + 1, dayCounts };
  }

  function dropCount(letter) {
    const dayCounts = { ...s.counts.dayCounts };
    if (dayCounts[letter.dayKey] > 0) dayCounts[letter.dayKey] -= 1;
    s.counts = { publishedCount: Math.max(0, s.counts.publishedCount - 1), dayCounts };
  }

  function moderationRequest(modSeq) {
    return Number.isSafeInteger(modSeq) && modSeq > s.modSeq ? { after: s.modSeq } : null;
  }

  function fresh(list) {
    const seen = new Set();
    return list.filter(letter => {
      if (!letter?.id || seen.has(letter.id) || s.shown.has(letter.id) || s.removed.has(letter.id)) return false;
      seen.add(letter.id);
      return true;
    }).sort(byNumber);
  }

  function bounded(list) {
    const all = fresh(list);
    if (all.length > queueMax) s.overflow = true;
    return all.slice(0, queueMax);
  }

  function gather(items, nowMs) {
    let newest = null;
    const ids = [];
    for (const letter of [...(items || [])].sort(byNumber)) {
      if (!letter?.id || s.removed.has(letter.id) || known(letter.id)) continue;
      if (s.newerAbove) continue;
      const target = s.hold ? s.held : s.queue;
      if (target.length >= queueMax) {
        s.overflow = true;
        continue;
      }
      target.push(letter);
      s.uncounted.add(letter.id);
      if (!s.hold) ids.push(letter.id);
      noteNewest(letter);
      if (!newest || numberOf(letter) > numberOf(newest)) newest = letter;
    }
    if (!s.hold && newest && numberOf(newest) >= numberOf(s.newest)) {
      s.justIn = { id: newest.id, number: numberOf(newest), at: nowMs };
    }
    return ids;
  }

  function gatherInto(result, items, nowMs) {
    const ids = gather(items, nowMs);
    result.gathered += ids.length;
    result.gatheredIds.push(...ids);
  }

  function forgetJustIn(items) {
    if (s.justIn && items.some(letter => letter.id === s.justIn.id)) s.justIn = null;
  }

  function markShown(items) {
    for (const letter of items) {
      if (s.uncounted.delete(letter.id)) addCount(letter);
      s.shown.set(letter.id, letter);
      s.gone.delete(letter.id);
      noteNewest(letter);
    }
  }

  function closeSwap(result, { cutAt = null } = {}) {
    if (s.closed) return;
    s.closed = true;
    s.cutAt = cutAt;
    if (s.hold || s.held.length) {
      s.queue = bounded([...s.held, ...s.queue]);
      s.held = [];
      s.hold = false;
    }
    result.closeSwap = true;
    result.rowNow = true;
    result.flush = s.queue.length > 0;
  }

  function reopen(data, result) {
    if (!s.closed || data?.closed !== false) return;
    const closesAtNow = Object.hasOwn(data, 'closesAt') ? data.closesAt ?? null : s.closesAt;
    if (s.cutAt !== null && closesAtNow === s.cutAt) return;
    s.closed = false;
    s.cutAt = null;
    if (result) {
      result.openSwap = true;
      result.rowNow = true;
    }
  }

  function overflowToTop() {
    if (!s.overflow) return;
    s.overflow = false;
    s.newerAbove = true;
  }

  function insertNow(items, result) {
    markShown(items);
    result.insert = items;
    overflowToTop();
    return result;
  }

  return {
    seed(data, nowMs = 0) {
      reset(nowMs);
      const items = fresh(data?.items || []);
      for (const letter of data?.items || []) {
        if (letter?.id && !s.shown.has(letter.id)) s.shown.set(letter.id, letter);
      }
      for (const letter of items) noteNewest(letter);
      const seq = cursorSeq(data?.latest);
      if (seq !== null) {
        s.cursor = seq;
        s.cursorText = data.latest;
      }
      if (Number.isSafeInteger(data?.modSeq)) s.modSeq = data.modSeq;
      if (typeof data?.live === 'boolean') s.live = data.live;
      if (data?.closed === true) s.closed = true;
      else reopen(data, null);
      if (data && Object.hasOwn(data, 'closesAt')) s.closesAt = data.closesAt ?? null;
      s.nextCursor = data?.nextCursor ?? null;
      setCounts(data);
      if (seq !== null && Number.isSafeInteger(data?.modSeq)) s.lastPulse = { seq, modSeq: data.modSeq };
      return actions({ counts: this.counts() });
    },

    addPage(data) {
      const result = actions();
      const items = (data?.items || []).filter(letter =>
        letter?.id && !s.shown.has(letter.id) && !s.removed.has(letter.id));
      for (const letter of items) s.shown.set(letter.id, letter);
      s.nextCursor = data?.nextCursor ?? null;
      result.append = items;
      result.fetchModeration = moderationRequest(data?.modSeq);
      result.counts = this.counts();
      return result;
    },

    applyPulse(p, nowMs = 0) {
      const seq = cursorSeq(p?.latestSeq);
      if (seq === null || !Number.isSafeInteger(p?.modSeq)) return actions({ stale: true });
      if (s.lastPulse && (p.modSeq < s.lastPulse.modSeq || seq < s.lastPulse.seq)) {
        return actions({ stale: true });
      }
      const result = actions();
      const resumed = Boolean(s.lastPulse) && !s.live && p.live === true;
      const wasStalled = s.stalled;
      s.lastPulse = { seq, modSeq: p.modSeq };
      s.lastOkAt = nowMs;
      s.stalled = false;
      s.live = p.live !== false;
      if (p.closed === true) closeSwap(result);
      else reopen(p, result);
      if (Object.hasOwn(p, 'closesAt')) s.closesAt = p.closesAt ?? null;
      result.fetchModeration = moderationRequest(p.modSeq);
      if (!result.fetchModeration) result.edit.push(...s.pendingEdits);
      if (resumed || wasStalled) result.rowNow = true;
      if (!flowing()) {
        result.rowNow = true;
        result.counts = this.counts();
        return result;
      }
      for (const letter of p.recent || []) noteNewest(letter);
      if (seq > s.cursor && seq - s.cursor > gapLimit) {
        result.fetchAfter = { cursor: s.cursorText ?? '' };
      } else {
        if (seq > s.cursor) {
          gatherInto(result, p.recent, nowMs);
          s.cursor = seq;
          s.cursorText = p.latestSeq;
        }
        setCounts(p);
      }
      result.flush = s.queue.length > 0;
      result.counts = this.counts();
      return result;
    },

    applyModeration(data) {
      if (Number.isSafeInteger(data?.latest) && data.latest < s.modSeq) return actions({ stale: true });
      const result = actions();
      for (const item of data?.items || []) {
        if (!item?.id) continue;
        if (item.visible === false) {
          s.pendingEdits.delete(item.id);
          if (!flowing() && !s.removed.has(item.id)) {
            const counted = [...s.queue, ...s.held].find(letter => letter.id === item.id) ||
              (s.gone.has(item.id) ? null : s.shown.get(item.id));
            if (counted && !s.uncounted.has(item.id)) dropCount(counted);
          }
          s.removed.add(item.id);
          s.queue = s.queue.filter(letter => letter.id !== item.id);
          s.held = s.held.filter(letter => letter.id !== item.id);
          if (s.shown.has(item.id) && !s.gone.has(item.id)) {
            s.gone.add(item.id);
            result.tombstone.push(item.id);
          }
          if (s.newest?.id === item.id) recomputeNewest();
        } else if (item.visible === true) {
          s.removed.delete(item.id);
          if (s.gone.has(item.id) || !known(item.id)) {
            s.pendingEdits.delete(item.id);
            result.restore.push(item.id);
          } else if (item.action === 'edit') {
            s.pendingEdits.add(item.id);
            result.edit.push(item.id);
          } else {
            s.pendingEdits.delete(item.id);
          }
        }
      }
      if (Number.isSafeInteger(data?.latest) && data.latest > s.modSeq) s.modSeq = data.latest;
      if (data?.hasMore) result.fetchModeration = { after: s.modSeq };
      result.counts = this.counts();
      return result;
    },

    applyBatch(data, nowMs = 0) {
      if (Number.isSafeInteger(data?.modSeq) && data.modSeq < s.modSeq) return actions({ stale: true });
      const result = actions();
      if (!flowing()) return actions({ fetchModeration: moderationRequest(data?.modSeq), counts: this.counts() });
      gatherInto(result, data?.items, nowMs);
      const seq = cursorSeq(data?.latest);
      if (seq !== null && seq > s.cursor) {
        s.cursor = seq;
        s.cursorText = data.latest;
      }
      if (!data?.hasMore) setCounts(data);
      if (data?.hasMore) result.fetchAfter = { cursor: s.cursorText ?? '' };
      result.fetchModeration = moderationRequest(data?.modSeq);
      result.flush = s.queue.length > 0;
      result.counts = this.counts();
      return result;
    },

    admitRestored(letter) {
      const result = actions();
      if (!letter?.id || s.removed.has(letter.id)) return result;
      if (s.gone.has(letter.id)) {
        s.gone.delete(letter.id);
        s.shown.set(letter.id, letter);
        noteNewest(letter);
        result.insert = [letter];
        result.asked = true;
        return result;
      }
      if (known(letter.id)) return result;
      const numbers = [...s.shown.values()].map(numberOf).filter(n => n > 0);
      const lowest = numbers.length ? Math.min(...numbers) : 0;
      if (numbers.length && numberOf(letter) < lowest && s.nextCursor) return result;
      if (s.newerAbove && numbers.length && numberOf(letter) > Math.max(...numbers)) return result;
      markShown([letter]);
      result.insert = [letter];
      result.asked = true;
      result.counts = this.counts();
      return result;
    },

    admitEdited(letter) {
      if (!letter?.id || s.removed.has(letter.id)) return false;
      s.pendingEdits.delete(letter.id);
      s.queue = s.queue.map(item => item.id === letter.id ? letter : item);
      s.held = s.held.map(item => item.id === letter.id ? letter : item);
      if (!s.shown.has(letter.id) || s.gone.has(letter.id)) {
        if (s.newest?.id === letter.id) s.newest = letter;
        return false;
      }
      s.shown.set(letter.id, letter);
      if (s.newest?.id === letter.id) s.newest = letter;
      return true;
    },

    flushIfIdle(idle, nowMs = 0) {
      const result = actions();
      if (!s.queue.length) {
        overflowToTop();
        return result;
      }
      if (!idle) return actions({ flush: true, deferred: true });
      if (!flowing()) return result;
      if (s.hold) {
        forgetJustIn(s.queue);
        s.held = bounded([...s.held, ...s.queue]);
        s.queue = [];
        result.rowNow = true;
        result.counts = this.counts();
        return result;
      }
      const items = fresh(s.queue);
      s.queue = [];
      insertNow(items, result);
      result.arrived = items.length;
      result.counts = this.counts();
      return result;
    },

    setHold(on, nowMs = 0) {
      const result = actions({ rowNow: true });
      s.hold = Boolean(on);
      if (s.hold) {
        if (s.queue.length) {
          forgetJustIn(s.queue);
          s.held = bounded([...s.held, ...s.queue]);
          s.queue = [];
        }
      } else {
        const items = bounded([...s.held, ...s.queue]);
        s.held = [];
        s.queue = [];
        forgetJustIn(items);
        insertNow(items, result);
        result.asked = true;
      }
      result.counts = this.counts();
      void nowMs;
      return result;
    },

    showHeld(nowMs = 0) {
      const result = actions({ rowNow: true, asked: true });
      const items = fresh(s.held);
      s.held = [];
      forgetJustIn(items);
      insertNow(items, result);
      result.counts = this.counts();
      void nowMs;
      return result;
    },

    pollFailed(nowMs = 0) {
      const result = actions();
      if (!s.closed && !s.stalled && nowMs - s.lastOkAt >= stallMs) {
        s.stalled = true;
        result.rowNow = true;
      }
      return result;
    },

    cutoff(nowMs = 0) {
      const result = actions();
      const at = s.closesAt === null ? NaN : Date.parse(s.closesAt);
      if (Number.isFinite(at) && nowMs >= at) closeSwap(result, { cutAt: s.closesAt });
      return result;
    },

    row(nowMs = 0) {
      if (!s.lastPulse) return { kind: 'none', number: 0, id: null, own: false, heldCount: 0, now: false };
      if (s.stalled) return { kind: 'stalled', number: 0, id: null, own: false, heldCount: 0, now: true };
      const heldNow = s.hold && s.held.length > 0;
      let latest = null;
      if (!s.live || heldNow) {
        for (const letter of s.shown.values()) {
          if (!s.gone.has(letter.id) && !s.removed.has(letter.id) &&
              (!latest || numberOf(letter) > numberOf(latest))) latest = letter;
        }
      } else {
        latest = s.newest;
      }
      const base = {
        number: numberOf(latest), id: latest?.id ?? null,
        own: Boolean(latest && isOwn(latest.id)), heldCount: s.held.length,
      };
      if (!s.live) return { kind: 'paused', ...base, own: false, now: true };
      if (heldNow) return { kind: 'held', ...base, now: true };
      if (s.justIn && nowMs - s.justIn.at < justInMs && s.justIn.number === base.number) {
        return { kind: 'justIn', ...base, now: false };
      }
      return { kind: 'latest', ...base, now: false };
    },

    counts() {
      const waiting = [...s.queue, ...s.held].filter(letter => !s.uncounted.has(letter.id));
      const dayCounts = { ...s.counts.dayCounts };
      for (const letter of waiting) {
        if (dayCounts[letter.dayKey] > 1) dayCounts[letter.dayKey] -= 1;
        else delete dayCounts[letter.dayKey];
      }
      return { publishedCount: Math.max(0, s.counts.publishedCount - waiting.length), dayCounts };
    },

    get closed() { return s.closed; },
    get live() { return s.live; },
    get hold() { return s.hold; },
    get newerAbove() { return s.newerAbove; },
    get queued() { return s.queue.length; },
    get heldCount() { return s.held.length; },
    get nextCursor() { return s.nextCursor; },
    get closesAt() { return s.closesAt; },
    get lastOkAt() { return s.lastOkAt; },
    isShown(id) { return s.shown.has(id) && !s.gone.has(id); },
    isRemoved(id) { return s.removed.has(id); },

    snapshot() {
      return {
        cursor: s.cursor, cursorText: s.cursorText, modSeq: s.modSeq,
        shown: [...s.shown.keys()].filter(id => !s.gone.has(id)),
        gone: [...s.gone], removed: [...s.removed],
        queue: s.queue.map(letter => letter.id), held: s.held.map(letter => letter.id),
        hold: s.hold, live: s.live, closed: s.closed, closesAt: s.closesAt,
        stalled: s.stalled, newerAbove: s.newerAbove, overflow: s.overflow,
        nextCursor: s.nextCursor, counts: this.counts(),
      };
    },
  };
}

const ROW_FLOOR_MS = 4_000;
const IDLE_MS = 150;
const CLOSED_POLL_MS = 60_000;
const LOADING_DELAY_MS = 1_000;
const SPEECH_GAP_MS = 2_000;
const MAX_AFTER_BATCHES = 25;
const MODERATION_PAGES = 20;
const MAX_TIMER_MS = 2_147_483_647;
const SEPARATOR = ' · ';
const ITEM_PARTS = '.d40-item .d40-num, .d40-item .d40-sal, .d40-item .d40-body, .d40-item .d40-stamp, .d40-item .d40-tomb';
const SCROLL_EVENTS = ['scroll', 'wheel', 'touchmove', 'touchstart', 'touchend', 'touchcancel'];

function prose(document, value) {
  return String(value).split(/(\*\*[^*]+\*\*)/).filter(Boolean).map(part => {
    if (!/^\*\*[^*]+\*\*$/.test(part)) return document.createTextNode(part);
    const strong = document.createElement('strong');
    strong.textContent = part.slice(2, -2);
    return strong;
  });
}

const offline = response => response?.status === 503 && response?.error === 'OFFLINE';

export function mountLetters(root, ctx, options = {}) {
  const document = root.ownerDocument;
  const win = ctx.window || document.defaultView;
  const { adapter, draftStore, msg } = ctx;
  const byId = id => document.getElementById(id);
  const clock = () => Date.parse(ctx.now());
  const scroller = ctx.scroller || {
    target: win,
    height: () => win.innerHeight || document.documentElement.clientHeight || 0,
    rect: node => node.getBoundingClientRect(),
    by: dy => win.scrollBy(0, dy),
  };
  const { pageSize } = ctx.config.limits;
  const pollIntervalMs = ctx.config.limits.pollIntervalMs > 0 ? ctx.config.limits.pollIntervalMs : 10_000;

  const h1 = byId('d40-h1');
  const lede = slot(root, 'lede');
  const headrow = byId('d40-headrow');
  const write = byId('d40-ctarow').firstElementChild;
  const live = byId('d40-live');
  const liveText = slot(root, 'live-text');
  const heldButton = byId('d40-showheld');
  const heldText = slot(root, 'held-count');
  const newer = byId('d40-newer');
  const days = byId('d40-days');
  const listEnd = byId('d40-listend');
  const moreError = slot(root, 'more-error');
  const more = byId('d40-more');
  const endLine = byId('d40-endline');
  const closing = byId('d40-closing');
  const retry = block(root, 'load-failure').querySelector('button');
  const ruleDays = (byId('d40-tpl-rule')?.dataset.days || '').split(' ');
  const plainLede = [...lede.childNodes].map(node => node.cloneNode(true));
  const moreLabel = more.textContent;
  const endText = endLine.textContent;

  let destroyed = false;
  let closed = Boolean(ctx.closed);
  let state = 'loading';
  let retrying = false;
  let built = false;
  let poller = null;
  let ledeKey = '';
  let serverOffset = 0;
  let lastSpoke = -Infinity;
  const serverNow = () => clock() + serverOffset;
  const noteServerNow = value => {
    const at = Date.parse(value);
    if (Number.isFinite(at)) serverOffset = at - clock();
  };
  const model = createLiveModel({ isOwn: id => Boolean(ctx.isOwn(id)), closesAt: ctx.closesAt ?? null, closed });

  const timers = new Set();
  const later = (fn, ms) => {
    const id = ctx.setTimeout(() => { timers.delete(id); if (!destroyed) fn(); }, ms);
    timers.add(id);
    return id;
  };
  const printing = createPrintControls({
    document, window: win, load: options.loadPrint || loadLetterhead, idle: options.idle || idleTask(win, later),
  });
  const stop = id => {
    if (id !== null && id !== undefined) {
      ctx.clearTimeout(id);
      timers.delete(id);
    }
    return null;
  };
  const say = text => {
    if (!text || destroyed) return;
    ctx.announce(text);
    lastSpoke = clock();
  };
  const safe = async task => {
    try { return await task(); } catch { return { ok: false, status: 0, error: 'NETWORK' }; }
  };

  const onScreen = node => {
    const r = scroller.rect(node);
    return r.top + r.height > 1 && r.top < scroller.height();
  };
  function pickAnchor() {
    const focused = document.activeElement;
    if (focused && days.contains(focused) && focused.closest('.d40-item') && onScreen(focused)) return focused;
    return [...days.querySelectorAll(ITEM_PARTS)].find(onScreen) ||
      [...days.querySelectorAll('.d40-dayh, .d40-phase'), ...listEnd.children].find(onScreen) || null;
  }
  function anchored(fn) {
    const anchor = pickAnchor();
    const before = anchor ? scroller.rect(anchor).top : 0;
    fn();
    if (!anchor?.isConnected) return;
    const delta = scroller.rect(anchor).top - before;
    if (Math.abs(delta) >= 0.5) scroller.by(delta);
  }

  let lastScrollAt = -Infinity;
  let touching = false;
  let flushTimer = null;
  const onScroll = event => {
    if (event?.type === 'touchstart') touching = true;
    else if (event?.type === 'touchend' || event?.type === 'touchcancel') touching = false;
    lastScrollAt = clock();
    if (model.queued) {
      flushTimer = stop(flushTimer);
      flushTimer = later(requestFlush, IDLE_MS + 10);
    }
  };
  for (const type of SCROLL_EVENTS) scroller.target?.addEventListener?.(type, onScroll, { passive: true });

  const items = () => [...days.querySelectorAll('.d40-item')];
  const itemFor = id => items().find(item => item.dataset.id === id) || null;
  const sections = () => [...days.querySelectorAll('.d40-day')];

  function card(letter) {
    const item = document.createElement('li');
    item.className = 'd40-item';
    item.dataset.n = String(letter.letterNumber);
    item.dataset.day = letter.dayKey;
    item.dataset.id = letter.id;
    const linkId = `ln-${letter.letterNumber}`;
    item.appendChild(renderNumberLine(document, letter, { tag: 'h3', id: linkId }));
    item.dataset.tilt = String(letter.letterNumber % 4);
    const sheet = renderSheet(document, letter, {
      own: Boolean(ctx.isOwn(letter.id)), labelledbyId: linkId, href: letterHref(letter.id),
    });
    const actions = createShareActions({ letter, messages: ctx.messages, navigator: win?.navigator, document,
      surface: 'list', fallbackRoot: item, announce: say });
    bindLetterShareControl(shareButtonOf(sheet), actions, ctx.messages);
    printing.bind(printButtonOf(sheet), letter);
    item.appendChild(sheet);
    return item;
  }

  function ensureSection(dayKey) {
    const all = sections();
    let section = all.find(other => other.dataset.day === dayKey);
    if (section) return section.querySelector('.d40-cards');
    section = cloneTemplate(document, 'd40-tpl-day');
    section.dataset.day = dayKey;
    section.setAttribute('aria-labelledby', `dh-${dayKey}`);
    section.querySelector('.d40-dayh').id = `dh-${dayKey}`;
    slot(section, 'date').textContent = msg('collection.dayHeading', { date: dayHeadingParts(dayKey).date });
    stripHooks(section);
    const older = all.find(other => other.dataset.day < dayKey);
    const rule = byId('d40-phase');
    days.insertBefore(section, older && rule?.nextElementSibling === older ? rule : older || null);
    return section.querySelector('.d40-cards');
  }

  function ensureRule() {
    const all = sections();
    const a = all.find(section => section.dataset.day === ruleDays[0]);
    const b = all.find(section => section.dataset.day === ruleDays[1]);
    let rule = byId('d40-phase');
    if (a && b) {
      rule ||= cloneTemplate(document, 'd40-tpl-rule');
      const lower = all.indexOf(a) > all.indexOf(b) ? a : b;
      if (rule.nextElementSibling !== lower) days.insertBefore(rule, lower);
    } else rule?.remove();
    all.forEach((section, index) => section.classList.toggle('is-first', index === 0));
  }

  function place(letter) {
    const existing = itemFor(letter.id);
    if (existing && !existing.classList.contains('is-gone')) return existing;
    const node = card(letter);
    if (existing) {
      existing.before(node);
      existing.remove();
      return node;
    }
    const list = ensureSection(letter.dayKey);
    list.insertBefore(node, [...list.children].find(other => Number(other.dataset.n) < letter.letterNumber) || null);
    return node;
  }

  function renderInitial(letters) {
    for (const node of days.querySelectorAll('.d40-day, .d40-phase')) node.remove();
    for (const letter of letters) ensureSection(letter.dayKey).appendChild(card(letter));
    ensureRule();
  }

  function syncLede(counts) {
    const count = counts.publishedCount;
    let line = '';
    if (Number.isFinite(count) && count > 0) {
      const tokens = { publishedCount: formatCount(count) };
      if (closed) {
        const at = model.closesAt === null || model.closesAt === undefined ? NaN : Date.parse(model.closesAt);
        line = Number.isFinite(at) && serverNow() >= at && msg('collection.closedSummary')
          ? msg('collection.closedSummary', { ...tokens, closeDate: closeTokens(model.closesAt).closeDate })
          : msg('collection.closedSummaryUndated', tokens);
      } else {
        line = (count === 1 && msg('collection.countSummaryOne')) || msg('collection.countSummary', tokens);
      }
    }
    if (line === ledeKey) return;
    ledeKey = line;
    lede.replaceChildren(...(line ? prose(document, line) : plainLede.map(node => node.cloneNode(true))));
    lede.hidden = !lede.textContent.trim();
  }

  function earliestDay(counts) {
    const keys = Object.keys(counts.dayCounts).filter(key => counts.dayCounts[key] > 0).sort();
    return keys[0] || sections().map(section => section.dataset.day).sort()[0] || null;
  }

  function syncEnd(counts = model.counts()) {
    if (!built) return;
    const hasMore = Boolean(model.nextCursor);
    byId('d40-more-p').hidden = !hasMore;
    const first = earliestDay(counts);
    const showEnd = !hasMore && Boolean(first) && Boolean(days.querySelector('.d40-item'));
    if (showEnd) {
      const text = fillCopy(endText, { firstDate: dayHeadingParts(first).date });
      if (endLine.textContent !== text) endLine.textContent = text;
    }
    endLine.hidden = !showEnd || !endText;
    closing.hidden = false;
    closing.classList.toggle('is-center', hasMore);
    newer.parentNode.hidden = !model.newerAbove;
  }

  function syncCounts() {
    const counts = model.counts();
    syncLede(counts);
    if (counts.publishedCount > 0 && state === 'ok') {
      hideBlock(root, 'empty');
      live.hidden = false;
      built = true;
    }
    syncEnd(counts);
    if (!closed && !model.hold) model.setHold(true, clock());
  }

  const row = { key: '', at: -Infinity, timer: null };
  function paintRow(force = false) {
    if (closed) return;
    const current = model.row(clock());
    const text = current.kind === 'stalled' ? msg('collection.liveStalled')
      : current.kind === 'paused' ? msg('states.livePaused') : '';
    const held = current.kind === 'held' ? current.heldCount : 0;
    const key = `${text}|${held}`;
    if (key === row.key) return;
    const since = clock() - row.at;
    if (!force && !current.now && row.key && since < ROW_FLOOR_MS) {
      if (row.timer === null) {
        row.timer = later(() => { row.timer = null; anchored(() => paintRow()); }, ROW_FLOOR_MS - since + 30);
      }
      return;
    }
    row.timer = stop(row.timer);
    const parts = text.split(SEPARATOR).filter(Boolean);
    liveText.replaceChildren(...(parts.length ? [dotRun(document, parts).querySelector('.d40-run')] : []));
    liveText.hidden = !parts.length;
    if (held) {
      heldText.textContent = (held === 1 && msg('collection.heldCountOne')) ||
        msg('collection.heldCount', { count: formatCount(held) });
      heldButton.hidden = false;
    } else if (!heldButton.hidden) {
      if (document.activeElement === heldButton) h1.focus({ preventScroll: true });
      heldButton.hidden = true;
    }
    row.key = key;
    row.at = clock();
  }

  function insertLetters(letters) {
    const nodes = [];
    if (!letters.length) return nodes;
    anchored(() => {
      hideBlock(root, 'empty');
      for (const letter of [...letters].sort((a, b) => a.letterNumber - b.letterNumber)) nodes.push(place(letter));
      ensureRule();
      syncCounts();
      paintRow();
    });
    return nodes;
  }

  function tombstone(id) {
    const item = itemFor(id);
    if (!item || item.classList.contains('is-gone')) return;
    const sheet = item.querySelector('.d40-sheet');
    const box = sheet ? scroller.rect(sheet) : null;
    const inView = Boolean(box) && box.top + box.height > 0 && box.top < scroller.height();
    const hadFocus = item.contains(document.activeElement);
    const tomb = renderTombstone(document, inView ? box.height : 0);
    anchored(() => {
      item.classList.add('is-gone');
      if (sheet) {
        sheet.before(tomb);
        sheet.remove();
      } else item.appendChild(tomb);
    });
    if (hadFocus) tomb.focus({ preventScroll: true });
    if (ctx.isOwn(id)) draftStore?.forgetOwn?.(id);
  }

  function repaint(letter) {
    const item = itemFor(letter.id);
    if (!item || item.classList.contains('is-gone')) return;
    const focused = item.contains(document.activeElement) ? document.activeElement : null;
    const selector = ['[data-share]', '.d40-permalink'].find(name => focused?.matches?.(name));
    const next = card(letter);
    anchored(() => {
      item.before(next);
      item.remove();
    });
    if (focused) (selector ? next.querySelector(selector) : next)?.focus({ preventScroll: true });
  }

  function requestFlush() {
    flushTimer = stop(flushTimer);
    if (destroyed || !model.queued) return;
    const idleFor = clock() - lastScrollAt;
    if (touching || idleFor < IDLE_MS) {
      flushTimer = later(requestFlush, Math.max(10, IDLE_MS - idleFor + 10));
      return;
    }
    insertLetters(model.flushIfIdle(true, clock()).insert);
    syncEnd();
  }

  async function process(result, depth = 0) {
    if (destroyed || !result || result.stale) return;
    if (result.closeSwap) closeSwap();
    if (result.openSwap) openSwap();
    for (const id of result.tombstone) tombstone(id);
    if (result.fetchModeration && depth < MODERATION_PAGES) {
      const response = await safe(() => adapter.moderation(result.fetchModeration.after));
      if (destroyed) return;
      if (response.ok && response.data) await process(model.applyModeration(response.data), depth + 1);
    }
    for (const id of result.restore) {
      const response = await safe(() => adapter.get(id));
      if (destroyed) return;
      if (response.ok && response.data?.letter) insertLetters(model.admitRestored(response.data.letter).insert);
    }
    for (const id of result.edit) {
      const response = await safe(() => adapter.get(id));
      if (destroyed) return;
      const letter = response.ok ? response.data?.letter : null;
      if (letter?.id === id && model.admitEdited(letter)) repaint(letter);
    }
    if (result.fetchAfter && depth < MAX_AFTER_BATCHES) {
      const response = await safe(() => adapter.listAfter(result.fetchAfter.cursor));
      if (destroyed) return;
      if (response.ok && response.data) await process(model.applyBatch(response.data, clock()), depth + 1);
    }
    if (result.insert.length) insertLetters(result.insert);
    if (result.counts || result.rowNow) {
      anchored(() => {
        syncCounts();
        paintRow(result.rowNow);
      });
    }
    if (result.flush || model.queued) requestFlush();
  }

  async function pollOnce() {
    const response = await safe(() => adapter.pulse());
    if (destroyed) return false;
    if (!response.ok || !response.data) {
      if (model.pollFailed(clock()).rowNow) anchored(() => paintRow(true));
      return false;
    }
    noteServerNow(response.data.serverNow);
    await process(model.applyPulse(response.data, clock()));
    syncCutoff();
    return true;
  }

  let cutoffTimer = null;
  let cutoffFor;
  function syncCutoff() {
    if (closed) {
      cutoffTimer = stop(cutoffTimer);
      return;
    }
    const closesAt = model.closesAt;
    if (closesAt === cutoffFor && cutoffTimer !== null) return;
    cutoffTimer = stop(cutoffTimer);
    cutoffFor = closesAt;
    const at = closesAt === null || closesAt === undefined ? NaN : Date.parse(closesAt);
    if (!Number.isFinite(at)) return;
    cutoffTimer = later(() => {
      cutoffTimer = null;
      const result = model.cutoff(serverNow());
      if (result.closeSwap) void process(result);
      else syncCutoff();
    }, Math.min(MAX_TIMER_MS, Math.max(0, at - serverNow())));
  }

  function closeSwap() {
    if (closed) return;
    const focused = document.activeElement;
    const hadFocus = [headrow, closing].some(node => node.contains(focused));
    anchored(() => {
      closed = true;
      ctx.setPhase('closed');
      syncEnd();
      syncLede(model.counts());
    });
    if (hadFocus) h1.focus({ preventScroll: true });
    poller?.setInterval?.(CLOSED_POLL_MS);
    syncCutoff();
    const summary = () => {
      const wait = SPEECH_GAP_MS - (clock() - lastSpoke);
      if (wait > 0) later(summary, wait + 10);
      else say(msg('states.closed'));
    };
    later(summary, Math.max(0, SPEECH_GAP_MS - (clock() - lastSpoke)));
  }

  function openSwap() {
    if (!closed) return;
    anchored(() => {
      closed = false;
      ctx.setPhase('open');
      row.key = '';
      syncCounts();
      paintRow(true);
    });
    poller?.setInterval?.(pollIntervalMs);
    syncCutoff();
  }

  const offPhase = ctx.onPhase?.(next => {
    if (destroyed || next !== 'closed' || closed) return;
    const result = model.cutoff(serverNow());
    if (result.closeSwap) void process(result);
    else ctx.setPhase('open');
  });

  function releaseTombstones() {
    const held = [...days.querySelectorAll('.d40-tomb')].filter(tomb => tomb.style.minHeight);
    if (held.length) anchored(() => { for (const tomb of held) tomb.style.minHeight = ''; });
  }

  async function readMore() {
    if (more.getAttribute('aria-busy') === 'true' || !model.nextCursor) return;
    releaseTombstones();
    more.setAttribute('aria-busy', 'true');
    const response = await safe(() => adapter.list({ cursor: model.nextCursor, limit: pageSize }));
    if (destroyed) return;
    more.removeAttribute('aria-busy');
    if (!response.ok || !response.data) {
      const text = msg(offline(response) ? 'states.offline' : 'states.listFailure');
      moreError.textContent = text;
      moreError.hidden = false;
      more.textContent = msg('placeholders.retryCheck');
      more.focus();
      say(text);
      return;
    }
    moreError.hidden = true;
    more.textContent = moreLabel;
    const result = model.addPage(response.data);
    const nodes = result.append.map(letter => ensureSection(letter.dayKey).appendChild(card(letter)));
    ensureRule();
    syncCounts();
    const firstLink = nodes[0]?.querySelector('.d40-permalink');
    if (firstLink) firstLink.focus();
    else if (model.nextCursor) more.focus();
    else if (!endLine.hidden) endLine.focus();
    else h1.focus({ preventScroll: true });
    say(msg('placeholders.moreLoaded'));
    if (result.fetchModeration) await process({ ...result, append: [], counts: null });
  }

  async function readNewer() {
    const response = await safe(() => adapter.list({ cursor: null, limit: pageSize }));
    if (destroyed || !response.ok || !response.data) return;
    model.seed(response.data, clock());
    renderInitial((response.data.items || []).filter(letter => model.isShown(letter.id)));
    syncCounts();
    paintRow(true);
    days.querySelector('.d40-permalink')?.focus();
    say(msg('placeholders.moreLoaded'));
  }

  function showHeld() {
    const nodes = insertLetters(model.showHeld(clock()).insert);
    anchored(() => paintRow(true));
    syncEnd();
    const first = items().find(item => nodes.includes(item));
    if (!first) return;
    const land = first.parentNode.firstElementChild === first ? first.closest('.d40-day').querySelector('.d40-dayh') : first;
    const delta = scroller.rect(land).top - 16;
    if (Math.abs(delta) >= 0.5) scroller.by(delta);
    first.querySelector('.d40-permalink')?.focus({ preventScroll: true });
  }

  function showFailure(response) {
    state = 'failure';
    showOnly(root, 'failure', offline(response) ? 'offline' : 'list-failure');
    showBlock(root, 'load-failure');
    days.setAttribute('aria-busy', 'false');
    write.hidden = true;
    if (retrying) retry.focus();
  }

  async function load() {
    state = 'loading';
    write.hidden = false;
    hideBlock(root, 'load-failure');
    hideBlock(root, 'empty');
    days.setAttribute('aria-busy', 'true');
    const reveal = later(() => showBlock(root, 'loading'), LOADING_DELAY_MS);
    const page = await safe(() => adapter.list({ cursor: null, limit: pageSize }));
    stop(reveal);
    hideBlock(root, 'loading');
    if (destroyed) return;
    if (!page.ok || !page.data) {
      showFailure(page);
      return;
    }
    state = 'ok';
    days.setAttribute('aria-busy', 'false');
    noteServerNow(page.data.serverNow);
    model.seed(page.data, clock());
    if (model.closed !== closed) {
      closed = model.closed;
      ctx.setPhase(closed ? 'closed' : 'open');
    }
    const shown = (page.data.items || []).filter(letter => model.isShown(letter.id));
    if (!shown.length && !model.nextCursor) showBlock(root, 'empty');
    else {
      renderInitial(shown);
      built = true;
    }
    syncCounts();
    live.hidden = model.counts().publishedCount === 0;
    paintRow(true);
    row.at = -Infinity;
    if (retrying) h1.focus();
    retrying = false;
    if (!poller) {
      poller = ctx.poller({
        run: pollOnce, intervalMs: closed ? CLOSED_POLL_MS : pollIntervalMs, document, window: win,
        setTimeout: ctx.setTimeout, clearTimeout: ctx.clearTimeout, now: clock,
      });
      poller?.start?.();
    }
    syncCutoff();
  }

  retry.addEventListener('click', () => {
    retrying = true;
    void load();
  });
  more.addEventListener('click', () => { void readMore(); });
  newer.addEventListener('click', () => { void readNewer(); });
  heldButton.addEventListener('click', showHeld);

  return {
    ready: load().catch(() => showFailure(null)),
    model,
    poll: () => pollOnce(),
    flush: () => requestFlush(),
    destroy() {
      destroyed = true;
      printing.destroy();
      poller?.stop?.();
      offPhase?.();
      for (const id of timers) ctx.clearTimeout(id);
      timers.clear();
      for (const type of SCROLL_EVENTS) scroller.target?.removeEventListener?.(type, onScroll, { passive: true });
    },
  };
}

bootPage(mountLetters);
