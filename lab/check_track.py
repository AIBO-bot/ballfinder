import json, sys, numpy as np, time
from track import track
name = sys.argv[1]
tr = json.load(open(f'out/{name}.json'))
fps = tr['shot']['fps']; sc = tr['camera']['width'] / 1920
f0 = tr['frames'][0]
hint = (f0['u'] + 8 * sc, f0['v'] - 6 * sc)
t = time.time()
res = track(f'out/{name}.mp4', hint)
ti = tr['t_impact']
errs = []
for p in res['points']:
    g = tr['frames'][p['frame']]
    p['err'] = float(np.hypot(p['u'] - g['u'], p['v'] - g['v'])); errs.append(p['err'])
    p['true_r'] = g['r']
pts = res['points']
print(f"{name}: {time.time()-t:.1f}s, address r={res['address']['r']:.2f} (true {f0['r']:.2f}), gone={res['gone_frame']} (impact {ti*fps:.2f})")
print(f"  tracked {len(pts)} pts, t={pts[0]['frame']/fps-ti:.3f}..{pts[-1]['frame']/fps-ti:.3f}s, median err {np.median(errs):.2f}px, max {max(errs):.1f}px, last true r {pts[-1]['true_r']:.2f}px")
bad = [p for p in pts if p['err'] > 3]
for p in bad[:8]: print('   bad', p['frame'], round(p['err'],1), round(p['snr'],1))
if '-v' in sys.argv:
    for p in pts: print('  ', p['frame'], f"{p['frame']/fps-ti:.3f}", round(p['err'],2), round(p['snr'],1), round(p['r'],2), round(p['true_r'],2))
json.dump(res, open(f'out/{name}.track.json', 'w'))
