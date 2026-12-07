"""Replay Binance USD-M daily aggTrades ZIPs; evaluate at the last trade of each 250ms bucket."""
import csv, io, sys, zipfile
from pathlib import Path
from statistics import mean
from live import context, evaluate
from strategy import Candle, INTERVAL_MS

def replay(path):
    symbol=Path(path).name.split('-')[0]
    past=[]; pending=[]; outcomes=[]; current=None; ctx=None
    bucket=-1; triggered=False; count=longs=0
    with zipfile.ZipFile(path) as archive, archive.open(archive.namelist()[0]) as data:
        for row in csv.reader(io.TextIOWrapper(data)):
            if not row[0].isdigit(): continue
            price,quantity,stamp=float(row[1]),float(row[2]),int(row[5])
            start=stamp//INTERVAL_MS*INTERVAL_MS
            if current and stamp//250 != bucket and not triggered and ctx:
                signal=evaluate(symbol,ctx,Candle(*current),buy,last_stamp)
                if signal:
                    pending.append([stamp+500,None,1 if signal['side']=='LONG' else -1])
                    longs+=signal['side']=='LONG'; count+=1; triggered=True
            for trade in pending[:]:
                if trade[1] is None and stamp>=trade[0]: trade[1]=price
                if trade[1] is not None and stamp>=trade[0]+300_000:
                    outcomes.append(trade[2]*(price/trade[1]-1))
                    pending.remove(trade)
            if not current or current[0]!=start:
                if current:
                    past=(past+[Candle(*current)])[-21:] if start-current[0]==INTERVAL_MS else []
                ctx=context(past); triggered=False
                current=[start,price,price,price,price,0.0]; buy=0.0
            current[2]=max(current[2],price);current[3]=min(current[3],price)
            current[4]=price; current[5]+=quantity
            if row[6].strip().lower()=='false': buy+=quantity
            last_stamp=stamp; bucket=stamp//250
    return symbol,count,longs,outcomes

if __name__=='__main__':
    total=[]
    for path in sys.argv[1:]:
        sym,n,longs,returns=replay(path)
        total.extend(returns)
        print(sym,n,longs,len(returns),sum(x>0 for x in returns),mean(returns)*100 if returns else None,flush=True)
    if total: print('ALL evaluated / right direction / avg gross %:',len(total),sum(x>0 for x in total),mean(total)*100)
