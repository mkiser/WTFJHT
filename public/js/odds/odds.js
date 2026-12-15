(function (root) {
  'use strict';

  var NS = root.WTFOdds = root.WTFOdds || {};
  var F = NS.format;
  var S = NS.series;
  var SCRIPT = document.currentScript && document.currentScript.src;
  var SHARE_MODULE = SCRIPT ? new URL('share.js', SCRIPT).href : './share.js';
  var mount = document.getElementById('odds');
  if (!mount || !F || !S || !NS.createChart) return;
  mount.setAttribute('data-booted', '');

  var cfg;
  try {
    cfg = JSON.parse(document.getElementById('odds-config').textContent);
  } catch (e) {
    mount.setAttribute('data-odds-state', 'fallback');
    mount.setAttribute('aria-busy', 'false');
    return;
  }

  var copy = cfg.copy;
  var FEED = String(cfg.feedUrl || '').replace(/\/?$/, '/');
  var SCHEMA = 'wtfjht-odds/1';
  var GET_TIMEOUT_MS = 15000;
  var BACKOFF_MS = [10000, 20000, 40000, 60000];
  var STALE_MS = (Number(cfg.staleMinutes) || 15) * 60000;
  var BUCKET_MS = { '24h': 10 * 60000, '7d': 3600000, '30d': 3 * 3600000, all: 4 * 3600000 };
  var TABS = ['overview', 'president', 'democratic-nomination', 'republican-nomination', 'method'];
  var CHART_TAB = { overview: 'party', president: 'president', 'democratic-nomination': 'democratic-nomination', 'republican-nomination': 'republican-nomination' };
  var DEFAULT_VISIBLE = 5;
  var MAX_LINES = 6;
  var RACES = TABS.slice(1, 4);
  var SHARE_URL = 'https://whatthefuckjusthappenedtoday.com/odds/';

  var state = {
    board: null,
    asOf: null,
    lastFailed: false,
    failures: 0,
    active: 'overview',
    history: new Map()
  };
  var pending = new Map();
  var panels = {};

  function h(name, cls, text) {
    var node = document.createElement(name);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function q(sel, scope) { return (scope || mount).querySelector(sel); }
  function qa(sel, scope) { return Array.prototype.slice.call((scope || mount).querySelectorAll(sel)); }

  function changeNode(value, opts) {
    var c = F.change(value);
    var wrap = h('span', 'odds-change odds-change--' + c.dir);
    var seen = h('span', null);
    seen.setAttribute('aria-hidden', 'true');
    var heard = h('span', 'sr-only');
    if (c.dir === 'none') {
      seen.textContent = '—';
      heard.textContent = copy.change.unknown;
    } else {

      if (c.glyph) {
        seen.appendChild(h('span', 'odds-change__glyph', c.glyph));
        seen.appendChild(document.createTextNode('\u2009'));
      }
      seen.appendChild(document.createTextNode(c.text + (opts && opts.unit ? ' ' + copy.change.unit : '')));
      heard.textContent = c.dir === 'flat' ? copy.change.flat : F.fill(copy.change[c.dir], { value: c.text });
    }
    if (opts && opts.suffix) {
      seen.appendChild(document.createTextNode(' ' + opts.suffix));
      heard.textContent += ' ' + opts.suffix;
    }
    wrap.appendChild(seen);
    wrap.appendChild(heard);
    return wrap;
  }

  function contestBySlug(slug) {
    if (!state.board) return null;
    for (var i = 0; i < state.board.contests.length; i++) {
      if (state.board.contests[i].slug === slug) return state.board.contests[i];
    }
    return null;
  }

  function getJson(path) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, GET_TIMEOUT_MS);
    return fetch(FEED + path, { cache: 'no-store', credentials: 'omit', signal: controller.signal })
      .then(function (res) {
        if (!res.ok) return { ok: false, status: res.status, error: 'HTTP' };
        return res.json().then(function (data) {
          if (!data || data.schema !== SCHEMA) return { ok: false, status: res.status, error: 'INVALID' };
          return { ok: true, status: res.status, data: data };
        }, function () {
          return { ok: false, status: res.status, error: controller.signal.aborted ? 'TIMEOUT' : 'INVALID' };
        });
      }, function () {
        return { ok: false, status: 0, error: controller.signal.aborted ? 'TIMEOUT' : 'NETWORK' };
      })
      .then(function (out) { clearTimeout(timer); return out; });
  }

  var poll = (function () {
    var timer = null;
    var inFlight = null;
    var visible = function () { return document.visibilityState !== 'hidden'; };
    function interval() {
      var s = state.board && Number(state.board.refresh_seconds);
      return (s > 0 ? s : Number(cfg.refreshSeconds) || 60) * 1000;
    }
    function delay() {
      var base = state.failures ? BACKOFF_MS[Math.min(state.failures, BACKOFF_MS.length) - 1] : interval();
      return Math.round(base * (0.8 + 0.4 * Math.random()));
    }
    function schedule() {
      if (timer !== null || inFlight || !visible()) return;
      timer = setTimeout(function () { timer = null; now(); }, delay());
    }
    function now() {
      if (inFlight) return inFlight;
      if (!visible()) return Promise.resolve(false);
      if (timer !== null) { clearTimeout(timer); timer = null; }
      inFlight = refreshBoard().then(function (ok) {
        state.failures = ok ? 0 : Math.min(state.failures + 1, BACKOFF_MS.length);
        return ok;
      }, function () {
        state.failures = Math.min(state.failures + 1, BACKOFF_MS.length);
        return false;
      }).then(function (ok) {
        inFlight = null;
        schedule();
        return ok;
      });
      return inFlight;
    }
    document.addEventListener('visibilitychange', function () {
      if (visible()) now();
      else if (timer !== null) { clearTimeout(timer); timer = null; }
    });

    root.addEventListener('online', function () {
      if (visible()) now();
    });
    return { now: now };
  })();

  function refreshBoard() {
    return getJson('board.json').then(function (res) {
      if (!res.ok || !Array.isArray(res.data.contests)) {
        state.lastFailed = true;
        renderStatus();
        return false;
      }
      state.lastFailed = false;
      var changed = res.data.data_as_of !== state.asOf;
      state.board = res.data;
      state.asOf = res.data.data_as_of;
      if (changed) renderBoard();
      renderStatus();
      if (changed) loadActiveChart();
      return true;
    });
  }

  function freshness(asOfMs) {
    if (!state.board) return state.lastFailed ? 'offline' : 'loading';
    if (state.lastFailed || state.board.status === 'stale' || !(Date.now() - asOfMs <= STALE_MS)) return 'stale';
    return state.board.status === 'degraded' ? 'degraded' : 'ok';
  }

  function renderStatus() {
    var box = q('.odds-status');
    var label = q('[data-odds-status-label]');
    var updated = q('[data-odds-updated]');
    var note = q('[data-odds-status-note]');
    var asOfMs = state.board ? Date.parse(state.board.data_as_of) : NaN;
    var status = freshness(asOfMs);
    var noteText = '';
    if (status === 'offline') noteText = copy.status.offline_note;
    if (status === 'stale') {
      noteText = state.lastFailed ? F.fill(copy.status.failed_note, { time: F.stamp(asOfMs) }) :
        F.fill(copy.status.stale_note, { minutes: Math.round(STALE_MS / 60000) });
    }
    if (status === 'degraded') noteText = copy.status.degraded_note;

    box.setAttribute('data-odds-status', status);
    label.textContent = copy.status[status] || status;
    updated.textContent = Number.isFinite(asOfMs) ? F.fill(copy.status.updated, { time: F.stamp(asOfMs) }) : '';
    if (note.textContent !== noteText) note.textContent = noteText;
    note.hidden = !noteText;

    var pageState = state.board ? (status === 'stale' ? 'stale' : 'ready') : status;
    mount.setAttribute('data-odds-state', pageState);
    if (status !== 'loading') mount.setAttribute('aria-busy', 'false');
    syncShareButtons();
  }

  setInterval(function () { if (state.board) renderStatus(); }, 30000);

  function renderBoard() {
    var active = document.activeElement;
    var key = active && mount.contains(active) ? active.getAttribute('data-odds-key') : null;
    var group = active && active.closest ? active.closest('[data-odds-key-group]') : null;
    var groupKey = group ? group.getAttribute('data-odds-key-group') : null;
    var scrollY = root.scrollY;
    rebuildBoard();
    if (key && !mount.contains(document.activeElement)) {
      var again = q('[data-odds-key="' + key + '"]') ||
        (groupKey && q('[data-odds-key-group="' + groupKey + '"] [data-odds-key]'));
      if (again) again.focus({ preventScroll: true });
    }
    if (root.scrollY !== scrollY) root.scrollTo(root.scrollX, scrollY);
  }

  function rebuildBoard() {
    qa('[data-odds-contest-title]').forEach(function (node) {
      var slug = node.getAttribute('data-odds-contest-title');
      if (!slug) return;
      var c = contestBySlug(slug);
      if (c) node.textContent = c.title;
    });
    renderHero();
    renderCards();
    RACES.forEach(function (slug) {
      renderTable(slug);
      renderToggles(slug);
    });
    renderMethod();
  }

  function heroOutcomes(c) {
    if (!c) return [];
    return ['D', 'R'].map(function (party) {
      return c.outcomes.find(function (o) { return o.party === party; });
    }).filter(Boolean);
  }

  function renderHero() {
    var body = q('[data-odds-hero-body]');
    var outcomes = heroOutcomes(contestBySlug('party'));
    if (outcomes.length !== 2) return;
    var d = outcomes[0], r = outcomes[1];
    body.textContent = '';

    var stats = h('div', 'odds-hero__stats');
    [d, r].forEach(function (o) {
      var stat = h('div', 'odds-hero__stat odds-hero__stat--' + (o.party === 'D' ? 'dem' : 'rep'));
      stat.appendChild(h('span', 'odds-hero__label', o.label));
      stat.appendChild(h('span', 'odds-hero__stat-value', F.pct(o.p)));
      stat.appendChild(changeNode(o.change && o.change['24h'], { unit: true, suffix: copy.change.suffix_24h }));
      stats.appendChild(stat);
    });
    body.appendChild(stats);

    var total = (d.p || 0) + (r.p || 0);
    var split = h('div', 'odds-split');
    split.setAttribute('role', 'img');
    split.setAttribute('aria-label', F.fill(copy.overview.split_label, { d_label: d.label, d: F.pct(d.p), r_label: r.label, r: F.pct(r.p) }));
    var segD = h('span', 'odds-split__seg odds-split__seg--dem');
    var segR = h('span', 'odds-split__seg odds-split__seg--rep');
    segD.style.flexBasis = (total ? d.p / total * 100 : 50).toFixed(2) + '%';
    segR.style.flexBasis = (total ? r.p / total * 100 : 50).toFixed(2) + '%';
    split.appendChild(segD);
    split.appendChild(segR);
    body.appendChild(split);
  }

  function leaderCards() {
    var letters = (copy.chart && copy.chart.party_letter) || {};
    return RACES.map(function (slug) {
      var c = contestBySlug(slug);
      if (!c) return null;
      var rows = c.outcomes.slice(0, 3);
      var ids = S.identify(rows.map(function (o) { return { id: o.id, party: o.party, outside: false }; }),
        partyRule(panels[slug] || { range: '7d' }, c));
      return {
        slug: slug,
        title: copy.tabs[slug],
        rows: rows.map(function (o, i) {
          var id = ids[i];
          return {
            label: o.label,
            p: o.p,
            change: o.change && o.change['24h'],
            party: id.party,
            letter: slug === 'president' && id.party ? letters[id.party.toLowerCase()] || '' : '',
            colorClass: id.colorClass
          };
        })
      };
    }).filter(Boolean);
  }

  function renderCards() {
    var box = q('[data-odds-cards]');
    box.textContent = '';
    var cards = leaderCards();
    var top = 0;
    cards.forEach(function (card) {
      card.rows.forEach(function (o) { if (o.p > top) top = o.p; });
    });
    var scale = Math.max(0.1, Math.ceil(top * 10) / 10);
    cards.forEach(function (entry) {
      var slug = entry.slug;
      var card = h('article', 'odds-card');
      var title = h('h3', 'odds-card__title');
      var link = h('a', 'odds-card__link', entry.title);
      link.href = '#' + slug;
      link.setAttribute('data-odds-key', 'card:' + slug);
      title.appendChild(link);
      card.appendChild(title);
      var list = h('ol', 'odds-card__list');
      entry.rows.forEach(function (o) {
        var li = h('li', 'odds-card__row');
        var name = h('span', 'odds-card__name', o.label);
        if (slug === 'president' && o.party) {
          name.appendChild(document.createTextNode(' '));
          name.appendChild(h('span', 'odds-party', o.letter));
        }
        li.appendChild(name);
        var track = h('span', 'odds-card__track');
        track.setAttribute('aria-hidden', 'true');
        var bar = h('span', 'odds-card__bar ' + o.colorClass);
        bar.style.width = (Math.min(1, Math.max(0, (o.p || 0) / scale)) * 100).toFixed(2) + '%';
        track.appendChild(bar);
        li.appendChild(track);
        li.appendChild(h('span', 'odds-card__value', F.pct(o.p)));
        li.appendChild(changeNode(o.change));
        list.appendChild(li);
      });
      card.appendChild(list);
      box.appendChild(card);
    });
  }

  function th(text, cls, scope) {
    var cell = h('th', cls, text);
    cell.setAttribute('scope', scope || 'col');
    return cell;
  }

  function renderTable(slug) {
    var wrap = q('[data-odds-table="' + slug + '"]');
    var note = q('[data-odds-showing="' + slug + '"]');
    var c = contestBySlug(slug);
    if (!wrap || !c) return;
    var t = copy.table;
    var table = h('table', 'odds-table');
    table.appendChild(h('caption', 'sr-only', t.caption));
    var head = h('thead');
    var hr = h('tr');
    hr.appendChild(th(t.rank, 'odds-table__rank'));
    hr.appendChild(th(t.name, 'odds-table__name'));
    hr.appendChild(th(t.chance, 'odds-table__num'));
    hr.appendChild(th(t.range, 'odds-table__num odds-table__range'));
    [t.change_24h, t.change_7d].forEach(function (label) {
      var cell = th(label, 'odds-table__num');
      cell.appendChild(h('span', 'sr-only', ' ' + copy.change.column_suffix));
      hr.appendChild(cell);
    });
    hr.appendChild(th(t.venues, 'odds-table__num odds-table__venues'));
    head.appendChild(hr);
    table.appendChild(head);
    var body = h('tbody');
    c.outcomes.forEach(function (o, i) {
      var tr = h('tr');
      tr.appendChild(h('td', 'odds-table__rank', String(i + 1)));
      tr.appendChild(th(o.label, 'odds-table__name', 'row'));
      tr.appendChild(h('td', 'odds-table__num odds-table__chance', F.pct(o.p)));
      tr.appendChild(h('td', 'odds-table__num odds-table__range', F.range(o.low, o.high)));
      ['24h', '7d'].forEach(function (k) {
        var cell = h('td', 'odds-table__num');
        cell.appendChild(changeNode(o.change && o.change[k]));
        tr.appendChild(cell);
      });
      tr.appendChild(h('td', 'odds-table__num odds-table__venues', o.venues == null ? '—' : String(o.venues)));
      body.appendChild(tr);
    });
    table.appendChild(body);
    wrap.textContent = '';
    wrap.appendChild(table);
    if (note) note.textContent = F.fill(t.showing, { shown: c.outcomes.length, total: c.outcome_count });
  }

  function renderMethod() {
    var board = state.board;
    var method = board.method || {};
    qa('[data-odds-method="spread"]').forEach(function (n) { if (method.spread_threshold_pp != null) n.textContent = method.spread_threshold_pp; });
    qa('[data-odds-method="age"]').forEach(function (n) { if (method.max_quote_age_minutes != null) n.textContent = method.max_quote_age_minutes; });
    q('[data-odds-asof]').textContent = F.fill(copy.method.as_of, { time: F.stamp(Date.parse(board.data_as_of)) });

    var wrap = q('[data-odds-venues]');
    var c = contestBySlug('party');
    if (!c) return;
    var outs = c.outcomes;
    var table = h('table', 'odds-table odds-table--venues');
    table.appendChild(h('caption', 'sr-only', copy.method.venues_caption));
    var head = h('thead');
    var hr = h('tr');
    hr.appendChild(th(copy.method.venue, 'odds-table__name'));
    outs.forEach(function (o) { hr.appendChild(th(o.label, 'odds-table__num')); });
    head.appendChild(hr);
    table.appendChild(head);
    var body = h('tbody');
    var venues = (method.venues && method.venues.length) ? method.venues : [];
    venues.forEach(function (v) {
      var tr = h('tr');
      tr.appendChild(th(v, 'odds-table__name', 'row'));
      outs.forEach(function (o) {
        var hit = (o.by_venue || []).filter(function (b) { return b.venue === v; })[0];
        tr.appendChild(h('td', 'odds-table__num', hit ? F.pct(hit.p) : '—'));
      });
      body.appendChild(tr);
    });
    var avg = h('tr', 'odds-table__total');
    avg.appendChild(th(copy.method.average, 'odds-table__name', 'row'));
    outs.forEach(function (o) { avg.appendChild(h('td', 'odds-table__num', F.pct(o.p))); });
    body.appendChild(avg);
    table.appendChild(body);
    wrap.textContent = '';
    wrap.appendChild(table);
  }

  function setupPanel(node) {
    var slug = node.getAttribute('data-odds-chart-panel');
    var p = panels[slug] = {
      slug: slug,
      node: node,
      range: node.getAttribute('data-odds-range-default') || '7d',
      visible: null,
      touched: false,
      toggleIds: '',
      chart: NS.createChart(node, { copy: copy })
    };

    var radios = qa('[data-odds-range]', node);
    function choose(btn, focus) {
      radios.forEach(function (b) {
        var on = b === btn;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      });
      if (focus) btn.focus();
      var next = btn.getAttribute('data-odds-range');
      if (next !== p.range) {
        p.range = next;
        loadChart(slug);
      }
    }
    radios.forEach(function (btn, i) {
      btn.addEventListener('click', function () { choose(btn, false); });
      btn.addEventListener('keydown', function (e) {
        var j = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % radios.length;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + radios.length) % radios.length;
        else if (e.key === 'Home') j = 0;
        else if (e.key === 'End') j = radios.length - 1;
        if (j === null) return;
        e.preventDefault();
        choose(radios[j], true);
      });
    });
  }

  function fallersFor(p, c) {
    if (c.kind === 'party') return [];
    var entry = state.history.get(p.range);
    var list = entry && entry.data.fallers && entry.data.fallers[c.id];
    return Array.isArray(list) ? list : [];
  }

  function boardP(c, id, fallback) {
    for (var i = 0; i < c.outcomes.length; i++) if (c.outcomes[i].id === id) return c.outcomes[i].p;
    return fallback;
  }

  function partySetsFor(p) {
    var entry = state.history.get(p.range);
    return S.partySets(state.board, entry && entry.asOf === state.asOf ? entry.data : null);
  }

  function partyRule(p, c) {
    if (c.kind === 'party') return function (l) { return l.party === 'D' || l.party === 'R' ? l.party : null; };
    if (c.id === S.NOMINEE.D) return function () { return 'D'; };
    if (c.id === S.NOMINEE.R) return function () { return 'R'; };
    var sets = partySetsFor(p);
    return function (l) { return S.partyOf(sets, l.id); };
  }

  function lineSet(p, c) {
    var top = c.outcomes.slice(0, MAX_LINES);
    var fallers = fallersFor(p, c);
    var byId = {};
    fallers.forEach(function (f) { byId[f.id] = f; });
    var picked = S.pickFallers(fallers, top.map(function (o) { return o.id; }));
    var lines = top.map(function (o) {
      return { id: o.id, label: o.label, p: o.p, party: o.party, faller: byId[o.id] || null, outside: false };
    }).concat(picked.drawn.map(function (f) {
      return { id: f.id, label: f.label, p: boardP(c, f.id, f.p), party: null, faller: f, outside: true };
    }));
    var letters = (copy.chart && copy.chart.party_letter) || {};
    var mixed = c.slug === 'president';
    S.identify(lines, partyRule(p, c)).forEach(function (idn, i) {
      var l = lines[i];
      l.cls = idn.cls;
      l.party = idn.party;
      l.letter = mixed && idn.party ? (letters[idn.party.toLowerCase()] || '') : '';
    });
    lines.extra = picked.extra.map(function (f) {
      return { id: f.id, label: f.label, p: boardP(c, f.id, f.p), faller: f };
    });
    return lines;
  }

  function defaultIds(p, c) {
    if (c.kind === 'party') return c.outcomes.slice(0, MAX_LINES).map(function (o) { return o.id; });
    var ids = c.outcomes.slice(0, DEFAULT_VISIBLE).map(function (o) { return o.id; });
    lineSet(p, c).forEach(function (l) { if (l.faller && ids.indexOf(l.id) < 0) ids.push(l.id); });
    return ids;
  }

  function ensureVisible(p, c) {
    if (p.visible && p.touched) {
      var drawn = lineSet(p, c).some(function (l) { return p.visible.has(l.id); });
      if (drawn) return;
      p.touched = false;
    }
    p.visible = new Set(defaultIds(p, c));
  }

  function renderToggles(slug) {
    var p = panels[slug];
    var box = p && q('[data-odds-toggles]', p.node);
    var c = contestBySlug(slug);
    if (!box || !c) return;
    ensureVisible(p, c);
    var lines = lineSet(p, c);
    var key = lines.map(function (l) { return l.id + (l.faller ? '*' : '') + '=' + l.cls; }).join('|');
    if (key === p.toggleIds) { syncToggles(p); return; }
    p.toggleIds = key;

    var active = document.activeElement;
    var focusKey = active && box.contains(active) ? active.getAttribute('data-odds-key') : null;
    box.setAttribute('data-odds-key-group', 'lines:' + slug);
    box.textContent = '';
    lines.forEach(function (l) {
      var btn = h('button', 'odds-chip odds-chip--line' + (l.faller ? ' odds-chip--faller' : ''));
      btn.type = 'button';
      btn.setAttribute('aria-pressed', p.visible.has(l.id) ? 'true' : 'false');
      btn.setAttribute('aria-label', F.fill(l.faller ? copy.chart.faller_toggle : copy.chart.line_toggle, { name: l.label }));
      btn.setAttribute('data-odds-line', l.id);
      btn.setAttribute('data-odds-key', 'line:' + slug + ':' + l.id);
      btn.appendChild(NS.swatch(l.cls));
      btn.appendChild(h('span', null, F.shortName(l.label)));
      if (l.faller) btn.appendChild(h('span', 'odds-chip__cue', copy.chart.faller_cue));
      btn.addEventListener('click', function () {
        var on = p.visible.has(l.id);
        if (on && p.visible.size === 1) return;
        if (on) p.visible.delete(l.id); else p.visible.add(l.id);
        p.touched = true;
        syncToggles(p);
        drawChart(slug);
      });
      box.appendChild(btn);
    });
    syncToggles(p);
    if (focusKey && !box.contains(document.activeElement)) {
      var again = q('[data-odds-key="' + focusKey + '"]', box) || q('[data-odds-key]', box);
      if (again) again.focus({ preventScroll: true });
    }
  }

  function renderMove(p, c, series) {
    var node = q('[data-odds-move]', p.node);
    if (!node) return;
    var ids = defaultIds(p, c);
    var best = null;
    var firstT = Infinity;
    series.forEach(function (s) {
      if (ids.indexOf(s.id) < 0 || s.points.length < 2) return;
      var first = s.points[0], last = s.points[s.points.length - 1];
      firstT = Math.min(firstT, first[0]);
      var delta = (last[1] - first[1]) * 100;
      if (!best || Math.abs(delta) > Math.abs(best.delta)) best = { s: s, delta: delta };
    });
    var points = best ? Math.round(Math.abs(best.delta) * 10) / 10 : 0;
    if (!best || points < 3) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    node.textContent = F.fill(copy.chart.biggest_move, {
      name: best.s.label,
      direction: best.delta > 0 ? copy.chart.move_up : copy.chart.move_down,
      points: points.toFixed(1),
      range_phrase: F.fill(copy.chart.range_phrases[p.range] || '', { date: F.day(firstT) })
    });
    node.hidden = false;
  }

  function renderAlso(slug, c, lines) {
    var node = q('[data-odds-also="' + slug + '"]');
    if (!node) return;
    var text = lines.filter(function (l) {
      return l.faller && !c.outcomes.some(function (o) { return o.id === l.id; });
    }).concat(lines.extra || []).map(function (l) {
      return F.fill(copy.table.also, { name: l.label, value: F.pct(l.p), peak: F.pct(l.faller.peak) });
    }).join(' ');
    node.textContent = text;
    node.hidden = !text;
  }

  function syncToggles(p) {
    qa('[data-odds-line]', p.node).forEach(function (btn) {
      var on = p.visible.has(btn.getAttribute('data-odds-line'));
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      var locked = on && p.visible.size === 1;
      btn.classList.toggle('is-locked', locked);
      if (locked) btn.setAttribute('aria-disabled', 'true'); else btn.removeAttribute('aria-disabled');
    });
  }

  function parseHistory(raw) {
    var out = {};
    Object.keys(raw.contests || {}).forEach(function (cid) {
      var src = raw.contests[cid];
      var dst = out[cid] = {};
      Object.keys(src).forEach(function (oid) {
        dst[oid] = (src[oid] || []).map(function (pt) { return [Date.parse(pt[0]), Number(pt[1])]; })
          .filter(function (pt) { return Number.isFinite(pt[0]) && Number.isFinite(pt[1]); })
          .sort(function (a, b) { return a[0] - b[0]; });
      });
    });
    var fallers = {};
    Object.keys(raw.fallers || {}).forEach(function (cid) {
      fallers[cid] = (Array.isArray(raw.fallers[cid]) ? raw.fallers[cid] : []).filter(function (f) {
        return f && f.id && Number.isFinite(Number(f.peak));
      });
    });
    return { from: Date.parse(raw.from), to: Date.parse(raw.to), bucket_minutes: Number(raw.bucket_minutes) || null, contests: out, fallers: fallers };
  }

  function history(win) {
    var hit = state.history.get(win);
    if (hit && hit.asOf === state.asOf) return Promise.resolve(hit);
    var key = win + '@' + state.asOf;
    if (pending.has(key)) return pending.get(key);
    var asOf = state.asOf;
    var job = getJson('history-' + win + '.json').then(function (res) {
      pending.delete(key);
      if (!res.ok) throw new Error(res.error);
      var entry = { asOf: asOf, data: parseHistory(res.data) };

      if (asOf === state.asOf) state.history.set(win, entry);
      return entry;
    }, function (err) { pending.delete(key); throw err; });
    pending.set(key, job);
    return job;
  }

  function loadChart(slug) {
    var p = panels[slug];
    if (!p || !state.board) return;
    var win = p.range;
    var cached = state.history.get(win);
    if (cached) drawChart(slug);
    else {
      p.chart.loading();
      syncShareButtons();
    }
    history(win).then(function (entry) {
      if (p.range === win && entry.asOf === state.asOf) drawChart(slug);
    }, function () {
      if (p.range !== win) return;
      if (!state.history.get(win)) p.chart.error(copy.chart.error);
    });
  }

  function drawChart(slug) {
    var p = panels[slug];
    var c = contestBySlug(slug);
    var entry = state.history.get(p.range);
    if (!c || !entry) return;
    ensureVisible(p, c);
    renderToggles(slug);
    syncToggles(p);
    var hist = entry.data.contests[c.id] || {};
    var lines = lineSet(p, c);
    var series = lines.map(function (l) {
      return {
        id: l.id,
        label: l.label,
        shortLabel: c.kind === 'party' ? l.label : F.shortName(l.label),
        cls: l.cls,
        letter: l.letter || '',
        current: l.p,
        visible: p.visible.has(l.id),
        points: hist[l.id] || [],
        note: l.faller ? F.fill(copy.chart.faller_was, { peak: F.pct(l.faller.peak) }) : ''
      };
    });
    renderMove(p, c, series);
    renderAlso(slug, c, lines);
    var chartData = {
      series: series,
      bucketMs: (Number(entry.data.bucket_minutes) * 60000) || BUCKET_MS[p.range] || 3600000,
      fromMs: entry.data.from,
      toMs: entry.data.to,
      zero: c.kind !== 'party',
      rangeName: copy.chart.range_names[p.range]
    };
    p.chart.setData(chartData);
    p.shareChart = { key: p.range, data: chartData };
    syncShareButtons();
  }

  function loadActiveChart() {
    var slug = CHART_TAB[state.active];
    if (slug) loadChart(slug);
  }

  function shareChart(unit) {
    var p = panels[unit];
    return p && state.history.has(p.range) && p.shareChart && p.shareChart.key === p.range ? p.shareChart : null;
  }

  function canDraw(s) { return s.visible && s.points.length; }

  function shareReason(unit) {
    if (!state.board || !Number.isFinite(Date.parse(state.board.data_as_of))) return copy.share.no_time;
    if (unit === 'overview') return '';
    var chart = shareChart(unit);
    if (!chart) return copy.share.no_history;
    return chart.data.series.some(canDraw) ? '' : copy.share.no_lines;
  }

  function syncShareButtons() {
    shareButtons.forEach(function (button) {
      var reason = shareReason(button.getAttribute('data-odds-share'));
      var help = document.getElementById(button.getAttribute('aria-describedby'));
      button.setAttribute('aria-disabled', reason ? 'true' : 'false');
      if (reason) button.title = reason;
      else button.removeAttribute('title');
      help.textContent = reason;
    });
  }

  function frozen(value) {
    if (value && typeof value === 'object') {
      Object.keys(value).forEach(function (key) { frozen(value[key]); });
      Object.freeze(value);
    }
    return value;
  }

  function capture(unit) {
    var asOfMs = Date.parse(state.board.data_as_of);
    var stamp = F.stampFull(asOfMs);
    var status = freshness(asOfMs);
    var chart = unit === 'overview' ? null : shareChart(unit);
    var contest = contestBySlug(unit === 'overview' ? 'party' : unit);
    var data = chart && chart.data;
    var snapshot = {
      unit: unit,
      title: unit === 'party' ? copy.overview.chart_title : (contest && contest.title) || copy.tabs[unit],
      board: state.board,
      hero: chart ? [] : heroOutcomes(contest),
      cards: chart ? [] : leaderCards(),
      range: chart ? {
        key: chart.key, name: data.rangeName, fromMs: data.fromMs, toMs: data.toMs, bucketMs: data.bucketMs, zero: data.zero
      } : null,
      series: chart ? data.series.filter(canDraw).map(function (line) {
        return {
          id: line.id, label: line.label, shortLabel: line.shortLabel, cls: line.cls,
          letter: line.letter, current: line.current, visible: true, points: line.points, note: line.note
        };
      }) : [],
      stamp: stamp,
      stampLine: F.fill(copy.share.stamp, { stamp: stamp }),
      badge: status === 'stale' || status === 'degraded' ? copy.status[status] : '',
      headline: copy.headline,
      cardsTitle: copy.overview.cards_title,
      source: copy.share.source,
      changeUnit: copy.change.unit,
      changeSuffix: copy.change.suffix_24h,
      url: SHARE_URL + '#' + (unit === 'party' ? 'overview' : unit)
    };
    return frozen(JSON.parse(JSON.stringify(snapshot)));
  }

  function taggedUrl(url, network) {
    var tagged = new URL(url);
    tagged.searchParams.set('utm_source', network);
    tagged.searchParams.set('utm_medium', 'social');
    tagged.searchParams.set('utm_campaign', 'share');
    return tagged.href;
  }

  function setupShare() {
    var dialog = document.getElementById('odds-share-dlg');
    if (!dialog || typeof dialog.showModal !== 'function') return;
    var head = dialog.querySelector('.os-dlg-head');
    var close = document.getElementById('odds-share-close');
    var image = document.getElementById('odds-share-dlg-image');
    var wait = document.getElementById('odds-share-dlg-wait');
    var fail = document.getElementById('odds-share-dlg-fail');
    var status = document.getElementById('odds-share-dlg-status');
    var manual = document.getElementById('odds-share-dlg-manual');
    var manualBox = document.getElementById('odds-share-dlg-box');
    var copyLink = document.getElementById('odds-share-copy-link');
    var send = document.getElementById('odds-share-share');
    var post = document.getElementById('odds-share-save');
    var story = document.getElementById('odds-share-save-story');
    var share = { pill: document.getElementById('odds-share-share-pill'), menu: document.getElementById('odds-share-share-menu') };
    var save = { pill: document.getElementById('odds-share-save-pill'), menu: document.getElementById('odds-share-save-menu') };
    var social = qa('[data-social]', share.menu);
    var rowSelector = '.carousel-actions__option';
    var openEntry = null, current = null, modulePromise = null, previewUrl = null;
    var renderQueue = Promise.resolve();
    var outsidePointer = null;
    send.hidden = typeof root.navigator.share !== 'function';

    var pending = false;
    function active(item) { return dialog.open && current === item; }

    function setReady(row, ready) {
      row.setAttribute('aria-disabled', ready ? 'false' : 'true');
    }

    function fitMenu() {
      if (!openEntry) return;
      var menu = openEntry.menu;
      menu.style.maxHeight = '';
      menu.style.marginLeft = '';
      var room = dialog.getBoundingClientRect();
      var box = menu.getBoundingClientRect();
      var top = head.getBoundingClientRect().bottom;
      if (box.top < top) menu.style.maxHeight = Math.max(0, Math.floor(box.bottom - top)) + 'px';
      var shift = Math.max(0, room.left - box.left) - Math.max(0, box.right - room.right);
      if (shift) menu.style.marginLeft = Math.round(shift) + 'px';
    }

    function closeMenu(focus) {
      if (!openEntry) return false;
      var entry = openEntry;
      openEntry = null;
      entry.menu.classList.remove('is-open');
      entry.menu.setAttribute('aria-hidden', 'true');
      entry.pill.setAttribute('aria-expanded', 'false');
      if (focus) entry.pill.focus();
      return true;
    }

    function rows(entry) {
      return qa(rowSelector, entry.menu).filter(function (row) {
        return !row.hidden && row.getAttribute('aria-disabled') !== 'true';
      });
    }

    [share, save].forEach(function (entry) {
      entry.pill.addEventListener('click', function (event) {
        var wasOpen = openEntry === entry;
        closeMenu(wasOpen);
        if (wasOpen) return;
        openEntry = entry;
        entry.menu.classList.add('is-open');
        entry.menu.setAttribute('aria-hidden', 'false');
        entry.pill.setAttribute('aria-expanded', 'true');
        fitMenu();
        var first = !event.detail && rows(entry)[0];
        (first || entry.pill).focus();
      });
    });

    function showPreview(node) {
      wait.hidden = node !== wait;
      image.hidden = node !== image;
      fail.hidden = node !== fail;
      fitMenu();
    }

    function clearPreview() {
      closeMenu(false);
      status.textContent = '';
      manual.hidden = true;
      manualBox.value = '';
      image.alt = '';
      image.removeAttribute('src');
      if (previewUrl) root.URL.revokeObjectURL(previewUrl);
      previewUrl = null;
      [post, story].forEach(function (row) {
        setReady(row, false);
        row.removeAttribute('aria-describedby');
        row.removeAttribute('title');
      });
      setReady(send, false);
      showPreview(wait);
    }

    function copyCurrent(item) {
      var token = ++item.action;
      manual.hidden = true;
      status.textContent = '';
      var operation;
      try {
        operation = root.navigator.clipboard.writeText(item.snapshot.url);
      } catch (error) {
        operation = Promise.reject(error);
      }
      Promise.resolve(operation).then(function () {
        if (active(item) && token === item.action) status.textContent = copy.share.copied;
      }, function () {
        if (!active(item) || token !== item.action) return;
        manualBox.value = item.snapshot.url;
        manual.hidden = false;
        manualBox.focus();
        manualBox.select();
      });
    }

    copyLink.addEventListener('click', function () {
      closeMenu(true);
      if (current) copyCurrent(current);
    });

    social.forEach(function (link) {
      link.addEventListener('click', function () { closeMenu(true); });
    });

    send.addEventListener('click', function () {
      var item = current;
      if (!item || !item.module || !item.postSettled) return;
      closeMenu(true);
      var token = ++item.action;
      item.module.sendCard(document, item.snapshot, item.post).then(function (result) {
        if (active(item) && token === item.action && !result.ok) copyCurrent(item);
      });
    });

    function addSave(row, format) {
      row.addEventListener('click', function () {
        var item = current;
        if (!item || !item[format]) return;
        closeMenu(true);
        var token = ++item.action;
        item.module.saveCard(document, item.snapshot, format, item[format]).then(function (result) {
          if (!active(item) || token !== item.action || result.cancelled) return;
          if (result.method === 'download' && result.ok) status.textContent = copy.share.saved;
          else if (!result.ok) status.textContent = copy.share.save_failed;
        });
      });
    }
    addSave(post, 'post');
    addSave(story, 'story');

    function formatFailed(row, format) {
      var reason = format === 'post' ? 'odds-share-dlg-fail' : 'odds-share-story-failed';
      row.setAttribute('aria-describedby', reason);
      row.title = document.getElementById(reason).textContent;
      if (format === 'post') showPreview(fail);
      else status.textContent = copy.share.story_failed;
    }

    async function render(item) {
      if (!active(item)) return;
      item.module = await modulePromise;
      if (!active(item)) return;
      if (!item.module) {
        formatFailed(post, 'post');
        formatFailed(story, 'story');
        return;
      }
      for (var format of ['post', 'story']) {
        var row = format === 'post' ? post : story;
        try {
          var blob = await item.module.renderPng(item.snapshot, { document: document, format: format });
          if (!active(item)) return;
          if (format === 'post') {
            previewUrl = root.URL.createObjectURL(blob);
            image.alt = item.snapshot.title + ', ' + item.snapshot.stamp;
            image.src = previewUrl;
            showPreview(image);
          }
          item[format] = blob;
          setReady(row, true);
        } catch (error) {
          if (!active(item)) return;
          formatFailed(row, format);
        }
        if (format === 'post') {
          item.postSettled = true;
          setReady(send, true);
        }
      }
    }

    shareButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        var unit = button.getAttribute('data-odds-share');
        if (dialog.open || pending || shareReason(unit)) return;
        var asOfMs = Date.parse(state.board.data_as_of);
        if (freshness(asOfMs) !== 'stale' && Date.now() - asOfMs <= 2 * 60000) return openShare(button, unit);
        pending = true;
        Promise.race([poll.now(), new Promise(function (resolve) { setTimeout(resolve, 4000); })]).then(function () {
          pending = false;
          if (!shareReason(unit)) openShare(button, unit);
        });
      });
    });

    function openShare(button, unit) {
      {
        var snapshot = capture(unit);
        var item = current = { snapshot: snapshot, trigger: button, action: 0 };
        clearPreview();
        social.forEach(function (link) {
          var url = encodeURIComponent(taggedUrl(snapshot.url, link.dataset.social));
          link.href = link.dataset.share.replace('{url}', url).replace('{title}', encodeURIComponent(snapshot.headline));
        });
        dialog.showModal();
        close.focus();
        if (!modulePromise) modulePromise = import(SHARE_MODULE).catch(function () { return null; });
        renderQueue = renderQueue.then(function () { return render(item); });
      }
    }

    close.addEventListener('click', function () { dialog.close(); });
    dialog.addEventListener('close', function () {
      if (dialog.open || !current) return;
      var trigger = current.trigger;
      current = null;
      outsidePointer = null;
      clearPreview();
      trigger.focus();
    });
    dialog.addEventListener('cancel', function (event) {
      if (closeMenu(true)) event.preventDefault();
    });
    dialog.addEventListener('keydown', function (event) {
      var entry = openEntry;
      if (!entry) return;
      var row = event.target.closest(rowSelector);
      var inMenu = row && entry.menu.contains(row);
      if (event.key === 'Tab') {
        var controls = [close, share.pill, save.pill];
        if (!manual.hidden) controls.push(manualBox);
        var index = controls.indexOf(inMenu ? entry.pill : event.target);
        if (index < 0) return;
        event.preventDefault();
        closeMenu(false);
        controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
      } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && (inMenu || event.target === entry.pill)) {
        event.preventDefault();
        var options = rows(entry);
        var next = inMenu ? options.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1) : 0;
        if (options[next]) options[next].focus();
      } else if (event.key === ' ' && inMenu && row.tagName === 'A') {
        event.preventDefault();
        row.click();
      }
    });

    function outside(event) {
      var box = dialog.getBoundingClientRect();
      return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
    }

    dialog.addEventListener('pointerdown', function (event) {
      outsidePointer = event.button === 0 && outside(event) ? event.pointerId : null;
    });
    dialog.addEventListener('pointerup', function (event) {
      if (outsidePointer === event.pointerId && outside(event)) {
        if (!closeMenu(true)) dialog.close();
      } else if (openEntry && !openEntry.menu.contains(event.target) && !event.target.closest('.carousel-actions__pill, .os-dlg-close')) {
        closeMenu(false);
      }
      outsidePointer = null;
    });
    dialog.addEventListener('pointercancel', function () { outsidePointer = null; });
    image.addEventListener('load', fitMenu);
    if (root.ResizeObserver) new root.ResizeObserver(fitMenu).observe(dialog);
  }

  var shareButtons = copy.share ? qa('[data-odds-share]') : [];
  var tabs = qa('[data-odds-tab]');

  function select(name, opts) {
    if (TABS.indexOf(name) < 0) name = 'overview';
    state.active = name;
    tabs.forEach(function (tab) {
      var on = tab.getAttribute('data-odds-tab') === name;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
      if (on && opts && opts.focusTab) tab.focus();
    });
    qa('[data-odds-panel]').forEach(function (panel) {
      panel.hidden = panel.getAttribute('data-odds-panel') !== name;
    });
    if (opts && opts.hash && root.location.hash !== '#' + name) {
      root.history.replaceState(null, '', '#' + name);
    }
    if (state.board) loadActiveChart();
  }

  tabs.forEach(function (tab, i) {
    tab.addEventListener('click', function () { select(tab.getAttribute('data-odds-tab'), { hash: true }); });
    tab.addEventListener('keydown', function (e) {
      var j = null;
      if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = tabs.length - 1;
      if (j === null) return;
      e.preventDefault();
      select(tabs[j].getAttribute('data-odds-tab'), { hash: true, focusTab: true });
    });
  });

  function fromHash() {
    var name = decodeURIComponent((root.location.hash || '').replace(/^#/, ''));
    return TABS.indexOf(name) >= 0 ? name : null;
  }

  root.addEventListener('hashchange', function () {
    var name = fromHash();
    if (!name) return;
    select(name, {});
    var list = q('[data-odds-tablist]');
    var reduce = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (list.getBoundingClientRect().top < 0) list.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    var panel = q('#odds-panel-' + name);
    if (panel) panel.focus({ preventScroll: true });
  });

  qa('[data-odds-chart-panel]').forEach(setupPanel);
  if (shareButtons.length) setupShare();

  new MutationObserver(function () {
    Object.keys(panels).forEach(function (slug) {
      if (state.history.get(panels[slug].range)) panels[slug].chart.render();
    });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  select(fromHash() || 'overview', {});
  renderStatus();
  poll.now();
})(window);
