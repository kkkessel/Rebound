'use strict';
// Interval calibration and held-out checks are described in tools/forecast-2.0.md.
const ReboundForecastData = {
  "models": {
    "1m": {
      "widths": [
        5.7378,
        6.4944,
        6.1536
      ],
      "centralWidths": [
        1.1615,
        1.2204,
        1.2421
      ],
      "typicalVolatility": {
        "BTCUSDT": 0.00064659,
        "ETHUSDT": 0.00079293,
        "DOGEUSDT": 0.00080451,
        "SOLUSDT": 0.00076177,
        "1000PEPEUSDT": 0.00111455,
        "GRAMUSDT": 0.0012947
      },
      "testStart": 1796060700000
    },
    "5m": {
      "widths": [
        7.9641,
        7.6024,
        7.0948
      ],
      "centralWidths": [
        1.1684,
        1.1089,
        1.1346
      ],
      "typicalVolatility": {
        "BTCUSDT": 0.00114571,
        "ETHUSDT": 0.00126958,
        "DOGEUSDT": 0.00132435,
        "SOLUSDT": 0.00140776,
        "1000PEPEUSDT": 0.00229264,
        "GRAMUSDT": 0.00197004
      },
      "testStart": 1795970700000
    },
    "15m": {
      "widths": [
        4.8753,
        4.2976,
        3.5919
      ],
      "centralWidths": [
        1.0061,
        1.0479,
        1.0772
      ],
      "typicalVolatility": {
        "BTCUSDT": 0.00293067,
        "ETHUSDT": 0.00335976,
        "DOGEUSDT": 0.0035236,
        "SOLUSDT": 0.00381489,
        "1000PEPEUSDT": 0.00521717,
        "GRAMUSDT": 0.00378711
      },
      "testStart": 1795745700000
    },
    "1h": {
      "widths": [
        5.9691,
        7.0672,
        6.7579
      ],
      "centralWidths": [
        1.0649,
        1.1876,
        1.2616
      ],
      "typicalVolatility": {
        "BTCUSDT": 0.00340399,
        "ETHUSDT": 0.00466652,
        "DOGEUSDT": 0.00575432,
        "SOLUSDT": 0.00551424,
        "1000PEPEUSDT": 0.00983304,
        "GRAMUSDT": 0.00606183
      },
      "testStart": 1794733200000
    },
    "4h": {
      "widths": [
        7.2367,
        7.3514,
        8.9657
      ],
      "centralWidths": [
        1.0665,
        1.0713,
        1.145
      ],
      "typicalVolatility": {
        "BTCUSDT": 0.00743376,
        "ETHUSDT": 0.00977467,
        "DOGEUSDT": 0.01123923,
        "SOLUSDT": 0.0111418,
        "1000PEPEUSDT": 0.01530027,
        "GRAMUSDT": 0.01172915
      },
      "testStart": 1790683200000
    },
    "1d": {
      "widths": [
        4.5503,
        5.0486,
        5.391
      ],
      "centralWidths": [
        1.1106,
        1.1958,
        1.2043
      ],
      "typicalVolatility": {
        "BTCUSDT": 0.02356547,
        "ETHUSDT": 0.03213101,
        "DOGEUSDT": 0.04344133,
        "SOLUSDT": 0.0426914,
        "1000PEPEUSDT": 0.06393708,
        "GRAMUSDT": 0.02788154
      },
      "testStart": 1767916800000
    },
    "1w": {
      "widths": [
        4.0451,
        2.9929,
        3.2169
      ],
      "centralWidths": [
        1.0373,
        1.081,
        1.078
      ],
      "typicalVolatility": {
        "BTCUSDT": 0.07956089,
        "ETHUSDT": 0.10243021,
        "DOGEUSDT": 0.15192415,
        "SOLUSDT": 0.15954973,
        "1000PEPEUSDT": 0.22861077,
        "GRAMUSDT": 0.08571016
      },
      "testStart": 1768176000000
    }
  },
  "prices": {
    "BTCUSDT": {
      "c": 59586.7,
      "asOf": 1796083200000
    },
    "ETHUSDT": {
      "c": 1664.87,
      "asOf": 1796083200000
    },
    "DOGEUSDT": {
      "c": 0.05929,
      "asOf": 1796083200000
    },
    "SOLUSDT": {
      "c": 72.54,
      "asOf": 1796083200000
    },
    "1000PEPEUSDT": {
      "c": 0.0035981,
      "asOf": 1796083200000
    }
  },
  "historyCheck": {
    "1m": {
      "n": 620,
      "inside": 620,
      "insideCentral": 502
    },
    "5m": {
      "n": 620,
      "inside": 620,
      "insideCentral": 476
    },
    "15m": {
      "n": 620,
      "inside": 610,
      "insideCentral": 485
    },
    "1h": {
      "n": 620,
      "inside": 620,
      "insideCentral": 539
    },
    "4h": {
      "n": 620,
      "inside": 620,
      "insideCentral": 476
    },
    "1d": {
      "n": 540,
      "inside": 540,
      "insideCentral": 443
    },
    "1w": {
      "n": 75,
      "inside": 75,
      "insideCentral": 55
    }
  },
  "scenarioCheck": {
    "BTCUSDT": {
      "1m": {
        "n": 124,
        "inside": 124,
        "insideCentral": 96,
        "calls": 62,
        "hits": 27
      },
      "5m": {
        "n": 124,
        "inside": 124,
        "insideCentral": 100,
        "calls": 55,
        "hits": 35
      },
      "15m": {
        "n": 124,
        "inside": 123,
        "insideCentral": 96,
        "calls": 52,
        "hits": 31
      },
      "1h": {
        "n": 124,
        "inside": 124,
        "insideCentral": 106,
        "calls": 59,
        "hits": 30
      },
      "4h": {
        "n": 124,
        "inside": 124,
        "insideCentral": 89,
        "calls": 70,
        "hits": 42
      },
      "1d": {
        "n": 108,
        "inside": 108,
        "insideCentral": 84,
        "calls": 49,
        "hits": 23
      },
      "1w": {
        "n": 15,
        "inside": 15,
        "insideCentral": 11,
        "calls": 6,
        "hits": 3
      }
    },
    "GRAMUSDT": {
      "1m": {
        "n": 124,
        "inside": 124,
        "insideCentral": 104,
        "calls": 16,
        "hits": 9
      },
      "5m": {
        "n": 124,
        "inside": 124,
        "insideCentral": 98,
        "calls": 31,
        "hits": 13
      },
      "15m": {
        "n": 124,
        "inside": 124,
        "insideCentral": 91,
        "calls": 39,
        "hits": 15
      },
      "1h": {
        "n": 124,
        "inside": 124,
        "insideCentral": 103,
        "calls": 57,
        "hits": 27
      },
      "4h": {
        "n": 76,
        "inside": 76,
        "insideCentral": 59,
        "calls": 34,
        "hits": 13
      },
      "1d": {
        "n": 12,
        "inside": 12,
        "insideCentral": 7,
        "calls": 10,
        "hits": 7
      },
      "1w": {
        "n": 1,
        "inside": 1,
        "insideCentral": 1,
        "calls": 0,
        "hits": 0
      }
    }
  }
};
if (typeof module !== 'undefined') module.exports = ReboundForecastData;
