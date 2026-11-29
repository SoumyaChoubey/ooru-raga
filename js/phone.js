// phone.js - the one-screen layout, narrow (phones, tablets) and wide (desktops).
//
// The page has one set of controls. Every element marked data-phone-slot="some-id" is moved into the
// element with that id (the dock, a sheet). On wide screens data-wide-slot, if there is one, says
// where it goes instead (the playlist on the left, now playing on the right). The ids never
// change, so main.js doesn't need to know which layout is showing.
//
// Sheets are <dialog class="sheet"> elements. Any button with data-open-sheet="sheet-id" opens one;
// data-close-sheet closes the sheet it is in. Those marked data-narrow-only hold things that are
// always in view on wide screens, so there they don't open.

const query = matchMedia('(max-width: 959px)'); // the same widths as in desktop.css
const middling = matchMedia('(min-width: 960px) and (max-width: 1239px)'); // data-mid-slot, where the player bar is tight
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let movers = [];
const listeners = [];

export const isPhone = () => query.matches;
export const onPhoneChange = (fn) => listeners.push(fn);

function arrange() {
  const phone = isPhone();
  document.documentElement.dataset.layout = phone ? 'phone' : 'wide';
  if (!phone) for (const sheet of document.querySelectorAll('dialog[data-narrow-only][open]')) closeSheet(sheet, true);
  const focused = document.activeElement;
  for (const el of movers) {
    const { phoneSlot, wideSlot, midSlot } = el.dataset;
    const slot = document.getElementById(phone ? phoneSlot : (middling.matches && midSlot) || wideSlot || phoneSlot);
    if (slot && el.parentElement !== slot) slot.append(el);
  }
  if (focused !== document.activeElement && focused.offsetParent) focused.focus({ preventScroll: true }); // moving it dropped it
  // On wide screens what's playing is already in view, so its bar is a label there, not a button.
  const strip = document.getElementById('strip');
  if (phone) strip.setAttribute('aria-haspopup', 'dialog');
  else strip.removeAttribute('aria-haspopup');
  strip.setAttribute('role', phone ? 'button' : 'group');
  strip.tabIndex = phone ? 0 : -1;
}

export function initPhone() {
  movers = [...document.querySelectorAll('[data-phone-slot]')];
  arrange();
  query.addEventListener('change', () => {
    arrange();
    for (const fn of listeners) fn(isPhone());
  });
  middling.addEventListener('change', arrange);

  document.addEventListener('click', (e) => {
    const open = e.target.closest('[data-open-sheet]');
    if (open) return openSheet(open.dataset.openSheet);
    const close = e.target.closest('[data-close-sheet]');
    if (close) closeSheet(close.closest('dialog'));
  });
  for (const sheet of document.querySelectorAll('dialog.sheet')) {
    sheet.addEventListener('cancel', (e) => {
      e.preventDefault(); // Escape and Android's back gesture: close with the slide
      closeSheet(sheet);
    });
    // A tap on the dimmed page behind a sheet lands on the dialog element itself. The listener is
    // on the sheet because iPhones don't send clicks from plain elements up to the document.
    sheet.addEventListener('click', (e) => {
      const r = sheet.getBoundingClientRect();
      const outside = e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right;
      if (e.target === sheet && outside) closeSheet(sheet);
    });
    dragToClose(sheet);
  }
}

export function openSheet(id) {
  const sheet = document.getElementById(id);
  if (!sheet || sheet.open || (!isPhone() && 'narrowOnly' in sheet.dataset)) return;
  sheet.classList.remove('closing');
  sheet.style.transform = '';
  sheet.showModal();
  sheet.querySelector('h2[tabindex]')?.focus(); // the title first, so it is read out
  sheet.scrollTop = 0;
  sheet.dispatchEvent(new CustomEvent('sheetopen'));
}

export function closeSheet(sheet, instantly = false) {
  if (!sheet || !sheet.open || sheet.classList.contains('closing')) return;
  const done = () => {
    clearTimeout(timer);
    sheet.removeEventListener('animationend', onEnd);
    sheet.classList.remove('closing');
    sheet.style.transform = '';
    if (sheet.open) sheet.close();
  };
  const onEnd = (e) => e.target === sheet && done();
  let timer;
  if (instantly || reduceMotion.matches) return done();
  sheet.style.setProperty('--from', sheet.style.transform ? sheet.style.transform.match(/-?[\d.]+px/)[0] : '0px');
  sheet.classList.add('closing');
  sheet.addEventListener('animationend', onEnd);
  timer = setTimeout(done, 400); // in case the animation never reports back
}

export function closeSheets(instantly = false) {
  for (const sheet of document.querySelectorAll('dialog.sheet[open]')) closeSheet(sheet, instantly);
}

/** Pull the handle down to close. */
function dragToClose(sheet) {
  const handle = sheet.querySelector('.sheet-handle');
  if (!handle) return;
  let startY = null;
  let startT = 0;
  let dragged = false;
  handle.addEventListener('pointerdown', (e) => {
    dragged = false;
    if (!isPhone()) return; // it is a close button there
    startY = e.clientY;
    startT = e.timeStamp;
    dragged = false;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (startY === null) return;
    const dy = Math.max(0, e.clientY - startY);
    if (dy > 6) dragged = true;
    if (dragged) sheet.style.transform = `translateY(${dy}px)`;
  });
  const end = (e) => {
    if (startY === null) return;
    const dy = Math.max(0, e.clientY - startY);
    const speed = dy / Math.max(1, e.timeStamp - startT); // px per ms
    startY = null;
    if (!dragged) return;
    if (e.type === 'pointerup' && (dy > 90 || speed > 0.5)) closeSheet(sheet);
    else {
      sheet.style.transition = 'transform 200ms cubic-bezier(0.215, 0.61, 0.355, 1)';
      sheet.style.transform = 'translateY(0px)';
      setTimeout(() => {
        sheet.style.transition = '';
        sheet.style.transform = '';
      }, 220);
    }
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  // The click that follows a drag shouldn't also count as "close".
  handle.addEventListener('click', (e) => {
    if (dragged && e.detail) e.stopPropagation(); // detail is 0 for a key press, which always closes
    dragged = false;
  });
}
