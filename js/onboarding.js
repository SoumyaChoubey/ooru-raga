// onboarding.js - the first-visit cover, the tips and the help sheet.
//
// A first visit goes: cover, then three tips, one at a time, each waiting for its moment.
// What has been seen is kept in localStorage as a list, e.g. "cover,area,musicians".

import { openSheet, closeSheet } from './phone.js';

const $ = (id) => document.getElementById(id);
const SEEN_KEY = 'ooru-raga-seen';
const TICK_MS = 250;
const FLIP_STAYS_MS = 10000;
const RING_AREAS = ['koramangala', 'hebbal', 'whitefield', 'kengeri', 'indiranagar']; // the first four that aren't playing
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

// Read while the page loads: main.js writes the current area into the address as soon as it starts,
// and after that a shared link looks the same as a plain visit.
const sharedId = location.hash.slice(1);

// In order. `wait` is how much playing time passes before the tip shows, in ms.
const press = matchMedia('(hover: hover) and (pointer: fine)').matches ? 'Click' : 'Tap';
const TIPS = {
  area: { spot: 'tip-sides', wait: 700, title: `${press} another area`, text: 'Every area plays its own raga.' },
  musicians: { spot: 'tip-dock', wait: 6000, title: 'These are your musicians', text: `${press} to mute one. Hold to hear it alone.` },
  flip: { spot: 'tip-sides', wait: 20000, title: 'Flip the record', text: 'Side B plays it as Carnatic jazz.' },
};

function readSeen() {
  try {
    const saved = localStorage.getItem(SEEN_KEY);
    return new Set(saved === null ? [] : ['cover', ...saved.split(',')]);
  } catch {
    return new Set(); // private window or blocked storage: remembered until the page closes
  }
}

const sheetOpen = () => !!document.querySelector('dialog[open]');

export function initOnboarding(app) {
  const cover = $('cover');
  let seen = readSeen();
  let step = null; // the tip showing, or the next one due
  let wait = 0; // ms of playing left before it shows
  let tip = null; // what's on screen: { name, parts, rings, shownFor }
  let timer = null;
  let lastTick = 0;
  let touching = false;
  let side = document.documentElement.dataset.side;

  function save() {
    if (!seen.has('cover')) return;
    try {
      localStorage.setItem(SEEN_KEY, [...seen].join(','));
    } catch {
      // not remembered, so the cover comes back on the next visit
    }
  }

  // ---------------------------------------------------------------- cover

  function offerCover() {
    if (seen.has('cover') || sheetOpen()) return;
    if (app.playing) return coverDone(); // they found the play button on their own
    const shared = app.areas.byId.get(sharedId);
    if (shared && shared === app.area) $('cover-line').textContent = `You're about to hear ${shared.name}.`;
    openSheet('cover');
  }

  function coverDone() {
    if (seen.has('cover')) return;
    seen.add('cover');
    save();
    wake();
  }

  $('cover-go').addEventListener('click', () => {
    if (cover.classList.contains('closing')) return; // a double tap would start, then pause
    if (!app.playing) app.togglePlay(); // first, and inside the tap: iPhones only allow sound from a tap
    coverDone();
    closeSheet(cover);
  });
  $('cover-choose').addEventListener('click', () => {
    if (cover.classList.contains('closing')) return;
    coverDone();
    if (!app.isPhone()) {
      closeSheet(cover); // the playlist is already in view
      cover.addEventListener('close', () => $('area-search').focus(), { once: true });
      return;
    }
    openSheet('sheet-areas'); // slides up over the cover, which then leaves unnoticed
    setTimeout(() => closeSheet(cover, true), reduceMotion.matches ? 0 : 300);
    // The button that opened it has gone with the cover, so focus needs somewhere else to return to.
    $('sheet-areas').addEventListener('close', () => $('open-areas').focus(), { once: true });
  });

  // ---------------------------------------------------------------- tips

  /** Line up the next unseen tip. */
  function arm() {
    step = Object.keys(TIPS).find((name) => !seen.has(name)) || null;
    wait = step ? TIPS[step].wait : 0;
    wake();
  }

  function finish(name) {
    seen.add(name);
    save();
    if (tip && tip.name === name) removeTip();
    if (step === name) arm();
  }

  function wake() {
    if (timer || !step) return;
    lastTick = performance.now();
    timer = setInterval(tick, TICK_MS);
  }

  function tick() {
    if (!step) {
      clearInterval(timer);
      timer = null;
      return;
    }
    const now = performance.now();
    const dt = Math.min(1000, now - lastTick); // a tab left in the background shouldn't use up the wait
    lastTick = now;
    if (tip) {
      if (sheetOpen()) return;
      tip.shownFor += dt;
      if (tip.name === 'flip' && tip.shownFor >= FLIP_STAYS_MS) finish('flip');
      return;
    }
    if (!seen.has('cover') || !app.playing) return;
    wait -= dt;
    if (wait > 0 || touching || sheetOpen()) return;
    if (step === 'flip' && side === 'jazz') return finish('flip'); // already there
    showTip(step);
  }

  function showTip(name) {
    const { spot, title, text } = TIPS[name];
    const card = document.createElement('div');
    card.className = `tip tip-${name}`;
    card.innerHTML = '<b></b><span></span><button class="tip-x" type="button" aria-label="Close this tip"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg></button>';
    card.querySelector('b').textContent = title;
    card.querySelector('span').textContent = text;
    card.querySelector('button').addEventListener('click', () => finish(name));
    tip = { name, parts: [card], rings: null, shownFor: 0 };
    if (name === 'musicians') {
      const dim = document.createElement('div');
      dim.className = 'tip-dim';
      dim.addEventListener('click', () => finish(name));
      document.body.append(dim);
      tip.parts.push(dim);
    }
    if (name === 'area') addRings();
    $(spot).append(card); // a role="status" element that is always on the page, so the tip is read out
  }

  function removeTip(instantly = false) {
    if (!tip) return;
    const { parts } = tip;
    tip = null;
    const drop = () => parts.forEach((p) => p.remove());
    if (instantly || reduceMotion.matches) return drop();
    for (const p of parts) p.classList.add('leaving');
    setTimeout(drop, 180); // a timer, not transitionend, which never fires for a hidden element
  }

  /** A tip steps aside while a sheet is open, and comes back when it closes. */
  function syncTip() {
    if (!tip) return;
    const hide = sheetOpen();
    for (const p of tip.parts) p.hidden = hide;
    if (!hide) placeRings();
  }

  function addRings() {
    const box = document.createElement('div');
    box.className = 'rings';
    box.setAttribute('aria-hidden', 'true'); // the tip says it in words, and the area list is there to choose from
    const picks = RING_AREAS.map((id) => app.areas.byId.get(id)).filter((a) => a && a !== app.area).slice(0, 4);
    tip.rings = picks.map((area, i) => {
      const ring = document.createElement('span');
      ring.className = 'ring';
      ring.style.setProperty('--i', i);
      const name = document.createElement('span');
      name.className = 'ring-name';
      name.textContent = area.name;
      box.append(ring, name);
      return { area, ring, name };
    });
    tip.parts.push(box);
    $('record').parentNode.append(box);
    placeRings();
  }

  /** Put each ring on its area and its name beside it, inside the stage and clear of the others. */
  function placeRings() {
    if (!tip || !tip.rings) return;
    const W = $('record').clientWidth;
    const H = $('record').clientHeight;
    if (!W || !H) return;
    const EDGE = 6;
    const TOP = 28; // the tip and its pointer hang over the top of the stage
    const R = 21; // a ring with its halo
    const spots = tip.rings.map((r) => app.record.px(r.area.centre));
    const taken = spots.map(([x, y]) => [x - R, y - R, x + R, y + R]);
    const clash = (b) => taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1]);
    const within = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    tip.rings.forEach(({ ring, name }, i) => {
      const [x, y] = spots[i];
      ring.style.left = `${x}px`;
      ring.style.top = `${y}px`;
      const w = name.offsetWidth;
      const h = name.offsetHeight;
      const mid = within(x - w / 2, EDGE, Math.max(EDGE, W - w - EDGE));
      const box = [[mid, y + R + 1], [mid, y - R - 1 - h], [x - R - 1 - w, y - h / 2], [x + R + 1, y - h / 2]] // below, above, left, right
        .map(([left, top]) => [left, top, left + w, top + h])
        .find((b) => b[0] >= EDGE && b[2] <= W - EDGE && b[1] >= TOP && b[3] <= H - EDGE && !clash(b));
      // On a very short screen there may be no room: better one ring fewer than names on top of each other.
      ring.style.visibility = name.style.visibility = box ? '' : 'hidden';
      if (!box) return;
      name.style.transform = `translate(${Math.round(box[0])}px, ${Math.round(box[1])}px)`;
      taken.push(box);
    });
  }
  // Made after the record's own observer, so it runs after the record has measured itself.
  new ResizeObserver(placeRings).observe($('record'));

  // ---------------------------------------------------------------- what moves the tips along

  app.on('area', () => {
    if (tip && tip.name === 'area') finish('area');
    // They are exploring, so the next tip can come sooner. Only the first change shortens the wait.
    if (step === 'musicians' && !tip) wait = Math.min(wait, 1500);
  });
  app.on('layer', () => tip && tip.name === 'musicians' && finish('musicians'));
  document.addEventListener('ooru-solo', () => tip && tip.name === 'musicians' && finish('musicians'));
  app.on('style', (s) => {
    if (s === side) return;
    side = s;
    if (seen.has('cover')) finish('flip'); // they know about the sides now
  });
  app.onPhoneChange(() => removeTip(true)); // not finished, so it shows again in the new layout

  // Dialog events don't bubble, so these listen on the way down.
  document.addEventListener('sheetopen', syncTip, true);
  document.addEventListener('close', (e) => {
    if (e.target === cover) coverDone();
    offerCover(); // if another sheet was in its way
    syncTip();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && tip && !sheetOpen()) finish(tip.name);
  });
  // Never drop a tip under a finger that is sliding on the record or holding a key.
  document.addEventListener('pointerdown', () => (touching = true), true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => (touching = false), true);

  // ---------------------------------------------------------------- help

  const replay = $('replay-tips');
  replay.hidden = false; // it can only work once the page has loaded this far
  replay.addEventListener('click', () => {
    const help = $('sheet-help');
    if (help.classList.contains('closing')) return;
    if (!app.playing) app.togglePlay(); // inside the tap, as on the cover
    removeTip(true);
    seen = new Set(['cover']);
    save();
    arm();
    closeSheet(help);
  });

  arm();
  offerCover();
}
