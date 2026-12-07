"""Fetch closed Binance futures candles, replay the bundled forecast, print coverage by horizon."""
import argparse
import concurrent.futures
import json
import subprocess
import urllib.parse
import httpx
import time
from pathlib import Path

PERIODS={'1m':60000,'5m':300000,'15m':900000,'1h':3600000,'4h':14400000,'1d':86400000,'1w':604800000}
SYMBOLS=['BTCUSDT','ETHUSDT','DOGEUSDT','SOLUSDT','1000PEPEUSDT']
END=1796083200000  # 2026-12-01 00:00 UTC
def fetch(pair, end=END, limit=500):
    symbol,period=pair
    query=urllib.parse.urlencode(dict(symbol=symbol,interval=period,limit=limit,endTime=end-1))
    for attempt in range(3):
        try:
            response=httpx.get('https://fapi.binance.com/fapi/v1/klines?'+query,timeout=12)
            response.raise_for_status()
            rows=response.json()
            break
        except httpx.HTTPError:
            if attempt==2:raise
            time.sleep(1+attempt)
    bars=[dict(t=r[0],o=float(r[1]),h=float(r[2]),l=float(r[3]),c=float(r[4]),v=float(r[5]),buy=float(r[9])) for r in rows if r[6]<end]
    return dict(symbol=symbol,period=period,step=PERIODS[period],bars=bars)
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cache',type=Path)
    parser.add_argument('--limit',type=int,default=500)
    parser.add_argument('--download-only',action='store_true')
    args=parser.parse_args()
    if not args.cache.exists():
        with concurrent.futures.ThreadPoolExecutor(5) as pool:
            rows=list(pool.map(lambda pair:fetch(pair,limit=args.limit),[(s,p) for s in SYMBOLS for p in PERIODS]))
        args.cache.write_text(json.dumps(rows))
    if not args.download_only:
        script=Path(__file__).with_name('score_forecast.js')
        subprocess.run(['node',script,args.cache],check=True)
