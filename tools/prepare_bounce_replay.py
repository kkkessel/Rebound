"""Download USD-M aggTrades for the frozen split and aggregate into 10-second observations."""
import argparse
import hashlib
import io
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zipfile import ZipFile

import pandas as pd

SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'DOGEUSDT', 'SOLUSDT', '1000PEPEUSDT']
DATES = [f'{year}-{month:02}-15' for year in (2025, 2026) for month in (2, 5, 8, 11)]

def fetch(url):
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=100) as response:
                return response.read()
        except OSError:
            if attempt == 3:
                raise
            time.sleep(2**attempt)

def prepare(symbol, date, directory):
    name = f'{symbol}-aggTrades-{date}.zip'
    url = f'https://data.binance.vision/data/futures/um/daily/aggTrades/{symbol}/{name}'
    target = directory / f'{date}-{symbol}.csv'
    if target.exists():
        return
    archive = fetch(url)
    assert hashlib.sha256(archive).hexdigest() == fetch(url+'.CHECKSUM').decode().split()[0], name
    # Combine chunks a second time because a chunk can end in the middle of a bucket.
    reducers = dict(o='first', h='max', l='min', c='last', v='sum', buy='sum', stamp='last')
    pieces = []
    with ZipFile(io.BytesIO(archive)) as z, z.open(z.namelist()[0]) as data:
        for trades in pd.read_csv(data, usecols=['price','quantity','transact_time','is_buyer_maker'],chunksize=180000):
            ticks = pd.DataFrame({k:trades.price for k in ('o','h','l','c')})
            ticks['v'] = trades.quantity
            ticks['buy'] = trades.quantity.where(~trades.is_buyer_maker, 0)
            ticks['stamp'] = trades.transact_time
            pieces.append(ticks.groupby((ticks.stamp//10000)*10000).agg(reducers))
    frame = pd.concat(pieces).groupby(level=0).agg(reducers)
    frame.index.name='t'
    temp = target.with_suffix('.tmp')
    frame.to_csv(temp)
    temp.replace(target)
    print(target.name, len(frame), flush=True)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    parser.add_argument('--final',action='store_true',help='Use November 20–23, 2026 in a separate directory')
    parser.add_argument('--day',action='append',help='Use the specified UTC day (repeat for multiple days)')
    parser.add_argument('--symbol',action='append',help='Use one or more specified futures symbols (repeatable)')
    args = parser.parse_args()
    dates = args.day or ([f'2026-11-{day}' for day in range(20,24)] if args.final else DATES)
    args.directory.mkdir(exist_ok=True,parents=True)
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(lambda job:prepare(*job,args.directory), [(s,d) for d in dates for s in (args.symbol or SYMBOLS)]))
