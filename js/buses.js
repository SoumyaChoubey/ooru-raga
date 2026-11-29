// buses.js - live BMTC bus positions.
//
// Where the site runs on Cloudflare, it asks our relay (/api/buses) every 45 seconds: one shared,
// shrunk copy of the feed for everyone. Where there is no relay (GitHub Pages), it reads the
// public feed from reclaim.city directly, once a minute. Buses whose GPS reported a new position
// since the last snapshot become "pings", which main.js turns into notes, spread out over the
// next poll in the order they happened. So you hear the city a minute or two behind real time,
// like a radio broadcast delay.
//
// If neither can be reached (a preview, or offline), it shows a saved snapshot and says so.
import { ORIGIN, FEED_URL, decodeVehiclePositions, compactFeed } from '../lib/bus-feed.js';
import { toKm } from './areas.js';

export const POLL_MS = 45_000; // buses report every 30 s to 3 min, so 45 s feels live and stretches the free plan
const DIRECT_POLL_MS = 60_000; // gentler when every browser reads the public feed itself
const HIDDEN_POLL_MS = 60_000;
const STALE_AFTER_S = 600; // the feed counts as paused if its newest position is this old
const STANDING_KMH = 6;
const FETCH_TIMEOUT_MS = 12_000; // a request that hangs would otherwise stop the polling for good
const FEED_TIMEOUT_MS = 25_000; // the public feed is 500 KB, which a slow phone connection needs longer for

/** Fetches `url` and reads the answer with `read`, giving up on both after `timeout` ms. */
async function get(url, read, options = {}, timeout = FETCH_TIMEOUT_MS) {
  const ctl = new AbortController(); // AbortSignal.timeout isn't available on older iPhones
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    return await read(await fetch(url, { ...options, signal: ctl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

export class BusFeed {
  constructor({ onSnapshot, isPlaying }) {
    this.onSnapshot = onSnapshot;
    this.isPlaying = isPlaying;
    this.buses = new Map();
    this.state = 'loading'; // loading | live | paused | sample | error
    this.feedTime = 0;
    this.fetchedAt = 0;
    this.checkedAt = 0;
    this.nextPollAt = 0;
    this.timer = null;
    this.polling = false;
    this.failures = 0; // polls in a row that brought nothing
    this.offline = false; // the last poll failed while this device had no connection
    this.source = 'relay'; // relay | direct
    this.routeNames = null;
  }

  /** How long between polls right now. */
  get interval() {
    return this.source === 'direct' ? DIRECT_POLL_MS : POLL_MS;
  }

  start() {
    this.poll();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (performance.now() > this.nextPollAt - this.interval + 5000) this.poll();
      else this.wake(); // polling may have stopped while nobody was looking (nextPollAt is Infinity)
    });
    window.addEventListener('online', () => this.offline && this.poll());
  }

  /** Someone is looking or listening again: keep the poll that's waiting, or start one if none is. */
  wake() {
    if (this.polling) return; // it schedules the next one when it finishes
    const left = this.checkedAt + this.interval - Date.now();
    if (left <= 0) this.poll();
    else if (this.timer === null) this.schedule(Math.min(left, this.interval));
  }

  schedule(wait = document.hidden ? HIDDEN_POLL_MS : this.interval) {
    clearTimeout(this.timer);
    this.timer = null;
    const hidden = document.hidden;
    if (hidden && !this.isPlaying()) {
      this.nextPollAt = Infinity; // nobody is looking or listening: wait for the tab to come back
      return;
    }
    this.nextPollAt = performance.now() + wait;
    this.timer = setTimeout(() => this.poll(), wait);
  }

  fetchRelay() {
    return get('api/buses', async (res) => {
      const type = res.headers.get('content-type') || '';
      // A host without the relay answers 404, or 200 with a web page. Any other error is the relay having trouble.
      if (res.status === 404 || (res.ok && !type.includes('json'))) {
        const err = new Error('no relay on this host');
        err.missing = true;
        throw err;
      }
      if (!res.ok) throw new Error(`relay answered ${res.status}`);
      const data = await res.json();
      if (!data.v) throw new Error('relay sent no buses');
      return data;
    }, { cache: 'no-store' });
  }

  async fetchDirect() {
    if (!this.routeNames) this.routeNames = await get('data/bmtc-routes.json', (res) => res.json());
    const bytes = await get(FEED_URL, (res) => {
      if (!res.ok) throw new Error(`bus feed answered ${res.status}`);
      return res.arrayBuffer();
    }, { cache: 'no-store' }, FEED_TIMEOUT_MS);
    const feed = decodeVehiclePositions(new Uint8Array(bytes));
    if (!feed.vehicles.length) throw new Error('bus feed was empty');
    return compactFeed(feed, this.routeNames, Math.floor(Date.now() / 1000));
  }

  async poll() {
    if (this.polling) return; // one at a time
    this.polling = true;
    clearTimeout(this.timer);
    this.timer = null;
    try {
      await this.check();
    } finally {
      this.polling = false;
      this.schedule();
    }
  }

  async check() {
    let data = null;
    if (this.source === 'relay') {
      try {
        data = await this.fetchRelay();
      } catch (err) {
        if (err.missing) this.source = 'direct'; // no relay here (GitHub Pages): read the feed itself
      }
    }
    // Only where there is no relay: if a relay is merely having trouble, a crowd mustn't land on the public feed.
    if (!data && this.source === 'direct') {
      try {
        data = await this.fetchDirect();
      } catch {
        // the feed can't be reached from here: fall through to paused or sample
      }
    }
    this.checkedAt = Date.now();
    this.failures = data ? 0 : this.failures + 1;
    this.offline = !data && navigator.onLine === false;
    if (data) {
      this.ingest(data, false);
    } else {
      if (!this.feedTime || this.state === 'sample') {
        await this.loadSample();
      } else {
        // One failed poll is often a blip, so it changes nothing while the positions are still fresh.
        const blip = this.failures < 2 && Date.now() / 1000 - this.feedTime <= STALE_AFTER_S;
        if (!blip) this.state = 'paused'; // keep the last positions, stop pretending they are live
        this.onSnapshot({ pings: [], windowStart: this.feedTime, windowEnd: this.feedTime });
      }
    }
  }

  async loadSample() {
    if (this.state === 'sample') return;
    try {
      const data = await get('data/sample-buses.json', (res) => res.json());
      this.ingest(data, true);
    } catch {
      this.state = 'error';
      this.onSnapshot({ pings: [], windowStart: 0, windowEnd: 0 });
    }
  }

  ingest(d, sample) {
    if (this.state === 'sample' && !sample) this.buses = new Map(); // live data arrived: forget the saved snapshot
    if (!sample && this.feedTime && d.feedTime - this.feedTime > 300) {
      // Back after a long gap (a hidden tab, say): start afresh. Speeds measured across the gap would
      // read as a jam, and its reports would all bunch up at the end of the next poll.
      this.buses = new Map();
      this.feedTime = 0;
    }
    const prevFeedTime = sample || this.state === 'sample' ? 0 : this.feedTime;
    const windowStart = prevFeedTime || d.feedTime - 60;
    const next = new Map();
    const pings = [];
    let lat = 0;
    for (let i = 0; i < d.id.length; i++) {
      lat += d.dlat[i];
      const la = ORIGIN.lat + lat / ORIGIN.scale;
      const lo = ORIGIN.lon + d.lon[i] / ORIGIN.scale;
      const [x, y] = toKm(la, lo);
      const ts = d.feedTime - d.age[i];
      const prev = this.buses.get(d.id[i]);
      let speed = prev ? prev.speed : null;
      if (prev && ts - prev.ts >= 5) {
        const km = Math.hypot(x - prev.x, y - prev.y);
        speed = Math.min(90, km / ((ts - prev.ts) / 3600));
      }
      const bus = { id: d.id[i], x, y, brg: d.brg5[i] * 5, ts, route: d.route[i] >= 0 ? d.routes[d.route[i]] : '', speed, area: -1 };
      next.set(bus.id, bus);
      if (!sample && ts > windowStart && (!prev || ts > prev.ts)) pings.push(bus);
    }
    this.buses = next;
    this.feedTime = d.feedTime;
    this.fetchedAt = d.fetchedAt;
    const behind = Math.max(d.fetchedAt - d.feedTime, Date.now() / 1000 - d.fetchedAt);
    this.state = sample ? 'sample' : behind > STALE_AFTER_S ? 'paused' : 'live';
    this.onSnapshot({ pings: this.state === 'live' ? pings : [], windowStart, windowEnd: d.feedTime });
  }

  /** Standing still (or crawling) buses play the flute; moving or unknown ones play the veena. */
  static isStanding(bus) {
    return bus.speed != null && bus.speed < STANDING_KMH;
  }
}
