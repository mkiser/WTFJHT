/* What Are the Odds? — formatting helpers (classic script, defer).
 *
 * Times display in America/New_York, in the site's byline style
 * ("Dec 9, 1:15am ET"). Probabilities arrive as fractions 0..1 and display
 * as percent with one decimal. Changes arrive in percentage points.
 */
(function (root) {
  'use strict';

  var NS = root.WTFOdds = root.WTFOdds || {};
  var TZ = 'America/New_York';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var HOUR = 3600 * 1000;
  var DAY = 24 * HOUR;

  var partsFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hourCycle: 'h23'
  });
  var partsCache = new Map();

  // Wall-clock parts in New York time for a UTC millisecond value.
  function et(ms) {
    var hit = partsCache.get(ms);
    if (hit) return hit;
    var out = {};
    partsFormatter.formatToParts(new Date(ms)).forEach(function (p) {
      if (p.type !== 'literal') out[p.type] = Number(p.value);
    });
    if (out.hour === 24) out.hour = 0;
    if (partsCache.size > 5000) partsCache.clear();
    partsCache.set(ms, out);
    return out;
  }

  function clock(parts, withMinutes) {
    var h = parts.hour % 12 || 12;
    var suffix = parts.hour < 12 ? 'am' : 'pm';
    if (!withMinutes && parts.minute === 0) return h + suffix;
    return h + ':' + String(parts.minute).padStart(2, '0') + suffix;
  }

  function dayLabel(parts) {
    return MONTHS[parts.month - 1] + ' ' + parts.day;
  }

  function sameDay(a, b) {
    return a.year === b.year && a.month === b.month && a.day === b.day;
  }

  // "1:15am ET" when the moment falls on today's New York date, else "Dec 9, 1:15am ET".
  function stamp(ms, nowMs) {
    if (!Number.isFinite(ms)) return '';
    var p = et(ms);
    var today = et(Math.floor((nowMs == null ? Date.now() : nowMs) / 60000) * 60000);
    var time = clock(p, true) + ' ET';
    return sameDay(p, today) ? time : dayLabel(p) + ', ' + time;
  }

  // Crosshair label: always dated.
  function moment(ms) {
    var p = et(ms);
    return dayLabel(p) + ', ' + clock(p, true) + ' ET';
  }

  function pct(p) {
    if (p == null || !Number.isFinite(p)) return '—';
    return (Math.round(p * 1000) / 10).toFixed(1) + '%';
  }

  function pctBare(p) {
    if (p == null || !Number.isFinite(p)) return '—';
    return (Math.round(p * 1000) / 10).toFixed(1);
  }

  function range(low, high) {
    if (low == null || high == null) return '—';
    return pctBare(low) + '–' + pctBare(high) + '%';
  }

  // A change in points. Returns {glyph, text, dir} with dir in up | down | flat | none.
  function change(value) {
    if (value == null || !Number.isFinite(value)) return { glyph: '', text: '—', dir: 'none', value: null };
    var rounded = Math.round(value * 10) / 10;
    if (Math.abs(rounded) < 0.05) return { glyph: '', text: '0.0', dir: 'flat', value: 0 };
    return {
      glyph: rounded > 0 ? '▴' : '▾',
      text: Math.abs(rounded).toFixed(1),
      dir: rounded > 0 ? 'up' : 'down',
      value: rounded
    };
  }

  function fill(template, values) {
    return String(template == null ? '' : template).replace(/\{(\w+)\}/g, function (m, key) {
      return Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : m;
    });
  }

  // Short name for direct labels on narrow charts: last name, keeping suffixes.
  function shortName(label) {
    var words = String(label || '').trim().split(/\s+/);
    if (words.length < 2) return label;
    var last = words[words.length - 1];
    if (/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(last) && words.length > 2) {
      return words[words.length - 2] + ' ' + last;
    }
    return last;
  }

  /* Time ticks aligned to New York wall-clock boundaries.
   * Steps are tried from fine to coarse; the first that yields no more than
   * maxTicks ticks wins. Hour steps land on hours divisible by the step;
   * day steps land on midnights. */
  var STEPS = [
    { kind: 'hour', n: 1 }, { kind: 'hour', n: 2 }, { kind: 'hour', n: 3 },
    { kind: 'hour', n: 6 }, { kind: 'hour', n: 12 },
    { kind: 'day', n: 1 }, { kind: 'day', n: 2 }, { kind: 'day', n: 3 },
    { kind: 'day', n: 7 }, { kind: 'day', n: 14 }, { kind: 'day', n: 28 }
  ];

  function ticks(fromMs, toMs, maxTicks) {
    var span = toMs - fromMs;
    if (!(span > 0)) return [];
    for (var i = 0; i < STEPS.length; i++) {
      var step = STEPS[i];
      var approx = step.kind === 'hour' ? span / (step.n * HOUR) : span / (step.n * DAY);
      if (approx > maxTicks + 1) continue;
      var out = candidates(fromMs, toMs, step);
      if (out.length <= maxTicks || i === STEPS.length - 1) return out;
    }
    return [];
  }

  function candidates(fromMs, toMs, step) {
    var out = [];
    var start = Math.ceil(fromMs / HOUR) * HOUR;
    var lastDayKey = null;
    for (var t = start; t <= toMs; t += HOUR) {
      var p = et(t);
      if (p.minute !== 0) continue;
      if (step.kind === 'hour') {
        if (p.hour % step.n !== 0) continue;
        out.push({ t: t, label: p.hour === 0 ? dayLabel(p) : clock(p, false), major: p.hour === 0 });
      } else {
        if (p.hour !== 0) continue;
        var key = p.year + '-' + p.month + '-' + p.day;
        if (key === lastDayKey) continue;
        lastDayKey = key;
        // Weekly and longer steps anchor on Sundays so ticks stay put as data arrives.
        if (step.n >= 7) {
          var weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
          var weekNo = Math.floor(Date.UTC(p.year, p.month - 1, p.day) / (7 * DAY));
          if (weekday !== 0 || weekNo % (step.n / 7) !== 0) continue;
        } else {
          var dayNo = Math.floor(Date.UTC(p.year, p.month - 1, p.day) / DAY);
          if (dayNo % step.n !== 0) continue;
        }
        out.push({ t: t, label: dayLabel(p), major: true });
      }
    }
    return out;
  }

  // Nice percent steps for the y axis, in fraction units.
  var Y_STEPS = [0.005, 0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25];

  function yScale(minV, maxV, opts) {
    var maxLines = (opts && opts.maxLines) || 5;
    var zero = opts && opts.zero;
    var lo = zero ? 0 : minV;
    var hi = maxV;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
    if (hi - lo < 0.01) { hi += 0.01; lo = Math.max(0, lo - 0.01); }
    var pad = (hi - lo) * 0.12;
    if (!zero) lo = Math.max(0, lo - pad);
    hi = Math.min(1, hi + pad);
    for (var i = 0; i < Y_STEPS.length; i++) {
      var s = Y_STEPS[i];
      var a = Math.floor(lo / s + 1e-9) * s;
      var b = Math.ceil(hi / s - 1e-9) * s;
      if ((b - a) / s <= maxLines) return build(a, Math.min(1, b), s);
    }
    return build(0, 1, 0.25);

    function build(a, b, s) {
      var values = [];
      for (var v = a; v <= b + 1e-9; v += s) values.push(Math.round(v * 10000) / 10000);
      return { min: a, max: b, step: s, values: values };
    }
  }

  function yLabel(v, step) {
    var decimals = step < 0.01 ? 1 : 0;
    return (v * 100).toFixed(decimals) + '%';
  }

  NS.format = {
    TZ: TZ, HOUR: HOUR, DAY: DAY, day: function (ms) { return dayLabel(et(ms)); },
    et: et, stamp: stamp, moment: moment, pct: pct, pctBare: pctBare, range: range,
    change: change, fill: fill, shortName: shortName, ticks: ticks, yScale: yScale, yLabel: yLabel
  };
})(window);
