"""Causal 5-minute support/resistance retest model for completed candles."""

from collections.abc import Sequence
from dataclasses import dataclass
from math import isfinite

INTERVAL_MS = 5 * 60 * 1000
HISTORY_LIMIT = 121  # 120 completed reference candles and one completed trigger
ATR_PERIOD = 14
PIVOT_RADIUS = 2
MIN_TOUCH_SPACING = 5
ZONE_ATR = 0.25
APPROACH_ATR = 0.20
MAX_SWEEP_ATR = 0.35
STOP_BUFFER_ATR = 0.20
MIN_WICK_SHARE = 0.35
MIN_CLOSE_POSITION = 0.65
DEFAULT_REWARD_R = 2.0


@dataclass(frozen=True, slots=True)
class Candle:
    open_time: int  # Unix milliseconds on the UTC 5-minute grid
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0

    def __post_init__(self):
        if not isinstance(self.open_time, int) or self.open_time < 0 or self.open_time % INTERVAL_MS:
            raise ValueError("Invalid 5-minute candle timestamp")
        if not all(map(isfinite, (self.open, self.high, self.low, self.close, self.volume))):
            raise ValueError("Non-finite candle value")
        if (self.low <= 0 or self.volume < 0 or self.low > min(self.open, self.close)
                or self.high < max(self.open, self.close)):
            raise ValueError("Invalid candle price range or volume")


def _atr(past: Sequence[Candle]) -> float:
    """Wilder ATR, seeded by the first 14 true ranges within this reference window."""
    ranges = [
        max(bar.high - bar.low, abs(bar.high - prior.close), abs(bar.low - prior.close))
        for prior, bar in zip(past, past[1:])
    ]
    value = sum(ranges[:ATR_PERIOD]) / ATR_PERIOD
    for true_range in ranges[ATR_PERIOD:]:
        value += (true_range - value) / ATR_PERIOD
    return value


def _active_level(extremes, closes, tip, trigger_close, atr):
    """Use oriented prices: for either side, rejection appears as a bounce up."""
    zone = ZONE_ATR * atr
    clearance = APPROACH_ATR * atr
    pivots = [
        i for i in range(PIVOT_RADIUS, len(extremes) - PIVOT_RADIUS)
        if all(extremes[i] < extremes[i + step] for step in (-2, -1, 1, 2))
    ]
    best = None
    for anchor in reversed(pivots):
        level = extremes[anchor]
        if not level - MAX_SWEEP_ATR * atr <= tip <= level + clearance:
            continue
        if trigger_close < level + clearance or min(extremes[-2:]) <= level + clearance:
            continue

        # A close through this zone invalidates the older evidence for this level.
        last_break = next((i for i in range(len(closes) - 1, -1, -1)
                           if closes[i] < level - zone), -1)
        if anchor <= last_break:
            continue
        # Count separated local swings, excluding the current retest. Newest first.
        newest_counted = len(extremes) + MIN_TOUCH_SPACING
        touches = 0
        for pivot in reversed(pivots):
            if pivot <= last_break:
                break
            if newest_counted - pivot >= MIN_TOUCH_SPACING and abs(extremes[pivot] - level) <= zone:
                newest_counted = pivot
                touches += 1
        if touches >= 2 and (best is None or touches > best[1]):
            best = (level, touches)
    return best


def detect_signal(symbol: str, bars: Sequence[Candle], *, reward_r: float = DEFAULT_REWARD_R) -> dict | None:
    """Evaluate only the last closed candle. Supply OHLC bars in chronological order.

    Feed adapters must discard unfinished exchange bars before calling this function.
    Gaps, duplicates and insufficient history suppress the signal. Replaying a closed
    window yields the same ID so it can be de-duplicated at the persistence boundary.
    """
    if not isfinite(reward_r) or reward_r <= 0:
        raise ValueError("reward_r must be a positive finite multiple")
    if len(bars) < HISTORY_LIMIT:
        return None
    bars = bars[-HISTORY_LIMIT:]
    current = bars[-1]
    span = current.high - current.low
    if span <= 0 or current.close == current.open:
        return None

    long = current.close > current.open
    sign = 1 if long else -1
    tip_price = current.low if long else current.high
    # Reflect SHORT prices so the same wick and level rules apply in both directions.
    tip = sign * tip_price
    if (sign * current.open - tip < MIN_WICK_SHARE * span
            or sign * current.close - tip < MIN_CLOSE_POSITION * span):
        return None
    if any(b.open_time - a.open_time != INTERVAL_MS for a, b in zip(bars, bars[1:])):
        return None
    past = bars[:-1]
    atr = _atr(past)
    if atr <= 0:
        return None
    extremes = [b.low for b in past] if long else [-b.high for b in past]
    closes = [sign * b.close for b in past]
    match = _active_level(extremes, closes, tip, sign * current.close, atr)
    if match is None:
        return None
    level, touches = match
    stop_on_axis = min(tip, level) - STOP_BUFFER_ATR * atr
    stop = sign * stop_on_axis
    target = current.close + sign * reward_r * abs(current.close - stop)
    if min(stop, target) <= 0 or not isfinite(target):
        return None
    side = "LONG" if long else "SHORT"
    reason = ("Цена протестировала поддержку. Свеча с нижней тенью закрылась выше уровня."
              if long else "Цена протестировала сопротивление. Свеча с верхней тенью закрылась ниже уровня.")
    return {
        "id": f"{symbol}-5m-{current.open_time}-{side}",
        "symbol": symbol,
        "side": side,
        "interval": "5m",
        "closedAt": current.open_time + INTERVAL_MS,
        "entry": current.close,
        "level": sign * level,
        "stop": stop,
        "target": target,
        "atr": atr,
        "touches": touches,
        "rewardR": reward_r,
        "reason": reason,
    }
