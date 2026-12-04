import { fillTokens as fill, formatCount, createApiAdapter } from '../collect/kit.js';
import { writeInBand } from './shared.js';

export const SCHEMA_VERSION = 2;
export const HOLD_MS = 220;
export const BOUNCE_MS = 400;

export { fill, formatCount };

export function asTyped(raw) {
  return String(raw ?? '').trim();
}

export function usedChars(text) {
  return [...String(text ?? '').trim()].length;
}

export function dateLabel(iso, months) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''));
  if (!parts || !Array.isArray(months)) return '';
  const month = months[Number(parts[2]) - 1];
  return month ? `${month} ${Number(parts[3])}, ${parts[1]}` : '';
}

export function slotIndex(slots, id) {
  return slots.findIndex(slot => slot.id === id);
}

export function optionsFor(edition, answers, i) {
  const slot = edition.slots[i];
  if (!slot) return [];
  if (slot.list) return edition.lists[slot.list] || [];
  return answers[slotIndex(edition.slots, slot.from)]?.next || [];
}

export function reaches(slots, j, i) {
  let k = j;
  const seen = new Set();
  while (slots[k]?.from && !seen.has(k)) {
    seen.add(k);
    k = slotIndex(slots, slots[k].from);
    if (k === i) return true;
  }
  return false;
}

export function applyPick(edition, answers, i, word) {
  const next = answers.slice();
  const old = next[i];
  next[i] = word;
  if (old?.id !== word?.id) {
    edition.slots.forEach((slot, j) => {
      if (j > i && reaches(edition.slots, j, i)) next[j] = null;
    });
  }
  return next;
}

export function matchSlots(edition) {
  return edition.slots.filter(slot => slot.match === true);
}

export function filterSlot(edition) {
  const slots = matchSlots(edition);
  return slots[slots.length - 1] || null;
}

export function matchKey(edition, answers) {
  const slots = matchSlots(edition);
  if (!slots.length) return null;
  const ids = slots.map(slot => answers[slotIndex(edition.slots, slot.id)]?.id);
  return ids.every(Boolean) ? ids.join('|') : null;
}

export function endingProblem(edition, ending) {
  const used = usedChars(ending);
  if (used < 1) return 'empty';
  if (used > edition.ending.limit) return 'over';
  return '';
}

export function endingScreen(edition) {
  return edition.slots.length + 1;
}

export function readbackScreen(edition) {
  return edition.slots.length + 2;
}

export function firstOpen(edition, answers, ending) {
  const empty = answers.indexOf(null);
  if (empty >= 0) return empty + 1;
  return endingProblem(edition, ending) ? endingScreen(edition) : readbackScreen(edition);
}

export function promptParts(text, edition, answers) {
  return String(text ?? '').split(/\{([^{}]+)\}/).map((part, j) => (j % 2
    ? { word: answers[slotIndex(edition.slots, part)]?.label ?? '' }
    : { text: part }));
}

export function submission(edition, answers, ending, termsHash) {
  const value = {
    schemaVersion: SCHEMA_VERSION,
    editionId: edition.edition,
    choices: Object.fromEntries(edition.slots.map((slot, i) => [slot.id, answers[i]?.id])),
    ending: String(ending ?? ''),
  };
  if (typeof termsHash === 'string' && termsHash) value.termsHash = termsHash;
  return value;
}


export function rowFromLetter(letter) {
  if (!letter || typeof letter !== 'object' || !Array.isArray(letter.choices)) return null;
  return {
    id: typeof letter.id === 'string' ? letter.id : '',
    n: Number.isSafeInteger(letter.letterNumber) ? letter.letterNumber : null,
    d: typeof letter.dayKey === 'string' ? letter.dayKey : '',
    ending: typeof letter.ending === 'string' ? letter.ending : '',
    choices: letter.choices.filter(choice => choice && typeof choice.label === 'string'),
    frame: Array.isArray(letter.frame) ? letter.frame : null,
    url: typeof letter.url === 'string' ? letter.url : '',
  };
}

export function ownRow(edition, answers, ending, letter = null) {
  return {
    id: letter?.id || '',
    n: Number.isSafeInteger(letter?.letterNumber) ? letter.letterNumber : null,
    d: letter?.dayKey || '',
    ending: String(ending ?? ''),
    choices: edition.slots.map((slot, i) => ({ slot: slot.id, id: answers[i]?.id, label: answers[i]?.label ?? '' })),
    frame: null,
    url: letter?.url || '',
    own: true,
  };
}

function frameOf(row, edition) {
  const frame = row.frame;
  if (Array.isArray(frame) && frame.length === row.choices.length + 1 && frame.every(part => typeof part === 'string')) return frame;
  return edition.frame;
}

export function runsOf(row, edition) {
  const frame = frameOf(row, edition);
  const runs = [];
  row.choices.forEach((choice, i) => runs.push({ kind: 'frame', text: frame[i] ?? '' }, { kind: 'word', text: choice.label }));
  runs.push({ kind: 'frame', text: frame[row.choices.length] ?? '' }, { kind: 'ending', text: asTyped(row.ending) });
  return runs;
}

export function textOf(row, edition) {
  return runsOf(row, edition).map(run => run.text).join('').trimEnd();
}

export function stampOf(row, copy, onWall) {
  const template = row.own && onWall ? copy.stampOwn : copy.stamp;
  return fill(template, { n: row.n === null || row.n === undefined ? '' : formatCount(row.n), date: dateLabel(row.d, copy.months) });
}

export function filterWord(row, slot) {
  if (!slot) return '';
  return row.choices.find(choice => choice.slot === slot.id)?.id || '';
}

export function wordsOfSlot(edition, slot) {
  if (!slot) return [];
  if (slot.list) return edition.lists[slot.list] || [];
  const seen = new Map();
  const from = edition.slots[slotIndex(edition.slots, slot.from)];
  wordsOfSlot(edition, from).forEach(word => (word.next || []).forEach(next => seen.set(next.id, next)));
  return [...seen.values()];
}

export function similarOf(edition, counts, answers, includesOwn = true) {
  const key = matchKey(edition, answers);
  if (key === null || !counts || typeof counts !== 'object') return null;
  const own = includesOwn === true ? 1 : 0;
  const added = includesOwn === false ? 1 : 0;
  const total = (Number.isSafeInteger(counts.total) ? counts.total : 0) + added;
  const n = Math.max(0, (Number(counts.matches?.[key]) || 0) - own);
  const slots = matchSlots(edition);
  const words = slots.map(slot => answers[slotIndex(edition.slots, slot.id)]);
  const vars = { n: formatCount(n), others: formatCount(Math.max(0, total - 1)), total: formatCount(total) };
  words.forEach((word, i) => { vars[i + 1] = word.label; });
  const heading = fill(n === 0 ? edition.similar.none : (n === 1 ? edition.similar.one : edition.similar.many), vars);
  const sub = fill(n === 0 ? edition.copy.similarSubNone : edition.copy.similarSubSome, vars);
  const rows = slots.map((slot, m) => {
    const count = (Number(counts.slots?.[slot.id]?.[words[m].id]) || 0) + added;
    return { label: slot.label ?? '', word: words[m].label, count, total, text: fill(edition.copy.slotCount, { count: formatCount(count), total: formatCount(total) }) };
  });
  return { key, n, total, heading, sub, rows };
}


export function publishOutcome(response) {
  const status = Number(response?.status) || 0;
  const letter = response?.data?.letter;
  if ((status === 201 || status === 200) && response?.ok && typeof letter?.id === 'string' && letter.id) return { kind: 'success', letter };
  if (status === 409 && response?.error === 'COLLECTION_CLOSED') return { kind: 'closed' };
  if (status === 422) {
    const errors = response?.data?.details?.errors;
    const ending = Array.isArray(errors) ? errors.find(error => error?.field === 'ending') : null;
    if (ending?.code === 'TOO_LONG') return { kind: 'over' };
    if (ending) return { kind: 'empty' };
  }
  return { kind: 'retry' };
}

export function pulsePhase(result) {
  if (!result) return null;
  if ((result.status === 503 && result.error === 'OFFLINE') || result.data?.mode === 'offline') return 'paused';
  if (!result.ok || !result.data) return null;
  if (result.data.closed === true) return 'closed';
  if (result.data.closed === false) return 'open';
  return null;
}

export function editionProblem(edition) {
  if (!edition || typeof edition !== 'object' || !Array.isArray(edition.slots) || !edition.lists || !edition.ending) return 'shape';
  if (!Array.isArray(edition.frame) || edition.frame.length !== edition.slots.length + 1) return 'frame';
  const tokensOk = (text, before) => [...String(text).matchAll(/\{([^{}]*)\}/g)].every(match => before.includes(match[1]));
  const seen = [];
  for (const slot of edition.slots) {
    if (!slot || typeof slot.id !== 'string' || !slot.id) return 'slot';
    if (Boolean(slot.list) === Boolean(slot.from)) return 'slot';
    if (slot.list && !Array.isArray(edition.lists[slot.list])) return 'slot';
    if (slot.from && !seen.includes(slot.from)) return 'slot';
    if (typeof slot.prompt !== 'string' || !slot.prompt.trim()) return 'prompt';
    if (!tokensOk(slot.prompt, seen)) return 'token';
    seen.push(slot.id);
  }
  if (typeof edition.ending.prompt !== 'string' || !edition.ending.prompt.trim()) return 'prompt';
  if (!tokensOk(edition.ending.prompt, seen)) return 'token';
  if (!Number.isInteger(edition.ending.limit) || edition.ending.limit < 1) return 'limit';
  return '';
}

export function countsIncludeOwn(counts, letterNumber) {
  if (!counts || !Number.isSafeInteger(counts.maxLetterNumber) || !Number.isSafeInteger(letterNumber)) return null;
  return counts.maxLetterNumber >= letterNumber;
}

export function readJson(document, id) {
  try {
    return JSON.parse(document.getElementById(id)?.textContent || 'null');
  } catch {
    return null;
  }
}

export function make(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function bandOf(row) {
  return Number.isSafeInteger(row?.n) ? writeInBand(row.n) : 0;
}

export function paint(document, host, runs, band = 0) {
  host.replaceChildren(...runs.map(run => {
    if (run.kind === 'word') return make(document, 'b', 'os-word', run.text);
    const node = make(document, 'span', run.kind === 'frame' ? 'os-frame' : 'os-ending', run.text);
    if (run.kind === 'ending') node.dataset.band = String(band);
    return node;
  }));
}

export function createAdapter(win, config) {
  return createApiAdapter({
    baseUrl: config?.apiBase || '',
    fetchImpl: typeof win.fetch === 'function' ? win.fetch.bind(win) : undefined,
    early: [].concat(win.collectEarly || [], win.osEarly || []),
    setTimeoutImpl: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeoutImpl: id => win.clearTimeout(id),
  });
}

export function justKey(editionId) {
  return `oneSentence:${editionId}:just`;
}

export function createOwnStore(win, editionId) {
  const key = `oneSentence:${editionId}:own`;
  let storage = null;
  try { storage = win.localStorage; } catch { storage = null; }
  const read = () => {
    try {
      const value = JSON.parse(storage?.getItem(key) || '[]');
      return Array.isArray(value) ? value.filter(id => typeof id === 'string') : [];
    } catch {
      return [];
    }
  };
  const memory = new Set(read());
  return {
    key,
    has: id => Boolean(id) && memory.has(id),
    add(id) {
      if (!id) return;
      memory.add(id);
      try { storage?.setItem(key, JSON.stringify([...memory].slice(-50))); } catch { }
    },
  };
}

export function createPrinter({ window: win, document, edition, load = () => import('../letterhead.js') }) {
  const bound = new Map();
  let module = null;
  let asked = false;
  function arm(button) {
    const row = bound.get(button);
    button.disabled = !(module && row && module.dateline(row.d));
  }
  function request() {
    if (asked) return;
    asked = true;
    const run = () => Promise.resolve().then(load).then(loaded => {
      if (typeof loaded?.printSheets !== 'function' || typeof loaded?.dateline !== 'function') return;
      module = loaded;
      for (const button of bound.keys()) {
        if (button.isConnected) arm(button);
        else bound.delete(button);
      }
    }, () => {});
    if (typeof win.requestIdleCallback === 'function') win.requestIdleCallback(run, { timeout: 2000 });
    else win.setTimeout(run, 200);
  }
  function print(row) {
    if (!module || !module.dateline(row.d)) return false;
    return module.printSheets({ kind: 'broadside', label: `${edition.title} · ${edition.edition}`, dayKey: row.d, text: textOf(row, edition) }, { document, window: win });
  }
  return {
    bind(button, row) {
      bound.set(button, row);
      button.disabled = true;
      arm(button);
      request();
    },
    print,
    get ready() { return Boolean(module); },
  };
}

export function createSheets({ document, template, edition, onShare, printer, printable = () => false }) {
  const copy = edition.copy;
  return function sheetFor(row, tilt, onWall) {
    const li = template.content.firstElementChild.cloneNode(true);
    li.dataset.tilt = String(tilt);
    if (row.n !== null && row.n !== undefined) li.dataset.n = String(row.n);
    if (row.id) li.dataset.id = row.id;
    li.tabIndex = -1;
    paint(document, li.querySelector('[data-slot="sentence"]'), runsOf(row, edition), bandOf(row));
    li.querySelector('[data-slot="stamp"]').textContent = stampOf(row, copy, onWall);
    const share = li.querySelector('.d40-shareicon');
    share.setAttribute('aria-label', copy.shareLabel);
    share.title = copy.shareLabel;
    share.addEventListener('click', () => onShare(row, share));
    const print = li.querySelector('.d40-printicon');
    if (!printable(row)) {
      print.remove();
      return li;
    }
    print.setAttribute('aria-label', copy.print);
    print.title = copy.print;
    print.addEventListener('click', () => printer.print(row));
    printer.bind(print, row);
    return li;
  };
}

export function createDialog({ document, edition, load = () => import('./share.js') }) {
  const copy = edition.copy;
  let dialog = null;
  let loading = null;
  let request = 0;
  let shown = null;
  const withdrawn = new Set();
  function itemOf(row, trigger) {
    return {
      runs: runsOf(row, edition),
      trigger,
      url: row.url,
      title: edition.title,
      text: textOf(row, edition),
      stamp: stampOf(row, copy, false),
      fileStem: `one-sentence-${edition.edition}-${row.n ?? 'sentence'}`,
      band: bandOf(row),
    };
  }
  function failed(trigger) {
    const host = trigger?.closest('.d40-sheet') || trigger?.parentElement;
    if (!host || host.querySelector('.os-share-failed')) return;
    const note = make(document, 'p', 'os-share-failed', document.querySelector('[data-msg="share.unavailable"]')?.textContent ?? '');
    note.setAttribute('role', 'status');
    host.append(note);
  }
  return {
    async open(row, trigger) {
      if (row.id && withdrawn.has(row.id)) return;
      request += 1;
      shown = row.id ?? null;
      const mine = request;
      const wanted = () => mine === request && (!trigger || trigger.isConnected);
      if (!dialog) {
        loading ??= Promise.resolve().then(load).then(({ createShareDialog }) => createShareDialog(document));
        try {
          dialog = await loading;
        } catch {
          loading = null;
          if (wanted()) failed(trigger);
          return;
        }
      }
      if (wanted()) dialog.open(itemOf(row, trigger));
    },
    withdraw(id) {
      if (!id) return;
      withdrawn.add(id);
      if (shown !== id) return;
      request += 1;
      shown = null;
      const element = document.getElementById('os-dlg');
      if (element?.open) element.close();
    },
  };
}
