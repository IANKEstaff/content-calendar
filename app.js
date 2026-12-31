'use strict';
/* Content calendar. No build step, no libraries.
   Data lives in board.json in a GitHub repository, and is cached in this browser. */

const FILE = 'board.json', STORE = 'content-calendar', CONF = 'content-calendar-connection';
const $ = id => document.getElementById(id);
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
const clone = x => JSON.parse(JSON.stringify(x));
const stable = x => JSON.stringify(x, (k, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(n => [n, v[n]])) : v);
const same = (a, b) => stable(a) === stable(b);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'color') el.style.setProperty('--c', v);
    else if (k in el && !k.includes('-') && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter(x => x != null && x !== false));
  return el;
}

/* ---------- data ---------- */
const fresh = () => ({
  version: 1, title: 'Content calendar',
  lists: [['ideas', 'Ideas'], ['writing', 'Writing'], ['design', 'Designing'], ['scheduled', 'Scheduled'], ['posted', 'Posted']]
    .map(([id, name], i) => ({ id, name, pos: i + 1, done: id === 'posted' })),
  labels: [['instagram', 'Instagram', '#d6336c'], ['facebook', 'Facebook', '#2f6fde'], ['tiktok', 'TikTok', '#12a5a5'], ['youtube', 'YouTube', '#d9480f'],
    ['linkedin', 'LinkedIn', '#5f4bc4'], ['email', 'Email', '#b58100'], ['blog', 'Blog', '#5c8a1f']].map(([id, name, color], i) => ({ id, name, color, pos: i + 1 })),
  pages: [], cards: []
});
const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
let conf = read(CONF);
const cached = read(STORE) || {};
const upgrade = d => { if (d && !Array.isArray(d.pages)) d.pages = []; return d; }; // boards saved before pages existed
let state = upgrade(cached.state) || fresh(), base = upgrade(cached.base) || null, sha = cached.sha || null;

function cache() {
  try { localStorage.setItem(STORE, JSON.stringify({ state, base, sha })); }
  catch { toast('This browser is out of storage, so changes may not be kept here.'); }
}
const byPos = (a, b) => a.pos - b.pos || (a.id < b.id ? -1 : 1);
const lists = () => [...state.lists].sort(byPos);
const labels = () => [...state.labels].sort(byPos);
const pages = () => [...state.pages].sort(byPos);
const pageOf = c => state.pages.find(p => p.id === c.page);
const cardsIn = id => state.cards.filter(c => !c.archived && c.listId === id).sort(byPos);
const nextPos = arr => arr.reduce((m, x) => Math.max(m, x.pos), 0) + 1;
const isDone = c => !!(state.lists.find(l => l.id === c.listId) || {}).done;
const newCard = (o = {}) => ({ id: uid(), title: '', page: '', format: '', notes: '', date: '', time: '', link: '', labels: [], checklist: [], archived: false,
  listId: lists()[0].id, pos: 0, ...o });

function valid(d) {
  return d && typeof d.title === 'string' && Array.isArray(d.lists) && d.lists.length > 0 && Array.isArray(d.labels) && Array.isArray(d.cards)
    && [...d.lists, ...d.labels, ...d.cards].every(x => x && typeof x.id === 'string' && typeof x.pos === 'number')
    && d.cards.every(c => typeof c.title === 'string' && Array.isArray(c.labels) && Array.isArray(c.checklist));
}
function changed(redraw = true) {
  cache();
  if (redraw) render();
  if (conf) { setStatus('busy', 'Saving…'); clearTimeout(saveTimer); saveTimer = setTimeout(() => sync(), 1500); }
}

/* Three-way merge, field by field, so two devices can edit different things at once. */
function merge(b, mine, theirs) {
  const pick = (bv, m, t) => same(m, bv) ? t : m;
  const out = { ...theirs, title: pick(b.title, mine.title, theirs.title) };
  for (const key of ['lists', 'labels', 'pages', 'cards']) {
    const M = new Map(mine[key].map(x => [x.id, x])), T = new Map(theirs[key].map(x => [x.id, x])), B = new Map(b[key].map(x => [x.id, x]));
    out[key] = [];
    for (const id of new Set([...T.keys(), ...M.keys()])) {
      const m = M.get(id), t = T.get(id), o = B.get(id);
      if (m && t) {
        const r = {};
        for (const f of new Set([...Object.keys(t), ...Object.keys(m)])) {
          const v = pick((o || t)[f], m[f], t[f]);
          if (v !== undefined) r[f] = v;
        }
        out[key].push(r);
      } else { const x = m || t; if (!o || !same(x, o)) out[key].push(x); } // a delete loses to an edit
    }
  }
  if (!out.lists.length) out.lists = clone(theirs.lists);
  const ids = new Set(out.lists.map(l => l.id)), first = [...out.lists].sort(byPos)[0].id;
  for (const c of out.cards) if (!ids.has(c.listId)) c.listId = first;
  return out;
}

/* ---------- GitHub ---------- */
let saveTimer, syncing = null, again = false;
const superseded = new Set();
const enc = s => { const b = new TextEncoder().encode(s); let r = ''; for (let i = 0; i < b.length; i += 8192) r += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(r); };
const dec = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));

async function gh(c, path, opt = {}) {
  let r;
  try {
    r = await fetch(`https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}${path}`, {
      cache: 'no-store', ...opt, headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${c.token}` } });
  } catch { throw Object.assign(new Error('Can’t reach GitHub. Your changes are kept on this device and will save when you’re back online.'), { status: 0 }); }
  if (r.ok) return r.json();
  const msg = { 401: 'GitHub didn’t accept the token. It may have expired. Make a new one and connect again.',
    403: 'GitHub refused. Check that the token has Contents set to “Read and write” for this repository.',
    404: 'GitHub can’t find that repository. Check the name, and that the token was given access to it.' }[r.status] || `GitHub answered with an error (${r.status}). Try again in a minute.`;
  throw Object.assign(new Error(msg), { status: r.status });
}
async function pull(c) {
  let f;
  try { f = await gh(c, `/contents/${FILE}`); }
  catch (e) { if (e.status !== 404) throw e; await gh(c, ''); return null; } // repo is there, file isn't yet
  if (f.encoding !== 'base64') f = { sha: f.sha, content: (await gh(c, `/git/blobs/${f.sha}`)).content };
  let data; try { data = JSON.parse(dec(f.content)); } catch { /* handled below */ }
  if (!valid(data)) throw new Error(`${FILE} in the repository is damaged. Restore an earlier version from its history on GitHub.`);
  return { sha: f.sha, data: upgrade(data) };
}
async function push(c, data, oldSha) {
  const r = await gh(c, `/contents/${FILE}`, { method: 'PUT', body: JSON.stringify({ message: 'Update content calendar', content: enc(JSON.stringify(data, null, 1)), ...(oldSha ? { sha: oldSha } : {}) }) });
  return r.content.sha;
}
const strip = d => { const { savedAt, ...rest } = d; return rest; };
const dirty = () => !base || !same(strip(state), strip(base));

function absorb(remote) {
  state = merge(base || { title: state.title, lists: [], labels: [], pages: [], cards: [] }, state, remote.data); // no base yet: keep both sides
  if (sha) superseded.add(sha);
  base = remote.data; sha = remote.sha; cache(); renderSoon();
}
function sync(check = false) {
  if (!conf) return Promise.resolve();
  if (syncing) { again = true; return syncing; }
  clearTimeout(saveTimer);
  syncing = run(check).finally(() => { syncing = null; if (again) { again = false; if (dirty()) sync(); } });
  return syncing;
}
async function run(check) {
  const c = conf;
  try {
    if (check) { const r = await pull(c); if (conf !== c) return; if (r && r.sha !== sha && !superseded.has(r.sha)) absorb(r); }
    for (let n = 0; dirty(); n++) {
      setStatus('busy', 'Saving…');
      const sent = { ...clone(state), savedAt: new Date().toISOString() }; // savedAt makes every version unique
      try {
        const s = await push(c, sent, sha);
        if (conf !== c) return;
        if (sha) superseded.add(sha);
        sha = s; base = sent; cache();
      } catch (e) {
        if (![409, 422].includes(e.status) || n > 5) throw e;
        await new Promise(r => setTimeout(r, 400 * n));
        const r = await pull(c);
        if (conf !== c) return;
        if (r && r.sha !== sha && (!superseded.has(r.sha) || n > 3)) absorb(r); else if (!r) sha = null;
      }
    }
    setStatus('ok', 'Saved to GitHub');
  } catch (e) { if (conf === c) setStatus('bad', e.status === 0 ? 'Offline, kept on this device' : 'Not saving. See why', e.message); }
}
let problem = '';
function setStatus(cls, text, why = '') { problem = why; $('status').className = 'status ' + cls; $('status').textContent = text; }
function idleStatus() { conf ? setStatus('busy', 'Checking GitHub…') : setStatus('', 'Only on this device. Connect GitHub'); }

/* ---------- dates ---------- */
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => iso(new Date());
const nice = s => day(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(s.slice(0, 4) !== today().slice(0, 4) ? { year: 'numeric' } : {}) });
const clock = t => new Date(`2000-01-01T${t}`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/* ---------- view ---------- */
const ui = { view: localStorage.getItem(STORE + '-view') || 'board', q: '', on: new Set(), pg: new Set(), composer: null, month: today().slice(0, 7) };
let drag = null, waiting = false;
const shown = c => !c.archived && (!ui.pg.size || ui.pg.has(c.page)) && (!ui.on.size || c.labels.some(l => ui.on.has(l))) && (!ui.q || (c.title + ' ' + c.notes + ' ' + (c.format || '') + ' ' + (pageOf(c)?.name || '')).toLowerCase().includes(ui.q));

function renderSoon() { // background updates must not interrupt someone's typing or dragging
  if (drag || document.activeElement?.matches('.list-name,.board-title')) waiting = true; else render();
}
function settle() { if (waiting) { waiting = false; render(); } }

function cardEl(c, small) {
  const pg = pageOf(c), tags = labels().filter(l => c.labels.includes(l.id)), done = isDone(c), n = c.checklist.filter(i => i.done).length, t = today();
  return h('button', { type: 'button', className: 'card' + (pg ? ' paged' : '') + (done ? ' is-done' : ''), 'data-id': c.id, color: pg?.color || tags[0]?.color, title: small ? c.title : null,
    onclick: () => { if (!justDragged) openCard(c.id); } },
    pg ? h('div', { className: 'page-name' }, pg.name) : null,
    tags.length ? h('div', { className: 'tags' }, tags.map(l => h('span', { className: 'tag', color: l.color }, l.name))) : null,
    small && c.time ? h('span', { className: 'time' }, clock(c.time)) : null,
    h('span', { className: small ? 't' : '' }, c.title),
    c.date || c.format || c.checklist.length ? h('div', { className: 'meta' },
      c.format ? h('span', {}, c.format) : null,
      c.date ? h('span', { className: done ? '' : c.date < t ? 'late' : c.date === t ? 'is-today' : '' },
        (!done && c.date < t ? 'Late: ' : '') + (c.date === t ? 'Today' : nice(c.date)) + (c.time ? ', ' + clock(c.time) : '')) : null,
      c.checklist.length ? h('span', {}, `${n} of ${c.checklist.length} steps`) : null) : null);
}

function render() {
  const old = document.querySelector('.board'), x = old?.scrollLeft || 0, ys = {};
  document.querySelectorAll('.cards[data-list]').forEach(e => { ys[e.dataset.list] = e.scrollTop; });
  const gy = document.querySelector('.grid')?.scrollTop || 0;
  const composing = document.activeElement?.id === 'composer', sel = composing && document.activeElement.selectionStart;
  const focusId = document.activeElement?.closest?.('.card')?.dataset.id;
  document.title = state.title; if (document.activeElement !== $('title')) $('title').value = state.title;
  $('v-board').setAttribute('aria-pressed', ui.view === 'board'); $('v-cal').setAttribute('aria-pressed', ui.view === 'cal');
  const chips = (xs, on, cls) => xs.map(l => h('button', { type: 'button', className: cls, color: l.color, 'aria-pressed': String(on.has(l.id)),
    onclick: () => { on.has(l.id) ? on.delete(l.id) : on.add(l.id); render(); } }, l.name));
  const fx = $('filters').scrollLeft;
  $('filters').replaceChildren(...chips(pages(), ui.pg, 'chip page-chip'), state.pages.length ? h('span', { className: 'split' }) : '', ...chips(labels(), ui.on, 'chip'));
  $('filters').scrollLeft = fx;
  $('main').replaceChildren(ui.view === 'board' ? boardEl() : calEl());
  const b = document.querySelector('.board'); if (b) b.scrollLeft = x;
  document.querySelectorAll('.cards[data-list]').forEach(e => { e.scrollTop = ys[e.dataset.list] || 0; });
  if (gy && document.querySelector('.grid')) document.querySelector('.grid').scrollTop = gy;
  if (composing && $('composer')) { $('composer').focus(); $('composer').setSelectionRange(sel, sel); }
  else if (focusId) document.querySelector(`.card[data-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true });
}

function boardEl() {
  const all = lists(), empty = !state.cards.some(c => !c.archived);
  return h('div', { className: 'board' }, all.map((l, i) => {
    const cs = cardsIn(l.id).filter(shown);
    return h('section', { className: 'list', 'data-list': l.id, 'aria-label': l.name },
      h('div', { className: 'list-head' },
        h('input', { className: 'list-name', value: l.name, maxLength: 60, 'aria-label': 'List name',
          onkeydown: e => { if (e.key === 'Enter') e.target.blur(); },
          onchange: e => { const v = e.target.value.trim(), x = state.lists.find(y => y.id === l.id); if (v && x) x.name = v; waiting = true; changed(false); }, onblur: () => setTimeout(settle) }),
        h('span', { className: 'count' }, String(cs.length)),
        h('button', { type: 'button', className: 'plain icon', 'aria-label': `Options for ${l.name}`, onclick: () => openList(l.id) }, '•••')),
      h('div', { className: 'cards', 'data-list': l.id }, cs.map(c => cardEl(c)),
        i === 0 && empty ? h('p', { className: 'hint' }, 'Add your first post below, or use Paste from Slack to bring in a whole list at once.') : null),
      h('div', { className: 'list-foot' }, ui.composer?.id === l.id ? composerEl(l.id)
        : h('button', { type: 'button', className: 'plain', onclick: () => { ui.composer = { id: l.id, text: '' }; render(); $('composer').focus(); } }, 'Add a post')));
  }), h('div', { className: 'add-list' }, h('button', { type: 'button', onclick: () => {
    const l = { id: uid(), name: 'New list', pos: nextPos(state.lists), done: false }; state.lists.push(l); changed();
    const i = document.querySelector(`.list[data-list="${l.id}"] .list-name`); i.scrollIntoView({ inline: 'nearest' }); i.focus(); i.select();
  } }, 'Add a list')));
}
const onePage = () => ui.pg.size === 1 ? [...ui.pg][0] : '';
function composerEl(id) {
  const close = () => { ui.composer = null; render(); };
  const add = () => {
    const t = ui.composer.text.trim(); if (!t) return close();
    state.cards.push(newCard({ title: t, listId: id, pos: nextPos(cardsIn(id)), page: onePage(), labels: [...ui.on] }));
    ui.composer.text = ''; changed(); $('composer').focus();
    const box = document.querySelector(`.cards[data-list="${CSS.escape(id)}"]`); box.scrollTop = box.scrollHeight;
  };
  return h('div', { className: 'composer' },
    h('textarea', { id: 'composer', rows: 2, value: ui.composer.text, placeholder: 'What’s the post?', 'aria-label': 'Post title', oninput: e => { ui.composer.text = e.target.value; },
      onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); add(); } if (e.key === 'Escape') close(); } }),
    h('div', { className: 'row' }, h('button', { type: 'button', className: 'primary', onclick: add }, 'Add post'), h('button', { type: 'button', className: 'plain', onclick: close }, 'Cancel')));
}

function calEl() {
  const [y, m] = ui.month.split('-').map(Number), first = new Date(y, m - 1, 1), start = new Date(y, m - 1, 1 - first.getDay());
  const weeks = Math.ceil((first.getDay() + new Date(y, m, 0).getDate()) / 7), t = today(), by = {};
  for (const c of state.cards.filter(shown)) (by[c.date] ||= []).push(c);
  const go = n => { ui.month = iso(new Date(y, m - 1 + n, 1)).slice(0, 7); render(); };
  const days = Array.from({ length: weeks * 7 }, (_, i) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i), s = iso(d);
    const cs = (by[s] || []).sort((a, b) => (a.time || '99').localeCompare(b.time || '99') || (pageOf(a)?.pos ?? 99) - (pageOf(b)?.pos ?? 99) || byPos(a, b));
    return h('div', { className: 'day' + (d.getMonth() !== m - 1 ? ' out' : '') + (s === t ? ' today' : '') + (cs.length ? '' : ' empty'), 'data-date': s },
      h('button', { type: 'button', className: 'day-n', 'aria-label': `Add a post on ${nice(s)}`, title: 'Add a post on this day', onclick: () => openCard(null, { date: s, page: onePage() }) },
        h('span', { className: 'short' }, String(d.getDate())), h('span', { className: 'long' }, nice(s))), cs.map(c => cardEl(c, true)));
  });
  const loose = (by[''] || []).filter(c => !isDone(c)).sort(byPos);
  return h('div', { className: 'cal' },
    h('section', { className: 'month' },
      h('div', { className: 'month-head' }, h('h2', {}, first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })),
        h('button', { type: 'button', 'aria-label': 'Previous month', onclick: () => go(-1) }, '‹'), h('button', { type: 'button', 'aria-label': 'Next month', onclick: () => go(1) }, '›'),
        h('button', { type: 'button', onclick: () => { ui.month = today().slice(0, 7); render(); } }, 'Today')),
      h('div', { className: 'dow' }, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => h('span', {}, d))),
      h('div', { className: 'grid' }, days),
      days.every(d => d.matches('.empty,.out')) ? h('p', { className: 'hint phone-only' }, 'Nothing scheduled this month. Tap New post, or open a post and set its date.') : null),
    h('aside', { className: 'tray', 'data-date': '' }, h('h2', {}, `No date yet (${loose.length})`),
      h('div', { className: 'cards' }, loose.length ? loose.map(c => cardEl(c)) : h('p', { className: 'hint' }, 'Posts without a date wait here. Open one to set its date, or drag it onto a day.'))));
}

/* ---------- drag (mouse, pen, and long-press on touch) ---------- */
let press = null, justDragged = false;
$('main').addEventListener('pointerdown', e => {
  const el = e.target.closest('.card');
  if (!el || e.button || press || drag) return;
  press = { el, id: el.dataset.id, x: e.clientX, y: e.clientY, pid: e.pointerId, touch: e.pointerType === 'touch' };
  if (press.touch) press.timer = setTimeout(() => begin(press.x, press.y), 300);
});
function begin(x, y) {
  const r = press.el.getBoundingClientRect(), ghost = press.el.cloneNode(true);
  ghost.classList.add('ghost'); ghost.style.width = r.width + 'px'; document.body.append(ghost);
  press.el.classList.add('held'); document.body.classList.add('dragging');
  drag = { ...press, ghost, dx: x - r.left, dy: y - r.top, x, y, target: null }; press = null;
  if (drag.touch) navigator.vibrate?.(15);
  move(); drag.raf = requestAnimationFrame(autoscroll);
}
function move() {
  const { x, y, el, ghost, dx, dy } = drag;
  ghost.style.left = x - dx + 'px'; ghost.style.top = y - dy + 'px';
  const under = document.elementFromPoint(x, y);
  if (ui.view === 'board') {
    const box = under?.closest('.list')?.querySelector('.cards'); if (!box) return;
    const before = [...box.querySelectorAll('.card')].find(c => { if (c === el) return false; const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
    if (before ? el.nextElementSibling !== before : el !== box.lastElementChild) before ? before.before(el) : box.append(el);
    drag.target = box;
  } else {
    const d = under?.closest('[data-date]') || null;
    if (d !== drag.target) { drag.target?.classList.remove('over'); d?.classList.add('over'); drag.target = d; }
  }
}
function autoscroll() {
  if (!drag) return;
  const edge = (el, axis) => { if (!el) return; const r = el.getBoundingClientRect(), p = axis === 'x' ? drag.x : drag.y, a = axis === 'x' ? r.left : r.top, b = axis === 'x' ? r.right : r.bottom;
    const v = p < a + 45 ? -9 : p > b - 45 ? 9 : 0; if (v) axis === 'x' ? el.scrollLeft += v : el.scrollTop += v; };
  if (ui.view === 'board') { edge(document.querySelector('.board'), 'x'); edge(drag.target, 'y'); }
  else edge(document.querySelector(matchMedia('(max-width:760px)').matches ? '.cal' : '.grid'), 'y');
  move(); drag.raf = requestAnimationFrame(autoscroll);
}
document.addEventListener('pointermove', e => {
  if (press && e.pointerId === press.pid) {
    const far = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (press.touch) { if (far > 9) { clearTimeout(press.timer); press = null; } } else if (far > 5) begin(press.x, press.y);
  }
  if (drag && e.pointerId === drag.pid) { drag.x = e.clientX; drag.y = e.clientY; }
});
function end(drop) {
  if (press) { clearTimeout(press.timer); press = null; }
  if (!drag) return;
  const d = drag; if (drop) move();
  drag = null; cancelAnimationFrame(d.raf); d.ghost.remove(); document.body.classList.remove('dragging');
  justDragged = true; setTimeout(() => { justDragged = false; }, 50); waiting = false;
  const c = state.cards.find(x => x.id === d.id);
  if (!drop || !c || !d.target) return render();
  if (ui.view === 'board') {
    const pos = el => el?.matches('.card') ? state.cards.find(x => x.id === el.dataset.id)?.pos : undefined;
    const a = pos(d.el.previousElementSibling), b = pos(d.el.nextElementSibling), id = d.target.dataset.list;
    const list = state.lists.find(l => l.id === id); if (!list) return render();
    const p = a != null && b != null ? (a + b) / 2 : a != null ? a + 1 : b != null ? b - 1 : 1;
    if (c.listId === id && (a == null || a < c.pos) && (b == null || c.pos < b)) return render();
    c.listId = id; c.pos = p;
    if (a != null && b != null && (p === a || p === b)) { // ran out of room between neighbours: renumber
      c.pos = p + 1e-9; cardsIn(id).sort((m, n) => m === c ? (n.pos <= a ? 1 : -1) : n === c ? (m.pos <= a ? -1 : 1) : byPos(m, n)).forEach((m, i) => { m.pos = i + 1; });
    }
  } else { if (c.date === d.target.dataset.date) return render(); c.date = d.target.dataset.date; if (!c.date) c.time = ''; }
  changed();
}
document.addEventListener('pointerup', () => end(true));
document.addEventListener('pointercancel', () => end(false));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && drag) end(false); });
document.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false });
$('main').addEventListener('contextmenu', e => { if (press?.touch || drag) e.preventDefault(); });

/* ---------- dialogs ---------- */
let onClose = null;
function show(...kids) { $('dlg').replaceChildren(h('div', { className: 'pane' }, kids)); if (!$('dlg').open) $('dlg').showModal(); }
const shut = () => $('dlg').close();
$('dlg').addEventListener('close', () => { const f = onClose; onClose = null; f?.(); });
$('dlg').addEventListener('pointerdown', e => { if (e.target === $('dlg')) { document.activeElement?.blur(); shut(); } });
const field = (name, el) => h('label', { className: 'f' }, name, el);
const btn = (text, onclick, className = '') => h('button', { type: 'button', className, onclick }, text);

function openCard(id, preset) {
  const draft = id ? null : newCard(preset), get = () => draft || state.cards.find(c => c.id === id), c = get(); if (!c) return;
  const set = (k, v) => { const x = get(); if (!x) return; x[k] = v; if (!draft) changed(); };
  const err = h('p', { className: 'err', hidden: true }, 'Give the post a title first.');
  const title = h('textarea', { className: 'big', rows: 2, value: c.title, 'aria-label': 'Title', placeholder: 'What’s the post?',
    oninput: e => { const v = e.target.value.replace(/\n/g, ' ').trim(); if (v) { err.hidden = true; set('title', v); } else if (draft) draft.title = ''; }, onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); if (draft) add(); } } });
  const linkBox = h('span', {});
  const drawLink = () => { const v = get()?.link || ''; linkBox.replaceChildren(/^https?:\/\//i.test(v) ? h('a', { href: v, target: '_blank', rel: 'noopener noreferrer' }, 'Open link') : ''); };
  const steps = h('div', { className: 'found' });
  const drawSteps = () => {
    const save = f => { const l = clone(get()?.checklist || []); f(l); set('checklist', l); };
    steps.replaceChildren(...get().checklist.map((s, i) => h('div', { className: 'row' + (s.done ? ' done-item' : '') },
      h('input', { type: 'checkbox', checked: s.done, 'aria-label': `Done: ${s.text}`, onchange: e => { save(l => { l[i].done = e.target.checked; }); drawSteps(); } }),
      h('input', { type: 'text', value: s.text, 'aria-label': 'Step', onchange: e => { const v = e.target.value.trim(); save(l => { v ? l[i].text = v : l.splice(i, 1); }); if (!v) drawSteps(); } }),
      btn('Remove', () => { save(l => l.splice(i, 1)); drawSteps(); }, 'plain'))));
  };
  const step = h('input', { type: 'text', placeholder: 'Add a step, like “shoot video”', 'aria-label': 'New step', onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); addStep(); } } });
  const addStep = () => { const v = step.value.trim(); if (!v || !get()) return; set('checklist', [...get().checklist, { text: v, done: false }]); step.value = ''; drawSteps(); step.focus(); };
  const commit = () => { draft.pos = nextPos(cardsIn(draft.listId)); state.cards.push(draft); changed(); };
  const add = () => { if (!draft.title) { err.hidden = false; return title.focus(); } shut(); };
  if (draft) onClose = () => { if (draft.title) commit(); };
  show(title, err,
    h('div', { className: 'three' },
      field('List', h('select', { onchange: e => { set('listId', e.target.value); set('pos', nextPos(cardsIn(e.target.value).filter(x => x.id !== id))); } }, lists().map(l => h('option', { value: l.id, selected: l.id === c.listId }, l.name)))),
      field('Post date', h('input', { type: 'date', value: c.date, onchange: e => set('date', e.target.value) })),
      field('Time', h('input', { type: 'time', value: c.time, onchange: e => set('time', e.target.value) }))),
    h('div', { className: 'row' },
      state.pages.length ? field('Page', h('select', { onchange: e => set('page', e.target.value) }, h('option', { value: '', selected: !pageOf(c) }, 'No page'), pages().map(p => h('option', { value: p.id, selected: p.id === c.page }, p.name)))) : null,
      field('Format', h('input', { type: 'text', value: c.format || '', placeholder: 'Reel, carousel, static…', onchange: e => set('format', e.target.value.trim()) }))),
    h('div', { className: 'wrap', role: 'group', 'aria-label': 'Channels' }, labels().map(l => h('button', { type: 'button', className: 'chip', color: l.color, 'aria-pressed': String(c.labels.includes(l.id)),
      onclick: e => { const has = get().labels.includes(l.id); e.currentTarget.setAttribute('aria-pressed', !has); set('labels', has ? get().labels.filter(x => x !== l.id) : [...get().labels, l.id]); } }, l.name))),
    field('Caption and notes', h('textarea', { rows: 6, value: c.notes, oninput: e => set('notes', e.target.value) })),
    field('Link to the design, video or Slack message', h('input', { type: 'url', value: c.link, placeholder: 'https://', oninput: e => { set('link', e.target.value.trim()); drawLink(); } })), linkBox,
    h('h3', {}, 'Steps'), steps, h('div', { className: 'row' }, step, btn('Add step', addStep)),
    h('div', { className: 'foot' }, draft
      ? [btn('Add post', add, 'primary'), btn('Discard', () => { onClose = null; shut(); }, 'plain')]
      : [btn('Done', shut, 'primary'), btn('Copy caption', async () => { try { await navigator.clipboard.writeText(get()?.notes || ''); toast('Caption copied'); } catch { toast('This browser blocked copying. Select the caption and copy it yourself.'); } }), h('span', { className: 'grow' }),
        btn('Archive', () => { set('archived', true); shut(); toast('Post archived', 'Undo', () => { set('archived', false); }); }, 'plain')]));
  drawSteps(); drawLink(); if (draft) title.focus(); else $('dlg').querySelector('.foot .primary').focus({ preventScroll: true }); $('dlg').scrollTop = 0;
}

function openList(id) {
  const get = () => state.lists.find(l => l.id === id), l = get(), n = cardsIn(id).length;
  const shift = by => { const a = lists(), i = a.findIndex(x => x.id === id), o = a[i + by]; if (!o) return; const p = o.pos; if (p === a[i].pos) a.forEach((x, k) => { x.pos = k + 1; }); [o.pos, a[i].pos] = [a[i].pos, o.pos]; changed(); shut(); };
  const at = lists().findIndex(x => x.id === id);
  show(h('h2', {}, l.name),
    h('label', { className: 'row' }, h('input', { type: 'checkbox', checked: l.done, onchange: e => { get().done = e.target.checked; changed(); } }), 'Posts in this list are finished (never marked late)'),
    h('div', { className: 'wrap' }, h('button', { type: 'button', disabled: at === 0, onclick: () => shift(-1) }, 'Move left'), h('button', { type: 'button', disabled: at === state.lists.length - 1, onclick: () => shift(1) }, 'Move right')),
    n || state.lists.length === 1 ? h('p', { className: 'soft' }, n ? 'To delete this list, move or archive its posts first.' : 'The board needs at least one list.') : null,
    h('div', { className: 'foot' }, btn('Done', shut, 'primary'), h('span', { className: 'grow' }),
      n || state.lists.length === 1 ? null : btn('Delete list', () => { state.lists = state.lists.filter(x => x.id !== id); const f = lists()[0].id; state.cards.forEach(c => { if (c.listId === id) c.listId = f; }); if (ui.composer?.id === id) ui.composer = null; changed(); shut(); }, 'plain')));
}

/* ---------- paste from Slack ---------- */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function parseLine(raw) {
  let s = raw.replace(/^[\s•◦▪*\-–—]+/, '').replace(/^\d{1,2}[.)]\s+/, '').replace(/^\[[ x]?\]\s*/i, '').trim();
  if (!s || /^(.{0,40}\s)?\[?\d{1,2}:\d\d\s?([ap]m)?\]?$/i.test(s) || /^(new|today|yesterday|\(edited\)|\d+ repl(y|ies).*)$/i.test(s)) return null; // Slack names and timestamps
  let date = '';
  const use = (m, y, mo, d) => {
    mo = +mo; d = +d; const now = new Date(); let yr = y ? (+y < 100 ? 2000 + +y : +y) : now.getFullYear();
    if (!y && (now - new Date(yr, mo - 1, d)) / 864e5 > 60) yr++;
    const t = new Date(yr, mo - 1, d); if (t.getMonth() !== mo - 1 || t.getDate() !== d) return;
    date = iso(t); const rest = (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').replace(/^[\s:,\-–—|]+|[\s:,\-–—|]+$/g, ''); if (rest) s = rest;
  };
  const wd = '(?:\\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\.?,?\\s+)?'; let m;
  if ((m = s.match(new RegExp(wd + '\\b(\\d{4})-(\\d\\d?)-(\\d\\d?)\\b', 'i')))) use(m, m[1], m[2], m[3]);
  else if ((m = s.match(new RegExp(wd + '\\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|ember)?\\.?\\s+(\\d\\d?)(?:st|nd|rd|th)?\\b(?:,?\\s+(20\\d\\d)\\b)?', 'i')))) use(m, m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, m[2]);
  else if ((m = s.match(new RegExp(wd + '(?<![\\d/])(\\d\\d?)/(\\d\\d?)(?:/(20\\d\\d|\\d\\d))?(?![\\d/])', 'i')))) use(m, m[3], m[1], m[2]);
  return { title: s, date, on: true };
}
function openPaste() {
  let rows = [], target = lists()[0].id, page = onePage();
  const out = h('div', { className: 'found' }), go = btn('Add posts', () => {
    const add = rows.filter(r => r.on && r.title.trim()), ids = new Set(); let p = nextPos(cardsIn(target));
    for (const r of add) { const c = newCard({ title: r.title.trim(), date: r.date, page, listId: target, pos: p++ }); ids.add(c.id); state.cards.push(c); }
    changed(); shut(); toast(`Added ${add.length} post${add.length === 1 ? '' : 's'}`, 'Undo', () => { state.cards = state.cards.filter(c => !ids.has(c.id)); changed(); });
  }, 'primary');
  const count = () => { const n = rows.filter(r => r.on).length; go.disabled = !n; go.textContent = n ? `Add ${n} post${n === 1 ? '' : 's'}` : 'Add posts'; };
  const draw = () => { out.replaceChildren(...rows.map(r => h('div', { className: 'row' },
    h('input', { type: 'checkbox', checked: r.on, 'aria-label': `Include ${r.title}`, onchange: e => { r.on = e.target.checked; count(); } }),
    h('input', { type: 'text', value: r.title, 'aria-label': 'Title', oninput: e => { r.title = e.target.value; } }),
    h('input', { type: 'date', value: r.date, 'aria-label': 'Post date', onchange: e => { r.date = e.target.value; } })))); count(); };
  const box = h('textarea', { rows: 6, 'aria-label': 'Text from Slack', placeholder: 'Jan 5 - Market update reel\n1/7: Open house carousel\nBuyer tips email', oninput: e => { rows = e.target.value.split('\n').map(parseLine).filter(Boolean); draw(); } });
  show(h('h2', {}, 'Paste from Slack'), h('p', { className: 'soft' }, 'Copy the message in Slack and paste it here. Each line becomes a post, and dates like “Jan 5” or “1/5” are picked up. Fix or untick anything before adding.'),
    box, out, field('Add them to', h('select', { onchange: e => { target = e.target.value; } }, lists().map(l => h('option', { value: l.id }, l.name)))),
    state.pages.length ? field('Page', h('select', { onchange: e => { page = e.target.value; } }, h('option', { value: '' }, 'No page'), pages().map(p => h('option', { value: p.id, selected: p.id === page }, p.name)))) : null,
    h('div', { className: 'foot' }, go, btn('Cancel', shut, 'plain')));
  count(); box.focus();
}

/* ---------- settings ---------- */
const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
function connectEl() {
  if (conf) return [h('p', {}, 'Saving to ', ext(`https://github.com/${encodeURIComponent(conf.owner)}/${encodeURIComponent(conf.repo)}/commits`, `${conf.owner}/${conf.repo}`), '. Every save is kept in its history.'),
    problem ? h('p', { className: 'err' }, problem) : null,
    h('div', { className: 'wrap' }, btn('Try saving now', async () => { await sync(true); openSettings(); }),
      btn('Disconnect this device', () => {
        if (dirty() && !confirm('Some changes haven’t reached GitHub yet. Disconnecting removes them from this device. Disconnect anyway?')) return;
        conf = null; clearTimeout(saveTimer); localStorage.removeItem(CONF); state = fresh(); base = null; sha = null; superseded.clear(); problem = ''; cache(); idleStatus(); render(); openSettings();
      }, 'plain'))];
  const guess = location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] : '';
  const owner = h('input', { type: 'text', value: guess, autocomplete: 'off', autocapitalize: 'none', spellcheck: false }), repo = h('input', { type: 'text', value: 'content-calendar-data', autocapitalize: 'none', spellcheck: false }),
    token = h('input', { type: 'password', autocomplete: 'off', placeholder: 'github_pat_…' }), err = h('p', { className: 'err', hidden: true, role: 'alert' });
  const go = btn('Connect', async () => {
    const c = { owner: owner.value.trim(), repo: repo.value.trim(), token: token.value.trim() }, fail = m => { err.textContent = m; err.hidden = false; };
    if (!c.owner || !c.repo || !c.token) return fail('Fill in all three boxes.');
    go.disabled = true; go.textContent = 'Connecting…'; err.hidden = true;
    try {
      const info = await gh(c, '');
      if (!info.private) return fail('That repository is public, so anyone could read your calendar. Make it private on GitHub, then connect again.');
      const r = await pull(c);
      if (r) { // keep anything already made on this device
        const mine = state.cards, used = new Set(mine.map(x => x.listId)), tagged = new Set(mine.flatMap(x => x.labels)), m = clone(r.data);
        const join = (k, xs) => { const has = new Set(m[k].map(x => x.id)); m[k].push(...xs.filter(x => !has.has(x.id))); };
        join('pages', state.pages); join('lists', state.lists.filter(l => used.has(l.id))); join('labels', state.labels.filter(l => tagged.has(l.id))); join('cards', mine);
        state = m; base = r.data; sha = r.sha;
      } else { base = null; sha = null; }
      conf = c; localStorage.setItem(CONF, JSON.stringify(c)); cache(); render(); await sync();
      if (problem) openSettings(); else { shut(); toast('Connected. Your calendar now saves to GitHub.'); }
    } catch (e) { fail(e.message); } finally { go.disabled = false; go.textContent = 'Connect'; }
  }, 'primary');
  return [h('p', {}, 'Right now posts are only kept in this browser. Connect GitHub to keep them safe and open them on any device.'),
    h('ol', {}, h('li', {}, ext('https://github.com/new?name=content-calendar-data&visibility=private', 'Create a private repository'), ' called content-calendar-data.'),
      h('li', {}, ext('https://github.com/settings/personal-access-tokens/new?name=Content+calendar&contents=write', 'Create a token'), '. Under Repository access choose “Only select repositories” and pick content-calendar-data. Under Permissions, set Contents to “Read and write”.'),
      h('li', {}, 'Paste the token here.')),
    h('div', { className: 'row' }, field('GitHub username', owner), field('Repository', repo)), field('Token', token),
    h('p', { className: 'soft' }, 'The token stays in this browser and is only sent to GitHub. Don’t connect on a shared computer.'), err, h('div', {}, go)];
}
function tagEditor(heading, word, key, on, clear, uses) {
  const all = () => [...state[key]].sort(byPos), label = word === 'page' ? 'Page name' : 'Channel name';
  return [h('h3', {}, heading), h('div', { className: 'found' }, all().map(l => { const get = () => state[key].find(x => x.id === l.id); return h('div', { className: 'row' },
    h('input', { type: 'color', value: l.color, 'aria-label': `Color for ${l.name}`, onchange: e => { get().color = e.target.value; changed(); } }),
    h('input', { type: 'text', value: l.name, maxLength: 30, 'aria-label': label, onchange: e => { const v = e.target.value.trim(); if (v) { get().name = v; changed(); } else e.target.value = get().name; } }),
    btn('Remove', () => {
      const n = state.cards.filter(c => uses(c, l.id)).length;
      if (n && !confirm(`Remove “${l.name}”? ${n} post${n === 1 ? '' : 's'} will stay on the board without it.`)) return;
      state[key] = state[key].filter(x => x.id !== l.id); state.cards.forEach(c => { if (uses(c, l.id)) clear(c, l.id); }); on.delete(l.id); changed(); openSettings();
    }, 'plain')); })),
    h('div', {}, btn(`Add a ${word}`, () => { state[key].push({ id: uid(), name: `New ${word}`, color: '#5b6b8c', pos: nextPos(state[key]) }); changed(); openSettings(); const a = $('dlg').querySelectorAll(`[aria-label="${label}"]`); a[a.length - 1].focus(); a[a.length - 1].select(); }))];
}
function openSettings() {
  const old = state.cards.filter(c => c.archived), file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async e => {
    let d; try { d = JSON.parse(await e.target.files[0].text()); } catch { /* handled below */ }
    if (!valid(d)) return toast('That file isn’t a backup from this board.');
    upgrade(d);
    if (!confirm(`Replace everything on this board with the backup (${d.cards.length} posts)?`)) return;
    state = d; changed(); shut(); toast('Backup restored');
  } });
  show(h('h2', {}, 'Settings'), h('h3', {}, 'GitHub'), connectEl(),
    tagEditor('Pages', 'page', 'pages', ui.pg, c => { c.page = ''; }, (c, id) => c.page === id),
    tagEditor('Channels', 'channel', 'labels', ui.on, (c, id) => { c.labels = c.labels.filter(x => x !== id); }, (c, id) => c.labels.includes(id)),
    h('h3', {}, `Archived posts (${old.length})`), old.length ? h('div', { className: 'found' }, old.map(c => h('div', { className: 'row' }, h('span', { className: 'grow' }, c.title),
      btn('Restore', () => { const x = state.cards.find(y => y.id === c.id); if (x) x.archived = false; changed(); openSettings(); }),
      btn('Delete', () => { if (confirm(`Delete “${c.title}” for good?`)) { state.cards = state.cards.filter(x => x.id !== c.id); changed(); openSettings(); } }, 'plain')))) : h('p', { className: 'soft' }, 'Posts you archive show up here.'),
    h('h3', {}, 'Backup'), h('div', { className: 'wrap' }, btn('Download backup', () => { const u = URL.createObjectURL(new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' })); h('a', { href: u, download: `content-calendar-${today()}.json` }).click(); setTimeout(() => URL.revokeObjectURL(u), 5000); }), btn('Restore a backup', () => file.click()), file),
    h('div', { className: 'foot' }, btn('Done', shut)));
}

let toastTimer;
function toast(text, action, fn) {
  const el = $('toast'); el.replaceChildren(h('span', {}, text), action ? btn(action, () => { el.hidden = true; fn(); }) : ''); el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, action ? 7000 : 4000);
}

/* ---------- start ---------- */
$('title').addEventListener('change', e => { const v = e.target.value.trim(); if (v) state.title = v; e.target.value = state.title; changed(false); document.title = state.title; });
$('title').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
$('title').addEventListener('blur', () => setTimeout(settle));
$('search').addEventListener('input', e => { ui.q = e.target.value.trim().toLowerCase(); render(); });
for (const [id, v] of [['v-board', 'board'], ['v-cal', 'cal']]) $(id).addEventListener('click', () => { ui.view = v; localStorage.setItem(STORE + '-view', v); render(); });
$('new').addEventListener('click', () => openCard(null, { page: onePage(), labels: [...ui.on] }));
$('paste').addEventListener('click', openPaste);
$('settings').addEventListener('click', openSettings);
$('status').addEventListener('click', openSettings);
document.addEventListener('visibilitychange', () => { document.hidden ? dirty() && sync() : sync(true); });
addEventListener('online', () => sync(true));
addEventListener('beforeunload', e => { if (conf && dirty()) e.preventDefault(); });
addEventListener('storage', e => { // same board open in two tabs
  if (e.key === CONF) location.reload();
  if (e.key === STORE && !conf && e.newValue) { const d = JSON.parse(e.newValue); if (valid(d.state)) { state = upgrade(d.state); renderSoon(); } }
});
setInterval(() => { if (!document.hidden) sync(true); }, 60000);
idleStatus(); render(); sync(true);
