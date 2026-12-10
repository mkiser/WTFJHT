import { startSky } from '../collect/base.js';
import { boot, scheduleClose, canonicalPayload, makeKey, termsHash } from '../collect/kit.js';
import { createTurnstileGate } from '../collect/turnstile.js';
import { parseLinkedNumber } from './shared.js';
import {
  BOUNCE_MS,
  HOLD_MS,
  applyPick,
  editionProblem,
  endingProblem,
  endingScreen,
  fill,
  firstOpen,
  formatCount,
  optionsFor,
  promptParts,
  publishOutcome,
  pulsePhase,
  submission,
  usedChars,
  createAdapter,
  createOwnStore,
  justKey,
  make,
  readJson,
} from './live-shared.js';

export function mountLive(win = globalThis.window) {
  const document = win.document;
  const html = document.documentElement;
  const root = document.getElementById('one-sentence');
  const ED = readJson(document, 'os-edition');
  const CONFIG = readJson(document, 'os-live-config') || {};
  if (!root || !ED) return null;
  const BROKEN = Boolean(editionProblem(ED));
  const EDGE_WINDOW_MS = 5000;
  const CHALLENGE_WAIT_MS = Number(CONFIG.limits?.challengeWaitMs) || 90000;
  const COPY = ED.copy;
  const SLOTS = ED.slots;
  const ALL_URL = typeof CONFIG.allUrl === 'string' && CONFIG.allUrl ? CONFIG.allUrl : new URL('../all/', win.location.href).pathname;
  const LANDING_URL = typeof CONFIG.landingUrl === 'string' && CONFIG.landingUrl ? CONFIG.landingUrl : new URL('../', win.location.href).pathname;
  const byId = id => document.getElementById(id);
  const calm = win.matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = win.matchMedia('(hover: hover) and (pointer: fine)');
  const phone = win.matchMedia('(max-width: 47.99em)');

  if (ALL_URL) {
    const linked = parseLinkedNumber(win.location.search);
    if (linked.kind === 'number' || win.location.hash === '#os-wall') {
      win.location.replace(linked.kind === 'number' ? `${ALL_URL}?n=${linked.n}` : ALL_URL);
      return { ready: Promise.resolve() };
    }
  }
  const adapter = createAdapter(win, CONFIG);
  const own = createOwnStore(win, ED.edition);
  let gate = null;
  if (typeof CONFIG.turnstileSiteKey === 'string' && CONFIG.turnstileSiteKey) {
    try {
      gate = createTurnstileGate({ siteKey: CONFIG.turnstileSiteKey, document });
      byId('os-gate').append(gate.container);
      gate.onInteractive(() => showChallenge());
    } catch {
      gate = null;
    }
  }
  function showChallenge() {
    if (!gate || S.view !== 'compose' || S.screen !== endingScreen(ED)) return;
    gate.container.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }

  const promptEl = byId('os-prompt');
  const choicesEl = byId('os-choices');
  const endStep = byId('os-endstep');
  const endWrap = byId('os-endwrap');
  const ta = byId('os-ending');
  const counter = byId('os-counter');
  const endErrEl = byId('os-enderr');
  const commit = byId('os-commit');
  const errEl = byId('os-err');
  const publishBtn = byId('os-publish');
  const h1 = byId('os-h1');

  const S = {
    phase: html.dataset.d40State === 'closed' ? 'closed' : 'loading', view: 'compose', screen: 1, holding: false, holdTimer: null, bounce: null,
    answers: SLOTS.map(() => null), ending: '', endError: '', error: '', canRetry: false, blocked: false,
    published: false, letter: null, pending: null, sending: false, floor: 0, terms: null, attempt: 0,
    closesAt: typeof CONFIG.closesAt === 'string' ? CONFIG.closesAt : null,
  };
  const ENDING = endingScreen(ED);
  const problemText = kind => (kind === 'empty' ? COPY.emptyEnding : kind === 'over' ? fill(COPY.overLimit, { limit: formatCount(ED.ending.limit) }) : '');

  function showPrompt(text) {
    promptEl.replaceChildren(...promptParts(text, ED, S.answers).map(part => ('word' in part ? make(document, 'b', 'os-word', part.word) : part.text)));
  }
  function renderChoices(i) {
    const current = S.answers[i]?.id;
    choicesEl.replaceChildren(...optionsFor(ED, S.answers, i).map(word => {
      const b = make(document, 'button', 'survey-option os-choice', word.label);
      b.type = 'button';
      b.id = `os-opt-${i}-${word.id}`;
      b.dataset.word = word.id;
      b.setAttribute('aria-pressed', String(current === word.id));
      return b;
    }));
  }
  function renderHint() {
    byId('os-hint').replaceChildren(...(ED.ending.hint || []).map(part => (typeof part === 'string' ? part : make(document, 'em', '', part.em))));
  }
  function renderCounter() {
    const used = usedChars(ta.value);
    const limit = ED.ending.limit;
    const over = used > limit;
    counter.hidden = used < ED.ending.near;
    byId('os-under').hidden = counter.hidden && !byId('os-hint').textContent.trim();
    counter.classList.toggle('is-over', over);
    endWrap.classList.toggle('is-over', over);
    counter.textContent = fill(over ? COPY.counterOver : COPY.counterNear, { used: formatCount(used), limit: formatCount(limit) });
  }
  function exampleHeight() {
    const ph = win.getComputedStyle(ta, '::placeholder');
    const probe = make(document, 'div', '', ta.placeholder);
    Object.assign(probe.style, {
      position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0', width: `${ta.clientWidth}px`,
      fontFamily: ph.fontFamily, fontSize: ph.fontSize, fontStyle: ph.fontStyle, lineHeight: ph.lineHeight,
      whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
    });
    document.body.append(probe);
    const h = Math.ceil(probe.getBoundingClientRect().height);
    probe.remove();
    return h;
  }
  function boxFloor() {
    const typed = ta.value;
    if (typed) ta.value = '';
    ta.style.height = 'auto';
    S.floor = Math.max(ta.scrollHeight, exampleHeight());
    if (typed) ta.value = typed;
  }
  function autosize() {
    ta.style.height = 'auto';
    if (!ta.value) S.floor = Math.max(ta.scrollHeight, exampleHeight());
    ta.style.height = `${Math.max(ta.scrollHeight, S.floor || 0)}px`;
  }
  function markInvalid() {
    const err = Boolean(S.endError) && S.screen === ENDING;
    const over = usedChars(ta.value) > ED.ending.limit;
    endWrap.classList.toggle('is-error', err);
    if (err || over) ta.setAttribute('aria-invalid', 'true');
    else ta.removeAttribute('aria-invalid');
    ta.setAttribute('aria-describedby', err ? 'os-hint os-counter os-enderr' : 'os-hint os-counter');
  }
  function renderCommit() {
    errEl.textContent = S.error;
    if (S.canRetry) {
      const retry = make(document, 'button', 'd40-link', COPY.retry);
      retry.type = 'button';
      retry.id = 'os-fail-retry';
      retry.addEventListener('click', attemptPublish);
      errEl.append(retry);
    }
    publishBtn.textContent = COPY.publish;
    publishBtn.removeAttribute('aria-busy');
    publishBtn.hidden = S.canRetry || S.blocked;
    ta.readOnly = S.sending;
  }
  function renderCompose() {
    const k = S.screen;
    const isWord = k >= 1 && k <= SLOTS.length;
    const isEnding = k === ENDING;
    choicesEl.replaceChildren();
    endStep.hidden = !isEnding;
    commit.hidden = !isEnding;
    byId('os-count').textContent = fill(COPY.slotCount, { count: formatCount(k), total: formatCount(SLOTS.length + 1) });
    if (isWord) {
      showPrompt(SLOTS[k - 1].prompt);
      renderChoices(k - 1);
    }
    if (isEnding) {
      showPrompt(ED.ending.prompt);
      if (ta.value !== S.ending) ta.value = S.ending;
      renderHint();
      renderCounter();
      boxFloor();
      autosize();
      endErrEl.textContent = S.endError;
      markInvalid();
      renderCommit();
    }
  }
  function flowTop() {
    const top = root.getBoundingClientRect().top + win.scrollY;
    const rem = parseFloat(win.getComputedStyle(html).fontSize) || 16;
    const masthead = document.querySelector('.masthead');
    const floor = masthead ? masthead.getBoundingClientRect().bottom + win.scrollY : 0;
    return Math.max(0, floor, top - (phone.matches ? 0 : 3 * rem));
  }
  function settleScreen(back = false) {
    const k = S.screen;
    win.scrollTo(0, flowTop());
    if (k === ENDING && finePointer.matches) ta.focus({ preventScroll: true });
    else promptEl.focus({ preventScroll: true });
    const body = byId('os-body');
    if (!calm.matches && typeof body.animate === 'function') {
      body.animate([{ opacity: 0, transform: `translateY(${back ? '-0.35rem' : '0.35rem'})` }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'ease-out' });
    }
  }
  function showScreen(k) {
    win.clearTimeout(S.holdTimer);
    S.holding = false;
    const back = k < S.screen;
    S.screen = k;
    S.endError = '';
    S.error = '';
    S.canRetry = false;
    S.blocked = false;
    setView('compose', false);
    settleScreen(back);
  }

  const H = { on: true, depth: 0 };
  try { win.history.scrollRestoration = 'manual'; } catch { }
  function go(k) {
    if (H.on) {
      try {
        for (let next = S.screen + 1; next <= k; next += 1) {
          H.depth += 1;
          win.history.pushState({ osScreen: next, osDepth: H.depth }, '');
        }
      } catch { H.on = false; }
    }
    showScreen(k);
  }
  function goBack() {
    if (S.holding) return;
    if (S.screen <= 1) {
      win.location.assign(LANDING_URL);
      return;
    }
    showScreen(S.screen - 1);
    if (H.on && H.depth > 0) {
      H.depth -= 1;
      try { win.history.back(); } catch { H.on = false; }
    }
  }
  function collapseHistory() {
    if (!H.on || H.depth === 0) return;
    const depth = H.depth;
    H.depth = 0;
    try { win.history.go(-depth); } catch { H.on = false; }
  }
  win.addEventListener('popstate', event => {
    if (S.published || S.view !== 'compose') return;
    H.depth = event.state?.osDepth ?? 0;
    const k = Math.min(event.state?.osScreen ?? 1, nextOpen());
    if (k !== S.screen) showScreen(k);
  });

  function nextOpen() {
    return Math.min(firstOpen(ED, S.answers, S.ending), ENDING);
  }
  function armBounce(el, extraMs) {
    const box = el.getBoundingClientRect();
    S.bounce = { until: win.performance.now() + BOUNCE_MS + extraMs, left: box.left, right: box.right, top: box.top, bottom: box.bottom };
  }
  function isBounce(event) {
    const b = S.bounce;
    if (!b || !event.detail || win.performance.now() > b.until) return false;
    return event.clientX >= b.left && event.clientX <= b.right && event.clientY >= b.top && event.clientY <= b.bottom;
  }
  function pick(i, button) {
    const word = optionsFor(ED, S.answers, i).find(option => option.id === button.dataset.word);
    if (!word) return;
    S.answers = applyPick(ED, S.answers, i, word);
    choicesEl.querySelectorAll('.os-choice').forEach(other => other.setAttribute('aria-pressed', String(other === button)));
    armBounce(button, HOLD_MS);
    S.holding = true;
    S.holdTimer = win.setTimeout(() => {
      S.holding = false;
      go(nextOpen());
    }, HOLD_MS);
  }
  choicesEl.addEventListener('click', event => {
    const b = event.target.closest('.os-choice');
    if (!b || S.holding || isBounce(event)) return;
    pick(S.screen - 1, b);
  });
  byId('os-back').addEventListener('click', goBack);

  ta.addEventListener('input', () => {
    S.ending = ta.value;
    S.endError = '';
    endErrEl.textContent = '';
    renderCounter();
    autosize();
    markInvalid();
  });
  endWrap.addEventListener('click', event => { if (event.target === endWrap) ta.focus(); });
  root.addEventListener('touchstart', () => {}, { passive: true });
  win.addEventListener('resize', () => { if (S.view === 'compose' && S.screen === ENDING && !endStep.hidden) { boxFloor(); autosize(); } });
  ta.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    publishBtn.focus();
  });
  function showEndError(kind) {
    S.endError = problemText(kind);
    endErrEl.textContent = S.endError;
    markInvalid();
    if (S.endError && finePointer.matches) ta.focus();
    return Boolean(S.endError);
  }
  function attemptPublish() {
    if (S.sending || showEndError(endingProblem(ED, S.ending))) return;
    sendSentence();
  }
  publishBtn.addEventListener('click', event => {
    if (!isBounce(event)) attemptPublish();
  });
  function closedNow() {
    const at = S.closesAt ? Date.parse(S.closesAt) : NaN;
    return S.phase === 'closed' || (Number.isFinite(at) && Date.now() >= at);
  }
  function takeToken() {
    if (!gate) return Promise.resolve({ token: null });
    return new Promise(resolve => {
      let timer = null;
      const arm = () => {
        if (timer === null) timer = win.setTimeout(() => resolve({ timedOut: true }), CHALLENGE_WAIT_MS);
      };
      if (gate.interactive) {
        showChallenge();
        arm();
      }
      gate.onInteractive(() => { showChallenge(); arm(); });
      Promise.resolve().then(() => gate.take()).then(token => {
        if (timer !== null) win.clearTimeout(timer);
        resolve({ token });
      }, () => resolve({ token: null }));
    });
  }

  const termsReady = termsHash(byId('os-terms')?.textContent || '', win.crypto).then(value => { S.terms = value; }, () => { S.terms = null; });

  async function sendSentence() {
    if (S.sending || S.published) return;
    S.sending = true;
    S.error = '';
    S.canRetry = false;
    S.blocked = false;
    renderCommit();
    publishBtn.setAttribute('aria-busy', 'true');
    publishBtn.textContent = COPY.publishing;
    await termsReady;
    const value = submission(ED, S.answers, S.ending, S.terms);
    const payload = canonicalPayload(value);
    if (!S.pending || S.pending.payload !== payload) S.pending = { payload, key: makeKey(win.crypto) };
    if (closedNow()) {
      S.sending = false;
      applyPhase('closed');
      return;
    }
    const attempt = S.attempt + 1;
    S.attempt = attempt;
    const taken = await takeToken();
    if (attempt !== S.attempt) return;
    if (taken.timedOut) {
      S.sending = false;
      try { gate?.reset(); } catch { gate = null; }
      S.error = COPY.failed;
      S.canRetry = true;
      renderCommit();
      return;
    }
    const token = taken.token;
    let response = null;
    try {
      response = await adapter.publish(value, S.pending.key, token ? { turnstileToken: token } : undefined);
    } catch {
      response = null;
    }
    try { gate?.reset(); } catch { gate = null; }
    S.sending = false;
    const outcome = publishOutcome(response);
    if (outcome.kind === 'success') {
      S.pending = null;
      S.published = true;
      S.letter = outcome.letter;
      own.add(outcome.letter.id);
      handOff(outcome.letter);
      return;
    }
    if (outcome.kind === 'retry') {
      S.error = COPY.failed;
      S.canRetry = true;
    } else if (outcome.kind === 'over' || outcome.kind === 'empty') {
      renderCommit();
      showEndError(outcome.kind);
      return;
    } else {
      S.error = outcome.kind === 'closed' ? COPY.closed : problemText(outcome.kind);
      S.blocked = true;
      if (outcome.kind === 'closed') S.pending = null;
    }
    renderCommit();
  }

  function handOff(letter) {
    try { win.sessionStorage.setItem(justKey(ED.edition), JSON.stringify({ letter })); } catch { }
    const n = letter.letterNumber;
    const target = ALL_URL ? (Number.isSafeInteger(n) ? `${ALL_URL}?n=${n}` : ALL_URL) : '';
    if (!target) return;
    let gone = false;
    const leave = () => {
      if (gone) return;
      gone = true;
      win.removeEventListener('popstate', leave);
      win.location.assign(target);
    };
    if (H.on && H.depth > 0) {
      win.addEventListener('popstate', leave);
      win.setTimeout(leave, 400);
      collapseHistory();
    } else {
      leave();
    }
  }
  function startOver() {
    win.clearTimeout(S.holdTimer);
    Object.assign(S, {
      screen: 1, holding: false, holdTimer: null, answers: SLOTS.map(() => null), ending: '', endError: '', error: '',
      canRetry: false, blocked: false, published: false, letter: null, pending: null, sending: false,
    });
    H.depth = 0;
    ta.value = '';
    setView(S.phase === 'closed' ? 'closed' : 'compose', false);
  }
  win.addEventListener('pageshow', event => { if (event.persisted && S.published) startOver(); });

  function setView(view, focusTop) {
    S.view = view;
    byId('v-compose').hidden = view !== 'compose';
    byId('v-closed').hidden = view !== 'closed';
    root.dataset.screen = view === 'compose' ? 'flow' : 'start';
    if (view === 'compose') renderCompose();
    if (focusTop) {
      win.scrollTo(0, flowTop());
      h1.focus({ preventScroll: true });
    }
  }

  let closeWatch = null;
  function applyPhase(phase, closesAt) {
    if (closesAt) S.closesAt = closesAt;
    const at = S.closesAt ? Date.parse(S.closesAt) : NaN;
    const settled = phase === 'unknown' && Number.isFinite(at) && Date.now() >= at ? 'closed' : phase;
    S.phase = BROKEN && settled !== 'closed' ? 'unknown' : settled;
    html.dataset.d40State = S.phase;
    closeWatch?.stop();
    closeWatch = null;
    if (S.published) return;
    if (S.phase === 'closed') {
      if (S.view === 'compose') {
        win.clearTimeout(S.holdTimer);
        S.holding = false;
        S.attempt += 1;
        S.sending = false;
        collapseHistory();
        S.screen = 1;
      }
      setView('closed', true);
      return;
    }
    if (S.phase === 'paused' || S.phase === 'unknown') {
      if (!S.answers.some(Boolean)) {
        win.location.replace(LANDING_URL);
        return;
      }
      setView('compose', false);
      return;
    }
    setView('compose', false);
    if (closesAt) {
      closeWatch = scheduleClose(closesAt, () => applyPhase('closed'),
        { setTimeout: (fn, ms) => win.setTimeout(fn, ms), clearTimeout: id => win.clearTimeout(id) });
    }
  }

  if (BROKEN && S.phase !== 'closed') {
    win.location.replace(LANDING_URL);
    return { ready: Promise.resolve() };
  }
  setView(S.phase === 'closed' ? 'closed' : 'compose', false);
  win.scrollTo(0, flowTop());
  if (S.phase !== 'closed') gate?.start();
  const ready = adapter.pulseCounts().then(result => {
    const phase = pulsePhase(result);
    applyPhase(phase || 'unknown', result?.data?.closesAt || null);
  });
  try { startSky(win); } catch { }
  return { ready };
}

boot(() => {
  const mounted = mountLive();
  return mounted ? mounted.ready : null;
});
