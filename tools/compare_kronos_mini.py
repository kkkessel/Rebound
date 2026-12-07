"""Reproduce the CPU reference benchmark on BTCUSDT and GRAMUSDT.

Set PYTHONPATH to the upstream Kronos checkout. The model and tokenizer
directories must contain their official pinned safetensors weights and configs.
See RESEARCH-2.0.md for the versions, selection rule and interpretation.
"""
import argparse
import json
import subprocess
from pathlib import Path

import pandas as pd
import torch
from model import Kronos, KronosPredictor, KronosTokenizer

ROOT = Path(__file__).resolve().parents[1]


def examples(groups, cutoffs):
    for group in groups:
        symbol, period = group["symbol"], group["period"]
        if symbol not in ("BTCUSDT", "GRAMUSDT") or period not in ("5m", "1h"):
            continue
        bars, step = group["bars"], group["step"]
        first = next((i for i, b in enumerate(bars) if b["t"] >= cutoffs[period]), len(bars))
        first = max(first, len(bars) * 3 // 4, 159)
        for i in range(first, len(bars) - 3, 12):
            context = bars[i-159:i+1]
            if any(b["t"] - a["t"] != step for a, b in zip(context, context[1:])):
                continue
            if bars[i+3]["t"] != bars[i]["t"] + 3*step:
                continue
            yield symbol, period, step, context, bars[i+3]["c"]


def run(args):
    groups = json.loads(args.candles.read_text())
    profile = subprocess.check_output(
        ["node", "-p", "JSON.stringify(require('./ios/Web/forecast-data.js').models)"], cwd=ROOT, text=True)
    cutoffs = {p: m["testStart"] for p, m in json.loads(profile).items()}
    torch.manual_seed(20261202)
    torch.set_num_threads(2)
    model = Kronos.from_pretrained(str(args.model)).eval()
    tokenizer = KronosTokenizer.from_pretrained(str(args.tokenizer)).eval()
    predictor = KronosPredictor(model, tokenizer, device="cpu", max_context=2048)
    cases = list(examples(groups, cutoffs))
    rows = []
    with torch.inference_mode():
        for start in range(0, len(cases), 4):
            batch = cases[start:start+4]
            frames, x_stamps, y_stamps = [], [], []
            for symbol, period, step, context, actual in batch:
                frames.append(pd.DataFrame(context).rename(columns={
                    "o":"open", "h":"high", "l":"low", "c":"close", "v":"volume"}))
                times = pd.Series(pd.to_datetime([b["t"] for b in context], unit="ms", utc=True))
                x_stamps.append(times)
                y_stamps.append(pd.Series([times.iloc[-1]+pd.Timedelta(milliseconds=j*step) for j in (1,2,3)]))
            results = predictor.predict_batch(frames, x_stamps, y_stamps, 3, T=1.0, top_p=.9,
                                              sample_count=5, verbose=False)
            for (symbol, period, step, context, actual), result in zip(batch, results):
                rows.append(dict(symbol=symbol, period=period, t=context[-1]["t"], actual=actual,
                                 origin=context[-1]["c"], kronos=float(result.close.iloc[2])))
    args.output.write_text(json.dumps(rows, allow_nan=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("candles", "model", "tokenizer", "output"):
        parser.add_argument(name, type=Path)
    run(parser.parse_args())
