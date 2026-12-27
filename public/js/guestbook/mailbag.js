import { createAnnouncer, fillTokens } from '../collect/kit.js';
import { watchReader } from './core.js';

const HASH = /^#mail-([a-f0-9]{12})$/;

export function mountMailbag(win = globalThis.window) {
  const document = win.document;
  const byId = id => document.getElementById(id);
  const mail = byId('gb-mail');
  if (!mail) return;
  const words = JSON.parse(byId('gb-config').textContent);
  const pageSize = words.mailbagPageSize;
  const wall = byId('gb-wall');
  const keep = byId('gb-keep');
  const root = byId('guestbook');
  const randoms = [...root.querySelectorAll('.gb-random')];
  const slot = byId('gb-mail-linked');
  const lead = byId('gb-mail-lead');
  const lost = byId('gb-mail-missing');
  const failure = byId('gb-mail-failed');
  const announce = createAnnouncer(byId('gb-announce'));
  const readerMoved = watchReader(win);
  const cards = new Map();
  let request = null;
  let queue = [];
  let whole = false;

  function load() {
    request ??= win.fetch(words.mailbagUrl).then(response => {
      if (!response.ok) throw new Error('mailbag');
      return response.json();
    }).catch(error => {
      request = null;
      throw error;
    });
    return request;
  }

  function noteNode(note) {
    const node = byId('gb-note').content.firstElementChild.cloneNode(true);
    const slot = name => node.querySelector(`[data-slot="${name}"]`);
    node.id = `mail-${note.id}`;
    node.classList.toggle('is-short', note.body.length < 70);
    slot('body').append(...note.body.split(/\n{2,}/u).map(part => {
      const paragraph = document.createElement('p');
      paragraph.textContent = part;
      return paragraph;
    }));
    slot('name').textContent = note.name || words.notes.anonymous;
    const link = slot('link');
    link.href = `${words.pagePath}#mail-${note.id}`;
    link.textContent = note.date;
    link.setAttribute('aria-label', fillTokens(words.notes.link_label, { date: note.date, name: note.name || words.notes.anonymous }));
    return node;
  }

  const idOf = node => (node.dataset.id ? `s:${node.dataset.id}` : node.id.slice(5));
  const shownIds = () => [...wall.children].map(idOf);
  const signedNodes = () => [...byId('gb-notes').querySelectorAll('.gb-note')];
  const line = items => win.gbLine(items, pageSize).map(item => item.id);
  const asItem = note => ({ id: note.id, year: note.year, size: note.body.length, pick: note.pick, moment: note.moment });

  async function nodesFor(ids) {
    const missing = ids.some(id => !id.startsWith('s:') && !cards.has(id));
    const notes = missing ? new Map((await load()).map(note => [note.id, note])) : null;
    return ids.map(id => {
      if (id.startsWith('s:')) return signedNodes().find(node => idOf(node) === id)?.cloneNode(true);
      if (!cards.has(id) && notes.has(id)) cards.set(id, noteNode(notes.get(id)));
      return cards.get(id);
    }).filter(Boolean);
  }

  function snapshot() {
    const first = [...wall.children].find(node => node.getBoundingClientRect().bottom > 0);
    return {
      ids: shownIds(), whole, random: root.classList.contains('is-random'),
      at: first ? [idOf(first), first.getBoundingClientRect().top] : null,
    };
  }

  function record(method, ...entry) {
    try { win.history[method](...entry); } catch { }
  }

  const save = () => record('replaceState', { ...win.history.state, gbWall: snapshot() }, '');

  function leave() {
    save();
    try { win.sessionStorage.setItem(`gbWall:${win.gbEntry()}`, JSON.stringify(snapshot())); } catch { }
  }

  function kept() {
    if (win.performance.getEntriesByType('navigation')[0]?.type !== 'back_forward') return null;
    try { return JSON.parse(win.sessionStorage.getItem(`gbWall:${win.gbEntry()}`)) || win.history.state?.gbWall; } catch { return win.history.state?.gbWall; }
  }

  function show(nodes, { append = false } = {}) {
    for (const node of nodes) node.hidden = false;
    if (append) wall.append(...nodes);
    else wall.replaceChildren(...nodes);
    win.gbSeen(nodes.map(idOf));
    keep.textContent = words.mailbag.keep;
    keep.hidden = whole && !queue.length;
  }

  async function refill() {
    const seen = new Set(shownIds());
    queue = line((await load()).filter(note => !seen.has(note.id)).map(asItem));
    whole = true;
  }

  async function skipSeen() {
    if (!root.classList.contains('is-random')) queue = queue.filter(id => !id.startsWith('s:'));
    const seen = win.gbSeen();
    if (!queue.slice(0, pageSize).some(id => seen.has(id)) || queue.every(id => seen.has(id))) return;
    const left = new Set(queue);
    queue = line((whole ? (await load()).map(asItem) : first).filter(item => left.has(item.id)));
  }

  async function keepReading(event) {
    if (keep.getAttribute('aria-disabled') === 'true') return;
    keep.setAttribute('aria-disabled', 'true');
    try {
      await skipSeen();
      if (!queue.length && !whole) await refill();
      const nodes = await nodesFor(queue.slice(0, pageSize));
      queue.splice(0, pageSize);
      show(nodes, { append: true });
      save();
      if (event.detail === 0) nodes[0]?.focus({ preventScroll: true });
    } catch {
      keep.textContent = words.mailbag.failed;
    } finally {
      keep.removeAttribute('aria-disabled');
    }
  }

  function clearLinked() {
    for (const node of [slot, byId('gb-linked'), byId('gb-missing')]) node.hidden = true;
    byId('gb-linked').querySelector('.gb-note')?.remove();
  }

  async function showRandom(event) {
    const button = event.currentTarget;
    if (button.getAttribute('aria-disabled') === 'true') return;
    for (const item of randoms) item.setAttribute('aria-disabled', 'true');
    try {
      const all = (await load()).map(asItem);
      const [openers, moments, others] = win.gbSplit(all.filter(note => note.pick), pageSize);
      const signed = signedNodes().map(node => ({ id: idOf(node), year: 'signed', size: Number(node.dataset.size) }));
      const pools = [openers, moments, { ...others, take: 3 }, { items: signed, take: 1 }, { items: all.filter(note => !note.pick), take: 2 }];
      const next = win.gbDeal(win.gbFresh(pools, new Set(shownIds())), pageSize).map(item => item.id);
      const taken = new Set(next);
      const order = next.concat(line(all.filter(note => !taken.has(note.id))));
      const nodes = await nodesFor(order.slice(0, pageSize));
      save();
      queue = order.slice(pageSize);
      whole = true;
      clearLinked();
      root.classList.add('is-random');
      show(nodes);
      record('pushState', null, '', words.pagePath);
      win.gbEntry();
      root.querySelector('.gb-bar').scrollIntoView({ block: 'start' });
      if (event.detail === 0) nodes[0]?.focus({ preventScroll: true });
      save();
      for (const item of randoms) item.textContent = words.mailbag.random;
      announce(words.mailbag.shuffled);
    } catch {
      button.textContent = words.mailbag.failed;
    } finally {
      for (const item of randoms) item.removeAttribute('aria-disabled');
    }
  }

  function align(at) {
    const node = at && [...wall.children].find(item => idOf(item) === at[0]);
    if (node) win.scrollBy(0, node.getBoundingClientRect().top - at[1]);
  }

  async function restore(saved) {
    try {
      if (saved.ids.join() !== shownIds().join()) {
        const nodes = await nodesFor(saved.ids);
        const seen = new Set(saved.ids);
        whole = false;
        queue = line(first.filter(item => !seen.has(item.id)));
        if (saved.whole) {
          queue = line((await load()).filter(note => !seen.has(note.id)).map(asItem));
          whole = true;
        }
        root.classList.toggle('is-random', saved.random);
        const focused = wall.contains(document.activeElement);
        show(nodes);
        align(saved.at);
        if (focused) nodes.find(node => idOf(node) === saved.at?.[0])?.focus({ preventScroll: true });
      } else align(saved.at);
    } catch {
      keep.textContent = words.mailbag.failed;
    } finally {
      delete wall.dataset.stale;
    }
  }

  async function comeBack(saved) {
    await restore(saved);
    const book = byId('gb-book');
    if (book.getAttribute('aria-busy') === 'false') return;
    const watcher = new win.MutationObserver(() => {
      if (book.getAttribute('aria-busy') !== 'false') return;
      watcher.disconnect();
      if (!readerMoved()) restore(saved);
    });
    watcher.observe(book, { attributes: true, attributeFilter: ['aria-busy'] });
  }

  function place(node, focused = node) {
    if (node === slot) root.scrollIntoView({ block: 'start' });
    else node.scrollIntoView({ block: 'center' });
    focused.focus({ preventScroll: true });
  }

  async function showLinked({ arriving = false, still = false } = {}) {
    const { hash } = win.location;
    const id = HASH.exec(hash)?.[1];
    for (const node of [slot, lead, lost, failure]) node.hidden = true;
    slot.querySelector('.gb-note')?.remove();
    if (!id) return;
    const here = byId(`mail-${id}`);
    if (here && !arriving) {
      if (!still) place(here);
      return;
    }
    const notes = await load().catch(() => null);
    if (win.location.hash !== hash) return;
    const note = notes?.find(item => item.id === id);
    slot.hidden = false;
    byId('gb-intro').before(slot);
    let target = notes ? lost : failure;
    if (note) {
      target = noteNode(note);
      target.removeAttribute('id');
      slot.append(target);
      lead.hidden = false;
      win.gbSeen([id]);
    } else target.hidden = false;
    if (!still && (!arriving || !readerMoved())) place(slot, target);
  }

  const first = [...wall.children].map(node => ({ id: idOf(node), year: node.dataset.year, size: Number(node.dataset.size), pick: true, moment: 'moment' in node.dataset }));
  for (const node of [...wall.children]) {
    cards.set(idOf(node), node);
    if (!node.hidden) continue;
    queue.push(idOf(node));
    node.remove();
  }
  const back = kept();
  if (!back) win.gbSeen(shownIds());

  keep.addEventListener('click', keepReading);
  for (const button of randoms) button.addEventListener('click', showRandom);
  byId('gb-arrivals').addEventListener('click', () => root.classList.remove('is-random'), { capture: true });
  failure.querySelector('button').addEventListener('click', () => showLinked());
  win.addEventListener('pagehide', leave);
  wall.addEventListener('click', event => { if (event.target.closest('a')) save(); });
  win.addEventListener('popstate', async event => {
    const saved = event.state?.gbWall;
    win.gbEntry();
    if (saved) await restore(saved);
    showLinked({ still: Boolean(saved) });
  });
  if (back) comeBack(back).then(() => showLinked({ still: true }));
  else {
    delete wall.dataset.stale;
    showLinked({ arriving: true });
  }
}
