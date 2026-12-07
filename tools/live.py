"""Intrabar retests. Context uses only completed candles preceding the observation."""
from dataclasses import dataclass
from math import isfinite

WINDOW = 20

@dataclass(frozen=True)
class Context:
    support: float
    resistance: float
    atr: float
    previous: float

def context(bars):
    if len(bars) < WINDOW + 1:
        return None
    bars = bars[-(WINDOW + 1):]
    atr = sum(max(b.high-b.low, abs(b.high-a.close), abs(b.low-a.close))
              for a,b in zip(bars, bars[1:])) / WINDOW
    return Context(min(b.low for b in bars[1:]), max(b.high for b in bars[1:]), atr, bars[-1].close)

def evaluate(symbol, ctx, bar, buy_volume, timestamp):
    if not ctx or ctx.atr <= 0 or bar.high <= bar.low or bar.volume <= 0:
        return None
    if not isfinite(buy_volume) or not 0 <= buy_volume <= bar.volume or bar.close == bar.open:
        return None
    long = bar.close > bar.open
    sign = 1 if long else -1
    level = ctx.support if long else ctx.resistance
    extreme = bar.low if long else bar.high
    flow = buy_volume/bar.volume if long else 1-buy_volume/bar.volume
    touch = sign*(extreme-level)/ctx.atr
    recovery = sign*(bar.close-level)/ctx.atr
    if not (-0.35 <= touch <= 0.15 and 0.35 <= recovery <= 1.25 and flow >= 0.52
            and sign*(ctx.previous-level) > 0.2*ctx.atr
            and sign*(bar.open-extreme) >= 0.30*(bar.high-bar.low)):
        return None
    stop = extreme - sign*0.2*ctx.atr
    target = bar.close + 2*(bar.close-stop)
    if min(stop,target) <= 0:
        return None
    return dict(id=f'live-{symbol}-{bar.open_time}',symbol=symbol,interval='5m',
                side='LONG' if long else 'SHORT',observedAt=timestamp,closedAt=timestamp,
                entry=bar.close,level=level,stop=stop,target=target,flow=flow,atr=ctx.atr,
                reason='Возврат от уровня и перевес объёма агрессивных сделок.')
