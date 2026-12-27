export const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export const CONTACT_PATTERNS = Object.freeze([
  /[^\s@]+@[^\s@]+\.[^\s@]{2,}/u,
  /(?:https?:\/\/|www\.)\S/iu,
  /\b[a-z0-9-]+\.(?:com|net|org|gov|edu|biz|xyz|ru|co|io|info|dev|gg|ly|uk)\b/iu,
  /\b[a-z0-9-]+\.[a-z]{2,}\/\S/iu,
  /(?<!\d)(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}(?!\d)/u,
  /\+\d[\d ().-]{7,}\d/u,
  /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/u,
]);

const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const BLANK = /[\u115f\u1160\u2800\u3164\uffa0]/u;
const MARK = /\p{M}/u;
const BIDI = /[\u202a-\u202e\u2066-\u2069]/gu;

const visible = character => VISIBLE.test(character) && !BLANK.test(character);

export const codePoints = text => [...text].length;
export const hasVisible = text => [...text].some(visible);

export function normalizeBody(value) {
  let capped = '';
  let marks = 0;
  let base = false;
  for (const character of String(value ?? '').replace(BIDI, '').normalize('NFC')) {
    if (MARK.test(character)) {
      if (base && marks < 4) {
        capped += character;
        marks += 1;
      }
    } else {
      capped += character;
      marks = 0;
      base = visible(character);
    }
  }
  const lines = capped.split(/(\r\n|\r|\n)/u);
  let body = '';
  let breaks = 0;
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index].replace(/[^\S\r\n]+$/u, '');
    if (hasVisible(line)) {
      body += line;
      breaks = 0;
    }
    const newline = lines[index + 1];
    if (newline) {
      if (breaks < 2) body += newline;
      breaks += 1;
    }
  }
  return body.trim();
}

const plain = value => String(value ?? '').normalize('NFC').split('\n').map(line => line.trimEnd()).join('\n').trim();

export const wasTidied = (typed, normalized) => plain(typed) !== normalized;

export function hasContact(text) {
  const flat = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
    .replace(/[\p{Pd}\u2212]/gu, '-').replace(/[^\S\r\n]+/gu, ' ');
  return CONTACT_PATTERNS.some(pattern => pattern.test(flat));
}

export function draftProblem({ body, handle }, limits) {
  if (!hasVisible(body) || codePoints(body) > limits.note) return { field: 'body', message: 'note_length' };
  if (hasContact(body)) return { field: 'body', message: 'contact' };
  if (handle && codePoints(handle) > limits.name) return { field: 'name', message: 'name_length' };
  if (handle && hasContact(handle)) return { field: 'name', message: 'contact' };
  return null;
}

const FIELDS = { body: 'body', handle: 'name' };

export function serverProblem(errors) {
  if (Array.isArray(errors) && errors.some(item => item?.code === 'STALE_NOTICE')) return { field: null, message: 'notice' };
  const error = Array.isArray(errors) ? errors.find(item => FIELDS[item?.field]) : null;
  if (!error) return null;
  const field = FIELDS[error.field];
  if (error.code === 'CONTACT_DETAILS') return { field, message: 'contact' };
  if (error.code === 'REFUSED_WORDS') return { field, message: 'refused' };
  if (error.code === 'RESERVED_NAME') return { field, message: 'reserved' };
  return { field, message: { body: 'note_length', name: 'name_length' }[field] };
}

const MONTHS = ['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];

export function shortDate(dayKey) {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey ?? '') || [];
  return MONTHS[month - 1] ? `${MONTHS[month - 1]} ${Number(day)}, ${year}` : null;
}

export function readNote(value, { edition, origin, path }) {
  if (!value || typeof value !== 'object' || !ID_PATTERN.test(value.id ?? '') || value.editionId !== edition) return null;
  if (typeof value.body !== 'string' || !value.body) return null;
  let url;
  try { url = new URL(value.url); } catch { return null; }
  if (url.origin !== origin || url.pathname !== path || url.searchParams.get('id') !== value.id) return null;
  return {
    id: value.id,
    body: value.body,
    handle: typeof value.handle === 'string' && value.handle ? value.handle : null,
    date: shortDate(value.dayKey),
  };
}

export function bookState(result) {
  if (result?.status === 503 && result.error === 'OFFLINE') return 'offline';
  if (!result?.ok || !result.data) return null;
  const { mode, closed, publishedCount } = result.data;
  if (mode === 'offline') return 'offline';
  if (closed === false) return 'open';
  if (closed !== true) return null;
  return publishedCount === 0 ? 'before' : 'paused';
}

export function publishOutcome(result, facts) {
  const status = Number(result?.status) || 0;
  const error = result?.error;
  if (result?.ok && (status === 200 || status === 201)) {
    const note = readNote(result.data?.letter, facts);
    return note ? { kind: 'posted', note } : { kind: 'unconfirmed' };
  }
  if (status === 409 && error === 'COLLECTION_CLOSED') return { kind: 'closed' };
  if (status === 503 && error === 'OFFLINE') return { kind: 'offline' };
  if (status === 410) return { kind: 'removed' };
  if (error === 'IDEMPOTENCY_CONFLICT') return { kind: 'refused', message: 'failed', retire: true };
  if (status === 429) {
    const seconds = Number(result.data?.retryAfterSeconds);
    return { kind: 'refused', message: 'limited', minutes: Math.max(1, Math.ceil((Number.isFinite(seconds) ? seconds : 3600) / 60)) };
  }
  if (status === 422) {
    const problem = serverProblem(result.data?.details?.errors);
    return problem ? { kind: 'field', ...problem } : { kind: 'refused', message: 'failed' };
  }
  if (error === 'VERIFICATION_FAILED' || error === 'VERIFICATION_UNAVAILABLE') return { kind: 'refused', message: 'verification' };
  if (error === 'PROJECT_UNAVAILABLE') return { kind: 'refused', message: 'failed' };
  if (status >= 400 && status < 500 && status !== 408) return { kind: 'refused', message: 'failed' };
  return { kind: 'unconfirmed' };
}

export function watchReader(win) {
  let moved = false;
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    win.addEventListener(type, () => { moved = true; }, { once: true, passive: true });
  }
  return () => moved;
}
