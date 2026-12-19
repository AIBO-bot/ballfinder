"""Find the ball at address, detect impact and track the ball in flight.

Works on the "whiteness" image min(B, G, R): a white ball is bright in every
channel, blue sky is dark in red, trees and grass are dark in red and blue.
"""
from collections import deque

import cv2
import numpy as np


def whiteness(frame):
    return frame.min(axis=2).astype(np.float32)


def find_address_ball(m, hint, search=60):
    """Ball centre and radius near a tapped point `hint` (u, v)."""
    h, w = m.shape
    x0, y0 = max(0, int(hint[0]) - search), max(0, int(hint[1]) - search)
    x1, y1 = min(w, int(hint[0]) + search), min(h, int(hint[1]) + search)
    roi = cv2.GaussianBlur(m[y0:y1, x0:x1], (0, 0), 1.0)
    peak = np.unravel_index(np.argmax(roi), roi.shape)
    bgv = float(np.median(roi))
    top = float(roi[peak])
    mask = (roi > (bgv + top) / 2).astype(np.uint8)
    n, lab = cv2.connectedComponents(mask)
    comp = lab == lab[peak]
    raw = m[y0:y1, x0:x1]
    ys, xs = np.nonzero(comp)
    wgt = raw[ys, xs] - bgv
    u = x0 + (xs * wgt).sum() / wgt.sum() + 0.5
    v = y0 + (ys * wgt).sum() / wgt.sum() + 0.5
    # radius from the integrated brightness excess over a generous disc
    rr = int(np.sqrt(comp.sum() / np.pi)) + 4
    yy, xx = np.mgrid[0:roi.shape[0], 0:roi.shape[1]]
    disc = (xx + 0.5 - (u - x0)) ** 2 + (yy + 0.5 - (v - y0)) ** 2 <= rr * rr
    excess = np.clip(raw[disc] - bgv, 0, None).sum()
    contrast = float(np.percentile(raw[comp], 90)) - bgv
    r = np.sqrt(excess / (np.pi * contrast))
    return {'u': float(u), 'v': float(v), 'r': float(r), 'level': top, 'bg': bgv}


def disc_mean(m, u, v, r):
    x0, y0 = int(u - r - 1), int(v - r - 1)
    patch = m[y0:int(v + r + 2), x0:int(u + r + 2)]
    yy, xx = np.mgrid[0:patch.shape[0], 0:patch.shape[1]]
    d = (xx + x0 + 0.5 - u) ** 2 + (yy + y0 + 0.5 - v) ** 2 <= r * r
    return float(patch[d].mean())


def track(video_path, hint, max_frames=None, log=False):
    cap = cv2.VideoCapture(str(video_path))
    fps = cap.get(cv2.CAP_PROP_FPS)
    hist = deque(maxlen=13)          # past whiteness frames
    addr = None
    base = None
    gone = None
    pts = []
    misses = 0
    i = -1
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        i += 1
        if max_frames and i >= max_frames:
            break
        m = whiteness(frame)
        h, w = m.shape
        if addr is None:
            addr = find_address_ball(m, hint)
            sc = max(1.0, addr['r'] / 7.5)  # scale relative to 1080p at 4 m
        if gone is None:
            # watch the ball at address until it disappears
            pres = disc_mean(m, addr['u'], addr['v'], max(1.0, addr['r'] * 0.6))
            if base is None:
                base = pres
            elif pres < addr['bg'] + 0.45 * (base - addr['bg']):
                # the club can cover the ball for a frame: require it to stay gone
                gone = i
            if gone is None:
                hist.append(m)
                continue
        # background: per-pixel max over a few earlier frames (removes revealed sky behind club)
        if len(hist) < 13:
            hist.append(m)
            continue
        bg = np.maximum(np.maximum(hist[-4], hist[-8]), hist[-12])
        hist.append(m)

        # predicted position and search radius
        if not pts:
            pu, pv = addr['u'], addr['v'] - 60 * sc
            rad = 140 * sc
        elif len(pts) == 1:
            pu, pv = pts[-1]['u'], pts[-1]['v'] - 70 * sc
            rad = 110 * sc
        else:
            pu, pv = predict(pts, i)
            # image speed falls quickly as the ball flies away: allow for it
            gap = max(1, pts[-1]['frame'] - pts[-2]['frame'])
            step = np.hypot(pts[-1]['u'] - pts[-2]['u'], pts[-1]['v'] - pts[-2]['v']) / gap
            frac = 0.5 if len(pts) < 4 else 0.25
            rad = (8 * sc + frac * step * (1 + misses)) + 5 * misses * sc
        x0, x1 = int(max(0, pu - rad)), int(min(w, pu + rad))
        y0, y1 = int(max(0, pv - rad)), int(min(h, pv + rad))
        if x1 - x0 < 5 or y1 - y0 < 5:
            break
        R = (m[y0:y1, x0:x1] - bg[y0:y1, x0:x1])
        Rs = cv2.GaussianBlur(R, (0, 0), 0.9)
        noise = max(1.0, 1.4826 * np.median(np.abs(Rs - np.median(Rs))))
        # local maxima above threshold
        dil = cv2.dilate(Rs, np.ones((5, 5), np.uint8))
        cand = np.argwhere((Rs == dil) & (Rs > 4.0 * noise))
        best = None
        for (cy, cx) in cand:
            u, v = x0 + cx + 0.5, y0 + cy + 0.5
            snr = Rs[cy, cx] / noise
            if len(pts) < 2:
                # the ball rises: early points must be above the previous one
                ref = pts[-1]['v'] if pts else addr['v'] + 2 * sc
                if v > ref - 2 * sc:
                    continue
                d = np.hypot(u - pu, v - pv) / rad
            else:
                d = np.hypot(u - pu, v - pv) / rad
            score = snr * (1.2 - d)
            if best is None or score > best[0]:
                best = (score, cx, cy, snr)
        if best is None:
            misses += 1
            if misses > (2 if len(pts) < 3 else 8):
                if len(pts) < 3:
                    pts, misses = [], 0       # false start, look again
                    if i - gone > 30:
                        break
                    continue
                break
            continue
        _, cx, cy, snr = best
        # sub-pixel centroid and integrated brightness
        k = int(max(2, 3 * sc)) if not pts or pts[-1].get('r', 0) > 1.5 else 2
        ya, yb = max(0, cy - k), min(R.shape[0], cy + k + 1)
        xa, xb = max(0, cx - k), min(R.shape[1], cx + k + 1)
        win = np.clip(R[ya:yb, xa:xb], 0, None)
        yy, xx = np.mgrid[ya:yb, xa:xb]
        s = win.sum() + 1e-6
        u = x0 + (xx * win).sum() / s + 0.5
        v = y0 + (yy * win).sum() / s + 0.5
        # integrated excess over a wider window -> apparent radius
        K = int(max(4, 2.5 * (pts[-1]['r'] if pts and 'r' in pts[-1] else 6) + 3))
        big = np.clip(R[max(0, cy - K):cy + K + 1, max(0, cx - K):cx + K + 1], 0, None)
        local_bg = float(np.median(bg[max(0, y0 + cy - K):y0 + cy + K + 1, max(0, x0 + cx - K):x0 + cx + K + 1]))
        contrast = max(20.0, addr['level'] - local_bg)
        r_est = float(np.sqrt(max(big.sum() - noise * 0.0, 0) / (np.pi * contrast)))
        pt = {'frame': i, 'u': float(u), 'v': float(v), 'snr': float(snr), 'r': r_est}
        if len(pts) >= 4:
            qu, qv = predict(pts, i)
            if np.hypot(u - qu, v - qv) > 8 * sc + 0.3 * step:
                pt['outlier'] = True
        pts.append(pt)
        misses = 0
        if log:
            print(i, round(u, 1), round(v, 1), round(snr, 1), round(r_est, 2))
    cap.release()
    return {'fps': fps, 'address': addr, 'gone_frame': gone, 'points': pts, 'size': [w, h]}


def _rational_fit(t, u, v, full):
    """Fit u=(A+Bt+Ct^2)/(1+Dt+Et^2), v likewise with the same denominator.

    This is exactly how a 3D quadratic path looks through a pinhole camera.
    Linear least squares on u(1+Dt+Et^2) = A+Bt+Ct^2.
    """
    n = len(t)
    z = np.zeros(n)
    if full:
        Au = np.stack([np.ones(n), t, t * t, z, z, z, -t * u, -t * t * u], 1)
        Av = np.stack([z, z, z, np.ones(n), t, t * t, -t * v, -t * t * v], 1)
    else:
        Au = np.stack([np.ones(n), t, z, z, -t * u], 1)
        Av = np.stack([z, z, np.ones(n), t, -t * v], 1)
    A = np.vstack([Au, Av])
    b = np.concatenate([u, v])
    reg = 1e-6 * np.eye(A.shape[1])
    x = np.linalg.solve(A.T @ A + reg, A.T @ b)
    return x


def _rational_eval(x, t, full):
    if full:
        den = 1 + x[6] * t + x[7] * t * t
        return (x[0] + x[1] * t + x[2] * t * t) / den, (x[3] + x[4] * t + x[5] * t * t) / den
    den = 1 + x[4] * t
    return (x[0] + x[1] * t) / den, (x[2] + x[3] * t) / den


def predict(pts, i):
    good = [p for p in pts if not p.get('outlier')][-12:]
    if len(good) < 2:
        good = pts[-2:]
    t0 = good[0]['frame']
    t = np.array([p['frame'] - t0 for p in good], float) / 10.0
    u = np.array([p['u'] for p in good])
    v = np.array([p['v'] for p in good])
    ti = (i - t0) / 10.0
    if len(good) >= 3:
        # last observed image speed bounds a sensible extrapolation
        step = np.hypot(u[-1] - u[-2], v[-1] - v[-2]) / max(t[-1] - t[-2], 1e-6)
        limit = step * (ti - t[-1]) * 1.5 + 5
        best = None
        for full in ((True, False) if len(good) >= 6 else (False,)):
            x = _rational_fit(t, u, v, full)
            fu, fv = _rational_eval(x, t, full)
            err = np.sqrt(np.mean((fu - u) ** 2 + (fv - v) ** 2))
            qu, qv = _rational_eval(x, ti, full)
            if not np.isfinite(qu + qv) or np.hypot(qu - u[-1], qv - v[-1]) > limit:
                continue
            if best is None or err < best[0] - 0.05:
                best = (err, qu, qv)
        if best is None:
            k = (ti - t[-1]) / (t[-1] - t[-2])
            pu, pv = u[-1] + k * (u[-1] - u[-2]), v[-1] + k * (v[-1] - v[-2])
        else:
            pu, pv = best[1], best[2]
    else:
        k = (ti - t[-1]) / (t[-1] - t[-2])
        pu, pv = u[-1] + k * (u[-1] - u[-2]), v[-1] + k * (v[-1] - v[-2])
    return float(pu), float(pv)
