(function (root) {
  'use strict';

  var NS = root.WTFOdds = root.WTFOdds || {};
  var F = NS.format;
  var SVG = 'http://www.w3.org/2000/svg';

  function el(name, attrs, parent) {
    var node = document.createElementNS(SVG, name);
    if (attrs) Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(node);
    return node;
  }

  function html(name, cls, text) {
    var node = document.createElement(name);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function swatch(cls) {
    var s = el('svg', { class: 'odds-swatch', width: '18', height: '8', viewBox: '0 0 18 8', 'aria-hidden': 'true', focusable: 'false' });
    el('line', { x1: '1', y1: '4', x2: '17', y2: '4', class: 'odds-line ' + cls }, s);
    return s;
  }
  NS.swatch = swatch;

  function nearestIndex(times, t) {
    var lo = 0, hi = times.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (times[mid] < t) lo = mid + 1; else hi = mid;
    }
    if (lo > 0 && Math.abs(times[lo - 1] - t) <= Math.abs(times[lo] - t)) return lo - 1;
    return lo;
  }

  function chartModel(points, visible, range, box) {
    var ids = new Set(visible);
    var shown = points.filter(function (s) { return ids.has(s.id) && s.points.length; });
    var lo = Infinity, hi = -Infinity, t0 = Infinity, t1 = -Infinity;
    shown.forEach(function (s) {
      s.points.forEach(function (pt) {
        if (pt[1] < lo) lo = pt[1];
        if (pt[1] > hi) hi = pt[1];
        if (pt[0] < t0) t0 = pt[0];
        if (pt[0] > t1) t1 = pt[0];
      });
    });
    var fromMs = Math.min(t0, range.toMs);
    var toMs = Math.max(t1, range.toMs || t1);
    if (toMs - fromMs < range.bucketMs) fromMs = toMs - range.bucketMs;
    var ys = F.yScale(lo, hi, { zero: range.zero, maxLines: box.maxLines });
    var labels = shown.map(function (s) {
      return {
        name: box.narrow || s.note ? s.shortLabel : s.label,
        shortName: s.shortLabel,
        letter: s.letter || '',
        value: F.pct(s.current != null ? s.current : s.points[s.points.length - 1][1]),
        note: s.note || '',
        wrap: !!(box.narrow && s.note)
      };
    });
    var plot = box.measure ? box.measure(ys, labels) : box;
    var x = function (t) { return plot.left + (t - fromMs) / (toMs - fromMs) * plot.width; };
    var y = function (v) { return plot.top + (1 - (v - ys.min) / (ys.max - ys.min)) * plot.height; };
    var maxTicks = plot.maxTicks || Math.max(2, Math.floor(plot.width / 74));
    var ticks = F.ticks(fromMs, toMs, maxTicks);
    ticks.forEach(function (tick) { tick.x = x(tick.t); });

    var gapMs = range.bucketMs * 2;
    var series = shown.map(function (s, i) {
      var segments = [], segment, prevT = null;
      s.points.forEach(function (pt) {
        if (prevT === null || pt[0] - prevT > gapMs) {
          segment = [];
          segments.push(segment);
        }
        segment.push({ x: x(pt[0]), y: y(pt[1]) });
        prevT = pt[0];
      });
      return { source: s, cls: s.cls, segments: segments, endLabel: labels[i], end: segment[segment.length - 1] };
    });
    return { yDomain: ys, xTicks: ticks, fromMs: fromMs, toMs: toMs, x: x, y: y, series: series, plot: plot };
  }
  NS.chartModel = chartModel;

  function createChart(panel, opts) {
    var copy = opts.copy;
    var frame = panel.querySelector('[data-odds-frame]');
    var readout = panel.querySelector('[data-odds-readout]');
    var live = panel.querySelector('[data-odds-live]');
    var summary = panel.querySelector('[data-odds-summary]');
    var message = panel.querySelector('[data-odds-chart-message]');
    var skeleton = panel.querySelector('[data-odds-skeleton]');

    var svg = el('svg', { class: 'odds-chart__svg', 'aria-hidden': 'true', focusable: 'false' });
    svg.style.display = 'none';
    frame.appendChild(svg);

    var data = null;
    var geo = null;
    var cursor = -1;
    var pinnedTouch = false;
    var lastWidth = 0;

    function visibleSeries() {
      if (!data) return [];
      return data.series.filter(function (s) { return s.visible && s.points.length; });
    }

    function setMessage(text) {
      if (skeleton) skeleton.hidden = true;
      if (text) {
        message.textContent = text;
        message.hidden = false;
        svg.style.display = 'none';
      } else {
        message.hidden = true;
      }
    }

    function loading() {
      if (skeleton) skeleton.hidden = false;
      message.hidden = true;
      svg.style.display = 'none';
      readout.textContent = '';
    }

    function setData(next) {
      data = next;
      cursor = -1;
      render();
    }

    function render() {
      if (!data) return;
      var width = frame.clientWidth;
      if (width < 40) return;
      lastWidth = width;
      var series = visibleSeries();
      if (!series.length) {
        setMessage(copy.chart.empty);
        writeReadout(-1);
        writeSummary([]);
        return;
      }
      setMessage('');
      svg.style.display = '';
      while (svg.firstChild) svg.removeChild(svg.firstChild);

      var narrow = width < 520;
      var height = width < 480 ? 240 : 300;
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      svg.setAttribute('width', width);
      svg.setAttribute('height', height);

      var model = chartModel(series, series.map(function (s) { return s.id; }), data, {
        narrow: narrow,
        maxLines: height < 260 ? 4 : 5,
        measure: function (ys, labels) { return measurePlot(ys, labels, width, height); }
      });
      var m = model.plot, pw = m.width, ph = m.height;
      var x = model.x, y = model.y, ys = model.yDomain;

      var grid = el('g', { class: 'odds-chart__grid' }, svg);
      ys.values.forEach(function (v) {
        var yy = Math.round(y(v)) + 0.5;
        el('line', { x1: m.left, x2: m.left + pw, y1: yy, y2: yy, class: v === ys.min ? 'odds-chart__axis' : 'odds-chart__gridline' }, grid);
        var label = el('text', { x: m.left - 6, y: yy, class: 'odds-chart__tick', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, grid);
        label.textContent = F.yLabel(v, ys.step);
      });

      var xg = el('g', { class: 'odds-chart__xaxis' }, svg);
      var lastRight = -Infinity;
      model.xTicks.forEach(function (tk) {
        var xx = Math.round(tk.x) + 0.5;
        el('line', { x1: xx, x2: xx, y1: m.top + ph, y2: m.top + ph + 4, class: 'odds-chart__axis' }, xg);
        var tx = el('text', { x: xx, y: m.top + ph + 17, class: 'odds-chart__tick', 'text-anchor': 'middle' }, xg);
        tx.textContent = tk.label;
        var w = tx.getComputedTextLength ? tx.getComputedTextLength() : tk.label.length * 7;

        if (xx - w / 2 < 0 || xx + w / 2 > width || xx - w / 2 < lastRight + 6) { xg.removeChild(tx); return; }
        lastRight = xx + w / 2;
      });

      var lines = el('g', { class: 'odds-chart__lines' }, svg);
      model.series.forEach(function (s) {
        var d = '';
        s.segments.forEach(function (segment) {
          segment.forEach(function (pt, i) {
            d += (i ? 'L' : 'M') + pt.x.toFixed(1) + ',' + pt.y.toFixed(1);
          });
        });
        el('path', { d: d, class: 'odds-line ' + s.cls }, lines);
        s.segments.forEach(function (segment) {
          if (segment.length !== 1) return;
          el('circle', { cx: segment[0].x, cy: segment[0].y, r: 1.6, class: 'odds-dot ' + s.cls }, lines);
        });
        el('circle', { cx: s.end.x, cy: s.end.y, r: 3, class: 'odds-dot odds-dot--end ' + s.cls }, lines);
      });

      var lh = 16;
      var top = m.top + 6, bottom = m.top + ph;
      var labels = model.series.map(function (s) {
        var label = s.endLabel;
        label.cls = s.cls;
        label.want = s.end.y;
        label.endX = s.end.x;
        label.y = label.want;
        return label;
      });
      labels.sort(function (a, b) { return a.want - b.want; });

      labels.forEach(function (l) { l.h = l.wrap ? lh * 2 - 2 : lh; });
      for (var i = 0; i < labels.length; i++) {
        if (i === 0) labels[i].y = Math.max(labels[i].y, top);
        else labels[i].y = Math.max(labels[i].y, labels[i - 1].y + labels[i - 1].h);
      }
      for (var j = labels.length - 1; j >= 0; j--) {
        var cap = j === labels.length - 1 ? bottom - (labels[j].h - lh) : labels[j + 1].y - labels[j].h;
        labels[j].y = Math.min(labels[j].y, cap);
      }
      var lg = el('g', { class: 'odds-chart__labels' }, svg);
      var lx = m.left + pw + 8;
      labels.forEach(function (l) {
        if (Math.abs(l.y - l.want) > 2 || l.endX < m.left + pw - 2) {
          el('polyline', { points: [l.endX + 3, l.want, m.left + pw + 2, l.want, lx - 1, l.y].join(' '), class: 'odds-chart__leader' }, lg);
        }
        el('line', { x1: lx, x2: lx + 14, y1: l.y, y2: l.y, class: 'odds-line ' + l.cls }, lg);
        var t = el('text', { x: lx + 18, y: l.y, class: 'odds-chart__label', 'dominant-baseline': 'middle' }, lg);
        writeLabel(t, l, lx + 18);
      });

      var cross = el('g', { class: 'odds-chart__cross', visibility: 'hidden' }, svg);
      var crossLine = el('line', { y1: m.top, y2: m.top + ph, class: 'odds-chart__crossline' }, cross);
      var crossDots = series.map(function (s) {
        return el('circle', { r: 3.5, class: 'odds-dot odds-dot--cross ' + s.cls }, cross);
      });
      var hit = el('rect', { x: m.left, y: m.top, width: pw, height: ph, class: 'odds-chart__hit' }, svg);

      var set = new Set();
      series.forEach(function (s) { s.points.forEach(function (pt) { set.add(pt[0]); }); });
      var times = Array.from(set).sort(function (a, b) { return a - b; });

      geo = { m: m, pw: pw, ph: ph, x: x, y: y, fromMs: model.fromMs, toMs: model.toMs, times: times,
        series: series, cross: cross, crossLine: crossLine, crossDots: crossDots, hit: hit };

      hit.addEventListener('pointermove', onPointer);
      hit.addEventListener('pointerdown', onPointer);
      hit.addEventListener('pointerleave', function (e) {
        if (e.pointerType === 'mouse') setCursor(-1, false);
      });

      writeSummary(series);
      setCursor(cursor >= times.length ? times.length - 1 : cursor, false);
    }

    function measurePlot(ys, labels, width, height) {
      var probe = el('g', { class: 'odds-chart__probe' }, svg);
      var maxLabel = 0;
      labels.forEach(function (l) {
        var t = el('text', { class: 'odds-chart__label' }, probe);
        writeLabel(t, l);
        var chars = l.name.length + (l.letter ? l.letter.length + 1 : 0) + l.value.length + l.note.length + 2;
        var labelWidth = t.getComputedTextLength ? t.getComputedTextLength() : chars * 7;
        if (l.wrap && t.lastChild && t.lastChild.getComputedTextLength) {

          var noteW = t.lastChild.getComputedTextLength();
          labelWidth = Math.max(labelWidth - noteW, noteW);
        }
        if (!(labelWidth > 0)) labelWidth = chars * 7;
        maxLabel = Math.max(maxLabel, labelWidth);
      });
      var yProbe = el('text', { class: 'odds-chart__tick' }, probe);
      yProbe.textContent = F.yLabel(ys.max, ys.step);
      var yLabelW = (yProbe.getComputedTextLength && yProbe.getComputedTextLength()) || 28;
      svg.removeChild(probe);

      var m = { top: 10, right: Math.ceil(maxLabel) + 30, bottom: 28, left: Math.ceil(yLabelW) + 8 };
      return {
        left: m.left, top: m.top, width: Math.max(60, width - m.left - m.right),
        height: height - m.top - m.bottom
      };
    }

    function writeLabel(textNode, l, x) {
      textNode.textContent = '';
      var name = document.createElementNS(SVG, 'tspan');
      name.textContent = l.name + ' ';
      if (l.letter) {

        var party = document.createElementNS(SVG, 'tspan');
        party.setAttribute('class', 'odds-party');
        party.textContent = l.letter;
        name.appendChild(party);
        name.appendChild(document.createTextNode(' '));
      }
      var val = document.createElementNS(SVG, 'tspan');
      val.setAttribute('class', 'odds-chart__label-value');
      val.textContent = l.value;
      textNode.appendChild(name);
      textNode.appendChild(val);
      if (l.note) {
        var note = document.createElementNS(SVG, 'tspan');
        note.setAttribute('class', 'odds-chart__label-note');
        if (l.wrap) {
          note.setAttribute('x', x == null ? 0 : x);
          note.setAttribute('dy', '1.15em');
          note.textContent = l.note;
        } else {
          note.textContent = ' ' + l.note;
        }
        textNode.appendChild(note);
      }
    }

    function valueAt(s, t) {
      var times = s.times || (s.times = s.points.map(function (p) { return p[0]; }));
      var i = nearestIndex(times, t);
      if (i < 0) return null;
      if (Math.abs(times[i] - t) > data.bucketMs * 1.5) return null;
      return s.points[i];
    }

    function onPointer(e) {
      if (!geo) return;
      var rect = svg.getBoundingClientRect();
      var scale = rect.width ? lastWidth / rect.width : 1;
      var px = (e.clientX - rect.left) * scale;
      var t = geo.fromMs + (px - geo.m.left) / geo.pw * (geo.toMs - geo.fromMs);
      pinnedTouch = e.pointerType !== 'mouse';
      setCursor(nearestIndex(geo.times, t), false);
    }

    function setCursor(index, announce) {
      cursor = index;
      if (!geo) return;
      if (index < 0) {
        geo.cross.setAttribute('visibility', 'hidden');
        writeReadout(-1);
        return;
      }
      var t = geo.times[index];
      var xx = geo.x(t);
      geo.crossLine.setAttribute('x1', xx);
      geo.crossLine.setAttribute('x2', xx);
      geo.series.forEach(function (s, i) {
        var pt = valueAt(s, t);
        var dot = geo.crossDots[i];
        if (pt) {
          dot.setAttribute('cx', geo.x(pt[0]));
          dot.setAttribute('cy', geo.y(pt[1]));
          dot.setAttribute('visibility', 'inherit');
        } else {
          dot.setAttribute('visibility', 'hidden');
        }
      });
      geo.cross.setAttribute('visibility', 'visible');
      var text = writeReadout(t);
      if (announce && live) live.textContent = text;
    }

    function writeReadout(t) {
      readout.textContent = '';
      var series = geo ? geo.series : visibleSeries();
      if (!series.length) return '';
      var rows = series.map(function (s) {
        var v;
        if (t < 0) v = s.current != null ? s.current : s.points[s.points.length - 1][1];
        else { var pt = valueAt(s, t); v = pt ? pt[1] : null; }
        return { s: s, v: v };
      }).sort(function (a, b) { return (b.v == null ? -1 : b.v) - (a.v == null ? -1 : a.v); });
      var when = t < 0 ? copy.chart.latest : F.moment(t);
      readout.appendChild(html('span', 'odds-readout__time', when));
      var spoken = [when];
      rows.forEach(function (r) {
        var item = html('span', 'odds-readout__item');
        item.appendChild(swatch(r.s.cls));
        item.appendChild(html('span', 'odds-readout__name', r.s.shortLabel));
        if (r.s.letter) item.appendChild(html('span', 'odds-party', r.s.letter));
        item.appendChild(html('span', 'odds-readout__value', F.pct(r.v)));
        readout.appendChild(item);
        spoken.push(r.s.label + ' ' + F.pct(r.v));
      });
      return spoken.join(', ');
    }

    function writeSummary(series) {
      if (!summary || !data) return;
      summary.textContent = F.fill(copy.chart.summary, {
        range: data.rangeName || '',
        count: series.length,
        lines: series.map(function (s) {
          return s.label + ' ' + F.pct(s.current != null ? s.current : s.points[s.points.length - 1][1]);
        }).join(', ')
      });
    }

    frame.addEventListener('keydown', function (e) {
      if (!geo || !geo.times.length) return;
      var n = geo.times.length;
      var i = cursor;
      var step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowLeft') i = i < 0 ? n - 1 : Math.max(0, i - step);
      else if (e.key === 'ArrowRight') i = i < 0 ? n - 1 : Math.min(n - 1, i + step);
      else if (e.key === 'Home') i = 0;
      else if (e.key === 'End') i = n - 1;
      else if (e.key === 'Escape' && cursor >= 0) i = -1;
      else return;
      e.preventDefault();
      setCursor(i, true);
    });
    frame.addEventListener('blur', function () {
      if (!pinnedTouch) setCursor(-1, false);
    });
    document.addEventListener('pointerdown', function (e) {
      if (pinnedTouch && !frame.contains(e.target)) { pinnedTouch = false; setCursor(-1, false); }
    });

    if (root.ResizeObserver) {
      new ResizeObserver(function () {
        if (frame.clientWidth >= 40 && Math.abs(frame.clientWidth - lastWidth) > 1) render();
      }).observe(frame);
    }

    return {
      setData: setData,
      render: render,
      loading: loading,
      error: function (text) { data = null; geo = null; setMessage(text); readout.textContent = ''; },
      hasData: function () { return !!data; }
    };
  }

  NS.createChart = createChart;
})(window);
