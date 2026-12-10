import { startSky } from '../collect/base.js';
import { boot, scheduleClose } from '../collect/kit.js';
import { parseLinkedNumber } from './shared.js';
import { createAdapter, editionProblem, pulsePhase, readJson } from './live-shared.js';

export function mountLiveLanding(win = globalThis.window) {
  const document = win.document;
  const html = document.documentElement;
  const root = document.getElementById('one-sentence');
  const CONFIG = readJson(document, 'os-live-config') || {};
  const BROKEN = Boolean(editionProblem(readJson(document, 'os-edition')));
  if (!root) return null;
  const ALL_URL = typeof CONFIG.allUrl === 'string' && CONFIG.allUrl ? CONFIG.allUrl : new URL('all/', win.location.href).pathname;
  const linked = parseLinkedNumber(win.location.search);
  if (linked.kind === 'number' || win.location.hash === '#os-wall') {
    win.location.replace(linked.kind === 'number' ? `${ALL_URL}?n=${linked.n}` : ALL_URL);
    return { ready: Promise.resolve() };
  }
  const adapter = createAdapter(win, CONFIG);
  let closesAt = typeof CONFIG.closesAt === 'string' ? CONFIG.closesAt : null;
  let closeWatch = null;
  function applyPhase(phase, nextClose) {
    if (nextClose) closesAt = nextClose;
    const at = closesAt ? Date.parse(closesAt) : NaN;
    const settled = phase === 'unknown' && Number.isFinite(at) && Date.now() >= at ? 'closed' : phase;
    html.dataset.d40State = BROKEN && settled !== 'closed' ? 'unknown' : settled;
    closeWatch?.stop();
    closeWatch = null;
    if (html.dataset.d40State === 'open' && nextClose) {
      closeWatch = scheduleClose(nextClose, () => applyPhase('closed'),
        { setTimeout: (fn, ms) => win.setTimeout(fn, ms), clearTimeout: id => win.clearTimeout(id) });
    }
  }
  if (BROKEN) applyPhase('unknown');
  const ready = adapter.pulseCounts().then(result => {
    applyPhase(pulsePhase(result) || 'unknown', result?.data?.closesAt || null);
  });
  try { startSky(win); } catch { }
  return { ready };
}

boot(() => {
  const mounted = mountLiveLanding();
  return mounted ? mounted.ready : null;
});
