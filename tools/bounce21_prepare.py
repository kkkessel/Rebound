"""Reproduce Rebound 2.0's ten-second tape from the pinned Binance USD-M archives."""
import argparse
import csv
import hashlib
import io
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zipfile import ZipFile

import prepare_bounce_replay as legacy


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archives", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--download", action="store_true", help="Fetch missing archives from their pinned public URLs")
    cli.add_argument("--minutes", type=Path, help="Also export the two official one-minute JSON files")
    cli.add_argument("--minute-archives", type=Path, help="Optional separate directory for the two monthly ZIPs")
    args = cli.parse_args()
    manifest = json.loads(Path(__file__).with_name("bounce21_sources.json").read_text())
    fetch_remote = legacy.fetch
    digest = lambda b: hashlib.sha256(b).hexdigest()

    def verified_archive(spec, folder):
        target = folder / spec["file"]
        if target.is_file():
            if digest(target.read_bytes()) != spec["sha256"]:
                raise ValueError(f"Changed archive {target}")
        elif args.download:
            folder.mkdir(parents=True, exist_ok=True)
            official_sum = fetch_remote(spec["url"] + ".CHECKSUM").decode().split()[0]
            data = fetch_remote(spec["url"])
            if official_sum != spec["sha256"] or digest(data) != official_sum:
                raise ValueError(f"Checksum mismatch for {target}")
            temp = target.with_suffix(".zip.part")
            temp.write_bytes(data)
            temp.replace(target)
        else:
            raise FileNotFoundError(f"{target} missing; provide the archive or use --download")
        return target

    tape = {spec["file"]: spec for spec in manifest["aggTrades"]}

    def read_local(url):
        name = url.rsplit("/", 1)[-1]
        if name.endswith(".CHECKSUM"):
            spec = tape[name[:-9]]
            return (spec["sha256"] + "  " + spec["file"]).encode()
        return (args.archives / tape[name]["file"]).read_bytes()

    # The old pandas transformation and its second, cross-chunk aggregation are unchanged.
    legacy.fetch = read_local

    def build(spec):
        verified_archive(spec, args.archives)
        symbol, _, date = spec["file"][:-4].split("-", 2)
        period = "development" if int(date[-2:]) < 10 else "holdout"
        directory = args.output / period
        directory.mkdir(parents=True, exist_ok=True)
        legacy.prepare(symbol, date, directory)
        result = directory / f"{date}-{symbol}.csv"
        if digest(result.read_bytes()) != spec["csv_sha256"]:
            raise ValueError(f"Unexpected replay CSV {result}. Reference uses pandas 2.2.3.")

    with ThreadPoolExecutor(2) as pool:
        list(pool.map(build, tape.values()))

    if args.minutes:
        args.minutes.mkdir(parents=True, exist_ok=True)
        for spec in manifest["minuteKlines"]:
            archive = verified_archive(spec, args.minute_archives or args.archives)
            with ZipFile(archive) as z, z.open(archive.stem + ".csv") as stream:
                reader = csv.reader(io.TextIOWrapper(stream))
                data = [[int(r[0]), *r[1:6], int(r[6]), r[7], int(r[8]), *r[9:]]
                        for r in reader if r[0].isdigit()]
            assert len(data) == 43200 and all(b[0]-a[0] == 60000 for a,b in zip(data,data[1:]))
            target = args.minutes / (spec["file"].split("-")[0] + "-1m.json")
            temp = target.with_suffix(".json.part")
            temp.write_text(json.dumps(data, separators=(",", ":")), encoding="utf8")
            temp.replace(target)


if __name__ == "__main__":
    main()
