import calendar
import concurrent.futures
import csv
import hashlib
import io
import json
import math
import sys
import time
import urllib.request
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

if len(sys.argv) != 2:
    raise SystemExit("Usage: python3 forecast21_fetch.py OUTPUT_DATA_DIR")
root = Path(sys.argv[1]).resolve()
root.mkdir(exist_ok=True, parents=True)
expected = {a["archive"]: a["sha256"] for a in json.loads(Path(__file__).with_name("forecast21_sources.json").read_text())}
base = "https://data.binance.vision/data/futures/um"
parts = ["2026-10", "2026-11", "2026-12-01"]
symbols = ["BTCUSDT", "GRAMUSDT"]
minutes = {"5m": 5, "1h": 60}

def fetch(url):
    for retry in range(4):
        try:
            with urllib.request.urlopen(url, timeout=45) as response:
                return response.read()
        except Exception:
            if retry == 3:
                raise
            time.sleep(2 ** retry)

def download(item):
    symbol, interval, part = item
    period = "daily" if len(part) == 10 else "monthly"
    filename = f"{symbol}-{interval}-{part}.zip"
    url = f"{base}/{period}/klines/{symbol}/{interval}/{filename}"
    checksum = expected[filename]
    path = root / filename
    blob = path.read_bytes() if path.exists() else fetch(url)
    if hashlib.sha256(blob).hexdigest() != checksum:
        raise ValueError(f"Checksum mismatch {filename}")
    with zipfile.ZipFile(io.BytesIO(blob)) as zipped:
        with zipped.open(filename[:-4] + ".csv") as stream:
            reader = csv.reader(io.TextIOWrapper(stream))
            rows = [row for row in reader if row[0].isdigit()]
    start = date.fromisoformat(part if period == "daily" else part + "-01")
    days = 1 if period == "daily" else calendar.monthrange(start.year, start.month)[1]
    stride = minutes[interval] * 60000
    stamp = int(datetime.combine(start, datetime.min.time(), timezone.utc).timestamp() * 1000)
    if len(rows) != days * 86400000 // stride:
        raise ValueError(f"{filename} count {len(rows)}")
    for i, row in enumerate(rows):
        t, ct = int(row[0]), int(row[6])
        o, h, l, c, v = map(float, row[1:6])
        if t != stamp + i * stride or ct != t + stride - 1 or len(row) != 12:
            raise ValueError(f"{filename} timestamp {t}")
        if not (0 < l <= min(o,c) <= max(o,c) <= h and all(map(math.isfinite,(o,h,l,c,v))) and v >= 0):
            raise ValueError(f"{filename} OHLCV row {i}")
    if not path.exists():
        path.write_bytes(blob)
    return symbol, interval, rows, {"archive":filename,"source":url,"sha256":checksum,"rows":len(rows),"start":int(rows[0][0]),"end":int(rows[-1][6])}

tasks = [(s,tf,p) for s in symbols for tf in minutes for p in parts]
datasets = {}
provenance = []
with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
    for s, tf, rows, archive in pool.map(download, tasks):
        datasets.setdefault((s,tf),[]).extend(rows)
        provenance.append(archive)
        print(archive['archive'],archive['rows'],flush=True)
for (s,tf), rows in datasets.items():
    stride = minutes[tf]*60000
    assert all(int(r[0]) == int(l[0]) + stride for l,r in zip(rows, rows[1:]))
    path = root / f"{s}-{tf}.json"
    with path.open("w") as out:
        out.write("[\n")
        for i,r in enumerate(rows):
            kline = [int(r[0]),*r[1:6],int(r[6]),r[7],int(r[8]),*r[9:]]
            out.write(json.dumps(kline, separators=(",",":")) + (",\n" if i < len(rows)-1 else "\n"))
        out.write("]\n")
(root / 'archives.json').write_text(json.dumps(provenance,indent=2))
