import {
  PNG_FAMILIES as FAMILIES,
  PNG_INK as INK,
  PNG_META as META,
  canvasBlob,
  loadLogo,
  downloadBlob,
  nativeShare as shareNatively,
  writeClipboard,
} from '../collect/share.js';

const WIDTH = 1080;
const MARGIN = 96;
const FORMATS = Object.freeze({
  post: Object.freeze({ height: 1350, marginY: MARGIN }),
  story: Object.freeze({ height: 1920, marginY: 250 }),
});
const LOGO_SIZE = 88;
const LOGO_TEXT_GAP = 24;
const RULE = Object.freeze({ height: 3, gapAfter: 24 });
const FOOTER_GAP = 72;
const FIT = Object.freeze({ minBody: 24, maxBody: 60, steps: 14 });
const STYLES = Object.freeze({
  title: Object.freeze({ fontSize: 34, lineHeight: 46, gap: 44 }),
  body: Object.freeze({ fontSize: 46, lineHeight: 74, gap: 64 }),
  stamp: Object.freeze({ fontSize: 34, lineHeight: 50, gap: 0 }),
  attribution: Object.freeze({ fontSize: 34, lineHeight: 42, gap: 0 }),
});

const PIECES = /\r\n|\r|\n|[^\S\r\n]+|\S+/gu;

function graphemes(value) {
  if (typeof Intl.Segmenter === 'function') {
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)]
      .map(({ segment }) => segment);
  }
  return [...value];
}

export function atomsOf(runs) {
  const atoms = [];
  let open = null;
  const close = () => {
    if (open) atoms.push(open);
    open = null;
  };
  for (const run of runs) {
    for (const piece of String(run.text ?? '').match(PIECES) || []) {
      if (/^[\r\n]/u.test(piece)) {
        close();
        atoms.push({ lineBreak: true, fragments: [] });
      } else if (/^\s/u.test(piece)) {
        close();
      } else {
        open = open || { lineBreak: false, fragments: [] };
        open.fragments.push({ text: piece, kind: run.kind });
      }
    }
  }
  close();
  return atoms;
}

function widthOf(fragments, measure, fontSize) {
  return fragments.reduce((sum, fragment) => sum + measure(fragment.text, fragment.kind, fontSize), 0);
}

function splitAtom(atom, measure, fontSize, width) {
  const pieces = [];
  let line = [];
  let used = 0;
  for (const fragment of atom.fragments) {
    for (const cluster of graphemes(fragment.text)) {
      const size = measure(cluster, fragment.kind, fontSize);
      if (line.length && used + size > width) {
        pieces.push(line);
        line = [];
        used = 0;
      }
      const last = line[line.length - 1];
      if (last?.kind === fragment.kind) last.text += cluster;
      else line.push({ text: cluster, kind: fragment.kind });
      used += size;
    }
  }
  if (line.length) pieces.push(line);
  return pieces;
}

export function wrapRuns(runs, measure, fontSize, width) {
  const lines = [];
  const space = measure(' ', 'frame', fontSize);
  let line = [];
  let used = 0;
  const flush = () => {
    lines.push(line);
    line = [];
    used = 0;
  };
  const place = (fragments, size) => {
    const gap = line.length ? space : 0;
    let x = used + gap;
    fragments.forEach((fragment, index) => {
      line.push({ ...fragment, x, spaced: index === 0 && gap > 0 });
      x += measure(fragment.text, fragment.kind, fontSize);
    });
    used += gap + size;
  };
  for (const atom of atomsOf(runs)) {
    if (atom.lineBreak) {
      flush();
      continue;
    }
    const size = widthOf(atom.fragments, measure, fontSize);
    if (line.length && used + space + size > width) flush();
    if (size <= width) {
      place(atom.fragments, size);
      continue;
    }
    for (const piece of splitAtom(atom, measure, fontSize, width)) {
      if (line.length) flush();
      place(piece, widthOf(piece, measure, fontSize));
    }
  }
  if (line.length) flush();
  return lines;
}

function scaled(style, factor) {
  return {
    fontSize: style.fontSize * factor,
    lineHeight: style.lineHeight * factor,
    gap: style.gap * factor,
  };
}

function compose(parts, measure, scale, height, marginY) {
  const contentWidth = WIDTH - MARGIN * 2;
  const meta = Math.min(1, scale);
  const styles = {
    title: scaled(STYLES.title, meta),
    body: scaled(STYLES.body, scale),
    stamp: scaled(STYLES.stamp, meta),
    attribution: scaled(STYLES.attribution, meta),
  };
  const plain = (text, kind) => wrapRuns([{ kind, text: String(text ?? '') }], measure, styles[kind].fontSize, contentWidth);
  const titleLines = parts.title ? plain(parts.title, 'title') : [];
  const bodyLines = wrapRuns(parts.runs, measure, styles.body.fontSize, contentWidth);
  const stampLines = parts.stamp ? plain(parts.stamp, 'stamp') : [];
  const attributionWidth = contentWidth - LOGO_SIZE - LOGO_TEXT_GAP;
  const attributionLines = parts.attribution
    ? wrapRuns([{ kind: 'attribution', text: String(parts.attribution) }], measure, styles.attribution.fontSize, attributionWidth)
    : [];

  const titleBlock = titleLines.length ? titleLines.length * styles.title.lineHeight + styles.title.gap : 0;
  const bodyBlock = bodyLines.length * styles.body.lineHeight + styles.body.gap;
  const stampBlock = stampLines.length * styles.stamp.lineHeight;
  const attributionBlock = attributionLines.length * styles.attribution.lineHeight;
  const footerBlock = Math.max(LOGO_SIZE, attributionBlock);
  const reserved = titleBlock + bodyBlock + RULE.height + RULE.gapAfter + stampBlock + FOOTER_GAP + footerBlock;
  const finalHeight = Math.max(height, Math.ceil(reserved + marginY * 2));
  let y = marginY + Math.max(0, (finalHeight - marginY * 2 - reserved) / 2);

  const lines = [];
  const lay = (rows, kind, x) => {
    const lineHeight = styles[kind].lineHeight;
    for (const row of rows) {
      lines.push({
        role: kind,
        y,
        lineHeight,
        fontSize: styles[kind].fontSize,
        fragments: row.map(fragment => ({ ...fragment, x: x + fragment.x })),
      });
      y += lineHeight;
    }
  };

  lay(titleLines, 'title', MARGIN);
  if (titleLines.length) y += styles.title.gap;
  lay(bodyLines, 'body', MARGIN);
  y += styles.body.gap;
  const rule = { x: MARGIN, y, width: contentWidth, height: RULE.height };
  y += RULE.height + RULE.gapAfter;
  lay(stampLines, 'stamp', MARGIN);
  y += FOOTER_GAP;
  const footerTop = y;
  const logo = { x: MARGIN, y: footerTop + (footerBlock - LOGO_SIZE) / 2, width: LOGO_SIZE, height: LOGO_SIZE };
  y = footerTop + (footerBlock - attributionBlock) / 2;
  lay(attributionLines, 'attribution', MARGIN + LOGO_SIZE + LOGO_TEXT_GAP);

  return {
    width: WIDTH,
    height: finalHeight,
    marginY,
    contentWidth,
    fits: reserved + marginY * 2 <= height,
    bodyFontSize: styles.body.fontSize,
    lines,
    rule,
    logo,
  };
}

export function layoutSentenceImage(parts, measure, { format = 'post' } = {}) {
  const { height, marginY } = FORMATS[format] || FORMATS.post;
  const base = STYLES.body.fontSize;
  let low = FIT.minBody / base;
  let high = FIT.maxBody / base;
  const smallest = compose(parts, measure, low, height, marginY);
  if (!smallest.fits) return smallest;
  for (let step = 0; step < FIT.steps; step += 1) {
    const middle = (low + high) / 2;
    if (compose(parts, measure, middle, height, marginY).fits) low = middle;
    else high = middle;
  }
  return compose(parts, measure, low, height, marginY);
}

export function bodyWords(layout) {
  return layout.lines
    .filter(line => line.role === 'body')
    .map(line => line.fragments.map(fragment => (fragment.spaced ? ' ' : '') + fragment.text).join(''))
    .join(' ');
}

const FADED = '#5c5c5c';
const PAPER = '#ffffff';
const RULE_COLOR = '#cccccc';
const BANDS = Object.freeze(['#ebf3ff', '#c5deff', '#e3e8ee', '#c3ccd6']);
const BAND_PAD_EM = 0.15;
const FONT_BY_KIND = Object.freeze({
  frame: { weight: 400, family: FAMILIES.serif, color: FADED },
  word: { weight: 700, family: FAMILIES.serif, color: INK },
  ending: { weight: 700, family: FAMILIES.serif, color: INK },
  title: { weight: 600, family: FAMILIES.sans, color: META },
  stamp: { weight: 400, family: FAMILIES.sans, color: META },
  attribution: { weight: 400, family: FAMILIES.sans, color: META },
});

function fontFor(kind, fontSize) {
  const { weight, family } = FONT_BY_KIND[kind];
  return `${weight} ${fontSize}px ${family}`;
}

function drawBands(context, layout, color) {
  context.fillStyle = color;
  for (const line of layout.lines) {
    const ends = line.fragments.filter(fragment => fragment.kind === 'ending' && fragment.text.trim());
    if (!ends.length) continue;
    const size = line.fontSize;
    context.font = fontFor('ending', size);
    const first = ends[0];
    const last = ends[ends.length - 1];
    const lead = first.text.length - first.text.trimStart().length;
    const left = first.x + context.measureText(first.text.slice(0, lead)).width;
    const right = last.x + context.measureText(last.text.trimEnd()).width;
    const metrics = context.measureText(ends.map(fragment => fragment.text).join(''));
    const ascent = metrics.fontBoundingBoxAscent ?? 0;
    const descent = metrics.fontBoundingBoxDescent ?? size;
    const top = line.y + (line.lineHeight - size) / 2;
    const pad = size * BAND_PAD_EM;
    context.fillRect(left - pad, top - ascent, right - left + pad * 2, ascent + descent);
  }
}

export function measureWith(context) {
  return (text, kind, fontSize) => {
    context.font = fontFor(kind, fontSize);
    return context.measureText(text).width;
  };
}

export async function renderSentencePng(parts, { document, format = 'post' }) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D context is unavailable');
  const layout = layoutSentenceImage(parts, measureWith(context), { format });
  canvas.width = layout.width;
  canvas.height = layout.height;
  context.fillStyle = PAPER;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.textBaseline = 'top';
  if (BANDS[parts.band]) drawBands(context, layout, BANDS[parts.band]);
  for (const line of layout.lines) {
    for (const fragment of line.fragments) {
      context.font = fontFor(fragment.kind, line.fontSize);
      context.fillStyle = FONT_BY_KIND[fragment.kind].color;
      context.fillText(fragment.text, fragment.x, line.y + (line.lineHeight - line.fontSize) / 2);
    }
  }
  context.fillStyle = RULE_COLOR;
  context.fillRect(layout.rule.x, layout.rule.y, layout.rule.width, layout.rule.height);
  const logo = await loadLogo(document);
  if (logo) context.drawImage(logo, layout.logo.x, layout.logo.y, layout.logo.width, layout.logo.height);
  return canvasBlob(canvas);
}

const STORY = 'story';
const POST = 'post';
const STEPS = Object.freeze({ ArrowDown: 1, ArrowUp: -1 });
const ROW = '.carousel-actions__option';

function textOf(document, name) {
  return document.querySelector(`[data-msg="${name}"]`)?.textContent ?? '';
}

function taggedUrl(permalink, network) {
  const url = new URL(permalink);
  url.searchParams.set('utm_source', network);
  url.searchParams.set('utm_medium', 'social');
  url.searchParams.set('utm_campaign', 'share');
  return url.href;
}

export function createShareDialog(document) {
  const view = document.defaultView;
  const dialog = document.getElementById('os-dlg');
  const head = dialog.querySelector('.os-dlg-head');
  const wait = document.getElementById('os-dlg-wait');
  const image = document.getElementById('os-dlg-image');
  const fail = document.getElementById('os-dlg-fail');
  const close = document.getElementById('os-close');
  const sharePill = document.getElementById('os-share-pill');
  const savePill = document.getElementById('os-save-pill');
  const shareMenu = document.getElementById('os-share-menu');
  const saveMenu = document.getElementById('os-save-menu');
  const save = document.getElementById('os-save');
  const saveStory = document.getElementById('os-save-story');
  const nativeShare = document.getElementById('os-share');
  const copyLink = document.getElementById('os-copy-link');
  const copyText = document.getElementById('os-copy-text');
  const status = document.getElementById('os-dlg-status');
  const manual = document.getElementById('os-dlg-manual');
  const manualBox = document.getElementById('os-dlg-box');
  const socialLinks = [...shareMenu.querySelectorAll('[data-social]')];
  const shareEntry = { pill: sharePill, menu: shareMenu, group: sharePill.parentElement };
  const saveEntry = { pill: savePill, menu: saveMenu, group: savePill.parentElement };
  const entries = [shareEntry, saveEntry];

  let current = null;
  let blobs = {};
  let objectUrl = null;
  let token = 0;
  let openEntry = null;
  let swallowCancel = false;
  let attempt = 0;
  const presses = new Map();

  if (typeof view.navigator.share !== 'function') nativeShare.remove();

  function say(text) {
    status.textContent = text;
  }

  function setReady(row, ready) {
    row.setAttribute('aria-disabled', ready ? 'false' : 'true');
  }

  function isReady(row) {
    return row.getAttribute('aria-disabled') !== 'true';
  }

  function rowsOf(entry) {
    return [...entry.menu.querySelectorAll(ROW)].filter(isReady);
  }

  function isOutside(event) {
    const box = dialog.getBoundingClientRect();
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
  }

  function placeOf(event) {
    if (isOutside(event)) return 'outside';
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (target && (openEntry?.menu.contains(target) || target.closest('.carousel-actions__pill, .os-dlg-close'))) return 'control';
    return 'inside';
  }

  function begin() {
    attempt += 1;
    return { token, attempt };
  }

  function isLatest(generation) {
    return generation.token === token && generation.attempt === attempt;
  }

  function fitMenu(entry) {
    const { menu } = entry;
    menu.style.maxHeight = '';
    menu.style.marginLeft = '';
    const room = dialog.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    const top = head.getBoundingClientRect().bottom;
    if (box.top < top) menu.style.maxHeight = `${Math.floor(box.bottom - top)}px`;
    const shift = Math.max(0, room.left - box.left) - Math.max(0, box.right - room.right);
    if (shift) menu.style.marginLeft = `${Math.round(shift)}px`;
  }

  function refit() {
    if (openEntry) fitMenu(openEntry);
  }

  function closeMenu(focusPill) {
    const entry = openEntry;
    if (!entry) return false;
    entry.menu.classList.remove('is-open');
    entry.menu.setAttribute('aria-hidden', 'true');
    entry.pill.setAttribute('aria-expanded', 'false');
    openEntry = null;
    if (focusPill) entry.pill.focus();
    return true;
  }

  function openMenu(entry, viaKeyboard) {
    closeMenu(false);
    entry.menu.classList.add('is-open');
    entry.menu.setAttribute('aria-hidden', 'false');
    entry.pill.setAttribute('aria-expanded', 'true');
    openEntry = entry;
    fitMenu(entry);
    if (viaKeyboard) (rowsOf(entry)[0] ?? entry.pill).focus();
    else entry.pill.focus();
  }

  function dropRow(row) {
    if (!row.isConnected) return;
    const focused = document.activeElement === row;
    const following = [...saveMenu.querySelectorAll(ROW)];
    const next = following[following.indexOf(row) + 1];
    row.remove();
    const empty = !saveMenu.querySelector(ROW);
    if (empty) {
      if (openEntry === saveEntry) closeMenu(false);
      saveEntry.group.hidden = true;
    }
    if (focused || (empty && document.activeElement === savePill)) {
      (next ?? (shareEntry.group.hidden ? close : sharePill)).focus();
    }
    refit();
  }

  function showPreview(block) {
    wait.hidden = block !== wait;
    image.hidden = block !== image;
    fail.hidden = block !== fail;
    refit();
  }

  function fillLinks(item) {
    const title = encodeURIComponent(document.title);
    for (const link of socialLinks) {
      const url = encodeURIComponent(taggedUrl(item.url, link.dataset.social));
      link.href = link.dataset.share.replace('{url}', url).replace('{title}', title);
    }
  }

  function reset() {
    closeMenu(false);
    blobs = {};
    say('');
    manual.hidden = true;
    manualBox.value = '';
    image.alt = '';
    image.removeAttribute('src');
    if (objectUrl) view.URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    saveMenu.replaceChildren(save, saveStory);
    saveEntry.group.hidden = false;
    setReady(save, false);
    setReady(saveStory, false);
    showPreview(wait);
  }

  function renderFormat(format, parts, mine) {
    return renderSentencePng(parts, { document, format }).then(blob => {
      if (mine !== token) return null;
      blobs[format] = blob;
      return blob;
    });
  }

  function renderBoth(item, mine) {
    const parts = { runs: item.runs, title: item.title, stamp: item.stamp, attribution: textOf(document, 'image.attribution'), band: item.band };
    renderFormat(POST, parts, mine).then(blob => {
      if (!blob) return;
      objectUrl = view.URL.createObjectURL(blob);
      image.alt = item.text;
      image.src = objectUrl;
      showPreview(image);
      setReady(save, true);
    }).catch(() => {
      if (mine !== token) return;
      showPreview(fail);
      dropRow(save);
      say(textOf(document, 'image.failed'));
    });
    renderFormat(STORY, parts, mine).then(blob => {
      if (blob) setReady(saveStory, true);
    }).catch(() => {
      if (mine === token) dropRow(saveStory);
    });
  }

  function open(item) {
    token += 1;
    current = item;
    reset();
    fillLinks(item);
    if (!dialog.open) dialog.showModal();
    close.focus();
    renderBoth(item, token);
  }

  function download(blob, name) {
    const result = downloadBlob(document, blob, name, { schedule: (fn, ms) => view.setTimeout(fn, ms) });
    if (result.ok) say(textOf(document, 'image.saved'));
  }

  function saveFormat(row, format) {
    if (!isReady(row) || !blobs[format] || !current) return;
    begin();
    closeMenu(true);
    download(blobs[format], format === STORY ? `${current.fileStem}-story.png` : `${current.fileStem}.png`);
  }

  function copy(text, confirmation) {
    const generation = begin();
    manual.hidden = true;
    writeClipboard(view.navigator, text).then(copied => {
      if (!isLatest(generation)) return;
      if (copied) {
        say(confirmation);
        return;
      }
      manualBox.value = text;
      manual.hidden = false;
      say(textOf(document, 'copy.manual'));
      manualBox.focus();
      manualBox.select();
    });
  }

  function controls() {
    return [close, ...entries.filter(entry => !entry.group.hidden).map(entry => entry.pill), ...(manual.hidden ? [] : [manualBox])];
  }

  for (const entry of entries) {
    entry.pill.addEventListener('click', event => {
      if (openEntry === entry) closeMenu(true);
      else openMenu(entry, event.detail === 0);
    });
  }
  save.addEventListener('click', () => saveFormat(save, POST));
  saveStory.addEventListener('click', () => saveFormat(saveStory, STORY));
  copyLink.addEventListener('click', () => {
    closeMenu(true);
    if (current) copy(current.url, textOf(document, 'copy.link'));
  });
  copyText.addEventListener('click', () => {
    closeMenu(true);
    if (current) copy(current.text, textOf(document, 'copy.text'));
  });
  nativeShare.addEventListener('click', () => {
    closeMenu(true);
    const item = current;
    if (!item) return;
    const generation = begin();
    shareNatively(view.navigator, { title: item.title, text: item.text, url: item.url }).then(result => {
      if (isLatest(generation) && !result.ok) copy(item.url, textOf(document, 'copy.link'));
    });
  });
  for (const link of socialLinks) {
    link.addEventListener('click', () => {
      closeMenu(true);
    });
  }
  close.addEventListener('click', () => dialog.close());

  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      swallowCancel = Boolean(openEntry);
      if (swallowCancel) {
        event.preventDefault();
        closeMenu(true);
      }
      return;
    }
    const entry = openEntry;
    if (!entry) return;
    const row = event.target.closest?.(ROW);
    const inMenu = Boolean(row) && entry.menu.contains(row);
    const step = STEPS[event.key];
    if (event.key === 'Tab') {
      const list = controls();
      const index = list.indexOf(inMenu ? entry.pill : event.target);
      if (index < 0) return;
      event.preventDefault();
      closeMenu(false);
      list[(index + (event.shiftKey ? -1 : 1) + list.length) % list.length].focus();
    } else if (step && (inMenu || event.target === entry.pill)) {
      event.preventDefault();
      const rows = rowsOf(entry);
      const next = inMenu ? rows[rows.indexOf(row) + step] : rows[0];
      next?.focus();
    } else if (event.key === ' ' && inMenu && row.tagName === 'A') {
      event.preventDefault();
      row.click();
    }
  });
  dialog.addEventListener('cancel', event => {
    if (swallowCancel || openEntry) {
      event.preventDefault();
      closeMenu(true);
    }
    swallowCancel = false;
  });
  dialog.addEventListener('pointerdown', event => {
    if (event.button === 0) presses.set(event.pointerId, placeOf(event));
    else presses.delete(event.pointerId);
  });
  dialog.addEventListener('pointerup', event => {
    const start = presses.get(event.pointerId);
    presses.delete(event.pointerId);
    if (!start) return;
    const end = placeOf(event);
    if (start === 'outside' && end === 'outside') {
      if (!closeMenu(true)) dialog.close();
    } else if (start === 'inside' && end === 'inside') {
      closeMenu(false);
    }
  });
  dialog.addEventListener('pointercancel', event => {
    presses.delete(event.pointerId);
  });
  dialog.addEventListener('dragstart', () => {
    presses.clear();
  });
  image.addEventListener('load', refit);
  if (typeof view.ResizeObserver === 'function') new view.ResizeObserver(refit).observe(dialog);
  dialog.addEventListener('close', () => {
    token += 1;
    presses.clear();
    swallowCancel = false;
    const trigger = current?.trigger;
    current = null;
    reset();
    if (trigger?.isConnected) trigger.focus();
  });

  return { open };
}
