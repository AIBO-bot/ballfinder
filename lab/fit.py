"""Fit launch conditions to the tracked image points, then predict the landing area.

Known: camera field of view (phone model) and tilt (phone accelerometer).
From the ball at address (known size) we get where the camera stands.
Unknown: ball speed, launch angle, direction, backspin, sidespin, exact impact time.
"""
import numpy as np
from scipy.optimize import least_squares

import flight
from camera import Camera

PRIOR_BACKSPIN = (3500.0, 2500.0)   # rpm mean, sd (unknown club)
PRIOR_SIDESPIN = (0.0, 2000.0)


def camera_from_address(addr, width, height, hfov_deg, pitch_deg):
    cam = Camera(width, height, hfov_deg=hfov_deg, pos=(0, 0, 0), pitch_deg=pitch_deg)
    z = cam.f * flight.RADIUS / addr['r']
    xc = (addr['u'] - cam.cx) * z / cam.f
    yc = (addr['v'] - cam.cy) * z / cam.f
    offset = xc * cam.right + yc * cam.down + z * cam.fwd      # camera -> ball, world frame
    cam.pos = np.array([0, 0, flight.RADIUS]) - offset
    return cam


def short_sim(params, t_end, dt=0.004):
    speed, elev, azim, bs, ss = params[:5]
    ts, ps = flight.simulate(speed, elev, azim, bs, ss, dt=dt, t_max=t_end + 2 * dt)
    return ts, ps + np.array([0, 0, flight.RADIUS])


def positions_at(params, times):
    t_end = max(float(times.max()), 0.01)
    ts, ps = short_sim(params, t_end)
    tt = np.clip(times, 0, None)
    return np.stack([np.interp(tt, ts, ps[:, k]) for k in range(3)], 1)


def estimate(track, width, height, hfov_deg, pitch_deg, n_samples=150, seed=0):
    fps = track['fps']
    sc = width / 1920
    cam = camera_from_address(track['address'], width, height, hfov_deg, pitch_deg)
    pts = [p for p in track['points'] if not p.get('outlier')]
    fr = np.array([p['frame'] for p in pts], float)
    uo = np.array([p['u'] for p in pts])
    vo = np.array([p['v'] for p in pts])
    sig = (0.5 + 2.0 / np.array([p['snr'] for p in pts])) * sc
    rel = (fr - track['gone_frame']) / fps

    def resid(x):
        times = rel + x[5]
        P = positions_at(x, times)
        uv, z = cam.project(P)
        r = [(uv[:, 0] - uo) / sig, (uv[:, 1] - vo) / sig,
             [(x[3] - PRIOR_BACKSPIN[0]) / PRIOR_BACKSPIN[1], (x[4] - PRIOR_SIDESPIN[0]) / PRIOR_SIDESPIN[1]]]
        return np.concatenate(r)

    lo = [10, -5, -35, 300, -5000, -1.5 / fps]
    hi = [95, 50, 35, 11000, 5000, 2.5 / fps]
    best = None
    for sp in (40, 55, 70):
        for el in (9, 16, 25):
            x0 = [sp, el, 0, 3500, 0, 0.5 / fps]
            r = least_squares(resid, x0, bounds=(lo, hi), loss='soft_l1', f_scale=3.0,
                              x_scale=[10, 3, 2, 1000, 1000, 0.005], max_nfev=200)
            if best is None or r.cost < best.cost:
                best = r
    x = best.x
    J = best.jac
    m, n = J.shape
    chi2 = 2 * best.cost / max(1, m - n)
    try:
        cov = np.linalg.inv(J.T @ J) * max(1.0, chi2)
    except np.linalg.LinAlgError:
        cov = np.linalg.pinv(J.T @ J) * max(1.0, chi2)

    ts, ps = flight.simulate(*x[:5])
    land = flight.landing(ts, ps)

    # landing spread: parameter uncertainty + things the model does not know (wind, drag)
    rng = np.random.default_rng(seed)
    L = np.linalg.cholesky(cov[:5, :5] + 1e-9 * np.eye(5))
    samples = []
    for _ in range(n_samples):
        xs = x[:5] + L @ rng.normal(size=5)
        xs[0] = max(5, xs[0]); xs[3] = max(100, xs[3])
        # gusty course wind and ball-to-ball aerodynamic differences the video cannot show
        wind = (rng.normal(0, 3.0), rng.normal(0, 3.0), 0)
        t2, p2 = flight.simulate(*xs, wind=wind, cd_scale=rng.normal(1, 0.05), cl_scale=rng.normal(1, 0.10))
        samples.append(p2[-1][:2])
    samples = np.array(samples)
    mean = samples.mean(0)
    scov = np.cov(samples.T)

    return {
        'params': {'speed': x[0], 'elev': x[1], 'azim': x[2], 'backspin': x[3], 'sidespin': x[4], 'tau': x[5]},
        'param_sd': {k: float(np.sqrt(max(cov[i, i], 0))) for i, k in enumerate(['speed', 'elev', 'azim', 'backspin', 'sidespin', 'tau'])},
        'landing': land,
        'land_xy': [land['lateral'], land['forward']],
        'spread_mean': mean.tolist(),
        'spread_cov': scov.tolist(),
        'chi2': chi2,
        'n_points': len(pts),
        'track_time': float(rel.max()),
        'camera_pos': cam.pos.tolist(),
        'camera_pitch': pitch_deg,
        'hfov': hfov_deg,
        'path': ps.tolist(),
        'path_t': ts.tolist(),
    }


def mahalanobis(pt, mean, cov):
    d = np.asarray(pt) - np.asarray(mean)
    return float(np.sqrt(d @ np.linalg.inv(cov) @ d))
