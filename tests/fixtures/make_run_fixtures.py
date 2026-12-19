"""Writes tiny SYNTHETIC run files (GPX, TCX, FIT) for the tests. Everything here is made up: a fake path in the
open sea, invented times and heart rates. No real track is ever used. Run: python tests/fixtures/make_run_fixtures.py"""

import struct
from datetime import datetime, timedelta, timezone
from pathlib import Path

OUT = Path(__file__).parent
START = datetime(2026, 3, 3, 7, 0, 0, tzinfo=timezone.utc)
LAT0, LON0 = 12.34567, -45.67891  # fake: open Atlantic
M_PER_DEG = 111_320.0

# (distance m, seconds, avg hr): 1 km warm-up, 4 x (400 m fast + 200 m jog), 1 km cool-down
INTERVALS = [(1000, 360, 138)] + [x for _ in range(4) for x in ((400, 104, 172), (200, 120, 150))] + [(1000, 390, 140)]


def points(laps, step=10):
    """(seconds, metres, hr, lat, lon, elevation) every `step` seconds, speed constant inside each lap."""
    out, t, d = [], 0, 0.0
    for dist, secs, hr in laps:
        n = max(1, secs // step)
        for i in range(n):
            t += secs / n
            d += dist / n
            out.append((t, d, hr + (i % 3) - 1, LAT0 + d / M_PER_DEG, LON0, 100 + (d / 50) % 6))
    return out


def gpx(path, laps):
    pts = ['<trkpt lat="%.6f" lon="%.6f"><ele>%.1f</ele><time>%s</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>%d</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>'
           % (lat, lon, ele, (START + timedelta(seconds=t)).strftime("%Y-%m-%dT%H:%M:%SZ"), hr) for t, d, hr, lat, lon, ele in [(0, 0, laps[0][2], LAT0, LON0, 100)] + points(laps)]
    path.write_text('<?xml version="1.0"?>\n<gpx version="1.1" creator="synthetic" xmlns="http://www.topografix.com/GPX/1/1" '
                    'xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><name>Synthetic run</name><trkseg>'
                    + "".join(pts) + "</trkseg></trk></gpx>\n")


def tcx(path, laps):
    body, t0, dist0 = [], 0, 0.0
    for dist, secs, hr in laps:
        pts = []
        for i in range(max(1, secs // 10)):
            n = max(1, secs // 10)
            tt = t0 + secs * (i + 1) / n
            dd = dist0 + dist * (i + 1) / n
            pts.append('<Trackpoint><Time>%s</Time><Position><LatitudeDegrees>%.6f</LatitudeDegrees><LongitudeDegrees>%.6f</LongitudeDegrees></Position>'
                       '<AltitudeMeters>%.1f</AltitudeMeters><DistanceMeters>%.1f</DistanceMeters><HeartRateBpm><Value>%d</Value></HeartRateBpm></Trackpoint>'
                       % ((START + timedelta(seconds=tt)).strftime("%Y-%m-%dT%H:%M:%SZ"), LAT0 + dd / M_PER_DEG, LON0, 100 + (dd / 50) % 6, dd, hr))
        body.append('<Lap StartTime="%s"><TotalTimeSeconds>%d</TotalTimeSeconds><DistanceMeters>%d</DistanceMeters>'
                    '<AverageHeartRateBpm><Value>%d</Value></AverageHeartRateBpm><MaximumHeartRateBpm><Value>%d</Value></MaximumHeartRateBpm>'
                    '<Track>%s</Track></Lap>' % ((START + timedelta(seconds=t0)).strftime("%Y-%m-%dT%H:%M:%SZ"), secs, dist, hr, hr + 3, "".join(pts)))
        t0, dist0 = t0 + secs, dist0 + dist
    path.write_text('<?xml version="1.0"?>\n<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities>'
                    '<Activity Sport="Running"><Id>%s</Id>%s</Activity></Activities></TrainingCenterDatabase>\n'
                    % (START.strftime("%Y-%m-%dT%H:%M:%SZ"), "".join(body)))


# --- A minimal FIT encoder (enough for these fixtures) ---------------------------------------------------
CRC_TABLE = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400]


def crc16(data, crc=0):
    for b in data:
        tmp = CRC_TABLE[crc & 0xF]
        crc = (crc >> 4) & 0x0FFF
        crc = crc ^ tmp ^ CRC_TABLE[b & 0xF]
        tmp = CRC_TABLE[crc & 0xF]
        crc = (crc >> 4) & 0x0FFF
        crc = crc ^ tmp ^ CRC_TABLE[(b >> 4) & 0xF]
    return crc


U8, U16, U32, S32, ENUM = 0x02, 0x84, 0x86, 0x85, 0x00
FMT = {U8: "B", U16: "H", U32: "I", S32: "i", ENUM: "B"}
SIZE = {U8: 1, U16: 2, U32: 4, S32: 4, ENUM: 1}


def definition(local, global_num, fields):
    out = struct.pack("<BBBHB", 0x40 | local, 0, 0, global_num, len(fields))
    for num, base in fields:
        out += struct.pack("<BBB", num, SIZE[base], base)
    return out


def data(local, fields, values):
    return bytes([local]) + b"".join(struct.pack("<" + FMT[base], v) for (_, base), v in zip(fields, values))


def fit_time(dt):
    return int(dt.timestamp()) - 631065600


def semicircles(deg):
    return int(deg * (2**31 / 180))


def fit(path, laps, truncate=False):
    FILE_ID = [(0, ENUM), (1, U16)]
    REC = [(253, U32), (0, S32), (1, S32), (3, U8), (5, U32)]
    LAP = [(253, U32), (2, U32), (7, U32), (8, U32), (9, U32), (15, U8), (16, U8)]
    SES = [(253, U32), (2, U32), (7, U32), (8, U32), (9, U32), (22, U16), (16, U8), (17, U8), (5, ENUM)]
    msgs = [definition(0, 0, FILE_ID), data(0, FILE_ID, [4, 255]), definition(1, 20, REC), definition(2, 19, LAP), definition(3, 18, SES)]
    t0, d0, all_hr = 0, 0.0, []
    for dist, secs, hr in laps:
        n = max(1, secs // 10)
        for i in range(n):
            tt, dd = t0 + secs * (i + 1) / n, d0 + dist * (i + 1) / n
            all_hr.append(hr)
            msgs.append(data(1, REC, [fit_time(START + timedelta(seconds=tt)), semicircles(LAT0 + dd / M_PER_DEG), semicircles(LON0), hr, int(dd * 100)]))
        msgs.append(data(2, LAP, [fit_time(START + timedelta(seconds=t0 + secs)), fit_time(START + timedelta(seconds=t0)), secs * 1000, secs * 1000, dist * 100, hr, hr + 3]))
        t0, d0 = t0 + secs, d0 + dist
    total_hr = round(sum(all_hr) / len(all_hr))
    msgs.append(data(3, SES, [fit_time(START + timedelta(seconds=t0)), fit_time(START), (t0 + 30) * 1000, t0 * 1000, int(d0 * 100), 12, total_hr, max(all_hr) + 3, 1]))
    body = b"".join(msgs)
    header = struct.pack("<BBHI4s", 14, 0x20, 2100, len(body), b".FIT")
    header += struct.pack("<H", crc16(header))
    blob = header + body
    blob += struct.pack("<H", crc16(blob))
    path.write_bytes(blob[: len(blob) // 2] if truncate else blob)


if __name__ == "__main__":
    easy = [(1000, 375, 140)] * 3 + [(500, 190, 144)]  # 3.5 km at about 6:15 per km
    gpx(OUT / "easy_run.gpx", easy)
    tcx(OUT / "intervals.tcx", INTERVALS)
    fit(OUT / "intervals.fit", INTERVALS)
    fit(OUT / "truncated.fit", INTERVALS, truncate=True)
    print("fixtures written to", OUT)
