// נתיב העשׁרה: screen, GPS, map. Logic lives in logic.js.
(function () {
  'use strict';
  const L_ = window.Logic;
  const lanes = L_.prepare(window.LANES);
  const rest = new Set(window.REST_DAYS);
  const qs = new URLSearchParams(location.search);
  const $ = (id) => document.getElementById(id);

  // ----- test hooks: ?time=2026-12-14T21:15 fixes the clock, ?sim=<street or lane id> fakes a drive
  const fixedTime = qs.get('time');
  const timeStart = Date.now();
  function now() {
    if (!fixedTime) return L_.israelNow();
    const [d, t] = fixedTime.split('T');
    const [y, m, dd] = d.split('-').map(Number);
    const [h, mi] = (t || '12:00').split(':').map(Number);
    return new Date(new Date(y, m - 1, dd, h, mi).getTime() + (Date.now() - timeStart));
  }

  const DAYS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
  const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  function when(t, ref) {
    const a = new Date(ref); a.setHours(0, 0, 0, 0);
    const b = new Date(t); b.setHours(0, 0, 0, 0);
    const days = Math.round((b - a) / 864e5);
    if (days === 0) return `ב-${hhmm(t)}`;
    if (days === 1) return `מחר ב-${hhmm(t)}`;
    return `ביום ${DAYS[t.getDay()]} ב-${hhmm(t)}`;
  }
  const DIRS = ['צפונה', 'צפון-מזרח', 'מזרחה', 'דרום-מזרח', 'דרומה', 'דרום-מערב', 'מערבה', 'צפון-מערב'];
  const dirName = (b) => DIRS[Math.round(b / 45) % 8];
  const TURN = { right: 'ימינה', left: 'שמאלה', straight: 'ישר' };
  const TURN_ICON = {
    right: '<path d="M8 20V11a3 3 0 0 1 3-3h9"></path><path d="M16 4l4 4-4 4"></path>',
    left: '<path d="M16 20V11a3 3 0 0 0-3-3H4"></path><path d="M8 4L4 8l4 4"></path>',
    straight: '<path d="M12 20V5"></path><path d="M7 9l5-5 5 5"></path>',
  };
  const ICONS = {
    green: '<circle cx="12" cy="12" r="10"></circle><path d="M7.5 12.5l3 3 6-6.5"></path>',
    red: '<circle cx="12" cy="12" r="10"></circle><path d="M8 8l8 8"></path><path d="M16 8l-8 8"></path>',
    orange: '<path d="M12 3l10 18H2z"></path><path d="M12 10v5"></path><path d="M12 18.2v.1"></path>',
    gray: '<circle cx="12" cy="12" r="10"></circle><path d="M8 12h8"></path>',
  };

  // ----- day / night
  let themePref = localStorage.getItem('theme') || 'auto';
  function applyTheme() {
    let mode = themePref;
    if (mode === 'auto') {
      const n = now(), s = L_.sunTimes(n), m = n.getHours() * 60 + n.getMinutes();
      mode = m >= s.rise && m < s.set ? 'day' : 'night';
    }
    if (!document.body.classList.contains(mode)) {
      document.body.classList.remove('day', 'night');
      document.body.classList.add(mode);
      setTiles(mode);
    }
  }
  $('name').addEventListener('click', () => {
    themePref = { auto: 'day', day: 'night', night: 'auto' }[themePref];
    localStorage.setItem('theme', themePref);
    applyTheme();
    flash(themePref === 'auto' ? 'יום/לילה: אוטומטי' : themePref === 'day' ? 'מצב יום' : 'מצב לילה');
  });
  function flash(text) {
    const c = $('clock'); c.textContent = text; c.dataset.hold = Date.now() + 1500;
  }

  // ----- map (MapLibre vector map, tilted navigation view, heading up)
  // Day: OpenFreeMap Positron. Night: OpenFreeMap Dark. Both free, no key.
  const STYLES = { day: 'https://tiles.openfreemap.org/styles/positron', night: 'https://tiles.openfreemap.org/styles/dark' };
  const cssVar = (n) => getComputedStyle(document.body).getPropertyValue(n).trim();
  const EMPTY = { type: 'FeatureCollection', features: [] };
  let mapMode = document.body.classList.contains('day') ? 'day' : 'night';
  // right-to-left shaping for Hebrew street names (otherwise שילה shows as הליש)
  try { maplibregl.setRTLTextPlugin(new URL('vendor/maplibre/mapbox-gl-rtl-text.js?v=10', location.href).href, false).catch(() => {}); } catch (e) { /* already set */ }
  const map = new maplibregl.Map({
    container: 'map', style: STYLES[mapMode], center: [34.78, 32.08], zoom: 16.6, pitch: 55, bearing: 0,
    interactive: false, attributionControl: false, // map credits are on the start screen
  });
  map.on('load', () => map.resize());
  window.addEventListener('resize', () => map.resize());
  let layerData = { lane: EMPTY, arrows: EMPTY, heads: EMPTY, laneColour: '#6B7280' };
  function addOverlays() {
    if (map.getSource('lane')) return;
    map.addSource('lane', { type: 'geojson', data: layerData.lane });
    map.addSource('arrows', { type: 'geojson', data: layerData.arrows });
    map.addSource('heads', { type: 'geojson', data: layerData.heads });
    map.addLayer({ id: 'lane', type: 'line', source: 'lane', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': layerData.laneColour, 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 4, 18, 14] } });
    map.addLayer({ id: 'arrows', type: 'line', source: 'arrows', layout: { 'line-cap': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 3, 18, 11] } });
    map.addLayer({ id: 'heads', type: 'fill', source: 'heads', paint: { 'fill-color': ['get', 'c'] } });
  }
  // Hebrew street names where the map has them
  function hebrewLabels() {
    for (const l of map.getStyle().layers) {
      if (l.type === 'symbol' && map.getLayoutProperty(l.id, 'text-field') != null) {
        map.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:he'], ['get', 'name'], ['get', 'name_en']]);
      }
    }
  }
  map.on('style.load', () => { addOverlays(); try { hebrewLabels(); } catch (e) { /* style without labels */ } });
  function setTiles(mode) {
    if (mode === mapMode) return;
    mapMode = mode;
    // diff:false = load the new style from scratch. With the default diff, MapLibre quietly
    // drops our lane/arrow layers and never fires style.load, so they were never re-added.
    map.setStyle(STYLES[mode], { diff: false }); // overlays are re-added on style.load
  }
  function setOverlay(name, data) {
    layerData[name] = data;
    const src = map.getSource(name);
    if (src) src.setData(data);
  }
  function setLaneColour(c) {
    layerData.laneColour = c;
    if (map.getLayer('lane')) map.setPaintProperty('lane', 'line-color', c);
  }
  function arrowHead(at, tip, colour) {
    // small triangle at the tip, pointing away from the junction
    const a = L_.toXY(at), b = L_.toXY(tip);
    const vx = b[0] - a[0], vy = b[1] - a[1], len = Math.hypot(vx, vy) || 1;
    const ux = vx / len, uy = vy / len, s = 10;
    const p1 = [b[0] + ux * s, b[1] + uy * s], p2 = [b[0] - uy * s * 0.75, b[1] + ux * s * 0.75], p3 = [b[0] + uy * s * 0.75, b[1] - ux * s * 0.75];
    const ring = [p1, p2, p3, p1].map(L_.toLonLat);
    return { type: 'Feature', properties: { c: colour }, geometry: { type: 'Polygon', coordinates: [ring] } };
  }
  // the driver: a blue dot with a direction arrow, lying flat on the tilted map
  const meEl = document.createElement('div');
  meEl.innerHTML = '<svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 1l-8 11h16z" fill="#3B82F6" stroke="#fff" stroke-width="2"></path><circle cx="20" cy="20" r="10" fill="#3B82F6" stroke="#fff" stroke-width="3"></circle></svg>';
  const meMarker = new maplibregl.Marker({ element: meEl, rotationAlignment: 'map', pitchAlignment: 'map' });
  let meAdded = false;

  // ----- position state
  let pos = null;          // {lonlat, accuracy, heading, t}
  let lastFix = null;      // for computing heading when the GPS gives none
  let heading = null;
  let current = null;      // matched lane + projection

  function onPosition(lonlat, accuracy, gpsHeading, speed) {
    if (gpsHeading != null && !isNaN(gpsHeading) && (speed == null || speed > 1.5)) heading = gpsHeading;
    else if (lastFix) {
      const a = L_.toXY(lastFix), b = L_.toXY(lonlat);
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 8) heading = (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI + 360) % 360;
    }
    if (!lastFix || heading !== null) lastFix = lonlat;
    pos = { lonlat, accuracy, t: Date.now() };
    const cands = L_.matchLane(lanes, lonlat, heading);
    // hysteresis: stay on the current lane while it is still a candidate
    const keep = current && cands.find((c) => c.lane === current.lane && c.score < cands[0].score + 6);
    current = keep || cands[0] || null;
    current && (current.conflict = cands.length > 1 && cands[1].lane !== current.lane && cands[1].score - current.score < 4 &&
      sameVerdict(cands[1].lane) !== sameVerdict(current.lane));
    render();
  }
  const sameVerdict = (lane) => L_.verdict(lane, now(), rest).colour;

  let lastCam = null;
  // ----- render
  function render() {
    const n = now();
    if (!$('clock').dataset.hold || Date.now() > +$('clock').dataset.hold) $('clock').textContent = `יום ${DAYS[n.getDay()]} · ${hhmm(n)}`;
    if (!pos) return setStatus('gray', 'מחפש מיקום…', 'יש לאשר גישה למיקום', null);
    if (Date.now() - pos.t > 20000) return setStatus('gray', 'אין מיקום', 'אין קליטת GPS כרגע', null);

    const lane = current && current.lane;
    const v = L_.verdict(lane, n, rest, { accuracy: pos.accuracy, conflict: current && current.conflict });
    const travel = current ? (current.fwd === 1 ? current.proj.bearing : (current.proj.bearing + 180) % 360) : heading;
    text(v, lane, n);

    // road label
    if (lane) { $('road').hidden = false; $('roadname').textContent = lane.name; $('roaddir').textContent = travel != null ? dirName(travel) : ''; }
    else $('road').hidden = true;

    // map: only the current lane and the next-junction arrows are drawn
    setLaneColour(cssVar(`--${v.colour}-line`));
    setOverlay('lane', lane ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: lane.c } } : EMPTY);
    meMarker.setLngLat(pos.lonlat).setRotation(heading == null ? 0 : heading);
    if (!meAdded) { meMarker.addTo(map); meAdded = true; }
    const camBearing = travel != null ? travel : heading;
    if (lastCam !== pos.t) {
      lastCam = pos.t;
      map.easeTo({ center: pos.lonlat, bearing: camBearing == null ? map.getBearing() : camBearing, duration: 900, easing: (t) => t });
    }

    // next junction
    const arrowFeats = [], headFeats = [];
    const j = lane ? L_.nextJunction(lanes, current) : null;
    if (j && j.options.length) {
      $('ahead').hidden = false;
      $('aheadtitle').textContent = `בצומת הבא · עוד ${Math.round(j.dist / 10) * 10} מ׳`;
      $('aheadrows').innerHTML = '';
      for (const o of j.options) {
        const ov = L_.verdict(o.lane, n, rest);
        const word = { green: 'פתוח', red: 'סגור', orange: 'לא בטוח', gray: '' }[ov.colour];
        const row = document.createElement('div');
        row.className = 'arow';
        row.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TURN_ICON[o.turn]}</svg><div class="t"></div><div class="s ${ov.colour}"><span class="dot"></span><span></span></div>`;
        row.querySelector('.t').textContent = `${TURN[o.turn]} · ${o.lane.name}`;
        row.querySelector('.s span:last-child').textContent = word;
        $('aheadrows').appendChild(row);
        const c = cssVar(`--${ov.colour}-line`);
        arrowFeats.push({ type: 'Feature', properties: { c }, geometry: { type: 'LineString', coordinates: [o.at, o.tip] } });
        headFeats.push(arrowHead(o.at, o.tip, c));
      }
    } else $('ahead').hidden = true;
    setOverlay('arrows', { type: 'FeatureCollection', features: arrowFeats });
    setOverlay('heads', { type: 'FeatureCollection', features: headFeats });
  }

  function text(v, lane, n) {
    const today = lane && lane.sched ? lane.sched[L_.dayType(n, rest)] : [];
    const todayText = today && today.length ? `פעיל היום ${today.map(([a, b]) => `\u2066${a}–${b}\u2069`).join(', ')}` : 'לא פעיל היום';
    const always = lane && lane.sched && ['sun_thu', 'fri', 'sat'].every((k) => (lane.sched[k] || []).some(([a, b]) => a === '00:00' && b === '24:00'));
    switch (v.kind) {
      case 'none': return setStatus('gray', 'אין נת״צ כאן', 'לא נמצא נת״צ בכיוון הנסיעה שלך', null);
      case 'open': return setStatus('green', 'מותר לנסוע', `הנת״צ ${todayText}`, v.next && `ייסגר ${when(v.next, n)}`);
      case 'active': return setStatus('red', 'אסור לנסוע', always ? 'נת״צ פעיל בכל שעות היממה' : `הנת״צ ${todayText}`, !always && v.next && `ייפתח לרכב פרטי ${when(v.next, n)}`);
      case 'soon': return setStatus('orange', `עוד ${v.minsToChange} דק׳`, v.active ? `הנת״צ נפתח לרכב פרטי ב-${hhmm(v.next)}` : `הנת״צ נסגר לרכב פרטי ב-${hhmm(v.next)}`, v.active ? 'עדיין אסור' : 'עוד מותר, תתכונן לצאת');
      case 'gps': return setStatus('orange', 'בדוק את השלט', `קליטת GPS חלשה (דיוק ${Math.round(pos.accuracy)} מ׳)`, null);
      case 'conflict': return setStatus('orange', 'בדוק את השלט', 'לא בטוח באיזה נתיב את/ה', null);
      case 'nohours': return setStatus('orange', 'בדוק את השלט', 'אין לנו את שעות הנת״צ הזה', null);
    }
  }

  let lastColour = null;
  function setStatus(colour, title, reason, pill) {
    $('status').className = colour;
    $('icon').innerHTML = ICONS[colour];
    $('title').textContent = title;
    $('reason').textContent = reason || '';
    $('reason').hidden = !reason;
    $('pill').hidden = !pill;
    $('pill').textContent = pill || '';
    if (lastColour && lastColour !== colour && navigator.vibrate) navigator.vibrate(200);
    lastColour = colour;
  }


  // ----- start
  let wakeLock = null;
  async function keepAwake() {
    try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* not critical */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && started) keepAwake(); });

  const simKey = qs.get('sim');
  if (simKey) $('simnote').hidden = false;
  // demo drive picker on the start screen
  const names = [...new Set(lanes.filter((l) => l.sched).map((l) => l.name))].sort((x, y) => x.localeCompare(y, 'he'));
  const sel = $('demostreet');
  for (const n of names) { const o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o); }
  if (names.includes('אבן גבירול')) sel.value = 'אבן גבירול';
  const n0 = now();
  $('demotime').value = `${n0.getFullYear()}-${String(n0.getMonth() + 1).padStart(2, '0')}-${String(n0.getDate()).padStart(2, '0')}T${hhmm(n0)}`;
  $('demogo').addEventListener('click', () => {
    const u = new URLSearchParams({ sim: sel.value, time: $('demotime').value, autostart: '1' });
    location.search = u.toString();
  });
  if (simKey) $('stopdemo').hidden = false;
  $('stopdemo').addEventListener('click', () => { location.search = ''; });

  let started = false;
  $('go').addEventListener('click', () => {
    started = true;
    $('start').hidden = true;
    keepAwake();
    if (simKey) return startSim(simKey);
    if (!('geolocation' in navigator)) return setStatus('gray', 'אין מיקום', 'הדפדפן לא תומך במיקום', null);
    navigator.geolocation.watchPosition(
      (p) => onPosition([p.coords.longitude, p.coords.latitude], p.coords.accuracy, p.coords.heading, p.coords.speed),
      (e) => setStatus('gray', 'אין מיקום', e.code === 1 ? 'יש לאשר גישה למיקום בהגדרות' : 'אין קליטת GPS כרגע', null),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  });

  // Simulated drive along a lane (for testing at a desk): ?sim=אבן גבירול or ?sim=611-10, &speed=30
  function startSim(key) {
    const lane = lanes.find((l) => l.id === key) || lanes.find((l) => l.name.includes(key));
    if (!lane) return setStatus('gray', 'אין מיקום', `לא נמצא נת״צ "${key}"`, null);
    const COMPASS = { N: 0, E: 90, S: 180, W: 270 };
    const b0 = (Math.atan2(lane.pts[1][0] - lane.pts[0][0], lane.pts[1][1] - lane.pts[0][1]) * 180 / Math.PI + 360) % 360;
    const reverse = lane.dir && Math.abs(L_.angDiff(b0, COMPASS[lane.dir])) > 90;
    const speed = (+qs.get('speed') || 30) / 3.6;
    let s = 0;
    const tick = () => {
      const along = reverse ? lane.len - s : s;
      let i = 1; while (i < lane.cum.length - 1 && lane.cum[i] < along) i++;
      const a = lane.pts[i - 1], b = lane.pts[i], t = (along - lane.cum[i - 1]) / ((lane.cum[i] - lane.cum[i - 1]) || 1);
      const p = [a[0] + t * (b[0] - a[0]) - 2, a[1] + t * (b[1] - a[1])];
      let h = (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI + 360) % 360; if (reverse) h = (h + 180) % 360;
      onPosition(L_.toLonLat(p), 8, h, speed);
      s += speed; if (s > lane.len) s = 0;
    };
    tick(); setInterval(tick, 1000);
  }

  applyTheme();
  setInterval(() => { applyTheme(); render(); }, 1000);
  if (qs.get('autostart')) $('go').click();
})();
