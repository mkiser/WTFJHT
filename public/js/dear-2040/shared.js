import { startSky, markBooted } from '../collect/base.js';
import {
  fillTokens,
  formatCount,
  canonicalPayload,
  createApiAdapter,
  createAnnouncer as announceInto,
  closedAt,
  scheduleClose,
  clearLoadFailure,
  showLoadFailure,
} from '../collect/kit.js';

export function readEdition(document = globalThis.document) {
  let data = {};
  try {
    data = JSON.parse(document.getElementById('d40-edition')?.textContent || '{}') || {};
  } catch {
    data = {};
  }
  const closesAt = typeof data.closesAt === 'string' && Number.isFinite(Date.parse(data.closesAt))
    ? data.closesAt : null;
  return Object.freeze({
    editionId: typeof data.editionId === 'string' ? data.editionId : '',
    lastDay: typeof data.lastDay === 'string' ? data.lastDay : null,
    timeZone: typeof data.timeZone === 'string' ? data.timeZone : 'America/Los_Angeles',
    closesAt,
    apiBase: typeof data.apiBase === 'string' ? data.apiBase : '',
    turnstileSiteKey: typeof data.turnstileSiteKey === 'string' ? data.turnstileSiteKey : '',
    limits: Object.freeze({ ...(data.limits || {}) }),
    view: typeof data.view === 'string' ? data.view : '',
    first: typeof data.first === 'string' ? data.first : 'none',
    buildSha: typeof data.buildSha === 'string' ? data.buildSha : '',
  });
}

export function letterHref(id) {
  return `/dear-2040/letter/?id=${encodeURIComponent(id)}`;
}

export { formatCount };
export const PHASES = Object.freeze(['open', 'closed', 'paused']);

export const missingMessages = new Set();

function docOf(node) {
  return node?.ownerDocument || node || globalThis.document;
}

export function fillCopy(template, tokens = {}) {
  return fillTokens(template, tokens);
}

function messageNode(document, name) {
  const selector = `[data-msg="${name}"]`;
  const found = document?.querySelector?.(selector);
  if (found) return found;
  for (const template of document?.querySelectorAll?.('template') || []) {
    const inside = template.content?.querySelector?.(selector);
    if (inside) return inside;
  }
  return null;
}

function noteMissing(name) {
  if (missingMessages.has(name)) return;
  missingMessages.add(name);
  try {
    if (globalThis.window) globalThis.window.d40MissingMessages = [...missingMessages];
  } catch { }
}

export function msg(name, tokens, document = globalThis.document) {
  const node = messageNode(document, name);
  if (!node) {
    noteMissing(name);
    return '';
  }
  return tokens ? fillCopy(node.textContent, tokens) : node.textContent;
}

export function readMessages(document = globalThis.document) {
  const groups = new Map();
  const group = name => {
    if (!groups.has(name)) {
      groups.set(name, new Proxy({}, {
        get(_target, key) {
          if (typeof key !== 'string' || key === 'then' || key === 'toJSON') return undefined;
          return msg(`${name}.${key}`, undefined, document);
        },
        has(_target, key) {
          return typeof key === 'string' && messageNode(document, `${name}.${key}`) !== null;
        },
      }));
    }
    return groups.get(name);
  };
  return new Proxy({}, {
    get(_target, key) {
      if (typeof key !== 'string' || key === 'then' || key === 'toJSON') return undefined;
      return group(key);
    },
  });
}

export function slot(root, name) {
  return root?.querySelector?.(`[data-slot="${name}"]`) ?? null;
}

export function fillSlot(root, name, value) {
  const node = slot(root, name);
  if (!node) return null;
  if (value?.nodeType) node.replaceChildren(value);
  else node.textContent = value == null ? '' : String(value);
  return node;
}

export function block(root, name) {
  return root?.querySelector?.(`[data-d40-block="${name}"]`) ?? null;
}

export function showBlock(root, name, shown = true) {
  const node = block(root, name);
  if (node) node.hidden = !shown;
  return node;
}

export function hideBlock(root, name) {
  return showBlock(root, name, false);
}

export function showOnly(root, group, name) {
  let shown = null;
  for (const node of root?.querySelectorAll?.(`[data-d40-group="${group}"]`) || []) {
    const match = node.getAttribute('data-d40-block') === name;
    node.hidden = !match;
    if (match) shown = node;
  }
  return shown;
}

export function cloneTemplate(document, id) {
  const template = document.getElementById(id);
  const first = template?.content?.firstElementChild;
  return first ? first.cloneNode(true) : null;
}

export function stripHooks(node) {
  for (const element of [node, ...(node?.querySelectorAll?.('[data-slot], [data-msg]') || [])]) {
    element?.removeAttribute?.('data-slot');
    element?.removeAttribute?.('data-msg');
  }
  return node;
}

export function phase(document = globalThis.document) {
  return document?.documentElement?.getAttribute('data-d40-state') || null;
}

export function setPhase(document, next) {
  if (!PHASES.includes(next)) throw new RangeError(`Unknown Dear 2040 phase: ${next}`);
  const html = docOf(document)?.documentElement;
  if (html && html.getAttribute('data-d40-state') !== next) html.setAttribute('data-d40-state', next);
  return next;
}

export const CORE_VERSION = 2;

const LA_TIME_ZONE = 'America/Los_Angeles';
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const laDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: LA_TIME_ZONE, year: 'numeric', month: 'numeric', day: 'numeric',
});
const closeDayFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: LA_TIME_ZONE, weekday: 'long', month: 'long', day: 'numeric',
});
const closeDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: LA_TIME_ZONE, month: 'long', day: 'numeric', year: 'numeric',
});

export function codePointLength(s) {
  return [...s].length;
}

const VISIBLE_CHARACTER = /[\p{L}\p{N}\p{P}\p{S}]/u;
const BLANK_GLYPH = /[\u115f\u1160\u2800\u3164\uffa0]/u;
const COMBINING_MARK = /\p{M}/u;
const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/gu;

export function visibleCodePointLength(s) {
  let count = 0;
  for (const character of s) {
    if (VISIBLE_CHARACTER.test(character) && !BLANK_GLYPH.test(character)) count++;
  }
  return count;
}

export function normalizeBody(s) {
  const nfc = s.replace(BIDI_CONTROLS, '').normalize('NFC');
  let capped = '';
  let marks = 0;
  let hasBase = false;
  for (const character of nfc) {
    if (COMBINING_MARK.test(character)) {
      if (hasBase && marks < 4) {
        capped += character;
        marks++;
      }
    } else {
      capped += character;
      marks = 0;
      hasBase = VISIBLE_CHARACTER.test(character) && !BLANK_GLYPH.test(character);
    }
  }

  const lines = capped.split(/(\r\n|\r|\n)/u);
  let body = '';
  let breaks = 0;
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index].replace(/[^\S\r\n]+$/u, '');
    if (visibleCodePointLength(line)) {
      body += line;
      breaks = 0;
    }
    const newline = lines[index + 1];
    if (newline) {
      if (breaks < 2) body += newline;
      breaks++;
    }
  }
  return body.trim();
}

function instant(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid instant');
  return date;
}

export function laCivilDate(value) {
  const parts = Object.fromEntries(laDateFormatter.formatToParts(instant(value))
    .filter(part => part.type === 'year' || part.type === 'month' || part.type === 'day')
    .map(part => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day };
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function shortDate(value) {
  const date = laCivilDate(value);
  return `${SHORT_MONTHS[date.month - 1]} ${date.day}, ${date.year}`;
}

export function dayHeadingParts(dayKey) {
  const date = parseCalendarDate(dayKey);
  return {
    date: `${MONTHS[date.getUTCMonth()].slice(0, 3)} ${date.getUTCDate()}, ${date.getUTCFullYear()}`,
  };
}

function parseCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RangeError('Expected YYYY-MM-DD calendar date');
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new RangeError('Invalid calendar date');
  }
  return date;
}

function lastOpenInstant(closesAt) {
  return new Date(instant(closesAt).getTime() - 1);
}

export function closeTokens(closesAt) {
  const lastOpen = lastOpenInstant(closesAt);
  return {
    closeDay: closeDayFormatter.format(lastOpen),
    closeDate: closeDateFormatter.format(lastOpen),
  };
}

export function canonicalPayloadString(submission) {
  return canonicalPayload(submission);
}

export function stageComplete(draft, stage, config) {
  if (stage === 'letter') {
    if (typeof draft?.body !== 'string') return false;
    const body = normalizeBody(draft.body);
    return visibleCodePointLength(body) >= config.limits.bodyMinCodePoints &&
      codePointLength(body) <= config.limits.bodyCodePoints;
  }
  return false;
}

export function draftToSubmission(draft) {
  const submission = {
    schemaVersion: CORE_VERSION,
    editionId: draft.editionId,
    body: draft.body,
  };
  if (typeof draft.termsHash === 'string' && draft.termsHash) submission.termsHash = draft.termsHash;
  return submission;
}

export function createPageAdapter(win, edition, { fetchImpl } = {}) {
  return createApiAdapter({
    baseUrl: edition.apiBase,
    fetchImpl: fetchImpl || win?.fetch?.bind(win),
    early: win?.collectEarly || win?.d40Early || null,
    setTimeoutImpl: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeoutImpl: id => win.clearTimeout(id),
  });
}

export function ensureAnnouncer(root) {
  let announcer = root.querySelector('#d40-announce');
  if (announcer) return announcer;
  announcer = root.ownerDocument.createElement('div');
  announcer.id = 'd40-announce';
  announcer.className = 'sr-only';
  announcer.setAttribute('role', 'status');
  announcer.setAttribute('aria-live', 'polite');
  announcer.setAttribute('aria-atomic', 'true');
  root.appendChild(announcer);
  return announcer;
}

export function createAnnouncer(document, { setTimeout = globalThis.setTimeout } = {}) {
  const root = document.getElementById('dear-2040');
  if (!root) throw new Error('Dear 2040 mount is missing');
  return announceInto(ensureAnnouncer(root), { setTimeout });
}

const BACKOFF_MS = [10_000, 20_000, 40_000, 60_000];

function toMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

export function createPoller({
  intervalMs,
  run,
  tick,
  random = Math.random,
  now = Date.now,
  document: doc = globalThis.document,
  window: win = globalThis.window,
  setTimeout: schedule = globalThis.setTimeout,
  clearTimeout: cancel = globalThis.clearTimeout,
}) {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new TypeError('intervalMs must be a positive number');
  }
  const check = run || tick;
  const legacyTick = !run && typeof tick === 'function';
  if (typeof check !== 'function') throw new TypeError('run must be a function');

  let running = false;
  let inFlight = null;
  let timer = null;
  let interval = intervalMs;
  let failures = 0;
  let lastResponseAt = null;

  const visible = () => !doc || doc.visibilityState === 'visible';
  const clock = () => toMs(now());
  const clearScheduled = () => {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
  };
  const jitter = ms => {
    const unit = Math.max(0, Math.min(1, Number(random()) || 0));
    return Math.round(ms * (0.8 + 0.4 * unit));
  };
  const nextDelay = () => {
    if (failures) return jitter(BACKOFF_MS[Math.min(failures - 1, BACKOFF_MS.length - 1)]);
    if (legacyTick) return interval;
    return jitter(interval);
  };
  const scheduleNext = () => {
    if (!running || !visible() || inFlight || timer !== null) return;
    timer = schedule(() => {
      timer = null;
      return checkNow();
    }, nextDelay());
  };
  const checkNow = () => {
    if (inFlight) return inFlight;
    if (!running || !visible()) return Promise.resolve(false);
    clearScheduled();
    inFlight = Promise.resolve().then(() => check()).then(
      result => result !== false && result?.ok !== false,
      () => false,
    ).then(succeeded => {
      failures = succeeded ? 0 : Math.min(failures + 1, BACKOFF_MS.length);
      lastResponseAt = clock();
      return succeeded;
    }).finally(() => {
      inFlight = null;
      scheduleNext();
    });
    return inFlight;
  };
  const onVisibilityChange = () => {
    if (!visible()) {
      clearScheduled();
    } else if (failures) {
      scheduleNext();
    } else if (lastResponseAt !== null && clock() - lastResponseAt >= 2_000) {
      void checkNow();
    } else {
      scheduleNext();
    }
  };
  const onOnline = () => {
    if (failures) scheduleNext();
    else void checkNow();
  };
  const onPageShow = event => { if (event.persisted) void checkNow(); };

  return {
    start() {
      if (running) return;
      running = true;
      failures = 0;
      doc?.addEventListener?.('visibilitychange', onVisibilityChange);
      win?.addEventListener?.('online', onOnline);
      win?.addEventListener?.('pageshow', onPageShow);
      scheduleNext();
    },
    stop() {
      if (!running) return;
      running = false;
      clearScheduled();
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      win?.removeEventListener?.('online', onOnline);
      win?.removeEventListener?.('pageshow', onPageShow);
    },
    checkNow,
    setInterval(ms) {
      if (!Number.isFinite(ms) || ms <= 0) throw new TypeError('interval must be a positive number');
      interval = ms;
      clearScheduled();
      scheduleNext();
    },
  };
}

const DRAFT_KEY = 'dear2040:draft:v3';
const LETTER_KEY = 'dear2040:letter:v1';
const PENDING_KEY = 'dear2040:pending:v2';
const KEYS_KEY = 'dear2040:keys:v1';
const KEYS_STORAGE_VERSION = 1;
const KEYS_LIMIT = 8;
const OWN_KEY = 'dear2040:own:v1';
const ARRIVAL_KEY = 'dear2040:arrival:v1';
const OWN_AFTER_CLOSE_MS = 30 * 24 * 60 * 60 * 1000;
const ARRIVAL_TTL_MS = 10 * 60 * 1000;
const LETTER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LETTER_STORAGE_VERSION = 1;
const DRAFT_STORAGE_VERSION = 3;
const PENDING_STORAGE_VERSION = 2;
const PENDING_KEY_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const SUBMISSION_SHAPES = Object.freeze([
  'body|editionId|schemaVersion',
  'body|editionId|schemaVersion|termsHash',
  'body|copyVersion|editionId|schemaVersion',
]);
const LETTER_SHAPES = Object.freeze([
  'body|editionId|savedAt|storageVersion',
  'body|copyVersion|editionId|savedAt|storageVersion',
]);

function encodeDraft(draft) {
  const encoded = { editionId: draft.editionId, body: draft.body };
  if (typeof draft.copyVersion === 'string') encoded.copyVersion = draft.copyVersion;
  return encoded;
}

function toDraft(input, config) {
  if (typeof input === 'string') {
    return encodeDraft({ body: input, editionId: config?.editionId, copyVersion: config?.copyVersion });
  }
  if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  return null;
}

function decodeDraft(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.body !== 'string' || typeof value.editionId !== 'string') return null;
  return encodeDraft(value);
}

function validPending(value) {
  if (!value || typeof value !== 'object' || typeof value.key !== 'string' ||
      !PENDING_KEY_PATTERN.test(value.key) || typeof value.payload !== 'string') return null;
  try {
    const submission = JSON.parse(value.payload);
    if (!submission || typeof submission !== 'object' || Array.isArray(submission) ||
        !SUBMISSION_SHAPES.includes(Object.keys(submission).sort().join('|')) ||
        submission.schemaVersion !== 2 || typeof submission.editionId !== 'string' ||
        ('copyVersion' in submission && typeof submission.copyVersion !== 'string') ||
        ('termsHash' in submission && (typeof submission.termsHash !== 'string' || !submission.termsHash)) ||
        typeof submission.body !== 'string') return null;
  } catch { return null; }
  return { key: value.key, payload: value.payload };
}

function read(storage, key) {
  try { return storage?.getItem?.(key) ?? null; } catch { return null; }
}

function write(storage, key, value) {
  try { storage?.setItem?.(key, value); return !!storage?.setItem; } catch { return false; }
}

function remove(storage, key) {
  try { storage?.removeItem?.(key); return !!storage?.removeItem; } catch { return false; }
}


function probeStorage(storage) {
  if (typeof storage?.setItem !== 'function' || typeof storage.getItem !== 'function'
      || typeof storage.removeItem !== 'function') return false;
  const key = 'dear2040:probe';
  try {
    storage.setItem(key, '1');
    const ok = storage.getItem(key) === '1';
    storage.removeItem(key);
    return ok;
  } catch {
    try { storage.removeItem(key); } catch { }
    return false;
  }
}

export function createDraftStore({ sessionStorage, localStorage, now = () => new Date().toISOString() } = {}) {
  let memoryDraft = null;
  let memoryDraftAuthoritative = false;
  let letterStateAuthoritative = false;
  let savedLetter = false;
  let wroteLetter = false;
  let memoryPending = null;
  let memoryPendingAuthoritative = false;
  let memoryKeys = [];
  let memoryKeysAuthoritative = false;
  const ownEntries = new Map();
  let ownStateAuthoritative = false;
  let closeInstant = null;
  let memoryArrival = null;
  let memoryArrivalAuthoritative = false;
  let blocked = !probeStorage(sessionStorage) || !probeStorage(localStorage);
  let lastConfig = null;

  function freshOwnEntries(value) {
    if (!Array.isArray(value)) return [];
    const currentTime = Date.parse(now());
    return value.filter((entry) => {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' ||
          !entry.id || typeof entry.at !== 'string') return false;
      const at = Date.parse(entry.at);
      return Number.isFinite(at) && at <= currentTime &&
        (closeInstant === null || currentTime < closeInstant + OWN_AFTER_CLOSE_MS);
    });
  }

  function allOwnEntries() {
    if (ownStateAuthoritative) return freshOwnEntries([...ownEntries.values()]);
    const raw = read(localStorage, OWN_KEY);
    if (raw === null) return freshOwnEntries([...ownEntries.values()]);
    try { return freshOwnEntries(JSON.parse(raw)); } catch { return freshOwnEntries([...ownEntries.values()]); }
  }

  function stamp() {
    const value = now();
    if (typeof value === 'string') return value;
    const ms = toMs(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
  }

  function markArrival(id, letter = { id }) {
    if (typeof id !== 'string' || !id) return;
    const record = { id, letter, at: stamp() };
    memoryArrival = record;
    memoryArrivalAuthoritative = !write(sessionStorage, ARRIVAL_KEY, JSON.stringify(record));
  }

  function clearArrival() {
    memoryArrival = null;
    memoryArrivalAuthoritative = !remove(sessionStorage, ARRIVAL_KEY);
  }

  function readArrival() {
    let arrival = memoryArrival;
    if (!memoryArrivalAuthoritative) {
      const raw = read(sessionStorage, ARRIVAL_KEY);
      if (raw !== null) {
        try { arrival = JSON.parse(raw); } catch { arrival = null; }
      }
    }
    if (!arrival || typeof arrival !== 'object' || typeof arrival.id !== 'string' || !arrival.id) {
      return null;
    }
    return arrival;
  }

  function arrivalFresh(arrival) {
    const at = toMs(arrival?.at);
    const current = toMs(now());
    return Number.isFinite(at) && Number.isFinite(current) && current - at < ARRIVAL_TTL_MS;
  }

  function readLetter(config) {
    if (letterStateAuthoritative) return null;
    const raw = read(localStorage, LETTER_KEY);
    if (raw === null) return null;
    let record;
    try { record = JSON.parse(raw); } catch { }
    const currentTime = Date.parse(now());
    const savedTime = Date.parse(record?.savedAt);
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
        !LETTER_SHAPES.includes(Object.keys(record).sort().join('|')) ||
        record.storageVersion !== LETTER_STORAGE_VERSION ||
        record.editionId !== config.editionId ||
        ('copyVersion' in record && typeof record.copyVersion !== 'string') ||
        typeof record.body !== 'string' || !record.body || typeof record.savedAt !== 'string' ||
        !Number.isFinite(currentTime) || !Number.isFinite(savedTime) ||
        savedTime > currentTime || currentTime - savedTime >= LETTER_TTL_MS) {
      letterStateAuthoritative = !remove(localStorage, LETTER_KEY);
      savedLetter = false;
      return null;
    }
    savedLetter = true;
    return record;
  }

  function rememberConfig(config) {
    if (config && typeof config === 'object' && typeof config.editionId === 'string') {
      lastConfig = config;
    }
  }

  function load(config) {
    rememberConfig(config);
    const resolved = (config && typeof config.editionId === 'string') ? config : lastConfig;
    let draft = memoryDraftAuthoritative ? memoryDraft : null;
    if (!memoryDraftAuthoritative) {
      const raw = read(sessionStorage, DRAFT_KEY);
      if (raw !== null) {
        try {
          const record = JSON.parse(raw);
          if (record?.storageVersion === DRAFT_STORAGE_VERSION) draft = record.draft;
        } catch { }
      } else draft = memoryDraft;
    }
    const restored = decodeDraft(draft);
    if (!resolved || typeof resolved.editionId !== 'string') return restored;
    const letter = readLetter(resolved);
    if (restored?.editionId === resolved.editionId) {
      if (!restored.body && letter) return { ...restored, body: letter.body };
      return restored;
    }
    if (!letter) return null;
    return encodeDraft({ body: letter.body, editionId: resolved.editionId, copyVersion: resolved.copyVersion });
  }

  function writeDurable(key, value) {
    if (write(localStorage, key, value)) {
      remove(sessionStorage, key);
      return 'local';
    }
    if ((remove(localStorage, key) || read(localStorage, key) === null) && write(sessionStorage, key, value)) {
      return 'session';
    }
    return 'memory';
  }

  function readDurable(key) {
    const raw = read(localStorage, key);
    return raw !== null ? raw : read(sessionStorage, key);
  }

  function removeDurable(key) {
    const local = remove(localStorage, key);
    const session = remove(sessionStorage, key);
    return local && session;
  }

  function readPending() {
    if (memoryPendingAuthoritative) return validPending(memoryPending);
    const raw = readDurable(PENDING_KEY);
    if (raw === null) return null;
    try {
      const record = JSON.parse(raw);
      return record?.storageVersion === PENDING_STORAGE_VERSION ? validPending(record.pending) : null;
    } catch { return null; }
  }

  function freshKeys(list) {
    if (!Array.isArray(list)) return [];
    const currentTime = toMs(now());
    return list.filter((entry) => {
      const at = toMs(entry?.at);
      return validPending(entry) && Number.isFinite(at) &&
        (!Number.isFinite(currentTime) || currentTime - at < LETTER_TTL_MS);
    }).map(entry => ({ key: entry.key, payload: entry.payload, at: entry.at }));
  }

  function readKeys() {
    if (memoryKeysAuthoritative) return freshKeys(memoryKeys);
    const raw = readDurable(KEYS_KEY);
    if (raw === null) return [];
    try {
      const record = JSON.parse(raw);
      return record?.storageVersion === KEYS_STORAGE_VERSION ? freshKeys(record.keys) : [];
    } catch { return []; }
  }

  function writeKeys(list) {
    const kept = list.sort((a, b) => toMs(b.at) - toMs(a.at)).slice(0, KEYS_LIMIT);
    memoryKeys = kept;
    if (!kept.length) {
      memoryKeysAuthoritative = !removeDurable(KEYS_KEY);
      return;
    }
    memoryKeysAuthoritative = writeDurable(KEYS_KEY,
      JSON.stringify({ storageVersion: KEYS_STORAGE_VERSION, keys: kept })) === 'memory';
  }

  function forgetKey(key) {
    const list = readKeys();
    const kept = list.filter(entry => entry.key !== key);
    if (kept.length !== list.length) writeKeys(kept);
  }

  function rememberKey(record) {
    writeKeys([...readKeys().filter(entry => entry.key !== record.key), { ...record, at: stamp() }]);
  }

  function dropRestorable(keys) {
    for (const [storage, key] of keys) remove(storage, key);
    if (keys.some(([storage]) => storage === localStorage)) {
      savedLetter = false;
      wroteLetter = false;
    }
    return keys.every(([storage, key]) => read(storage, key) === null);
  }

  return {
    load,
    restore(config) { return load(config); },
    storageBlocked() { return blocked; },
    save(input) {
      const draft = toDraft(input, lastConfig);
      rememberConfig(draft);
      const encoded = draft ? encodeDraft(draft) : null;
      if (!decodeDraft(encoded)) return { persisted: false };
      memoryDraft = encoded;
      const sessionPersisted = write(sessionStorage, DRAFT_KEY,
        JSON.stringify({ storageVersion: DRAFT_STORAGE_VERSION, draft: memoryDraft }));
      memoryDraftAuthoritative = !sessionPersisted;
      let letterPersisted = true;
      if (encoded.body) {
        savedLetter = write(localStorage, LETTER_KEY, JSON.stringify({
          storageVersion: LETTER_STORAGE_VERSION, editionId: encoded.editionId,
          ...(typeof encoded.copyVersion === 'string' ? { copyVersion: encoded.copyVersion } : {}),
          body: encoded.body, savedAt: now(),
        }));
        wroteLetter = savedLetter;
        letterStateAuthoritative = !savedLetter;
        letterPersisted = savedLetter;
      } else {
        savedLetter = false;
        if (wroteLetter) {
          letterPersisted = remove(localStorage, LETTER_KEY);
          letterStateAuthoritative = !letterPersisted;
        }
        wroteLetter = false;
      }
      const persisted = sessionPersisted && letterPersisted;
      blocked = !persisted;
      return { persisted };
    },
    clear() {
      memoryDraft = null;
      memoryDraftAuthoritative = !remove(sessionStorage, DRAFT_KEY);
      savedLetter = false;
      wroteLetter = false;
      letterStateAuthoritative = !remove(localStorage, LETTER_KEY);
    },
    reload(config) {
      memoryDraft = null;
      memoryDraftAuthoritative = false;
      memoryPending = null;
      memoryPendingAuthoritative = false;
      memoryKeys = [];
      memoryKeysAuthoritative = false;
      letterStateAuthoritative = false;
      savedLetter = false;
      return load(config);
    },
    hasSavedLetter() { return savedLetter; },
    savePending(pending) {
      const record = validPending(pending);
      if (!record) return { persisted: false, safe: false };
      memoryPending = record;
      const where = writeDurable(PENDING_KEY,
        JSON.stringify({ storageVersion: PENDING_STORAGE_VERSION, pending: record }));
      memoryPendingAuthoritative = where === 'memory';
      rememberKey(record);
      let safe = true;
      if (where === 'session') safe = dropRestorable([[localStorage, LETTER_KEY]]);
      else if (where === 'memory') {
        safe = dropRestorable([[localStorage, LETTER_KEY], [sessionStorage, DRAFT_KEY]]);
      }
      return { persisted: where !== 'memory', safe };
    },
    loadPending(_config) {
      return readPending();
    },
    clearPending(key) {
      const current = readPending();
      const target = typeof key === 'string' ? key : current?.key;
      if (typeof target === 'string') forgetKey(target);
      if (typeof key === 'string' && current && current.key !== key) return;
      memoryPending = null;
      memoryPendingAuthoritative = !removeDurable(PENDING_KEY);
    },
    markSent(pending) {
      const record = validPending(pending);
      if (!record) return;
      const current = readPending();
      if (!current || current.key === record.key) {
        memoryPending = null;
        memoryPendingAuthoritative = !removeDurable(PENDING_KEY);
      }
      rememberKey(record);
    },
    keyFor(payload) {
      if (typeof payload !== 'string') return null;
      const current = readPending();
      if (current?.payload === payload) return current;
      const matches = readKeys().filter(entry => entry.payload === payload)
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      return matches.length ? { key: matches[0].key, payload: matches[0].payload } : null;
    },
    setCloseInstant(closesAt) {
      if (closesAt === null || closesAt === undefined) {
        closeInstant = null;
        return;
      }
      const instant = Date.parse(closesAt);
      closeInstant = Number.isFinite(instant) ? instant : null;
    },
    markOwn(id, details) {
      if (typeof id !== 'string' || !id) return;
      if (details === undefined) {
        const existing = readArrival();
        if (!(existing?.id === id && arrivalFresh(existing))) markArrival(id);
      }
      const at = now();
      const letterNumber = typeof details === 'number' ? details : details?.letterNumber;
      const dayKey = details?.dayKey;
      let entries = allOwnEntries();
      entries = entries.filter((entry) => entry.id !== id);
      entries.push({ id, at, n: Number.isSafeInteger(letterNumber) && letterNumber > 0
        ? letterNumber : null, day: typeof dayKey === 'string' ? dayKey : null });
      ownEntries.clear();
      for (const entry of entries) ownEntries.set(entry.id, entry);
      ownStateAuthoritative = !write(localStorage, OWN_KEY, JSON.stringify(entries));
    },
    markArrival(id, letter) {
      markArrival(id, letter);
    },
    consumeArrival(id) {
      const arrival = readArrival();
      if (!arrival) return null;
      clearArrival();
      if (!arrivalFresh(arrival) || arrival.id !== id || typeof id !== 'string') return null;
      return arrival.letter ?? null;
    },
    isOwn(id) {
      return allOwnEntries().some(entry => entry.id === id);
    },
    latestOwn() {
      const entries = allOwnEntries().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      const latest = entries.find(entry => Number.isSafeInteger(entry?.n) && entry.n > 0);
      return latest ? { id: latest.id, letterNumber: latest.n } : null;
    },
    ownLetters() {
      return allOwnEntries().map(entry => ({ id: entry.id, letterNumber: entry.n ?? null,
        dayKey: entry.day ?? null, at: entry.at }));
    },
    forgetOwn(id) {
      const entries = allOwnEntries().filter(entry => entry.id !== id);
      ownEntries.clear();
      for (const entry of entries) ownEntries.set(entry.id, entry);
      ownStateAuthoritative = !write(localStorage, OWN_KEY, JSON.stringify(entries));
    },
  };
}

export const PHASE_EVENT = 'd40-phase';

function localStorageOf(win) {
  try {
    return win.localStorage;
  } catch {
    return undefined;
  }
}

function sessionStorageOf(win) {
  try {
    return win.sessionStorage;
  } catch {
    return undefined;
  }
}

export function createContext(win = globalThis.window, deps = {}) {
  const document = win.document;
  const root = document.getElementById('dear-2040');
  const edition = deps.edition || readEdition(document);
  const now = deps.now || (() => new Date().toISOString());
  const schedule = deps.setTimeout || ((fn, ms) => win.setTimeout(fn, ms));
  const cancel = deps.clearTimeout || (id => win.clearTimeout(id));
  const draftStore = deps.draftStore || createDraftStore({
    sessionStorage: sessionStorageOf(win), localStorage: localStorageOf(win), now,
  });
  draftStore.setCloseInstant(edition.closesAt);
  const adapter = deps.adapter || createPageAdapter(win, edition, { fetchImpl: deps.fetchImpl });
  if (!phase(document)) setPhase(document, closedAt(edition.closesAt, Date.parse(now())) ? 'closed' : 'open');
  const changePhase = next => {
    const before = phase(document);
    setPhase(document, next);
    if (before !== next) {
      root?.dispatchEvent?.(new win.CustomEvent(PHASE_EVENT, { detail: { phase: next, before } }));
    }
    return next;
  };
  return {
    window: win,
    document,
    root,
    view: root?.dataset?.view || edition.view,
    edition,
    config: Object.freeze({ editionId: edition.editionId, limits: edition.limits }),
    messages: readMessages(document),
    msg: (name, tokens) => msg(name, tokens, document),
    adapter,
    draftStore,
    poller: createPoller,
    announce: root ? createAnnouncer(document, { setTimeout: schedule }) : () => {},
    now,
    setTimeout: schedule,
    clearTimeout: cancel,
    closesAt: edition.closesAt,
    get phase() { return phase(document); },
    get closed() { return phase(document) === 'closed'; },
    setPhase: changePhase,
    onPhase(handler) {
      const listener = event => handler(event.detail.phase, event.detail.before);
      root?.addEventListener?.(PHASE_EVENT, listener);
      return () => root?.removeEventListener?.(PHASE_EVENT, listener);
    },
    watchClose() {
      return scheduleClose(edition.closesAt, () => changePhase('closed'), {
        now: () => Date.parse(now()), setTimeout: schedule, clearTimeout: cancel,
      });
    },
    isOwn: id => draftStore.isOwn(id),
    ownLetter: () => draftStore.latestOwn(),
  };
}

export const BOOTED_FLAG = 'd40Booted';
export const LOAD_ATTRIBUTE = 'data-d40-load';

function failed(ctx, win) {
  const root = ctx?.root || win?.document?.getElementById?.('dear-2040');
  if (!root) return;
  showBlock(root, 'load-failure');
  showLoadFailure(win, root);
}

export function bootPage(mount, { win = globalThis.window, deps = {} } = {}) {
  markBooted(win);
  clearLoadFailure(win);
  const run = () => {
    if (deps.sky !== false) startSky(win, deps);
    let ctx = null;
    try {
      ctx = createContext(win, deps);
      if (!ctx.root) return null;
      ctx.closeWatch = ctx.watchClose();
      const result = mount(ctx.root, ctx);
      if (result && typeof result.then === 'function') {
        return result.catch(() => {
          failed(ctx, win);
          return null;
        });
      }
      return result;
    } catch {
      failed(ctx, win);
      return null;
    }
  };
  const document = win?.document;
  if (!document) return null;
  if (document.readyState === 'loading') {
    return new Promise(resolve => {
      document.addEventListener('DOMContentLoaded', () => resolve(run()), { once: true });
    });
  }
  return run();
}
