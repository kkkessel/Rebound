#!/usr/bin/env python3
"""Replay the production detector on fixed Binance USDⓈ-M archives (2025 Q4)."""

import argparse
import csv
import hashlib
import io
import sys
import tempfile
import zipfile
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen

from strategy import Candle, HISTORY_LIMIT, INTERVAL_MS, detect_signal

SYMBOLS = ('BTCUSDT', 'DOGEUSDT', 'ETHUSDT', '1000PEPEUSDT', 'SOLUSDT')
DATES = ('2025-09-30', '2025-10', '2025-11', '2025-12', '2026-01-01')
# SHA-256 from Binance's .CHECKSUM sidecars. Keep the report's input fixed.
SHA256 = {
    'BTCUSDT': (
        '1419be28437a910d16866d8f9d1332a7fed1cf8bc22a29cba21bf8b7c3552116',
        'fab262ca4318f8f65164ae33a020458439adc6f7bc2e59bbfce1886118d05a48',
        '2759d4be0fe68cc2be3d4d91940fcd95abc69f0c31f25d0b6cb5e0629c625d2d',
        '0e923a3d2ac4f6711d8c841220f4e5d2e479c1bdb40b41515eb250e16808304f',
        '667975a97b54ebb871935ae4ed6895e1c86511100a235a7f5423c3ae975f8208',
    ),
    'ETHUSDT': (
        'd1040a54e8dbeb3ea9d4edc1b026c7314830e72127b3e539c30e875a0db2cdb4',
        '597747fb89e6a6d2ed8029663a7f6310a5b8044b756cc59f4ce83dd3c34e95b2',
        '49d6fe077f2f2da4febe18952866ff1b607d72a390306cd9fc74863dbfde4b89',
        '0723e20236ff44ecc65bc98b7e344fe6d1bcefd204e72684054064c295ca5c5e',
        '20f49b5adb7d95e8cc19b000693d2993193f671ab6111838fa1ecfe47d3a3ff6',
    ),
    'DOGEUSDT': (
        'e756b54c02f43812329c70b7c33f13c7493b91252375a33dbe2e9ca6c08fe817',
        'a5afbc1b3d19db3d0974533a8a58ed4ee1e974ffa9c5754644c06c054765fcb8',
        'd7bd84cc6cce26b250716b58018cba0c10fc5b656cd4a08c443610ed2c221ecb',
        '6912fd75cc77b271f5879856a280e0eb28c980f1983bef08e0743b90d81c107d',
        'e71b5ed7bd910a0a01c3c91dc5c5aad8b7672decd0d043f1cbda805f65216423',
    ),
    '1000PEPEUSDT': (
        '6debdc6b822018a28891e09f18af4d3b0b8262053c0feb1e90dba29552b596db',
        'bcc5dc54efc6b50885cee4a62ceb6f7647aceff9dbaf66401ef438666aeffddb',
        '38c659e60ec0341c748597bbed6458f0c81386f1c6fd1852a287d69ec28472cf',
        'ebc050dcd65d3f74cb0a2bfd4569e4e220956ad76a87e1101bb2a47ddafd0ca4',
        '90469bd2dc9d387619c34017002f919e5f6eb3e3f42a0e3573f19855673c0865',
    ),
    'SOLUSDT': (
        '9378f515a5ce411cf8e7fcefae962d410c428b2b9aa87e996c42974f938bcaf4',
        'e218797f9e469136e06517289ebadff27a29a0cfe62209bd6bc3e006c54c422f',
        'e1195984b59422e96b41327e37b4393cdec94c8afeadd9948e6e992b1e44ffc2',
        '9caad04f478be09d9e71d51c7d0c1914c7dd5d93ab615f48d98d64593b386ae5',
        '296f75041a048df6a2bb328ad1950c77841c13ce1f81865b551ab6195a4d8bb5',
    ),
}
START = int(datetime(2025, 10, 1, tzinfo=timezone.utc).timestamp()) * 1000
END = int(datetime(2026, 1, 1, tzinfo=timezone.utc).timestamp()) * 1000
HISTORY = HISTORY_LIMIT - 1
HORIZON = 12
FEE = 0.0005
SLIPPAGE = 0.0002


def load_symbol(symbol, cache):
    bars = []
    for date, digest in zip(DATES, SHA256[symbol]):
        filename = f'{symbol}-5m-{date}.zip'
        path = cache / filename
        if path.exists():
            data = path.read_bytes()
        else:
            frequency = 'daily' if len(date) == 10 else 'monthly'
            url = f'https://data.binance.vision/data/futures/um/{frequency}/klines/{symbol}/5m/{filename}'
            with urlopen(url, timeout=30) as response:
                data = response.read()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f'Checksum mismatch for {filename}')
        if not path.exists():
            path.write_bytes(data)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            with archive.open(f'{symbol}-5m-{date}.csv') as stream:
                for row in csv.DictReader(io.TextIOWrapper(stream, encoding='utf-8')):
                    bars.append(Candle(int(row['open_time']), float(row['open']), float(row['high']),
                                       float(row['low']), float(row['close']), float(row['volume'])))
    if any(b.open_time - a.open_time != INTERVAL_MS for a, b in zip(bars, bars[1:])):
        raise ValueError(f'Gap or duplicate in archives for {symbol}')
    if bars[0].open_time > START - HISTORY * INTERVAL_MS or bars[-1].open_time < END + (HORIZON - 1) * INTERVAL_MS:
        raise ValueError(f'Insufficient warm-up or follow-up for {symbol}')
    return bars


@dataclass(frozen=True)
class Outcome:
    side: str
    exit_type: str
    ambiguous: bool = False
    gross: float = 0.0
    net: float = 0.0


def evaluate(signal, bars):
    side = signal['side']
    sign = 1 if side == 'LONG' else -1
    stop = sign * signal['stop']
    target = sign * signal['target']
    entry = bars[0].open
    if not stop < sign * entry < target:
        return Outcome(side, 'missed')
    exit_type, exit_price, ambiguous = 'timeout', bars[-1].close, False
    for bar in bars:
        open_price = sign * bar.open
        lo, hi = sorted((sign * bar.low, sign * bar.high))
        if open_price <= stop:
            exit_type, exit_price = 'stop', bar.open
            break
        if open_price >= target:
            exit_type, exit_price = 'target', signal['target']
            break
        if lo <= stop:
            exit_type, exit_price = 'stop', signal['stop']
            ambiguous = hi >= target
            break
        if hi >= target:
            exit_type, exit_price = 'target', signal['target']
            break
    filled_entry = entry * (1 + sign * SLIPPAGE)
    filled_exit = exit_price * (1 - sign * SLIPPAGE)
    gross = sign * (exit_price - entry) / entry
    net = (sign * (filled_exit - filled_entry) - FEE * (filled_entry + filled_exit)) / filled_entry
    return Outcome(side, exit_type, ambiguous, gross, net)


def report(cache):
    sample = []
    print('| Контракт | Свечей | LONG | SHORT | Вне уровней | Цель | Стоп | 60 мин | Оба* | До затрат, б.п. | После затрат, б.п. |')
    print('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
    for symbol in SYMBOLS:
        bars = load_symbol(symbol, cache)
        decisions = []
        scans = 0
        for i, current in enumerate(bars):
            if START <= current.open_time < END:
                scans += 1
                signal = detect_signal(symbol, bars[i - HISTORY:i + 1])
                if signal is not None:
                    decisions.append(evaluate(signal, bars[i + 1:i + 1 + HORIZON]))
        print_row(symbol, scans, decisions)
        sample.extend(decisions)
    print_row('Всего', ((END - START) // INTERVAL_MS) * len(SYMBOLS), sample)


def print_row(name, scans, decisions):
    counts = Counter(d.exit_type for d in decisions)
    sides = Counter(d.side for d in decisions)
    filled = [d for d in decisions if d.exit_type != 'missed']
    stats = [name, scans, sides['LONG'], sides['SHORT'], counts['missed'], counts['target'], counts['stop'],
             counts['timeout'], sum(d.ambiguous for d in filled)]
    for field in ('gross', 'net'):
        mean = sum(getattr(d, field) for d in filled) / len(filled) * 10_000 if filled else None
        stats.append('—' if mean is None else f'{mean:+.2f}'.replace('.', ','))
    print('| ' + ' | '.join(map(str, stats)) + ' |')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, help='Keep verified ZIP files here for offline replay.')
    args = parser.parse_args()
    if args.cache is None:
        with tempfile.TemporaryDirectory() as temp_dir:
            report(Path(temp_dir))
    else:
        args.cache.mkdir(parents=True, exist_ok=True)
        report(args.cache)
