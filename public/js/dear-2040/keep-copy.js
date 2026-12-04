import { PNG_FAMILIES, PNG_INK, PNG_META, canvasBlob, loadLogo } from '../collect/share.js';
import { readMessages } from './shared.js';
import { imageFilename } from './share.js';

export const PAPER_SCHEME = 'none';

function mix32(value) {
  let hash = value >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

function numberHash(number) {
  return mix32((number >>> 0) ^ (Math.floor(number / 0x100000000) >>> 0));
}

function dayHash(dayKey) {
  let hash = 0x811c9dc5;
  for (const char of dayKey) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return mix32(hash);
}

const DARK = new Set([8, 9]);
const decks = [];

function deck(block) {
  const clash = (a, b) => a !== null && (a === b || (DARK.has(a) && DARK.has(b)));
  while (decks.length <= block) {
    const index = decks.length;
    const previous = index ? decks[index - 1][9] : null;
    let order = null;
    for (let attempt = 0; !order; attempt++) {
      const candidate = Array.from({ length: 10 }, (_, paper) => paper);
      let seed = mix32(Math.imul(index + 1, 0x9e3779b9) ^ attempt);
      for (let i = 9; i > 0; i--) {
        seed = mix32(seed + i);
        const j = seed % (i + 1);
        [candidate[i], candidate[j]] = [candidate[j], candidate[i]];
      }
      if (candidate.every((paper, i) => !clash(i ? candidate[i - 1] : previous, paper))) order = candidate;
    }
    decks.push(Object.freeze(order));
  }
  return decks[block];
}

export function paperFor(letter, scheme = PAPER_SCHEME) {
  const number = letter?.letterNumber;
  if (scheme === 'none' || !Number.isSafeInteger(number) || number < 1) return null;
  if (scheme === 'deck10') return deck(Math.floor((number - 1) / 10))[(number - 1) % 10];
  if (scheme === 'hash10') return numberHash(number) % 10;
  if (scheme === 'hash6') return numberHash(number) % 6;
  if (scheme === 'number6') return number % 6;
  if (scheme === 'number5') return [0, 1, 2, 4, 5][number % 5];
  if (scheme === 'day6') return typeof letter.dayKey === 'string' && letter.dayKey
    ? dayHash(letter.dayKey) % 6 : null;
  throw new RangeError(`Unknown paper scheme: ${scheme}`);
}

const WIDTH = 1080;
const MARGIN = 96;
const FORMATS = Object.freeze({
  post: Object.freeze({ height: 1350, marginY: MARGIN }),
  story: Object.freeze({ height: 1920, marginY: 250 }),
});
const LOGO_SIZE = 88;
const LOGO_TEXT_GAP = 24;

const STYLES = {
  numberLine: { fontSize: 38, lineHeight: 38, inset: 0, gap: 56 },
  salutation: { fontSize: 46, lineHeight: 74, inset: 14, gap: 26 },
  body: { fontSize: 46, lineHeight: 74, inset: 14, gap: 64 },
  dateLabel: { fontSize: 38, lineHeight: 56, inset: 9, gap: 0 },
  attribution: { fontSize: 36, lineHeight: 36, inset: 0, gap: 0 },
};

const RULE = Object.freeze({ height: 3, gapAfter: 24 });
const FOOTER = Object.freeze({ reserved: 96, painted: 60 });

const DEFAULT_CHUNKS = /\s+|\S+/gu;
const STAMP_CHUNKS = /[^\S\u00a0]+|[\S\u00a0]+/gu;
const STAMP_SEPARATOR = ' · ';

function graphemes(value) {
  if (typeof Intl.Segmenter === 'function') {
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)]
      .map(({ segment }) => segment);
  }
  return [...value];
}

function wrapSegment(segment, measure, width, role, chunkPattern = DEFAULT_CHUNKS) {
  if (segment === '') return [''];
  const chunks = segment.match(chunkPattern) || [];
  const lines = [];
  let line = '';

  function appendChunk(chunk) {
    if (measure(line + chunk, role) <= width) {
      line += chunk;
      return;
    }
    if (line) {
      lines.push(line);
      line = '';
    }
    if (measure(chunk, role) <= width) {
      line = chunk;
      return;
    }
    for (const cluster of graphemes(chunk)) {
      if (line && measure(line + cluster, role) > width) {
        lines.push(line);
        line = '';
      }
      line += cluster;
    }
  }

  for (const chunk of chunks) appendChunk(chunk);
  lines.push(line);
  return lines;
}

function layoutRole(value, role, measure, width, x, startY, chunkPattern, styles = STYLES) {
  const lines = [];
  let y = startY;
  const breaks = value.match(/\r\n|\r|\n/gu) || [];
  const segments = value.split(/\r\n|\r|\n/u);
  for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
    const wrapped = wrapSegment(segments[segmentIndex], (text, r) => measure(text, r, styles[r].fontSize),
      width, role, chunkPattern);
    for (let i = 0; i < wrapped.length; i += 1) {
      const last = i === wrapped.length - 1;
      lines.push({
        text: wrapped[i], x, y, role,
        breakAfter: last ? (segmentIndex < segments.length - 1 ? 'explicit' : 'none') : 'wrap',
        lineBreak: last ? (breaks[segmentIndex] ?? '') : '',
        continuation: i > 0,
        fontSize: styles[role].fontSize,
      });
      y += styles[role].lineHeight;
    }
  }
  return { lines, y };
}

function compose(parts, measure, styles, minHeight, marginY = MARGIN) {
  const contentWidth = WIDTH - MARGIN * 2;
  const lines = [];
  let y = 0;
  let reserved = 0;

  function place(laid, role) {
    lines.push(...laid.lines);
    const height = laid.lines.length * styles[role].lineHeight + styles[role].gap;
    y += height;
    reserved += height;
  }

  if (parts.numberLine != null && parts.numberLine !== '') {
    place(layoutRole(String(parts.numberLine), 'numberLine', measure, contentWidth, MARGIN, y, undefined, styles), 'numberLine');
  }
  for (const role of ['salutation', 'body']) {
    place(layoutRole(String(parts[role] ?? ''), role, measure, contentWidth, MARGIN, y, undefined, styles), role);
  }

  const rule = { x: MARGIN, y, width: contentWidth, height: RULE.height };
  y += RULE.height + RULE.gapAfter;
  reserved += RULE.height;

  const segments = String(parts.dateLabel ?? '').split(STAMP_SEPARATOR);
  for (const [segment, value] of segments.entries()) {
    const laid = layoutRole(value, 'dateLabel', measure, contentWidth, MARGIN, y, STAMP_CHUNKS, styles);
    for (const line of laid.lines) line.segment = segment;
    if (segment < segments.length - 1) {
      const last = laid.lines.at(-1);
      last.breakAfter = 'segment';
      last.lineBreak = STAMP_SEPARATOR;
    }
    place(laid, 'dateLabel');
  }
  y += FOOTER.painted;
  reserved += FOOTER.reserved;

  const attributionX = MARGIN + LOGO_SIZE + LOGO_TEXT_GAP;
  const attributionWidth = contentWidth - LOGO_SIZE - LOGO_TEXT_GAP;
  const attributionLines = parts.attribution == null ? [] : layoutRole(
    String(parts.attribution), 'attribution', measure, attributionWidth, attributionX, 0, undefined, styles,
  ).lines;
  const attributionHeight = attributionLines.length * styles.attribution.lineHeight;
  const footerHeight = Math.max(LOGO_SIZE, attributionHeight);
  reserved += footerHeight;

  const height = Math.max(minHeight, reserved + marginY * 2);
  const top = marginY + Math.max(0, (height - marginY * 2 - reserved) / 2);
  for (const line of lines) line.y += top + styles[line.role].inset;
  rule.y += top;
  const footerTop = top + y;
  const logo = {
    x: MARGIN,
    y: footerTop + (footerHeight - LOGO_SIZE) / 2,
    width: LOGO_SIZE,
    height: LOGO_SIZE,
  };
  const attributionTop = footerTop + (footerHeight - attributionHeight) / 2;
  for (const line of attributionLines) line.y += attributionTop;

  return {
    width: WIDTH,
    height,
    fits: reserved + marginY * 2 <= minHeight,
    scale: styles.body.fontSize / STYLES.body.fontSize,
    contentWidth,
    lines: [...lines, ...attributionLines],
    rule,
    logo,
  };
}

function scaledStyles(scale) {
  const scaled = (role, factor) => ({
    fontSize: STYLES[role].fontSize * factor,
    lineHeight: STYLES[role].lineHeight * factor,
    inset: STYLES[role].inset * factor,
    gap: STYLES[role].gap * factor,
  });
  const meta = Math.min(1, scale);
  return {
    numberLine: scaled('numberLine', meta), salutation: scaled('salutation', scale), body: scaled('body', scale),
    dateLabel: scaled('dateLabel', meta), attribution: scaled('attribution', meta),
  };
}

const FIT = Object.freeze({ minBody: 24, maxBody: 60, steps: 14 });

export function layoutLetterImage(parts, measure, opts = {}) {
  const format = FORMATS[opts.format] || FORMATS.post;
  const minHeight = opts.minHeight ?? format.height;
  const marginY = format.marginY;
  if (opts.fit === false) return compose(parts, measure, STYLES, minHeight, marginY);
  let lo = FIT.minBody / STYLES.body.fontSize;
  let hi = FIT.maxBody / STYLES.body.fontSize;
  const smallest = compose(parts, measure, scaledStyles(lo), minHeight, marginY);
  if (!smallest.fits) return smallest;
  for (let i = 0; i < FIT.steps; i += 1) {
    const mid = (lo + hi) / 2;
    if (compose(parts, measure, scaledStyles(mid), minHeight, marginY).fits) lo = mid;
    else hi = mid;
  }
  return compose(parts, measure, scaledStyles(lo), minHeight, marginY);
}

export const LETTER_IMAGE_STYLES = STYLES;

export { PNG_FAMILIES, PNG_INK, PNG_META };

const ROLE_FAMILY = {
  numberLine: 'sans', salutation: 'serif', body: 'serif', dateLabel: 'sans', attribution: 'sans',
};
export const PNG_PAPER_DEFAULT = Object.freeze({ ground: '#ffffff', rule: '#cccccc' });
export const PNG_PAPERS_DAY = Object.freeze([
  PNG_PAPER_DEFAULT,
  Object.freeze({ ground: '#ebf3ff', rule: '#c5deff' }),
  Object.freeze({ ground: '#e8f4f8', rule: '#c3dfe9' }),
  Object.freeze({ ground: '#eeefff', rule: '#cfd3f5' }),
  Object.freeze({ ground: '#eef0f2', rule: '#d3d8dc' }),
  Object.freeze({ ground: '#e3e8ee', rule: '#c3ccd6' }),
  Object.freeze({ ground: '#f9f9f9', rule: '#e5e5e5' }),
  Object.freeze({ ground: '#f1f1ef', rule: '#dcdcd8' }),
  Object.freeze({ ground: '#16191d', rule: '#2c3138', ink: '#e9e6e0', meta: '#9aa0a6' }),
  Object.freeze({ ground: '#00336b', rule: '#01458c', ink: '#ebf3ff', meta: '#aac7ee' }),
]);

export function pngPaper(letter, scheme) {
  const index = paperFor(letter, scheme);
  return index === null ? PNG_PAPER_DEFAULT : (PNG_PAPERS_DAY[index] ?? PNG_PAPER_DEFAULT);
}

function fontFor(role, families, fontSize = LETTER_IMAGE_STYLES[role].fontSize) {
  const family = families[ROLE_FAMILY[role]] || PNG_FAMILIES[ROLE_FAMILY[role]];
  return `400 ${fontSize}px ${family}`;
}

export function pngNumberLine(messages, letter) {
  return '';
}

export async function renderLetterPng(letter, {
  document, messages, attribution, families = PNG_FAMILIES, loadLogo: imageLoader, format = 'post',
} = {}) {
  const doc = document ?? globalThis.document;
  if (!doc) throw new Error('Document is required for PNG export');
  const canvas = doc.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is unavailable');

  const copy = messages ?? readMessages(doc);
  const parts = {
    numberLine: pngNumberLine(copy, letter),
    salutation: letter.salutation,
    body: copy.letter?.signoff ? `${letter.body}\n\n${copy.letter.signoff}` : letter.body,
    dateLabel: letter.dateLabel,
    attribution: attribution ?? copy.placeholders.imageAttribution,
  };
  const layout = layoutLetterImage(parts, (text, role, fontSize) => {
    ctx.font = fontFor(role, families, fontSize);
    return ctx.measureText(text).width;
  }, { format });
  canvas.width = layout.width;
  canvas.height = layout.height;
  const paper = pngPaper(letter);
  ctx.fillStyle = paper.ground;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textBaseline = 'top';
  for (const line of layout.lines) {
    ctx.font = fontFor(line.role, families, line.fontSize);
    ctx.fillStyle = line.role === 'salutation' || line.role === 'body' ? (paper.ink ?? PNG_INK) : (paper.meta ?? PNG_META);
    ctx.fillText(line.continuation ? line.text.replace(/^\s+/u, '') : line.text, line.x, line.y);
  }
  ctx.fillStyle = paper.rule;
  ctx.fillRect(layout.rule.x, layout.rule.y, layout.rule.width, layout.rule.height);

  try {
    const logo = await (imageLoader ? imageLoader(doc) : loadLogo(doc));
    if (logo) ctx.drawImage(logo, layout.logo.x, layout.logo.y, layout.logo.width, layout.logo.height);
  } catch {
  }
  return canvasBlob(canvas);
}

export const PNG_TIMEOUT_MS = 15000;
const STATUS_DELAY_MS = 100;
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
const openDialogs = new WeakMap();

function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function mountFor(document, trigger) {
  return trigger?.closest?.('.d2040') || document.getElementById('dear-2040') || document.body;
}

export function openKeepCopy(document, {
  letter, messages: given = null, trigger = null, share, png, navigator, saveLabel = null,
  setTimeout: setTimer, clearTimeout: clearTimer, timeoutMs = PNG_TIMEOUT_MS,
} = {}) {
  const messages = given || readMessages(document);
  if (!share) throw new TypeError('Keep a copy needs share actions');
  if (typeof png !== 'function') throw new TypeError('Keep a copy needs the PNG renderer');
  openDialogs.get(document)?.dismiss(false);

  const view = document.defaultView || globalThis;
  const later = setTimer || ((fn, ms) => view.setTimeout(fn, ms));
  const cancel = clearTimer || (id => view.clearTimeout(id));
  const root = mountFor(document, trigger);
  const announcer = root.querySelector('#d40-announce');

  const dialog = element(document, 'dialog', 'd40-dlg');
  dialog.setAttribute('aria-labelledby', 'd40-dlg-lbl');
  const label = element(document, 'p', 'd40-dlg-lbl sr-only',
    pngNumberLine(messages, letter) || messages.actions.keepCopy);
  label.id = 'd40-dlg-lbl';
  const slot = element(document, 'div', 'd40-dlg-slot');
  slot.id = 'd40-dlg-slot';
  slot.appendChild(element(document, 'div', 'd40-dlg-wait', messages.placeholders.loading));
  const row = element(document, 'div', 'd40-dlg-row');
  const saveText = saveLabel || messages.actions.saveImage;
  const save = element(document, 'button', 'd40-save', `${saveText} (4:5)`);
  save.type = 'button';
  save.id = 'd40-save';
  save.setAttribute('aria-disabled', 'true');
  const saveStory = element(document, 'button', 'd40-save', `${saveText} (9:16)`);
  saveStory.type = 'button';
  saveStory.id = 'd40-save-story';
  saveStory.setAttribute('aria-disabled', 'true');
  const closer = element(document, 'button', 'd40-close', messages.actions.close);
  closer.type = 'button';
  closer.id = 'd40-close';
  row.append(save, saveStory, closer);
  const status = element(document, 'p', 'd40-dlg-status');
  status.id = 'd40-dlg-status';
  status.setAttribute('role', 'status');
  dialog.append(label, slot, row, status);
  root.insertBefore(dialog, announcer?.parentNode === root ? announcer : null);

  let phase = 'wait';
  let blob = null;
  let storyBlob = null;
  let objectUrl = null;
  let actions = null;
  let ownActions = false;
  let statusRevision = 0;
  const inerted = [];

  let modal = false;
  if (typeof dialog.showModal === 'function') {
    try {
      dialog.showModal();
      modal = true;
    } catch {
      modal = false;
    }
  }
  if (!modal) {
    dialog.setAttribute('open', '');
    for (const child of root.children) {
      if (child === dialog || child === announcer || child.hasAttribute('inert')) continue;
      child.setAttribute('inert', '');
      inerted.push(child);
    }
  }
  save.focus();

  function shareActions() {
    if (!actions) {
      ownActions = typeof share === 'function';
      actions = ownActions
        ? share({
          letter, messages, document, navigator: navigator ?? view.navigator,
          fallbackAfter: row, announce: () => {}, setTimeout: later, clearTimeout: cancel,
        })
        : share;
    }
    return actions;
  }

  function say(text, { quiet = false } = {}) {
    const revision = ++statusRevision;
    status.textContent = '';
    later(() => {
      if (phase !== 'closed' && revision === statusRevision) {
        status.replaceChildren(quiet ? element(document, 'span', 'sr-only', text) : text);
      }
    }, STATUS_DELAY_MS);
  }

  function toCopy() {
    if (phase === 'closed') return;
    phase = 'copy';
    blob = null;
    storyBlob = null;
    saveStory.hidden = true;
    slot.replaceChildren(element(document, 'p', 'd40-dlg-fail', messages.result.copyFailed));
    save.textContent = messages.actions.copy;
    save.setAttribute('aria-disabled', 'false');
    say(messages.result.copyFailed, { quiet: true });
  }

  function ready(result) {
    if (phase !== 'wait') return;
    try {
      if (!result || typeof result.type !== 'string') throw new Error('No image');
      objectUrl = view.URL.createObjectURL(result);
    } catch {
      toCopy();
      return;
    }
    blob = result;
    const image = element(document, 'img');
    image.alt = letter.canonicalText;
    image.src = objectUrl;
    slot.replaceChildren(image);
    save.setAttribute('aria-disabled', 'false');
    phase = 'ready';
  }

  const timer = later(() => {
    if (phase === 'wait') toCopy();
  }, timeoutMs);
  Promise.resolve()
    .then(() => png(letter, { document, messages }))
    .then(ready, () => {
      if (phase === 'wait') toCopy();
    });
  Promise.resolve()
    .then(() => png(letter, { document, messages, format: 'story' }))
    .then((result) => {
      if (phase === 'closed' || phase === 'copy') return;
      if (!result || typeof result.type !== 'string') throw new Error('No image');
      storyBlob = result;
      saveStory.setAttribute('aria-disabled', 'false');
    })
    .catch(() => { if (phase !== 'closed') saveStory.hidden = true; });

  function onSave() {
    if (phase === 'closed' || save.getAttribute('aria-disabled') === 'true') return;
    if (phase === 'copy') {
      statusRevision += 1;
      status.textContent = '';
      Promise.resolve()
        .then(() => shareActions().copyText())
        .then(copied => {
          if (copied !== false) say(messages.placeholders.copied);
        }, () => {});
      return;
    }
    if (phase !== 'ready') return;
    saveCard(save, blob);
  }

  function onSaveStory() {
    if (phase !== 'ready' || !storyBlob || saveStory.getAttribute('aria-disabled') === 'true') return;
    saveCard(saveStory, storyBlob, imageFilename(letter, 'story'));
  }

  function saveCard(button, card, name) {
    button.setAttribute('aria-disabled', 'true');
    let outcome;
    try {
      outcome = name ? shareActions().saveImage(card, name) : shareActions().saveImage(card);
    } catch {
      outcome = { ok: false };
    }
    Promise.resolve(outcome).then(result => {
      if (phase !== 'ready') return;
      button.setAttribute('aria-disabled', 'false');
      if (result?.ok === false) toCopy();
      else if (result?.method === 'download') say(messages.placeholders.imageSaved);
    }, () => {
      if (phase === 'ready') toCopy();
    });
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss(true);
      return;
    }
    if (event.key !== 'Tab') return;
    const stops = [...dialog.querySelectorAll(FOCUSABLE)]
      .filter(node => !node.hidden && !node.closest('[hidden]'));
    if (stops.length === 0) return;
    event.preventDefault();
    const index = stops.indexOf(document.activeElement);
    const step = event.shiftKey ? -1 : 1;
    const next = index === -1 ? (event.shiftKey ? stops.length - 1 : 0)
      : (index + step + stops.length) % stops.length;
    stops[next].focus();
  }

  function onCancel(event) {
    event.preventDefault();
    dismiss(true);
  }

  save.addEventListener('click', onSave);
  saveStory.addEventListener('click', onSaveStory);
  closer.addEventListener('click', () => dismiss(true));
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    const inside = event.clientX >= box.left && event.clientX <= box.right &&
      event.clientY >= box.top && event.clientY <= box.bottom;
    if (!inside) dismiss(true);
  });
  dialog.addEventListener('keydown', onKeydown);
  dialog.addEventListener('cancel', onCancel);
  dialog.addEventListener('close', () => dismiss(true));

  function dismiss(restoreFocus) {
    if (phase === 'closed') return;
    phase = 'closed';
    cancel(timer);
    if (modal && dialog.open && typeof dialog.close === 'function') {
      try {
        dialog.close();
      } catch {
      }
    }
    dialog.remove();
    for (const node of inerted) node.removeAttribute('inert');
    if (objectUrl) {
      try {
        view.URL.revokeObjectURL(objectUrl);
      } catch {
      }
      objectUrl = null;
    }
    blob = null;
    if (ownActions) actions?.destroy?.();
    if (openDialogs.get(document) === controller) openDialogs.delete(document);
    if (restoreFocus && trigger?.isConnected) trigger.focus();
  }

  const controller = {
    dismiss,
    close() {
      dismiss(true);
    },
    closeForTakedown() {
      if (phase === 'closed') return false;
      const hadFocus = dialog.contains(document.activeElement);
      dismiss(false);
      return hadFocus;
    },
  };
  openDialogs.set(document, controller);
  return { close: controller.close, closeForTakedown: controller.closeForTakedown };
}
