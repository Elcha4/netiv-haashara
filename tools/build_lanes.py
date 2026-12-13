"""Build clean Tel Aviv bus-lane data for the Natatz app.

Inputs (snapshots taken 2026-12-14):
  data/raw/tlv_lane_table_2026-12-14.tsv      - the city's lane table (street, segment, hours text)
  data/raw/tlv_gis_layer611_2026-12-14.geojson - city GIS layer 611 (lane geometry, WGS84)

Outputs:
  data/clean/lane_rules.json   - every table row parsed into structured weekly windows
  data/clean/lanes.geojson     - every GIS segment with the schedule matched to it (or a reason it is unknown)
  data/clean/match_report.md   - what matched, what didn't, and why

Usage: python3 -I build_lanes.py <project-files root>
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else "/mnt/project-files")
RAW = ROOT / "data/raw"
OUT = ROOT / "data/clean"
OUT.mkdir(parents=True, exist_ok=True)

# Day groups. Israeli week: Sun-Thu working days, Fri short day, Sat rest day.
# A schedule is {"sun_thu": [[start,end],...], "fri": [...], "sat": [...]} in "HH:MM".
# Holiday eves behave like Friday and holidays like Saturday (city rules page).
ALL_DAY = [["00:00", "24:00"]]

# Rows whose text is too irregular to parse safely: set by hand from the text.
# Key = (street, first 20 chars of segment).
MANUAL = {
    ("שדרות קרן קיימת לישראל (קק\"ל)", "בקטע שבין רח' לבנון "): {
        "per_direction": {
            "W": {"sun_thu": [["06:00", "10:00"]], "fri": [["06:00", "10:00"]], "sat": []},
            "E": {"sun_thu": [["16:00", "19:00"]], "fri": [["16:00", "17:00"]], "sat": []},
        },
        "note": "Westbound mornings, eastbound evenings.",
    },
}

DIRS = [
    (r"מדרום לצפון|לכיוון צפון", "N"),
    (r"מצפון לדרום|לכיוון דרו[םן]", "S"),
    (r"ממזרח למערב|לכיוון מערב", "W"),
    (r"ממערב למזרח|לכיוון מזרח", "E"),
    (r"בשני הכיוונים", "both"),
]


def parse_direction(seg):
    for pat, d in DIRS:
        if re.search(pat, seg):
            return d
    return None


TIME = r"(\d{1,2}):(\d{1,2})"


def norm_time(h, m):
    m = m.ljust(2, "0")  # "19:0" typo -> 19:00
    return f"{int(h):02d}:{m}"


def windows(chunk):
    ts = [norm_time(h, m) for h, m in re.findall(TIME, chunk)]
    out = []
    for i in range(0, len(ts) - 1, 2):
        a, b = ts[i], ts[i + 1]
        if a > b:  # RTL-reversed range such as "17:00-05:00"
            a, b = b, a
        out.append([a, b])
    return out


# Markers that start each day group in the free text.
SUN_THU = r"(?:א'?\s*[-–]\s*ה'?|א'?\s*עד\s*ה'?|א'?\s*[-–]\s*ו'?)"
FRI = r"(?:ימי?\s*ו'|יום\s*ו'|ימי\s*שישי|בימי\s*ו')"
SAT = r"(?:שבת)"


def parse_hours(text):
    t = text.replace("​", " ")
    if re.search(r"כל.*שעות היממה", t):
        return {"sun_thu": ALL_DAY, "fri": ALL_DAY, "sat": ALL_DAY}, "always"
    marks = []
    for name, pat in (("sun_thu", SUN_THU), ("fri", FRI), ("sat", SAT)):
        m = re.search(pat, t)
        if m:
            marks.append((m.start(), name, m.group(0)))
    marks.sort()
    sched = {"sun_thu": [], "fri": [], "sat": []}
    for i, (pos, name, tok) in enumerate(marks):
        end = marks[i + 1][0] if i + 1 < len(marks) else len(t)
        sched[name] = windows(t[pos + len(tok):end])
    # "א'-ו'" means Sunday through Friday with the same hours.
    if re.search(r"א'?\s*[-–]\s*ו'", t) and not sched["fri"]:
        sched["fri"] = sched["sun_thu"]
    flags = []
    if "ערבי חג" in t:
        flags.append("holiday_eve_like_friday")
    if not sched["sun_thu"]:
        flags.append("PARSE_CHECK")
    return sched, ",".join(flags) or "ok"


def load_rules():
    rows = []
    lines = (RAW / "tlv_lane_table_2026-12-14.tsv").read_text(encoding="utf-8").splitlines()[1:]
    for i, line in enumerate(lines):
        street, seg, hours = line.split("\t")
        key = (street, seg[:20])
        rule = {"id": f"T{i+1:03d}", "street": street, "segment": seg, "hours_text": hours,
                "direction": parse_direction(seg)}
        if key in MANUAL:
            rule.update(MANUAL[key])
            rule["parse"] = "manual"
        else:
            rule["schedule"], rule["parse"] = parse_hours(hours)
        rows.append(rule)
    return rows


# ---------- matching GIS segments to table rows ----------
STOP = {"דרך", "שדרות", "שד'", "רחוב", "רח'", "גשר", "טיילת", "(גשר)"}


def tokens(name):
    if not name:
        return set()
    n = re.sub(r"[\"'״׳]+", "", name)
    n = re.sub(r"\(.*?\)", " ", n)
    # Drop yod/vav so plene and defective spellings match (תל גיבורים = תל גבורים).
    return {re.sub(r"(?<=.)[יו](?=.)", "", w) for w in n.split() if w not in STOP}


GIS_DIR = {"N": "N", "S": "S", "E": "E", "W": "W", "NE": "N", "NW": "N", "SE": "S", "SW": "S",
           "צפ": "N", "דר": "S", "מז": "E", "מע": "W"}


def street_match(gis_name, rule_street):
    a, b = tokens(gis_name), tokens(rule_street)
    return bool(a and b) and (a <= b or b <= a)


def mentions(seg, name):
    toks = tokens(name)
    seg_n = re.sub(r"(?<=.)[יו](?=.)", "", re.sub(r"[\"'״׳]+", "", seg))
    return bool(toks) and all(tok in seg_n for tok in toks)


def gis_schedule(p):
    """The GIS layer's own hours, when it has real values (many rows hold XX:XX)."""
    def ok(v):
        return isinstance(v, str) and re.fullmatch(r"\d{2}:\d{2}", v)
    st, en = p.get("st_oper_hrs_sun_thurs"), p.get("end_oper_hrs_sun_thurs")
    if not (ok(st) and ok(en)):
        return None
    sched = {"sun_thu": [[st, en]], "fri": [], "sat": []}
    if ok(p.get("st_oper_hrs_sun_thurs1")) and ok(p.get("end_oper_hrs_sun_thurs1")):
        sched["sun_thu"].append([p["st_oper_hrs_sun_thurs1"], p["end_oper_hrs_sun_thurs1"]])
    if ok(p.get("st_oper_hrs_fri_eve_holida")) and ok(p.get("end_oper_hrs_fri_eve_holida")):
        sched["fri"] = [[p["st_oper_hrs_fri_eve_holida"], p["end_oper_hrs_fri_eve_holida"]]]
    return sched


def rule_schedule(rule, gdir):
    if "per_direction" in rule:
        return rule["per_direction"].get(gdir)
    return rule["schedule"]


def match(feature, rules):
    p = feature["properties"]
    cands = [r for r in rules if street_match(p.get("street_name"), r["street"])]
    if not cands:
        return None, "no table row for this street"
    gdir = GIS_DIR.get(p.get("direction_name") or "")
    if gdir:
        same = [r for r in cands if r["direction"] in (gdir, "both", None)]
        cands = same or cands
    fr, to = p.get("from_street"), p.get("to_street")
    hit = [r for r in cands if mentions(r["segment"], fr) or mentions(r["segment"], to)]
    if hit:
        cands = hit
    scheds = {json.dumps(rule_schedule(r, gdir), sort_keys=True) for r in cands}
    if len(scheds) == 1 and rule_schedule(cands[0], gdir) is not None:
        how = "segment" if hit else "street"
        return cands[0], how
    return None, f"ambiguous: {len(cands)} rows on this street with different hours"


def main():
    rules = load_rules()
    (OUT / "lane_rules.json").write_text(json.dumps(rules, ensure_ascii=False, indent=1), encoding="utf-8")

    gis = json.loads((RAW / "tlv_gis_layer611_2026-12-14.geojson").read_text(encoding="utf-8"))
    feats, report = [], []
    for f in gis["features"]:
        p = f["properties"]
        rule, how = match(f, rules)
        gdir = GIS_DIR.get(p.get("direction_name") or "")
        sched = rule_schedule(rule, gdir) if rule else None
        own = gis_schedule(p)
        # confidence: high = table row names this segment's cross streets;
        # medium = same street (and direction) only; low = no schedule -> app shows orange.
        conf = {"segment": "high", "street": "medium"}.get(how, "low")
        if own and not sched:
            sched, how, conf = own, "GIS layer hours only", "medium"
        elif own and sched and json.dumps(own["sun_thu"]) != json.dumps(sched["sun_thu"]):
            if conf == "medium":  # the GIS row is more specific than a street-level guess
                sched, how = own, "GIS layer hours (table row is street-level only)"
            else:
                how += f"; GIS layer disagrees: {own['sun_thu']}"
        props = {
            "id": p.get("UniqueId"),
            "street": p.get("street_name"),
            "from": p.get("from_street"),
            "to": p.get("to_street"),
            "lane_type": p.get("type_of_nataz"),
            "direction": gdir,
            "gis_comment": p.get("comments"),
            "rule_id": rule["id"] if rule else None,
            "schedule": sched,
            "confidence": conf,
            "segment_text": rule["segment"] if rule else None,
            "hours_text": rule["hours_text"] if rule else None,
            "match": how,
        }
        feats.append({"type": "Feature", "geometry": f["geometry"], "properties": props})
        report.append(props)
    (OUT / "lanes.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False), encoding="utf-8")

    matched = [r for r in report if r["schedule"]]
    used = {r["rule_id"] for r in report if r["rule_id"]}
    conf_count = {c: sum(r["confidence"] == c for r in report) for c in ("high", "medium", "low")}
    md = ["# Lane data match report", "",
          f"- Table rows: {len(rules)} (parse issues: {sum('PARSE_CHECK' in r['parse'] for r in rules)})",
          f"- GIS segments: {len(report)}; with a schedule: {len(matched)}; unknown (shown orange): {len(report)-len(matched)}",
          f"- Confidence: {conf_count}",
          f"- Table rows used by at least one GIS segment: {len(used)}/{len(rules)}", "",
          "## Disagreements and street-level matches", ""]
    for r in report:
        if "disagree" in r["match"] or r["confidence"] == "medium":
            md.append(f"- {r['id']} {r['street']} ({r['from']} -> {r['to']}, {r['direction'] or '?'}): {r['match']}; using {r['schedule']['sun_thu'] if r['schedule'] else None}")
    md += ["",
          "## GIS segments without a schedule", "", "| street | from | to | dir | reason |", "|---|---|---|---|---|"]
    for r in report:
        if not r["schedule"]:
            md.append(f"| {r['street']} | {r['from']} | {r['to']} | {r['direction'] or ''} | {r['match']} |")
    md += ["", "## Table rows with no GIS segment", ""]
    for r in rules:
        if r["id"] not in used:
            md.append(f"- {r['id']} {r['street']}: {r['segment']}")
    md += ["", "## Rows needing a manual look", ""]
    for r in rules:
        if r["parse"] not in ("ok", "always", "holiday_eve_like_friday"):
            md.append(f"- {r['id']} {r['street']} [{r['parse']}]: {r['hours_text']}")
    (OUT / "match_report.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print("\n".join(md[:6]))


if __name__ == "__main__":
    main()
