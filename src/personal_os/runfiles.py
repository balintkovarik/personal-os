"""Read a run from a FIT, GPX or TCX file and keep only a summary.

PRIVACY: files from a watch hold the route (latitude and longitude of every second), which shows where the person
lives and trains. The parsers below use positions only for the length of a call, to work out distance and splits
when the file has no distance of its own, and then discard them. What comes back is the start time, distance, times,
heart-rate figures, elevation gain and laps; no coordinates, no track, and the file itself is never stored.

Safety: the caller enforces MAX_BYTES; XML goes through defusedxml (no entities, no DTD, so no XXE or entity bombs),
FIT through fitdecode with its CRC check on; point and frame counts are capped. Anything malformed raises
ParseError with a message fit to show the user.
"""

from __future__ import annotations

import hashlib
import io
import math
from datetime import datetime, timedelta, timezone
from typing import Any

import defusedxml.ElementTree as safe_et
import fitdecode
from defusedxml import DefusedXmlException

MAX_BYTES = 5 * 1024 * 1024
MAX_POINTS = 300_000
MAX_LAPS = 500
SPLIT_M = 1000
FIT_EPOCH_OFFSET = 631065600  # seconds from 1970-01-01 to the FIT epoch, 1989-12-31


class ParseError(ValueError):
    """The file cannot be read as a run; the message says why in plain words."""


def file_id(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def parse(filename: str, data: bytes) -> dict:
    """Summary of the run in the file, as a run document without id: source, externalId, startedAt, distanceM, ..."""
    if not data:
        raise ParseError("The file is empty.")
    if len(data) > MAX_BYTES:
        raise ParseError(f"The file is larger than {MAX_BYTES // (1024 * 1024)} MB.")
    head = data[:2048].lstrip(b"\xef\xbb\xbf \t\r\n")
    if data[8:12] == b".FIT":
        source, run = "fit", _fit(data)
    elif head.startswith(b"<"):
        try:
            root = safe_et.fromstring(data, forbid_dtd=True, forbid_entities=True, forbid_external=True)
        except DefusedXmlException:
            raise ParseError("The file uses XML features that are not allowed (entities or a DTD).") from None
        except Exception:
            raise ParseError("The file is not valid XML (it may be cut off).") from None
        tag = _local(root.tag)
        if tag == "gpx":
            source, run = "gpx", _gpx(root)
        elif tag == "TrainingCenterDatabase":
            source, run = "tcx", _tcx(root)
        else:
            raise ParseError("This XML file is neither GPX nor TCX.")
    else:
        raise ParseError("Unknown file type. Use a FIT, GPX or TCX file exported from your watch app.")
    run.update({"source": source, "externalId": file_id(data)})
    if run["distanceM"] <= 0:
        raise ParseError("The file has no distance. Is it a run recorded with GPS or a distance sensor?")
    if not run.get("movingS") and not run.get("elapsedS"):
        raise ParseError("The file has no time information.")
    return run


# --- helpers ------------------------------------------------------------------------------------------

def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _kids(el, name: str):
    return [c for c in el if _local(c.tag) == name]


def _kid(el, name: str):
    return next((c for c in el if _local(c.tag) == name), None)


def _text(el, name: str) -> str | None:
    c = _kid(el, name)
    return c.text.strip() if c is not None and c.text else None


def _float(v: Any) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _time(v: str | None) -> datetime | None:
    if not v:
        return None
    try:
        t = datetime.fromisoformat(v.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return (t if t.tzinfo else t.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def _haversine(a: tuple[float, float], b: tuple[float, float]) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (*a, *b))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742000 * math.asin(math.sqrt(h))


def _gain(elevations: list[float], deadband: float = 2.0) -> float | None:
    """Total climb, ignoring wobble smaller than `deadband` metres."""
    if len(elevations) < 2:
        return None
    total, ref = 0.0, elevations[0]
    for e in elevations[1:]:
        if e - ref >= deadband:
            total += e - ref
            ref = e
        elif ref - e >= deadband:
            ref = e
    return round(total, 1)


def _iso(t: datetime) -> str:
    return t.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _hr_summary(hrs: list[int]) -> dict:
    hrs = [h for h in hrs if 30 <= h <= 250]
    return {"avgHr": round(sum(hrs) / len(hrs)), "maxHr": max(hrs)} if hrs else {}


class _Point:
    __slots__ = ("t", "pos", "ele", "hr", "dist")

    def __init__(self, t, pos=None, ele=None, hr=None, dist=None):
        self.t, self.pos, self.ele, self.hr, self.dist = t, pos, ele, hr, dist


def _summarise_points(points: list[_Point]) -> dict:
    """Distance, moving time, elapsed time, elevation, heart rate and per-km splits from timed points.
    Positions are used here and then dropped."""
    points = [p for p in points if p.t]
    if len(points) < 2:
        raise ParseError("The file has fewer than two timed points, so it is not a recorded run.")
    points.sort(key=lambda p: p.t)
    cum, last_pos, total = [], None, 0.0
    for p in points:
        if p.dist is not None:
            total = max(total, p.dist)
        elif p.pos and last_pos:
            total += _haversine(last_pos, p.pos)
        if p.pos:
            last_pos = p.pos
        cum.append(total)
    elapsed = (points[-1].t - points[0].t).total_seconds()
    moving = 0.0
    for i in range(1, len(points)):
        dt = (points[i].t - points[i - 1].t).total_seconds()
        dd = cum[i] - cum[i - 1]
        if 0 < dt <= 60 and dd / dt >= 0.5:
            moving += dt
    out: dict[str, Any] = {"startedAt": _iso(points[0].t), "distanceM": round(total, 1), "elapsedS": round(elapsed)}
    if moving > 0:
        out["movingS"] = min(round(moving), round(elapsed))
    out.update(_hr_summary([p.hr for p in points if p.hr]))
    g = _gain([p.ele for p in points if p.ele is not None])
    if g is not None:
        out["elevationGainM"] = g
    # Splits per full kilometre (plus the remainder when it is at least 100 m).
    laps, start_i, prev_t, mark = [], 0, points[0].t, SPLIT_M
    for i in range(1, len(points)):
        while cum[i] >= mark and len(laps) < MAX_LAPS:
            t = _interp_time(points, cum, i, mark)
            laps.append(_lap(points, start_i, i, prev_t, t, SPLIT_M))
            prev_t, start_i, mark = t, i, mark + SPLIT_M
    tail = total - (mark - SPLIT_M)
    if tail >= 100 and len(laps) < MAX_LAPS:
        laps.append(_lap(points, start_i, len(points) - 1, prev_t, points[-1].t, tail))
    if laps:
        out["laps"] = laps
    return out


def _interp_time(points, cum, i, mark):
    a, b = cum[i - 1], cum[i]
    frac = 0 if b == a else (mark - a) / (b - a)
    return points[i - 1].t + (points[i].t - points[i - 1].t) * frac


def _lap(points, lo, hi, t0, t1, dist):
    hrs = [p.hr for p in points[lo:hi + 1] if p.hr and 30 <= p.hr <= 250]
    item = {"distanceM": round(dist, 1), "timeS": round((t1 - t0).total_seconds(), 1)}
    if hrs:
        item["avgHr"] = round(sum(hrs) / len(hrs))
    return item


# --- GPX ----------------------------------------------------------------------------------------------

def _gpx(root) -> dict:
    points: list[_Point] = []
    for trk in _kids(root, "trk"):
        for seg in _kids(trk, "trkseg"):
            for pt in _kids(seg, "trkpt"):
                lat, lon = _float(pt.get("lat")), _float(pt.get("lon"))
                hr = None
                for el in pt.iter():
                    if _local(el.tag) == "hr":
                        hr = _float(el.text)
                ele = _float(_text(pt, "ele"))
                points.append(_Point(_time(_text(pt, "time")), (lat, lon) if lat is not None and lon is not None else None, ele, int(hr) if hr else None))
                if len(points) > MAX_POINTS:
                    raise ParseError("The file has too many points.")
    if not points:
        raise ParseError("The GPX file has no track points.")
    return _summarise_points(points)


# --- TCX ----------------------------------------------------------------------------------------------

def _tcx(root) -> dict:
    activities = [a for acts in _kids(root, "Activities") for a in _kids(acts, "Activity")]
    if not activities:
        raise ParseError("The TCX file has no activity.")
    act = activities[0]
    sport = act.get("Sport")
    if sport and sport.lower() not in ("running", "other"):
        raise ParseError(f"This is a {sport} activity; only runs can be imported.")
    points: list[_Point] = []
    laps: list[dict] = []
    lap_moving = 0.0
    lap_hr_max = []
    for lap in _kids(act, "Lap"):
        dist = _float(_text(lap, "DistanceMeters"))
        secs = _float(_text(lap, "TotalTimeSeconds"))
        hr_el = _kid(lap, "AverageHeartRateBpm")
        mx_el = _kid(lap, "MaximumHeartRateBpm")
        lap_hr = _float(_text(hr_el, "Value")) if hr_el is not None else None
        if mx_el is not None and _float(_text(mx_el, "Value")):
            lap_hr_max.append(int(_float(_text(mx_el, "Value"))))
        if dist is not None and secs:
            item = {"distanceM": round(dist, 1), "timeS": round(secs, 1)}
            if lap_hr:
                item["avgHr"] = round(lap_hr)
            laps.append(item)
            lap_moving += secs
        for track in _kids(lap, "Track"):
            for tp in _kids(track, "Trackpoint"):
                pos = _kid(tp, "Position")
                lat = _float(_text(pos, "LatitudeDegrees")) if pos is not None else None
                lon = _float(_text(pos, "LongitudeDegrees")) if pos is not None else None
                hr_pt = _kid(tp, "HeartRateBpm")
                hr = _float(_text(hr_pt, "Value")) if hr_pt is not None else None
                points.append(_Point(_time(_text(tp, "Time")), (lat, lon) if lat is not None and lon is not None else None,
                                     _float(_text(tp, "AltitudeMeters")), int(hr) if hr else None, _float(_text(tp, "DistanceMeters"))))
                if len(points) > MAX_POINTS:
                    raise ParseError("The file has too many points.")
        if len(laps) > MAX_LAPS:
            raise ParseError("The file has too many laps.")
    if not laps and not points:
        raise ParseError("The TCX file has no laps or track points.")
    if not laps:
        return _summarise_points(points)
    run: dict[str, Any] = {"distanceM": round(sum(l["distanceM"] for l in laps), 1), "movingS": round(lap_moving), "laps": laps}
    started = _time(act.find(".//{*}Lap").get("StartTime")) if act.find(".//{*}Lap") is not None else None
    timed = sorted(p.t for p in points if p.t)
    started = started or (timed[0] if timed else _time(_text(act, "Id")))
    if not started:
        raise ParseError("The TCX file has no start time.")
    run["startedAt"] = _iso(started)
    if len(timed) >= 2:
        run["elapsedS"] = max(round((timed[-1] - started).total_seconds()), run["movingS"])
    hrs = [p.hr for p in points if p.hr]
    if hrs:
        run.update(_hr_summary(hrs))
    else:
        weighted = [(l["avgHr"], l["timeS"]) for l in laps if l.get("avgHr")]
        if weighted:
            run["avgHr"] = round(sum(h * t for h, t in weighted) / sum(t for _, t in weighted))
            run["maxHr"] = max(lap_hr_max) if lap_hr_max else max(h for h, _ in weighted)
    g = _gain([p.ele for p in points if p.ele is not None])
    if g is not None:
        run["elevationGainM"] = g
    return run


# --- FIT ----------------------------------------------------------------------------------------------

RUNNING_SPORTS = {None, 0, 1, "running", "generic"}


def _fit(data: bytes) -> dict:
    session: dict | None = None
    laps: list[dict] = []
    hrs: list[int] = []
    times: list[datetime] = []
    eles: list[float] = []
    frames = 0
    try:
        with fitdecode.FitReader(io.BytesIO(data), check_crc=fitdecode.CrcCheck.RAISE, error_handling=fitdecode.ErrorHandling.RAISE) as fit:
            for frame in fit:
                frames += 1
                if frames > 1_000_000:
                    raise ParseError("The file has too many records.")
                if frame.frame_type != fitdecode.FIT_FRAME_DATA:
                    continue
                name = frame.name
                if name == "session" and session is None:
                    session = {f.name: f.value for f in frame.fields}
                elif name == "lap" and len(laps) < MAX_LAPS:
                    laps.append({f.name: f.value for f in frame.fields})
                elif name == "record":
                    hr = frame.get_value("heart_rate", fallback=None)
                    if isinstance(hr, (int, float)) and hr > 0:
                        hrs.append(int(hr))
                    ts = frame.get_value("timestamp", fallback=None)
                    if isinstance(ts, datetime):
                        times.append(ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc))
                    ele = frame.get_value("enhanced_altitude", fallback=None) or frame.get_value("altitude", fallback=None)
                    if isinstance(ele, (int, float)):
                        eles.append(float(ele))
                    # position_lat / position_long are never read.
    except ParseError:
        raise
    except fitdecode.FitError as e:
        raise ParseError(f"The FIT file is damaged or cut off ({type(e).__name__}).") from None
    except Exception:
        raise ParseError("The FIT file could not be read.") from None
    if not session:
        raise ParseError("The FIT file has no activity summary (session).")
    sport = session.get("sport")
    if sport not in RUNNING_SPORTS:
        raise ParseError(f"This is a {sport} activity; only runs can be imported.")
    started = session.get("start_time") or (laps[0].get("start_time") if laps else None) or (times[0] if times else None)
    if not isinstance(started, datetime):
        raise ParseError("The FIT file has no start time.")
    started = started if started.tzinfo else started.replace(tzinfo=timezone.utc)
    run: dict[str, Any] = {"startedAt": _iso(started)}
    dist = _float(session.get("total_distance"))
    if dist is None and laps:
        dist = sum(_float(l.get("total_distance")) or 0 for l in laps)
    run["distanceM"] = round(dist or 0, 1)
    moving, elapsed = _float(session.get("total_timer_time")), _float(session.get("total_elapsed_time"))
    if moving:
        run["movingS"] = round(moving)
    if elapsed:
        run["elapsedS"] = max(round(elapsed), run.get("movingS", 0))
    avg, mx = session.get("avg_heart_rate"), session.get("max_heart_rate")
    if isinstance(avg, (int, float)) and 30 <= avg <= 250:
        run["avgHr"] = int(avg)
    if isinstance(mx, (int, float)) and 30 <= mx <= 250:
        run["maxHr"] = int(mx)
    if "avgHr" not in run:
        run.update(_hr_summary(hrs))
    ascent = _float(session.get("total_ascent"))
    if ascent is not None:
        run["elevationGainM"] = round(ascent, 1)
    elif (g := _gain(eles)) is not None:
        run["elevationGainM"] = g
    out_laps = []
    for l in laps:
        d, t = _float(l.get("total_distance")), _float(l.get("total_timer_time") or l.get("total_elapsed_time"))
        if d is None or not t:
            continue
        item = {"distanceM": round(d, 1), "timeS": round(t, 1)}
        h = l.get("avg_heart_rate")
        if isinstance(h, (int, float)) and 30 <= h <= 250:
            item["avgHr"] = int(h)
        out_laps.append(item)
    if out_laps:
        run["laps"] = out_laps
    return run
