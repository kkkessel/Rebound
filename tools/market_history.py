"""Measure next-candle continuation and retests across listed monthly USD-M kline archives."""
import csv, io, json, sys, time, urllib.parse, urllib.request, xml.etree.ElementTree as ET, zipfile
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from live import context, evaluate
from strategy import Candle
from datetime import datetime, timezone

def fetch(url):
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url,timeout=45) as r: return r.read()
        except OSError:
            if attempt==4: raise
            time.sleep(2**attempt)

def listed(sym):
    query={'list-type':'2','prefix':f'data/futures/um/monthly/klines/{sym}/5m/'}
    keys=[]
    while True:
        doc=ET.fromstring(fetch('https://s3-ap-northeast-1.amazonaws.com/data.binance.vision?'+urllib.parse.urlencode(query)))
        keys += [n.text for n in doc.findall('{*}Contents/{*}Key') if n.text.endswith('.zip')]
        token=doc.findtext('{*}NextContinuationToken')
        if not token: return sorted(keys)
        query['continuation-token']=token

def run(folder):
    folder.mkdir(exist_ok=True,parents=True)
    symbols=['BTCUSDT','ETHUSDT','SOLUSDT','DOGEUSDT','1000PEPEUSDT']
    cutoff=datetime.now(timezone.utc).strftime('%Y-%m')
    with ThreadPoolExecutor(10) as pool:
        catalogs=dict(zip(symbols,pool.map(listed,symbols)))
        def download(k):
            path=folder/Path(k).name
            if not path.exists():
                raw=fetch('https://data.binance.vision/'+k)
                with zipfile.ZipFile(io.BytesIO(raw)) as z: assert z.testzip() is None
                path.write_bytes(raw)
            return path
        keys=[k for group in catalogs.values() for k in group if k[-11:-4]<cutoff]
        list(pool.map(download,keys))
    result={}
    for sym in symbols:
        past=deque(maxlen=21); pending=None; hits=n=total=gaps=0; pnl=0.
        first=last=None; months=0
        for k in catalogs[sym]:
            if k not in keys: continue
            months+=1
            with zipfile.ZipFile(folder/Path(k).name) as z, z.open(z.namelist()[0]) as data:
                for r in csv.reader(io.TextIOWrapper(data)):
                    if not r[0].isdigit(): continue
                    t=int(r[0]); first=t if first is None else first
                    if last is not None and t!=last+300000: gaps+=1;past.clear();pending=None
                    last=t; total+=1
                    o,h,l,c,v=map(float,r[1:6])
                    if min(l,o,c)<=0 or h<max(c,o) or l>min(c,o): past.clear();pending=None;continue
                    b=Candle(t,o,h,l,c,v)
                    if pending:
                        net=(1 if pending['side']=='LONG' else -1)*(c/o-1);hits+=net>0;n+=1;pnl+=net
                    pending=evaluate(sym,context(list(past)),b,float(r[9]),t+300000) if o!=c else None
                    past.append(b)
        result[sym]=dict(months=months,first=first,last=last,bars=total,gaps=gaps,signals=n,correct=hits,gross_pct_sum=pnl*100)
        print(sym,result[sym],file=sys.stderr,flush=True)
    return result
if __name__=='__main__': print(json.dumps(run(Path(sys.argv[1])),indent=2))
