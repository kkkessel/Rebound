"""Download a fixed, public USDⓈ-M snapshot for the Rebound 2.0 forecast replay."""
import argparse
import concurrent.futures
import json
from pathlib import Path
from evaluate_forecast import PERIODS, fetch

# 2026-12-02 00:00:00 UTC. No incomplete UTC session is used.
END = 1796169600000

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    pairs = [(symbol, period) for symbol in ('BTCUSDT', 'GRAMUSDT') for period in PERIODS]
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        groups = list(pool.map(lambda pair: fetch(pair, end=END, limit=1500), pairs))
    args.destination.write_text(json.dumps(groups, separators=(',', ':')))
