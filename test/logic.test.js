// Run: node test/logic.test.js  (from natatz/web)
const fs = require('fs'), vm = require('vm'), path = require('path');
const L = require('../logic.js');
const ctx = { window: {} }; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../data.js'), 'utf8'), ctx);
const lanes = L.prepare(ctx.window.LANES), rest = new Set(ctx.window.REST_DAYS);
let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`)); };
const D = (s) => { const [d, t] = s.split(' '); const [y, m, dd] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return new Date(y, m - 1, dd, h, mi); };

const ibn = { sched: { sun_thu: [['08:00', '20:00']], fri: [['08:00', '17:00']], sat: [] }, conf: 'high' };
eq('Mon 21:15 open', L.verdict(ibn, D('2026-12-14 21:15'), rest).colour, 'green');
eq('Sun 08:42 active', L.verdict(ibn, D('2026-12-13 08:42'), rest).colour, 'red');
eq('Mon 19:57 soon', L.verdict(ibn, D('2026-12-14 19:57'), rest).kind, 'soon');
eq('Fri 17:30 open', L.verdict(ibn, D('2026-12-18 17:30'), rest).colour, 'green');
eq('Sat open', L.verdict(ibn, D('2026-12-19 12:00'), rest).colour, 'green');
eq('Yom Kippur (Mon 2026-09-21) open', L.verdict(ibn, D('2026-09-21 12:00'), rest).colour, 'green');
eq('YK eve Sun 2026-09-20 18:00 = Friday hours, open', L.verdict(ibn, D('2026-09-20 18:00'), rest).colour, 'green');
eq('YK eve Sun 2026-09-20 10:00 active', L.verdict(ibn, D('2026-09-20 10:00'), rest).colour, 'red');
eq('next change Mon 21:15 -> Tue 08:00', L.nextChange(ibn.sched, D('2026-12-14 21:15'), rest).toString(), D('2026-12-15 08:00').toString());
eq('next change Thu 21:00 -> Fri 08:00', L.nextChange(ibn.sched, D('2026-12-17 21:00'), rest).toString(), D('2026-12-18 08:00').toString());
const always = { sched: { sun_thu: [['00:00', '24:00']], fri: [['00:00', '24:00']], sat: [['00:00', '24:00']] } };
eq('always lane is red', L.verdict(always, D('2026-12-19 03:00'), rest).colour, 'red');
eq('no hours -> orange', L.verdict({ sched: null }, D('2026-12-14 10:00'), rest).colour, 'orange');
eq('bad gps -> orange', L.verdict(ibn, D('2026-12-14 21:15'), rest, { accuracy: 60 }).kind, 'gps');

// Lane matching on real geometry: walk each lane's midpoint, with its labelled direction.
let matched = 0, tried = 0;
for (const lane of lanes) {
  if (!lane.dir) continue;
  tried++;
  const mid = L.toLonLat((() => { const pr = L.project(lane, lane.pts[0]); return lane.pts[Math.floor(lane.pts.length / 2)]; })());
  const head = { N: 0, E: 90, S: 180, W: 270 }[lane.dir];
  const c = L.matchLane(lanes, mid, head);
  if (c.length && c[0].lane.name === lane.name) matched++;
}
console.log(`self-match by street name: ${matched}/${tried}`);
if (matched / tried < 0.9) fail++;

// look-ahead smoke test: something should be found for some lanes
let found = 0;
for (const lane of lanes.slice(0, 60)) {
  const start = L.toLonLat(lane.pts[0]);
  const c = L.matchLane(lanes, start, null);
  if (!c.length) continue;
  const j = L.nextJunction(lanes, c[0]);
  if (j) found++;
}
console.log(`junctions found from 60 lane starts: ${found}`);
process.exit(fail ? 1 : 0);
