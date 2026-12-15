import { PNG_FAMILIES, PNG_INK, PNG_META, canvasBlob, loadLogo, nativeShare, savePng } from '../collect/share.js';

const WIDTH = 1080;
const HEIGHTS = { post: 1350, story: 1920 };
const LEFT = 96;
const RIGHT = WIDTH - LEFT;
const INNER = RIGHT - LEFT;
const TOP = 96;
const LOGO_SIZE = 88;
const LOGO_TEXT_GAP = 24;
const FOOTER_GAP = 56;
const RULE_COLOR = '#cccccc';
const URL_LABEL = 'whatthefuckjusthappenedtoday.com/odds';

const PARTY = { D: '#0076e8', R: '#e0162b' };
const NEUTRAL = '#767676';
const GRID = '#aeb6bd';
const AXIS = '#64707a';
const LINE = '#dedede';
const DASHES = {
  'odds-k1': [],
  'odds-k2': [8, 2],
  'odds-k3': [3, 2],
  'odds-k4': [6, 2, 1.5, 2],
  'odds-k5': [1.5, 2],
  'odds-k6': [1.5, 2, 1.5, 2, 6, 2],
  'odds-f1': [3, 5],
  'odds-f2': [1.5, 4.5],
};

function font(ctx, size, weight = 400, family = 'sans') {
  ctx.font = `${weight} ${size}px ${PNG_FAMILIES[family]}`;
}

function wrap(ctx, text, width) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? line + ' ' + word : word;
    if (line && ctx.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawTitle(ctx, title, top) {
  for (let size = 54; size >= 40; size -= 2) {
    font(ctx, size, 700, 'serif');
    const lines = wrap(ctx, title, INNER);
    if (lines.length <= 2 || size === 40) {
      const lineHeight = Math.round(size * 1.2);
      lines.slice(0, 3).forEach((line, index) => ctx.fillText(line, LEFT, top + index * lineHeight, INNER));
      return top + Math.min(lines.length, 3) * lineHeight;
    }
  }
}

function rule(ctx, x1, y1, x2, y2, color = LINE) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function changeText(format, value, unit = '', suffix = '') {
  const change = format.change(value);
  return [change.glyph, change.text, change.dir !== 'none' ? unit : '', suffix].filter(Boolean).join(' ');
}

function drawOverview(ctx, snapshot, format, top, bottom) {
  const hero = snapshot.hero;
  const heroWidth = (INNER - 48) / 2;
  ctx.textAlign = 'left';
  hero.forEach((outcome, index) => {
    const x = LEFT + index * (heroWidth + 48);
    font(ctx, 30, 600);
    ctx.fillStyle = PNG_INK;
    ctx.fillText(outcome.label, x, top, heroWidth);
    font(ctx, 76, 700);
    ctx.fillStyle = PARTY[outcome.party] || NEUTRAL;
    ctx.fillText(format.pct(outcome.p), x, top + 36, heroWidth);
    font(ctx, 26);
    ctx.fillStyle = PNG_META;
    ctx.fillText(changeText(format, outcome.change?.['24h'], snapshot.changeUnit, snapshot.changeSuffix), x, top + 120, heroWidth);
  });
  let y = top + 164;
  if (hero.length === 2) {
    const total = (hero[0].p || 0) + (hero[1].p || 0);
    const split = total ? INNER * (hero[0].p || 0) / total : INNER / 2;
    ctx.fillStyle = PARTY[hero[0].party];
    ctx.fillRect(LEFT, y, split, 12);
    ctx.fillStyle = PARTY[hero[1].party];
    ctx.fillRect(LEFT + split, y, INNER - split, 12);
    y += 12;
  }

  const ROWS = 2;
  const rowHeight = 38;
  const titleHeight = 42;
  const gap = 22;
  const groups = snapshot.cards.length;
  const groupHeight = titleHeight + ROWS * rowHeight;
  const used = groups * groupHeight + (groups - 1) * gap;
  y += 34 + Math.max(0, Math.round((bottom - (y + 34) - used) / 2));
  const largest = Math.max(0, ...snapshot.cards.flatMap(card => card.rows.map(row => row.p || 0)));
  const scale = Math.max(0.1, Math.ceil(largest * 10) / 10);
  const barLeft = LEFT + 330;
  const barWidth = 250;

  snapshot.cards.forEach((card, index) => {
    if (index) rule(ctx, LEFT, y - gap / 2 - 4, RIGHT, y - gap / 2 - 4);
    font(ctx, 30, 700);
    ctx.fillStyle = PNG_INK;
    ctx.textAlign = 'left';
    ctx.fillText(card.title, LEFT, y, INNER);
    card.rows.slice(0, ROWS).forEach((row, rowIndex) => {
      const rowY = y + titleHeight + rowIndex * rowHeight;
      font(ctx, 28);
      ctx.fillStyle = PNG_INK;
      ctx.textAlign = 'left';
      ctx.fillText([row.label, row.letter].filter(Boolean).join(' '), LEFT, rowY, barLeft - LEFT - 20);
      ctx.fillStyle = LINE;
      ctx.fillRect(barLeft, rowY + 12, barWidth, 6);
      ctx.fillStyle = PARTY[row.party] || NEUTRAL;
      ctx.fillRect(barLeft, rowY + 12, barWidth * Math.min(1, Math.max(0, (row.p || 0) / scale)), 6);
      ctx.textAlign = 'right';
      ctx.fillStyle = PNG_INK;
      ctx.fillText(format.pct(row.p), RIGHT - 140, rowY, 110);
      ctx.fillStyle = PNG_META;
      ctx.fillText(changeText(format, row.change), RIGHT, rowY, 120);
    });
    y += groupHeight + gap;
  });
  ctx.textAlign = 'left';
}

function strokeSeries(ctx, cls) {
  const classes = cls.split(/\s+/);
  const color = classes.includes('odds-c-d') ? PARTY.D : classes.includes('odds-c-r') ? PARTY.R : NEUTRAL;
  const dash = classes.find(name => Object.hasOwn(DASHES, name));
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = classes.includes('odds-w1') ? 5 : classes.includes('odds-line--faller') ? 3 : 3.5;
  ctx.setLineDash((DASHES[dash] || []).map(length => length * 2));
}

function dot(ctx, point, radius) {
  ctx.beginPath();
  ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function drawChart(ctx, snapshot, { chartModel, format }, top, bottom) {
  const plot = {
    left: LEFT + 72,
    top: top + 16,
    width: INNER - 72 - 296,
    height: bottom - top - 60,
    maxLines: 5,
    maxTicks: 5,
    narrow: false,
  };
  const plotRight = plot.left + plot.width;
  const plotBottom = plot.top + plot.height;
  const model = chartModel(snapshot.series, snapshot.series.map(line => line.id), snapshot.range, plot);

  font(ctx, 24);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  model.yDomain.values.forEach((value) => {
    const y = model.y(value);
    rule(ctx, plot.left, y, plotRight, y, value === model.yDomain.min ? AXIS : GRID);
    ctx.fillStyle = AXIS;
    ctx.fillText(format.yLabel(value, model.yDomain.step), plot.left - 14, y, 60);
  });

  ctx.textAlign = 'center';
  let lastTickRight = -Infinity;
  model.xTicks.forEach(({ x, label }) => {
    rule(ctx, x, plotBottom, x, plotBottom + 9, AXIS);
    const half = ctx.measureText(label).width / 2;
    if (x - half < lastTickRight + 15) return;
    ctx.fillStyle = AXIS;
    ctx.fillText(label, x, plotBottom + 32);
    lastTickRight = x + half;
  });

  ctx.lineJoin = 'round';
  model.series.forEach(({ cls, segments, end }) => {
    strokeSeries(ctx, cls);
    segments.forEach(([first, ...rest]) => {
      if (!rest.length) {
        dot(ctx, first, 3.2);
        return;
      }
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      rest.forEach(({ x, y }) => ctx.lineTo(x, y));
      ctx.stroke();
    });
    dot(ctx, end, 6);
  });

  const labels = model.series.map(({ cls, end, endLabel }) => ({
    cls, end, endLabel, y: end.y, height: endLabel.note ? 62 : 36,
  })).sort((a, b) => a.y - b.y);
  let nextY = plot.top;
  labels.forEach((label) => {
    label.y = Math.max(nextY, label.y);
    nextY = label.y + label.height;
  });
  nextY = plotBottom + 36;
  for (let i = labels.length - 1; i >= 0; i--) {
    const label = labels[i];
    label.y = Math.min(label.y, nextY - label.height);
    nextY = label.y;
  }

  const swatchX = plotRight + 20;
  const labelX = swatchX + 34;
  const labelWidth = RIGHT - labelX;
  ctx.textAlign = 'left';
  labels.forEach(({ cls, end, endLabel, y }) => {
    if (Math.abs(y - end.y) > 3 || end.x < plotRight - 4) {
      rule(ctx, end.x + 7, end.y, plotRight + 4, end.y, GRID);
      rule(ctx, plotRight + 4, end.y, swatchX - 4, y, GRID);
    }
    strokeSeries(ctx, cls);
    ctx.beginPath();
    ctx.moveTo(swatchX, y);
    ctx.lineTo(swatchX + 29, y);
    ctx.stroke();

    font(ctx, 26);
    const value = [endLabel.letter, endLabel.value].filter(Boolean).join(' ');
    const labelSpace = labelWidth - ctx.measureText(value).width - 9;
    font(ctx, 26, 600);
    const name = ctx.measureText(endLabel.name).width > labelSpace ? endLabel.shortName : endLabel.name;
    const nameWidth = Math.min(ctx.measureText(name).width, labelSpace);
    ctx.fillStyle = PNG_INK;
    ctx.fillText(name, labelX, y, labelSpace);
    font(ctx, 26);
    ctx.fillStyle = PNG_META;
    ctx.fillText(value, labelX + nameWidth + 9, y);
    if (endLabel.note) {
      font(ctx, 23);
      ctx.fillText(endLabel.note, labelX, y + 27, labelWidth);
    }
  });
  ctx.textBaseline = 'top';
}

function footerLayout(ctx, snapshot, layoutHeight) {
  font(ctx, 26);
  const sourceLines = wrap(ctx, snapshot.source, INNER).slice(0, 2);
  const logoTop = layoutHeight - TOP - LOGO_SIZE;
  const stampTop = logoTop - FOOTER_GAP - 46 - sourceLines.length * 36;
  return { sourceLines, logoTop, stampTop, ruleTop: stampTop - 24 - 3 };
}

function drawFooter(ctx, snapshot, logo, layout) {
  ctx.fillStyle = RULE_COLOR;
  ctx.fillRect(LEFT, layout.ruleTop, INNER, 3);
  ctx.textAlign = 'left';
  font(ctx, 34);
  ctx.fillStyle = PNG_META;
  const stamp = [snapshot.stampLine, snapshot.badge].filter(Boolean).join(' · ');
  ctx.fillText(stamp, LEFT, layout.stampTop, INNER);
  font(ctx, 26);
  layout.sourceLines.forEach((line, index) => ctx.fillText(line, LEFT, layout.stampTop + 50 + index * 36, INNER));
  ctx.drawImage(logo, LEFT, layout.logoTop, LOGO_SIZE, LOGO_SIZE);
  font(ctx, 34);
  ctx.textBaseline = 'middle';
  ctx.fillText(URL_LABEL, LEFT + LOGO_SIZE + LOGO_TEXT_GAP, layout.logoTop + LOGO_SIZE / 2, INNER - LOGO_SIZE - LOGO_TEXT_GAP);
  ctx.textBaseline = 'top';
}

export async function renderPng(snapshot, { document, format = 'post' }) {
  if (!snapshot.stamp || !snapshot.stampLine) throw new Error('A data timestamp is required for PNG export');
  const height = HEIGHTS[format];
  if (!Number.isInteger(height)) throw new Error('Unknown PNG format');
  const odds = document.defaultView.WTFOdds;
  const logo = await loadLogo(document);
  if (!logo) throw new Error('Logo is unavailable for PNG export');

  const canvas = document.createElement('canvas');
  try {
    canvas.width = WIDTH;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, WIDTH, height);
    ctx.textBaseline = 'top';
    const layoutHeight = HEIGHTS.post;
    ctx.translate(0, Math.round((height - layoutHeight) / 2));

    font(ctx, 34, 600);
    ctx.fillStyle = PNG_META;
    ctx.fillText(snapshot.headline, LEFT, TOP, INNER);
    ctx.fillStyle = PNG_INK;
    let y = drawTitle(ctx, snapshot.title, TOP + 74);
    if (snapshot.range) {
      font(ctx, 30);
      ctx.fillStyle = PNG_META;
      ctx.fillText(snapshot.range.name, LEFT, y + 14, INNER);
      y += 14 + 36;
    }

    const footer = footerLayout(ctx, snapshot, layoutHeight);
    const contentTop = y + 44;
    const contentBottom = footer.ruleTop - 44;
    if (snapshot.unit === 'overview') drawOverview(ctx, snapshot, odds.format, contentTop, contentBottom);
    else drawChart(ctx, snapshot, odds, contentTop, contentBottom);
    drawFooter(ctx, snapshot, logo, footer);
    return await canvasBlob(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function fileName(snapshot, format) {
  const suffix = format === 'story' ? '-story' : '';
  return `wtfjht-odds-${snapshot.unit}${suffix}.png`;
}

export function saveCard(document, snapshot, format, blob) {
  const view = document.defaultView;
  return savePng(document, blob, fileName(snapshot, format), {
    navigator: view.navigator,
    preferFileShare: Boolean(view.matchMedia?.('(pointer: coarse)').matches),
  });
}

export function sendCard(document, snapshot, postBlob) {
  const view = document.defaultView;
  const navigator = view.navigator;
  const link = { url: snapshot.url, title: snapshot.headline };
  let payload = link;
  if (postBlob && typeof navigator.canShare === 'function') {
    try {
      const FileType = view.File || globalThis.File;
      const files = [new FileType([postBlob], fileName(snapshot, 'post'), { type: 'image/png' })];
      const options = [
        { files, url: snapshot.url, title: snapshot.headline },
        { files, text: `${snapshot.headline} ${snapshot.url}` },
        { files },
      ];
      payload = options.find(option => navigator.canShare(option)) || link;
    } catch {
      payload = link;
    }
  }
  return nativeShare(navigator, payload);
}
