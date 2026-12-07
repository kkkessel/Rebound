"""Compare Rebound with StatsForecast Naive and AutoETS at the same held-out origins."""
import argparse
import json
from pathlib import Path
import numpy as np
from statsforecast.models import AutoETS, Naive

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('candles',type=Path)
parser.add_argument('origins',type=Path)
args=parser.parse_args()

groups=json.loads(args.candles.read_text())
origins=json.loads(args.origins.read_text())
result={'Rebound 1.7':{'n':0,'absPct':0.0,'inside':0,'widthPct':0.0},
        'AutoETS':{'n':0,'absPct':0.0,'inside':0,'widthPct':0.0},
        'Naive':{'n':0,'absPct':0.0,'inside':0,'widthPct':0.0}}
for group in groups:
    selected=[v for v in origins if v['symbol']==group['symbol'] and v['period']==group['period']]
    rows=group['bars']
    for index in np.linspace(0,len(selected)-1,min(8,len(selected)),dtype=int):
        row=selected[index]; i=row['i']; actual=row['actual']; base=row['close']
        closes=np.log([b['c'] for b in rows[max(0,i-79):i+1]])
        estimates={'Rebound 1.7':row['estimate']}
        for model in (AutoETS(season_length=1,model='ZZZ'), Naive()):
            pred=model.fit(closes).predict(h=3,level=[99])
            estimates[model.alias]={'mid':np.exp(pred['mean'][-1]),'lo':np.exp(pred['lo-99'][-1]),'hi':np.exp(pred['hi-99'][-1])}
        for name,f in estimates.items():
            r=result[name];r['n']+=1
            r['absPct']+=abs(f['mid']/actual-1)*100
            r['widthPct']+=(f['hi']-f['lo'])/base*100
            r['inside']+=int(f['lo']<=actual<=f['hi'])
print(json.dumps(result,indent=2))
