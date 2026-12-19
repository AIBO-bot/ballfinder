"""Estimate every synthetic shot from its tracked points and compare with the truth."""
import json
import sys
import time
from pathlib import Path

import numpy as np

from fit import estimate, mahalanobis

OUT = Path(__file__).parent / 'out'
HFOV = 69.4


def run(name, pitch_noise_deg=0.3):
    truth = json.loads((OUT / f'{name}.json').read_text())
    track = json.loads((OUT / f'{name}.track.json').read_text())
    rng = np.random.default_rng(abs(hash(name)) % 1000)
    pitch = truth['camera']['pitch'] + rng.normal(0, pitch_noise_deg)
    t = time.time()
    est = estimate(track, truth['camera']['width'], truth['camera']['height'], HFOV, pitch)
    tl = truth['landing']
    el = est['landing']
    true_xy = [tl['lateral'], tl['forward']]
    err = float(np.hypot(el['lateral'] - tl['lateral'], el['forward'] - tl['forward']))
    cov = np.array(est['spread_cov'])
    w, v = np.linalg.eigh(cov)
    row = {
        'name': name,
        'notes': truth['shot']['notes'],
        'track_time': est['track_time'],
        'n_points': est['n_points'],
        'true_carry': tl['carry'], 'est_carry': el['carry'],
        'true_lateral': tl['lateral'], 'est_lateral': el['lateral'],
        'error_m': err,
        'ellipse_2sd_m': (2 * np.sqrt(w)).tolist(),
        'inside_2sd': mahalanobis(true_xy, est['spread_mean'], cov) <= 2.0,
        'mahal': mahalanobis(true_xy, est['spread_mean'], cov),
        'true_params': {k: truth['shot'][k] for k in ('speed', 'elev', 'azim', 'backspin', 'sidespin')},
        'est_params': est['params'],
        'secs': time.time() - t,
    }
    est['truth'] = {'landing': tl, 'xy': true_xy}
    (OUT / f'{name}.est.json').write_text(json.dumps(est))
    (OUT / f'{name}.row.json').write_text(json.dumps(row))
    p, q = row['true_params'], row['est_params']
    print(f"{name}: tracked {row['track_time']:.2f}s/{row['n_points']}pts | carry {tl['carry']:.0f} -> {el['carry']:.0f} m, "
          f"lateral {tl['lateral']:+.1f} -> {el['lateral']:+.1f} m | error {err:.1f} m | 2sd ellipse "
          f"{2*np.sqrt(w[1]):.0f}x{2*np.sqrt(w[0]):.0f} m | inside {row['inside_2sd']} ({row['mahal']:.2f}) | {row['secs']:.0f}s")
    print(f"   speed {p['speed']:.1f}->{q['speed']:.1f}  elev {p['elev']:.1f}->{q['elev']:.1f}  azim {p['azim']:.1f}->{q['azim']:.1f}  "
          f"spin {p['backspin']:.0f}->{q['backspin']:.0f}  side {p['sidespin']:.0f}->{q['sidespin']:.0f}")
    return row


if __name__ == '__main__':
    names = sys.argv[1:] or ['driver_straight', 'driver_slice_trees', 'iron7_draw', 'driver_hazy_shaky', 'driver_slice_trees_4k']
    rows = [run(n) for n in names]
