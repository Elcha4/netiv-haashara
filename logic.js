// Pure logic for נתיב העשׁרה: geometry, lane matching, schedules, look-ahead.
// No DOM here, so it can be tested in Node (see test/logic.test.js).
(function (root) {
  'use strict';

  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;

  // Local flat projection around Tel Aviv: metres east/north of a fixed origin.
  const ORIGIN = [34.78, 32.08];
  const KX = R * Math.cos(rad(ORIGIN[1])) * (Math.PI / 180);
  const KY = R * (Math.PI / 180);
  const toXY = ([lon, lat]) => [(lon - ORIGIN[0]) * KX, (lat - ORIGIN[1]) * KY];
  const toLonLat = ([x, y]) => [x / KX + ORIGIN[0], y / KY + ORIGIN[1]];

  const bearingXY = (a, b) => (deg(Math.atan2(b[0] - a[0], b[1] - a[1])) + 360) % 360;
  const angDiff = (a, b) => ((a - b + 540) % 360) - 180; // signed, -180..180
  const COMPASS = { N: 0, E: 90, S: 180, W: 270 };

  function prepare(lanes) {
    return lanes.map((l) => {
      const pts = l.c.map(toXY);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      return Object.assign({}, l, { pts, cum, len: cum[cum.length - 1] });
    });
  }

  // Nearest point on a polyline: distance, along-distance, segment bearing there.
  function project(lane, p) {
    let best = { d: Infinity };
    for (let i = 1; i < lane.pts.length; i++) {
      const a = lane.pts[i - 1], b = lane.pts[i];
      const vx = b[0] - a[0], vy = b[1] - a[1];
      const L2 = vx * vx + vy * vy || 1e-9;
      let t = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L2;
      t = Math.max(0, Math.min(1, t));
      const q = [a[0] + t * vx, a[1] + t * vy];
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d < best.d) best = { d, q, i, along: lane.cum[i - 1] + t * Math.sqrt(L2), bearing: bearingXY(a, b) };
    }
    return best;
  }

  // Which way along the polyline the lane's traffic flows: +1 with the drawing, -1 against, 0 both/unknown.
  function flowSign(lane, geomBearing) {
    if (!lane.dir || !(lane.dir in COMPASS)) return 0;
    return Math.abs(angDiff(geomBearing, COMPASS[lane.dir])) <= 90 ? 1 : -1;
  }

  // Find the lane the driver is on. heading may be null (standing still).
  function matchLane(lanes, lonlat, heading, opts) {
    const maxD = (opts && opts.maxDist) || 22;
    const p = toXY(lonlat);
    const cands = [];
    for (const lane of lanes) {
      const pr = project(lane, p);
      if (pr.d > maxD) continue;
      const fs = flowSign(lane, pr.bearing);
      const travel = fs === -1 ? (pr.bearing + 180) % 360 : pr.bearing;
      let headErr = 0;
      if (heading != null) {
        headErr = fs === 0
          ? Math.min(Math.abs(angDiff(heading, pr.bearing)), Math.abs(angDiff(heading, pr.bearing + 180)))
          : Math.abs(angDiff(heading, travel));
        if (headErr > 60) continue; // lane for the other direction or a cross street
      }
      // forward = +1 if the driver moves along increasing "along"
      let fwd = fs || 1;
      if (heading != null && fs === 0) fwd = Math.abs(angDiff(heading, pr.bearing)) <= 90 ? 1 : -1;
      cands.push({ lane, proj: pr, fwd, score: pr.d + headErr * 0.3 });
    }
    cands.sort((a, b) => a.score - b.score);
    return cands;
  }

  // ---------- schedules ----------
  const pad = (n) => String(n).padStart(2, '0');
  const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };

  // "now" values are wall-clock Israel time held in a Date's local fields (see israelNow()).
  function dayType(d, restDays) {
    const iso = isoDate(d);
    const next = new Date(d); next.setDate(d.getDate() + 1);
    if (d.getDay() === 6 || restDays.has(iso)) return 'sat';
    if (d.getDay() === 5 || restDays.has(isoDate(next))) return 'fri';
    return 'sun_thu';
  }

  function windowsFor(sched, d, restDays) {
    return (sched[dayType(d, restDays)] || []).map(([a, b]) => [toMin(a), toMin(b)]);
  }

  function activeAt(sched, d, restDays) {
    const m = d.getHours() * 60 + d.getMinutes();
    return windowsFor(sched, d, restDays).some(([a, b]) => m >= a && m < b);
  }

  // Next moment the lane's state flips, searching up to 8 days ahead.
  function nextChange(sched, d, restDays) {
    const nowActive = activeAt(sched, d, restDays);
    const start = new Date(d); start.setSeconds(0, 0);
    for (let day = 0; day < 8; day++) {
      const base = new Date(start); base.setDate(start.getDate() + day); base.setHours(0, 0, 0, 0);
      const marks = [];
      for (const [a, b] of windowsFor(sched, base, restDays)) marks.push(a, b);
      marks.push(0, 24 * 60);
      marks.sort((x, y) => x - y);
      for (const mk of marks) {
        const t = new Date(base); t.setMinutes(mk);
        if (t <= start) continue;
        if (activeAt(sched, t, restDays) !== nowActive) return t;
      }
    }
    return null;
  }

  // The verdict shown on screen.
  // colour: green (private cars may use the lane), red (lane active), orange (unsure), gray (no lane / no GPS)
  function verdict(lane, now, restDays, ctx) {
    ctx = ctx || {};
    if (!lane) return { colour: 'gray', kind: 'none' };
    if (!lane.sched) return { colour: 'orange', kind: 'nohours' };
    const active = activeAt(lane.sched, now, restDays);
    const nc = nextChange(lane.sched, now, restDays);
    const minsToChange = nc ? Math.round((nc - now) / 60000) : null;
    const base = { active, next: nc, minsToChange, conf: lane.conf };
    if (ctx.accuracy != null && ctx.accuracy > 30) return Object.assign(base, { colour: 'orange', kind: 'gps' });
    if (ctx.conflict) return Object.assign(base, { colour: 'orange', kind: 'conflict' });
    if (minsToChange != null && minsToChange <= 5) return Object.assign(base, { colour: 'orange', kind: 'soon' });
    return Object.assign(base, { colour: active ? 'red' : 'green', kind: active ? 'active' : 'open' });
  }

  // ---------- look-ahead: the next junction only ----------
  function pointAlong(lane, along) {
    along = Math.max(0, Math.min(lane.len, along));
    let i = 1;
    while (i < lane.cum.length - 1 && lane.cum[i] < along) i++;
    const a = lane.pts[i - 1], b = lane.pts[i];
    const seg = lane.cum[i] - lane.cum[i - 1] || 1e-9;
    const t = (along - lane.cum[i - 1]) / seg;
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  }

  function nextJunction(lanes, current, opts) {
    const range = (opts && opts.range) || 300;
    const { lane, proj, fwd } = current;
    const here = proj.q;
    const travel = fwd === 1 ? proj.bearing : (proj.bearing + 180) % 360;
    const near = (o) => project(o, here).d < 25; // lanes beside us now are not "ahead"
    const others = lanes.filter((o) => o !== lane && !near(o));
    for (let s = 20; s <= range; s += 10) {
      const along = proj.along + fwd * s;
      let pt;
      if (along >= 0 && along <= lane.len) pt = pointAlong(lane, along);
      else { // past the end of this segment: keep going straight
        const r = rad(travel), over = s;
        pt = [here[0] + Math.sin(r) * over, here[1] + Math.cos(r) * over];
      }
      const hits = [];
      for (const o of others) {
        const pr = project(o, pt);
        if (pr.d > 22) continue;
        // outgoing direction of o from the junction
        const fs = flowSign(o, pr.bearing);
        const outs = fs === 0 ? [pr.bearing, (pr.bearing + 180) % 360] : [fs === 1 ? pr.bearing : (pr.bearing + 180) % 360];
        for (const ob of outs) {
          const rel = angDiff(ob, travel);
          let turn = null;
          if (Math.abs(rel) <= 35) turn = 'straight';
          else if (rel > 35 && rel <= 140) turn = 'right';
          else if (rel < -35 && rel >= -140) turn = 'left';
          if (!turn) continue;
          // arrow: 40 m from the junction along the outgoing lane
          const dirSign = Math.abs(angDiff(ob, pr.bearing)) <= 90 ? 1 : -1;
          const tip = pointAlong(o, pr.along + dirSign * 40);
          hits.push({ lane: o, turn, at: pr.q, tip });
        }
      }
      if (hits.length) {
        // one entry per turn, nearest lane wins
        const byTurn = {};
        for (const h of hits) if (!byTurn[h.turn]) byTurn[h.turn] = h;
        const order = ['right', 'left', 'straight'];
        const list = order.filter((t) => byTurn[t]).map((t) => byTurn[t]).slice(0, 2);
        return { dist: s, at: pt, options: list.map((h) => Object.assign(h, { at: toLonLat(h.at), tip: toLonLat(h.tip) })) };
      }
    }
    return null;
  }

  // Wall-clock time in Israel, as a Date whose local fields read as Israel time.
  function israelNow(date) {
    const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    const p = Object.fromEntries(f.formatToParts(date || new Date()).map((x) => [x.type, x.value]));
    return new Date(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  }

  // Approximate sunrise/sunset in Tel Aviv (minutes after local midnight), for day/night mode.
  function sunTimes(d) {
    const lat = 32.08, lon = 34.78;
    const n = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5);
    const decl = 23.44 * Math.sin(rad((360 / 365) * (n - 81)));
    const ha = deg(Math.acos(-Math.tan(rad(lat)) * Math.tan(rad(decl)))) + 0.83;
    const B = rad((360 / 365) * (n - 81));
    const eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);
    const offset = israelOffsetMinutes(d);
    const noon = 720 - 4 * lon - eot + offset;
    return { rise: noon - ha * 4, set: noon + ha * 4 };
  }
  function israelOffsetMinutes(d) {
    const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12));
    const il = israelNow(utc);
    return (il.getHours() - 12) * 60 + il.getMinutes();
  }

  const api = { prepare, project, matchLane, verdict, activeAt, nextChange, dayType, nextJunction, israelNow, sunTimes, toXY, toLonLat, angDiff };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Logic = api;
})(typeof window !== 'undefined' ? window : globalThis);
