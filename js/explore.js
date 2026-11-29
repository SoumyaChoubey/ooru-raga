// explore.js - touch play on the record: the lens, the flip, the needle drop and hold-to-solo.
//
// The lens and the corner tab's pull are for fingers and pens; a mouse keeps main.js's own handling
// (hover for the name, click to listen). Everything here also has an ordinary button.

const PRESS_MS = 180; // held this long, or moved SLIDE_PX, and a press becomes a slide
const SLIDE_PX = 8;
const SNAP_PX = 22;
const EDGE_PX = 16; // presses this close to the screen's sides belong to the browser's back swipe
const HOLD_MS = 350;
const PULL_PX = 28;
const GHOST_MS = 500; // how long after a gesture its leftover click can still arrive
const SIDES = { carnatic: 'Side A, Carnatic', jazz: 'Side B, Carnatic jazz' };

const isTouch = (e) => e.pointerType === 'touch' || e.pointerType === 'pen';
const clamp = (v, lo, hi) => Math.max(lo, Math.min(Math.max(lo, hi), v));
const swallow = (e) => {
  e.stopPropagation();
  e.preventDefault();
};

/** Runs `fn` whenever a held gesture can no longer be trusted to end by itself. */
function onInterrupt(app, fn) {
  window.addEventListener('blur', fn);
  window.addEventListener('pagehide', fn);
  document.addEventListener('visibilitychange', () => document.hidden && fn());
  document.addEventListener('sheetopen', fn, true); // sent to the sheet itself and doesn't bubble
  app.onPhoneChange(fn);
}

export function initExplore(app) {
  const canvas = document.getElementById('record');
  const stage = canvas.closest('.stage');
  initLens(app, stage, canvas);
  initNeedle(app);
  initFlip(app, stage);
  initSolo(app);
  initSwipe(app);
}

// ------------------------------------------------------------ the lens

function initLens(app, stage, canvas) {
  const { record } = app;
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  // For fingers only, so hidden from screen readers: the area list does the same job for them.
  const lens = document.createElement('div');
  lens.className = 'lens';
  lens.setAttribute('aria-hidden', 'true');
  lens.innerHTML = '<div class="lens-at"><canvas class="lens-glass"></canvas></div><div class="lens-at"><p class="lens-label"><b></b><small></small></p></div>';
  stage.append(lens);
  const [glassAt, labelAt] = lens.children;
  const glass = glassAt.firstChild;
  const label = labelAt.firstChild;
  const name = label.querySelector('b');
  const hint = label.querySelector('small');

  let press = null; // the finger being followed: { id, x0, y0, x, y, box, timer }
  let open = false;
  let over; // the area in the lens (undefined: nothing shown yet)
  let tap = null; // a quick tap waiting for its click
  let ghostUntil = 0;
  let raf = 0;
  let lastFrame = 0;
  let size = 0;
  let sideways = 1; // which way the lens steps aside when there's no room above the finger
  let offset = null; // from the finger to the middle of the lens, eased when it has to change
  let labelSize = [0, 0];

  // The stage, not the canvas: the canvas is turned edge-on during a flip.
  const measure = () => {
    const r = stage.getBoundingClientRect();
    return { left: r.left + stage.clientLeft, top: r.top + stage.clientTop, w: stage.clientWidth, h: stage.clientHeight };
  };

  const listenTo = (a) => app.selectArea(a.id, { fromUser: true });

  function look() {
    const a = record.areaAt(press.x, press.y);
    if (a === over) return;
    over = a;
    name.textContent = a ? a.name : 'Outside the city';
    hint.textContent = !a ? 'Slide onto an area' : `Raga ${app.ragas[a.raga].name} · ${a === app.area && app.playing ? 'playing now' : 'let go to listen'}`;
    label.classList.toggle('none', !a);
    labelSize = [label.offsetWidth, label.offsetHeight];
  }

  /** Above the finger if there's room; otherwise it slides round the finger, to the side or below. */
  function place(dt) {
    const { w, h } = press.box;
    const { x, y } = press;
    const outer = size / 2 + 9; // with its rings
    const clear = size / 2 + 34; // far enough for the finger to hide only the rim
    const top = 6 + labelSize[1] - 10 + outer;
    const cy = clamp(y - clear, top, h - outer - 8);
    const aside = Math.sqrt(Math.max(0, clear ** 2 - (cy - y) ** 2));
    if (x < w / 2 - 24) sideways = 1;
    else if (x > w / 2 + 24) sideways = -1;
    const cx = clamp(x + sideways * aside, outer + 6, w - outer - 8);
    const want = [cx - x, cy - y];
    if (!offset || still.matches) offset = want;
    else {
      const f = 1 - Math.exp(-dt / 45);
      offset = [offset[0] + (want[0] - offset[0]) * f, offset[1] + (want[1] - offset[1]) * f];
    }
    const lx = clamp(x + offset[0], outer + 6, w - outer - 8);
    const ly = clamp(y + offset[1], top, h - outer - 8);
    glassAt.style.transform = `translate3d(${(lx - size / 2).toFixed(1)}px, ${(ly - size / 2).toFixed(1)}px, 0)`;
    const tx = clamp(lx - labelSize[0] / 2, 6, w - labelSize[0] - 9);
    labelAt.style.transform = `translate3d(${tx.toFixed(1)}px, ${(ly - outer - labelSize[1] + 10).toFixed(1)}px, 0)`;
  }

  function frame(now) {
    raf = 0;
    if (!open) return;
    look();
    place(Math.min(60, now - lastFrame));
    lastFrame = now;
    record.drawLens(glass, size, press.x, press.y, over);
    raf = requestAnimationFrame(frame);
  }

  function openLens() {
    if (!press || open) return;
    clearTimeout(press.timer);
    open = true;
    over = undefined;
    offset = null;
    sideways = press.x < press.box.w / 2 ? 1 : -1;
    size = Math.round(clamp(Math.min(press.box.h, press.box.w) * 0.5, 120, 170));
    glass.style.width = glass.style.height = `${size}px`;
    lens.classList.add('on');
    lastFrame = performance.now();
    cancelAnimationFrame(raf);
    frame(lastFrame);
  }

  function letGo() {
    if (!press) return;
    clearTimeout(press.timer);
    press = null;
    open = false;
    cancelAnimationFrame(raf);
    raf = 0;
    lens.classList.remove('on');
  }

  function cancel() {
    if (open) ghostUntil = performance.now() + GHOST_MS;
    tap = null;
    letGo();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (press) return; // a second finger
    tap = null;
    ghostUntil = 0;
    if (!isTouch(e) || !e.isPrimary || record.flipping) return;
    if (e.clientX < EDGE_PX || e.clientX > window.innerWidth - EDGE_PX) return;
    const box = measure();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    press = { id: e.pointerId, x0: x, y0: y, x, y, box, timer: setTimeout(openLens, PRESS_MS) };
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // the finger has already gone; pointerup or pointercancel follows
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.id) return;
    press.x = e.clientX - press.box.left;
    press.y = e.clientY - press.box.top;
    if (!open && Math.hypot(press.x - press.x0, press.y - press.y0) > SLIDE_PX) openLens();
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!press || e.pointerId !== press.id) return;
    press.x = e.clientX - press.box.left;
    press.y = e.clientY - press.box.top;
    const { x, y } = press;
    const slid = open;
    letGo();
    const now = performance.now();
    if (!slid) {
      tap = { x, y, at: now }; // chosen in the click, the event every browser trusts to start sound
      return;
    }
    ghostUntil = now + GHOST_MS;
    const a = record.areaAt(x, y);
    if (a) listenTo(a); // here and now: iOS only starts sound inside the gesture
  });

  canvas.addEventListener('pointercancel', (e) => press && e.pointerId === press.id && cancel());
  canvas.addEventListener('lostpointercapture', (e) => press && e.pointerId === press.id && cancel());
  canvas.addEventListener('contextmenu', (e) => (press || e.pointerType === 'touch') && e.preventDefault());
  // Older iOS still rubber-bands the page under a slide, whatever touch-action says.
  canvas.addEventListener('touchmove', (e) => open && e.cancelable && e.preventDefault(), { passive: false });
  onInterrupt(app, cancel);

  // main.js listens for clicks on the canvas, so this has to sit above it, in the capture phase.
  stage.addEventListener('click', (e) => {
    if (e.target !== canvas) return;
    const now = performance.now();
    if (now < ghostUntil || record.flipping) return swallow(e);
    if (!tap || now - tap.at > GHOST_MS) return; // a mouse: main.js handles it
    const a = record.areaNear(tap.x, tap.y, SNAP_PX);
    tap = null;
    swallow(e);
    if (a) listenTo(a);
  }, true);
}

// ------------------------------------------------------------ the needle

function initNeedle(app) {
  const { record } = app;
  record.setPlaying(app.playing);
  app.on('play', (on) => record.setPlaying(on));
  record.onNeedleDown = () => crackle(app);
}

let crackleSound = null;

/** A soft thump and a few pops as the needle lands. Only ever a garnish, so any trouble is ignored. */
function crackle(app) {
  try {
    const { ctx, master } = app.music;
    if (!ctx || !master || ctx.state !== 'running' || !app.playing || document.hidden) return;
    if (!crackleSound) {
      const rate = ctx.sampleRate;
      crackleSound = ctx.createBuffer(1, Math.round(rate * 0.34), rate);
      const d = crackleSound.getChannelData(0);
      for (let i = 0; i < rate * 0.07; i++) d[i] = Math.sin((2 * Math.PI * 62 * i) / rate) * Math.sin((Math.PI * i) / (rate * 0.07)) * 0.7;
      for (let p = 0; p < 16; p++) {
        const at = Math.random() ** 1.6 * 0.31; // thick at first, then thinning out
        const level = (0.25 + Math.random() * 0.75) * (1 - at / 0.36);
        const start = Math.round(at * rate);
        const len = Math.round(rate * (0.0006 + Math.random() * 0.0016));
        for (let i = 0; i < len * 4 && start + i < d.length; i++) d[start + i] += (Math.random() * 2 - 1) * level * Math.exp(-i / len);
      }
    }
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = crackleSound;
    gain.gain.value = 0.07;
    src.connect(gain).connect(master);
    src.onended = () => gain.disconnect();
    src.start();
  } catch {
    // no crackle, then
  }
}

// ------------------------------------------------------------ the flip

function initFlip(app, stage) {
  const { record } = app;
  record.flipOnSide = true;

  const tab = document.createElement('button');
  tab.id = 'flip-tab';
  tab.className = 'flip-tab';
  tab.type = 'button';
  tab.innerHTML = '<span aria-hidden="true">Flip<br>to <i></i></span>';
  stage.append(tab);
  const other = () => (app.music.style === 'jazz' ? 'carnatic' : 'jazz');
  const relabel = () => {
    const to = other();
    tab.dataset.to = to;
    tab.querySelector('i').textContent = to === 'jazz' ? 'B' : 'A';
    tab.setAttribute('aria-label', `Flip the record to ${SIDES[to]}`);
  };
  relabel();
  app.on('style', relabel);

  let pull = null; // { id, x0, y0, by }
  let ghostUntil = 0;
  const pulled = (e) => Math.max(0, (pull.x0 - e.clientX + pull.y0 - e.clientY) / Math.SQRT2); // towards the centre
  const release = () => {
    pull = null;
    tab.classList.remove('pulling');
    tab.style.transform = '';
  };
  tab.addEventListener('pointerdown', (e) => {
    if (pull) return;
    ghostUntil = 0;
    if (!isTouch(e) || !e.isPrimary) return;
    pull = { id: e.pointerId, x0: e.clientX, y0: e.clientY };
    tab.classList.add('pulling');
    try {
      tab.setPointerCapture(e.pointerId);
    } catch {
      // the finger has already gone
    }
  });
  tab.addEventListener('pointermove', (e) => {
    if (!pull || e.pointerId !== pull.id) return;
    tab.style.transform = `scale(${(1 + Math.min(pulled(e), 60) / 130).toFixed(3)})`; // the corner peels up after the finger
  });
  tab.addEventListener('pointerup', (e) => {
    if (!pull || e.pointerId !== pull.id) return;
    const far = pulled(e) >= PULL_PX;
    release();
    if (!far) return; // a tap: the click does it
    ghostUntil = performance.now() + GHOST_MS;
    app.setStyle(other(), true);
  });
  tab.addEventListener('pointercancel', (e) => pull && e.pointerId === pull.id && release());
  tab.addEventListener('click', () => {
    if (performance.now() >= ghostUntil) app.setStyle(other(), true);
  });
  tab.addEventListener('contextmenu', (e) => e.pointerType === 'touch' && e.preventDefault());
  onInterrupt(app, release);
}

// ------------------------------------------------------------ hold to solo

function initSolo(app) {
  const keys = [...document.querySelectorAll('[data-layer]')];
  if (!keys.length) return;
  let hold = null; // { id, key, x0, y0, timer, solo }
  let ghostUntil = 0;

  // The solo only changes what is heard. aria-pressed keeps each key's real setting throughout, so
  // putting things back is reading it again, however the hold ends.
  function solo() {
    if (!hold) return;
    hold.solo = true;
    document.dispatchEvent(new CustomEvent('ooru-solo')); // the tip about this has done its job
    for (const k of keys) {
      app.music.setLayer(k.dataset.layer, k === hold.key);
      k.classList.toggle('solo', k === hold.key);
      k.classList.toggle('hushed', k !== hold.key);
    }
  }

  function end() {
    if (!hold) return;
    clearTimeout(hold.timer);
    const wasSolo = hold.solo;
    hold = null;
    if (!wasSolo) return;
    ghostUntil = performance.now() + GHOST_MS;
    for (const k of keys) {
      app.music.setLayer(k.dataset.layer, k.getAttribute('aria-pressed') === 'true');
      k.classList.remove('solo', 'hushed');
    }
  }

  for (const key of keys) {
    key.addEventListener('pointerdown', (e) => {
      if (hold) return; // a second finger
      ghostUntil = 0;
      if (!e.isPrimary || e.button > 0 || e.ctrlKey) return; // a mouse can hold a key too (Ctrl+click is a Mac's right click)
      hold = { id: e.pointerId, key, x0: e.clientX, y0: e.clientY, timer: setTimeout(solo, HOLD_MS), solo: false };
      try {
        key.setPointerCapture(e.pointerId);
      } catch {
        // the finger has already gone
      }
    });
    key.addEventListener('pointermove', (e) => {
      if (!hold || e.pointerId !== hold.id || hold.solo) return;
      if (Math.hypot(e.clientX - hold.x0, e.clientY - hold.y0) <= 12) return;
      end(); // sliding off, not holding, and not a press either
      ghostUntil = Infinity; // until they let go, plus the moment its click takes to arrive
      window.addEventListener('pointerup', () => (ghostUntil = performance.now() + GHOST_MS), { once: true, capture: true });
      window.addEventListener('pointercancel', () => (ghostUntil = 0), { once: true, capture: true });
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      key.addEventListener(type, (e) => hold && e.pointerId === hold.id && end());
    }
    key.addEventListener('contextmenu', (e) => {
      if (e.pointerType === 'touch') e.preventDefault();
      else end(); // the menu takes the pointerup that would have ended the hold
    });
  }
  onInterrupt(app, end);

  // main.js toggles a key on click. The click after a hold, and any from a second finger during
  // one, must not reach it. On the document, because phone.js moves the keys about.
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('[data-layer]')) return;
    if (hold?.solo || performance.now() < ghostUntil) swallow(e);
  }, true);
}

// ------------------------------------------------------------ swipe what's playing for the next area

function initSwipe(app) {
  const bar = document.querySelector('.now-bar');
  const main = document.getElementById('strip');
  let swipe = null; // { id, x0, y0, dx }
  let ghostUntil = 0;
  const reset = () => {
    swipe = null;
    bar.classList.remove('swiping');
    main.style.transform = main.style.opacity = '';
  };
  main.addEventListener('pointerdown', (e) => {
    ghostUntil = 0;
    if (swipe || !isTouch(e) || !e.isPrimary || e.clientX < EDGE_PX) return;
    swipe = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0 };
  });
  main.addEventListener('pointermove', (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    swipe.dx = e.clientX - swipe.x0;
    if (Math.abs(swipe.dx) < SLIDE_PX) return;
    bar.classList.add('swiping');
    const shown = Math.sign(swipe.dx) * Math.min(70, Math.abs(swipe.dx) * 0.6); // it follows, with some drag
    main.style.transform = `translateX(${shown.toFixed(1)}px)`;
    main.style.opacity = String(1 - Math.abs(shown) / 140);
  });
  main.addEventListener('pointerup', (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const { dx } = swipe;
    reset();
    if (Math.abs(dx) < SLIDE_PX) return; // a tap: the click opens the sheet
    ghostUntil = performance.now() + GHOST_MS;
    if (Math.abs(dx) > 48) app.stepArea(dx < 0 ? 1 : -1);
  });
  main.addEventListener('pointercancel', (e) => swipe && e.pointerId === swipe.id && reset());
  document.addEventListener('click', (e) => e.target.closest?.('#strip') && performance.now() < ghostUntil && swallow(e), true);
  onInterrupt(app, reset);
}
