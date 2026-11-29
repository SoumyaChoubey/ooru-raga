// picker.js - the playlist: every area, with search and filters. A sheet on phones, always in view
// on wide screens. Choosing a row works through the [data-area] click handler in main.js.

const $ = (id) => document.getElementById(id);
const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function initPicker(app) {
  const list = $('area-list');
  const search = $('area-search');
  const chips = $('area-chips');
  let filter = app.isPhone() ? 'Popular' : 'All'; // a short list suits a sheet; a desktop column has room
  let chosen = false; // until they pick a filter, previous and next step through every area

  const rows = [...app.areas.list]
    .sort((p, q) => p.name.localeCompare(q.name))
    .map((a) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.area = a.id;
      b.style.setProperty('--card', a.colour);
      b.innerHTML = '<span class="row-no" aria-hidden="true"><span></span><i class="eq"><i></i><i></i><i></i></i></span><span class="ak" lang="kn" aria-hidden="true"></span><span class="area-row-text"><b></b><small></small></span><span class="area-row-buses"></span>';
      b.querySelector('.ak').textContent = a.akshara;
      b.querySelector('b').textContent = a.name;
      b.querySelector('small').textContent = `Raga ${app.ragas[a.raga].name}`;
      li.append(b);
      list.append(li);
      return { a, li, no: b.querySelector('.row-no span'), buses: b.querySelector('.area-row-buses'), text: plain(`${a.name} ${a.kn} ${app.ragas[a.raga].name}`) };
    });
  const none = document.createElement('li');
  none.className = 'area-none';
  none.textContent = 'No area by that name. Try a neighbour.';
  list.append(none);

  for (const name of ['Popular', 'All', ...app.regions]) {
    const c = document.createElement('button');
    c.type = 'button';
    c.className = 'chip';
    c.textContent = name;
    c.dataset.filter = name;
    c.addEventListener('click', () => {
      filter = name;
      chosen = true;
      search.value = '';
      render();
      list.scrollTop = 0;
    });
    chips.append(c);
  }

  const inFilter = (a) => filter === 'All' || a === app.area || (filter === 'Popular' ? a.featured : a.region === filter);
  app.order = () => {
    const belongs = (a) => filter === 'All' || (filter === 'Popular' ? a.featured : a.region === filter);
    const all = !chosen || !belongs(app.area); // playing something from outside the filter: there's no place in it to step from
    return rows.filter((r) => all || belongs(r.a)).map((r) => r.a);
  };

  function render() {
    const q = plain(search.value.trim());
    let shown = 0;
    for (const r of rows) {
      const on = q ? r.text.includes(q) : inFilter(r.a);
      r.li.hidden = !on;
      if (on) r.no.textContent = ++shown;
      const n = app.busesIn(r.a.index);
      const buses = r.a === app.area ? (app.playing ? 'Playing' : 'Paused') : n ? `${n} ${n === 1 ? 'bus' : 'buses'}` : '';
      if (r.buses.textContent !== buses) r.buses.textContent = buses;
    }
    none.hidden = shown > 0;
    list.classList.toggle('playing', app.playing);
    for (const c of chips.querySelectorAll('[data-filter]')) c.setAttribute('aria-pressed', String(!q && c.dataset.filter === filter));
  }

  const inView = () => !app.isPhone() || $('sheet-areas').open;
  const refresh = () => inView() && render();
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => e.key === 'Enter' && search.blur());
  list.addEventListener('click', (e) => e.target.closest('[data-area]') && app.closeSheets());
  $('sheet-areas').addEventListener('sheetopen', () => {
    search.value = '';
    render();
    list.scrollTop = 0;
  });
  app.on('area', (a) => {
    const row = rows.find((r) => r.a === a);
    if (!row.text.includes(plain(search.value.trim()))) search.value = ''; // the search no longer shows what's playing
    refresh();
    // Keep the chosen row in view, moving only the list.
    const { li } = row;
    if (!inView() || li.hidden) return;
    if (li.offsetTop < list.scrollTop) list.scrollTop = li.offsetTop;
    else if (li.offsetTop + li.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = li.offsetTop + li.offsetHeight - list.clientHeight;
  });
  app.on('play', refresh);
  app.onPhoneChange(refresh);
  setInterval(refresh, 5000); // the bus counts
  render();
}
