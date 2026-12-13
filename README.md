# נתיב העשׁרה

Can I drive in this Tel Aviv bus lane (נת״צ) right now? A small web app for iPhone: it reads your GPS position and direction, finds the bus lane you're on, and shows green (allowed), red (lane active), orange (check the sign) or gray (no lane here). It also shows the lanes at the next junction.

**Live:** https://elcha4.github.io/netiv-haashara/

Data: Tel Aviv-Yafo municipality, the lane table on tel-aviv.gov.il and GIS layer 611 (snapshot 2026-12-14). Road signs always override the app.

## Layout
- `index.html`, `app.js`, `logic.js`, `style.css`: the app (static, no build step)
- `data.js`: generated lane data and rest days
- `tools/build_lanes.py`: parses the city's table and joins it to the GIS lanes → `data/clean/`
- `tools/build_webdata.py`: builds `data.js` (needs `pip install pyluach`)
- `test/logic.test.js`: `node test/logic.test.js`

## Try it at a desk
`?sim=אבן גבירול&time=2026-12-14T21:15&autostart=1` drives a fake car along a lane at a fixed time.
