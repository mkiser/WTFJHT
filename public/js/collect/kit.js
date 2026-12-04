import { markBooted, earlyUrl } from './base.js';

const MAX_TIMER_MS = 2_147_000_000;

const text = value => (typeof value === 'string' ? value : '');

export function readConfig(document = globalThis.document) {
  let data = {};
  try {
    data = JSON.parse(document.getElementById('collect-config')?.textContent || '{}') || {};
  } catch {
    data = {};
  }
  const closesAt = typeof data.closesAt === 'string' && Number.isFinite(Date.parse(data.closesAt))
    ? data.closesAt : null;
  return Object.freeze({
    mode: text(data.mode) || 'static',
    edition: text(data.edition),
    closesAt,
    apiBase: text(data.apiBase),
    turnstileSiteKey: text(data.turnstileSiteKey),
    limits: Object.freeze({ ...(data.limits && typeof data.limits === 'object' ? data.limits : {}) }),
    entry: text(data.entry),
    reads: Object.freeze(Array.isArray(data.reads) ? data.reads.filter(read => typeof read === 'string') : []),
    buildSha: text(data.buildSha),
  });
}

export function closedAt(closesAt, nowMs = Date.now()) {
  const at = closesAt === null || closesAt === undefined ? NaN : Date.parse(closesAt);
  return Number.isFinite(at) && nowMs >= at;
}

export function scheduleClose(closesAt, onClose, {
  now = Date.now, setTimeout: schedule = globalThis.setTimeout, clearTimeout: cancel = globalThis.clearTimeout,
} = {}) {
  const at = closesAt === null || closesAt === undefined ? NaN : Date.parse(closesAt);
  let timer = null;
  let stopped = false;
  const arm = () => {
    if (stopped || !Number.isFinite(at)) return;
    const wait = at - now();
    if (wait <= 0) {
      stopped = true;
      onClose();
      return;
    }
    timer = schedule(arm, Math.min(wait, MAX_TIMER_MS));
  };
  arm();
  return {
    stop() {
      stopped = true;
      if (timer !== null) cancel(timer);
      timer = null;
    },
  };
}

const TOKEN = /\{(\w+)\}/g;

export function fillTokens(template, tokens = {}) {
  return String(template ?? '').replace(TOKEN, (match, name) =>
    (tokens && Object.prototype.hasOwnProperty.call(tokens, name) ? String(tokens[name]) : match));
}

export function formatCount(value) {
  return Number(value).toLocaleString('en-US');
}

const revisions = new WeakMap();

export function createAnnouncer(node, { setTimeout = globalThis.setTimeout } = {}) {
  if (!node) return () => {};
  return text => {
    const current = (revisions.get(node) || 0) + 1;
    revisions.set(node, current);
    node.textContent = '';
    setTimeout(() => {
      if (current === revisions.get(node)) node.textContent = text;
    }, 100);
  };
}

export const LOAD_ATTRIBUTE = 'data-d40-load';
export const HOLD_ATTRIBUTE = 'data-d40-hold';
export const MOUNT_DEADLINE_MS = 45_000;

export function showLoadFailure(win = globalThis.window, root = null) {
  const document = win?.document;
  const html = document?.documentElement;
  if (!html) return;
  html.setAttribute(LOAD_ATTRIBUTE, 'failed');
  html.removeAttribute(HOLD_ATTRIBUTE);
  const scope = root || document;
  for (const node of scope.querySelectorAll?.('[data-d40-block="load-failure"]') || []) node.hidden = false;
  for (const button of scope.querySelectorAll?.('[data-act="reload"], [data-d40-block="load-failure"] button') || []) {
    if (button.dataset?.d40Reload === 'bound') continue;
    if (button.dataset) button.dataset.d40Reload = 'bound';
    button.hidden = false;
    button.addEventListener('click', () => {
      if (html.getAttribute(LOAD_ATTRIBUTE) === 'failed') win.location?.reload?.();
    });
  }
}

export function clearLoadFailure(win = globalThis.window, root = null) {
  const document = win?.document;
  const html = document?.documentElement;
  if (html?.getAttribute?.(LOAD_ATTRIBUTE) !== 'failed') return;
  html.removeAttribute(LOAD_ATTRIBUTE);
  const scope = root || document;
  for (const node of scope.querySelectorAll?.('[data-d40-block="load-failure"], [data-act="reload"]') || []) node.hidden = true;
}

export function releaseHold(document = globalThis.document) {
  document?.documentElement?.removeAttribute?.(HOLD_ATTRIBUTE);
}

export function boot(mount, { win = globalThis.window, root = null, onFailure = showLoadFailure, deadlineMs = MOUNT_DEADLINE_MS } = {}) {
  markBooted(win);
  const document = win?.document;
  if (!document) return null;
  clearLoadFailure(win, root);
  let settled = false;
  const fail = () => {
    settled = true;
    onFailure(win, root);
    return null;
  };
  const run = () => {
    try {
      const result = mount();
      if (result === null) return fail();
      if (!result || typeof result.then !== 'function') return result;
      const timer = (win.setTimeout || globalThis.setTimeout)(() => { if (!settled) fail(); }, deadlineMs);
      return result.then(value => {
        (win.clearTimeout || globalThis.clearTimeout)(timer);
        if (settled) clearLoadFailure(win, root);
        settled = true;
        return value;
      }, () => {
        (win.clearTimeout || globalThis.clearTimeout)(timer);
        return fail();
      });
    } catch {
      return fail();
    }
  };
  if (document.readyState === 'loading') {
    return new Promise(resolve => {
      document.addEventListener('DOMContentLoaded', () => resolve(run()), { once: true });
    });
  }
  return run();
}

const GET_TIMEOUT_MS = 15_000;
const POST_TIMEOUT_MS = 20_000;
const idempotencyKeyPattern = /^[A-Za-z0-9_-]{22,128}$/;
export const errorResult = (status, error, extra = {}) => ({
  ok: false, status, error, data: { error, ...extra },
});
export const NETWORK = Object.freeze({ ok: false, status: 0, error: 'NETWORK', data: null });

function queryString(values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const value = params.toString();
  return value ? `?${value}` : '';
}

export function cursorSeq(cursor) {
  if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  try {
    const binary = atob(cursor.replace(/-/g, '+').replace(/_/g, '/') +
      '='.repeat((4 - cursor.length % 4) % 4));
    const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(binary, char => char.charCodeAt(0))));
    if (Object.keys(payload).length !== 2 || payload.v !== 1 ||
        !Number.isSafeInteger(payload.seq) || payload.seq < 0) return null;
    const canonical = btoa(JSON.stringify({ v: 1, seq: payload.seq }))
      .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    return canonical === cursor ? payload.seq : null;
  } catch {
    return null;
  }
}

function untilAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    Promise.resolve(promise).then(resolve, reject);
  });
}

function earlyRecords(early) {
  return (Array.isArray(early) ? early : [early]).filter(record => record && record.response && (
    typeof record.url === 'string' || typeof record.path === 'string'));
}


export function createApiAdapter({ baseUrl, fetchImpl = globalThis.fetch, early = null,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const url = path => `${base}${path}`;
  const waiting = earlyRecords(early);
  function takeEarly(target) {
    const at = waiting.findIndex(record => earlyUrl(record) === target);
    if (at < 0) return null;
    return waiting.splice(at, 1)[0].response;
  }
  function fresh(target, options, signal) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable');
    return fetchImpl(target, {
      ...options,
      cache: 'no-store',
      credentials: 'omit',
      headers: options.headers || {},
      signal,
    });
  }
  async function request(path, options = {}) {
    const method = options.method || 'GET';
    const target = url(path);
    const head = method === 'GET' ? takeEarly(target) : null;
    if (head) {
      const answer = await settle(head, options, method);
      if (answer.status !== 0) return answer;
    }
    return settle(null, options, method, target);
  }
  async function settle(head, options, method, target) {
    const controller = new AbortController();
    const timeout = setTimeoutImpl(() => controller.abort(),
      method === 'POST' ? POST_TIMEOUT_MS : GET_TIMEOUT_MS);
    try {
      const pending = head || fresh(target, options, controller.signal);
      const response = await untilAborted(pending, controller.signal);
      let data = null;
      try {
        data = await untilAborted(response.json(), controller.signal);
      } catch {
        if (controller.signal.aborted) return { ok: false, status: 0, error: 'TIMEOUT' };
      }
      const status = Number(response.status) || 0;
      const ok = response.ok === undefined ? status >= 200 && status < 300 : response.ok;
      if (!ok) return { ok: false, status, error: data?.error, data };
      return { ok: true, status, data };
    } catch {
      if (controller.signal.aborted) return { ok: false, status: 0, error: 'TIMEOUT' };
      return { ...NETWORK };
    } finally {
      clearTimeoutImpl(timeout);
    }
  }
  return {
    async publish(submission, key, options) {
      const turnstileToken = options?.turnstileToken;
      let body;
      try {
        body = JSON.stringify(submission);
      } catch {
        return errorResult(400, 'INVALID_JSON');
      }
      if (body === undefined) return errorResult(400, 'INVALID_JSON');
      if (typeof key !== 'string' || !idempotencyKeyPattern.test(key)) {
        return errorResult(400, 'IDEMPOTENCY_KEY_REQUIRED');
      }
      const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': key };
      if (typeof turnstileToken === 'string' && turnstileToken) headers['X-Turnstile-Token'] = turnstileToken;
      return request('/letters', { method: 'POST', headers, body });
    },
    list(options = {}) {
      try {
        const { cursor, limit } = options || {};
        return request(`/letters${queryString({ cursor, limit })}`);
      } catch {
        return Promise.resolve({ ...NETWORK });
      }
    },
    listAfter(latest) {
      try { return request(`/letters?after=${encodeURIComponent(latest ?? '')}`); }
      catch { return Promise.resolve({ ...NETWORK }); }
    },
    get(id) {
      try { return request(`/letters/${encodeURIComponent(id)}`); }
      catch { return Promise.resolve({ ...NETWORK }); }
    },
    pulse() {
      return request('/pulse');
    },
    pulseCounts() {
      return request('/pulse?fields=counts');
    },
    counts() {
      return request('/counts');
    },
    moderation(after = 0, limit) {
      try { return request(`/moderation${queryString({ after, limit })}`); }
      catch { return Promise.resolve({ ...NETWORK }); }
    },
  };
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function makeKey(cryptoImpl = globalThis.crypto, byteLength = 18) {
  const bytes = new Uint8Array(byteLength);
  cryptoImpl.getRandomValues(bytes);
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const block = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    result += BASE64[(block >>> 18) & 63] + BASE64[(block >>> 12) & 63];
    if (i + 1 < bytes.length) result += BASE64[(block >>> 6) & 63];
    if (i + 2 < bytes.length) result += BASE64[block & 63];
  }
  return result;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sortedValue(value) {
  if (Array.isArray(value)) return value.map(sortedValue);
  if (isPlainObject(value)) {
    const result = Object.create(null);
    for (const key of Object.keys(value).sort()) result[key] = sortedValue(value[key]);
    return result;
  }
  return value;
}

export function canonicalPayload(value) {
  return JSON.stringify(sortedValue(value));
}

export async function termsHash(text, cryptoImpl = globalThis.crypto) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized || typeof cryptoImpl?.subtle?.digest !== 'function') return null;
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return `sha256-${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}
