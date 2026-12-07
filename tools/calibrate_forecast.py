"""Calibrate volatility-normalized bands on earlier Binance candles."""
import argparse
import json
import subprocess
from pathlib import Path

import numpy as np


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('candles', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    groups = json.loads(args.candles.read_text())
    path = Path(__file__).with_name('forecast_features.js')
    rows = json.loads(subprocess.check_output(['node', path, args.candles]))
    result = {'models': {}, 'prices': {}}
    for group in groups:
        if group['period'] == '1m':
            bar = group['bars'][-1]
            result['prices'][group['symbol']] = {'c': bar['c'], 'asOf': bar['t'] + group['step']}

    for period in dict.fromkeys(group['period'] for group in groups):
        period_groups = [group for group in groups if group['period'] == period]
        calibration_start = max(group['bars'][int(.55 * len(group['bars']))]['t'] for group in period_groups)
        test_start = max(group['bars'][int(np.ceil(.75 * len(group['bars'])))]['t'] for group in period_groups)
        earlier = [r for r in rows if r['period'] == period and r['lastTarget'] < calibration_start]
        calibration = [r for r in rows if r['period'] == period and calibration_start <= r['t'] and r['lastTarget'] < test_start]
        cal_moves = np.array([r['actual'] for r in calibration])
        cal_vol = np.array([r['vol'] for r in calibration])
        widths, central_widths = [], []
        for h in range(3):
            scale = np.sqrt(h + 1)
            residuals = np.sort(np.abs(cal_moves[:, h] / (cal_vol * scale)))
            quantile_index = min(len(residuals) - 1, int(np.ceil((len(residuals) + 1) * .994)) - 1)
            widths.append(round(float(residuals[quantile_index]) * 1.10, 4))
            central_widths.append(round(float(np.quantile(residuals, .8)), 4))
        typical = {g['symbol']: round(float(np.median([r['vol'] for r in earlier + calibration if r['symbol'] == g['symbol']])), 8)
                   for g in groups if g['period'] == period}
        result['models'][period] = {'widths': widths, 'centralWidths': central_widths,
                                    'typicalVolatility': typical, 'testStart': test_start}

    args.output.write_text(json.dumps(result, indent=2, allow_nan=False) + '\n')

if __name__ == '__main__':
    main()
