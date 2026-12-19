"""Synthetic down-the-line golf video with known ground truth.

A phone on a tripod behind the golfer films a tee shot down a tree-lined fairway.
The generator uses a slightly different physics setup (wind, drag scale) from the
one the estimator assumes, so that validation is not perfectly self-consistent.
"""
import json
import sys
from dataclasses import dataclass, field, asdict
from pathlib import Path

import cv2
import imageio_ffmpeg
import numpy as np

import flight
from camera import Camera

FW = 22.0           # fairway half width (m)
WALL_X = 34.0       # tree lines at x = +-WALL_X
WALL_Y0, WALL_Y1 = 45.0, 330.0
BACK_Y = 330.0      # tree wall at the end of the hole


@dataclass
class Shot:
    name: str
    speed: float
    elev: float
    azim: float
    backspin: float
    sidespin: float
    wind: tuple = (0.0, 0.0, 0.0)
    cd_scale: float = 1.0
    cl_scale: float = 1.0
    width: int = 1920
    height: int = 1080
    fps: int = 60
    exposure: float = 1 / 1000
    hazy: bool = False
    shake_px: float = 0.25
    noise: float = 2.0
    bird: bool = False
    pitch_deg: float = 2.0
    seed: int = 1
    notes: str = ''


def tree_h(s, phase):
    return 13 + 3.5 * np.sin(s / 6.3 + phase) + 2.5 * np.sin(s / 2.7 + 2 * phase) + 1.2 * np.sin(s * 1.9 + phase)


class Scene:
    def __init__(self, shot: Shot, cam: Camera):
        self.shot, self.cam = shot, cam
        if shot.hazy:
            self.sky_h, self.sky_z = np.array([228, 230, 232.]), np.array([215, 212, 205.])
        else:
            self.sky_h, self.sky_z = np.array([235, 222, 200.]), np.array([225, 175, 120.])  # BGR

    def wall_hits(self, C, D):
        """Distance along unit rays D (..,3) to the nearest tree hit (inf if none)."""
        best = np.full(D.shape[:-1], np.inf)
        with np.errstate(divide='ignore', invalid='ignore'):
            for sx, ph in ((1, 0.0), (-1, 1.7)):
                t = (sx * WALL_X - C[0]) / D[..., 0]
                y = C[1] + t * D[..., 1]
                z = C[2] + t * D[..., 2]
                ok = (t > 0) & (y >= WALL_Y0) & (y <= WALL_Y1) & (z >= 0) & (z <= tree_h(y, ph))
                best = np.where(ok & (t < best), t, best)
            t = (BACK_Y - C[1]) / D[..., 1]
            x = C[0] + t * D[..., 0]
            z = C[2] + t * D[..., 2]
            ok = (t > 0) & (np.abs(x) <= WALL_X + 5) & (z >= 0) & (z <= tree_h(x, 3.1) + 3)
            best = np.where(ok & (t < best), t, best)
        return best

    @np.errstate(invalid="ignore", over="ignore")
    def background(self):
        cam, rng = self.cam, np.random.default_rng(self.shot.seed)
        v, u = np.mgrid[0:cam.h, 0:cam.w].astype(np.float64)
        D = cam.rays(u + 0.5, v + 0.5)
        C = cam.pos
        img = np.zeros((cam.h, cam.w, 3))
        # sky
        elev = np.degrees(np.arcsin(np.clip(D[..., 2], -1, 1)))
        k = np.clip(elev / 25, 0, 1)[..., None]
        img[:] = self.sky_h * (1 - k) + self.sky_z * k
        dist = np.full(D.shape[:-1], np.inf)
        # ground
        with np.errstate(divide='ignore', invalid='ignore'):
            tg = np.where(D[..., 2] < 0, -C[2] / D[..., 2], np.inf)
        tw = self.wall_hits(C, D)
        ground = np.isfinite(tg) & (tg < tw)
        trees = np.isfinite(tw) & ~ground
        gx = C[0] + tg * D[..., 0]
        gy = C[1] + tg * D[..., 1]
        fair = np.abs(gx) < FW
        stripe = (np.floor(gy / 14) % 2) * 0.06
        tex = 0.05 * np.sin(gx * 9.1 + gy * 4.3) * np.sin(gy * 6.7 - gx * 2.0)
        base_f = np.array([70, 160, 95.]) * (1 + stripe + tex)[..., None]
        base_r = np.array([55, 125, 75.]) * (1 + tex)[..., None]
        gcol = np.where(fair[..., None], base_f, base_r)
        img[ground] = gcol[ground]
        dist[ground] = tg[ground]
        # trees
        hx = C[0] + tw * D[..., 0]
        hy = C[1] + tw * D[..., 1]
        hz = C[2] + tw * D[..., 2]
        blot = 0.25 * np.sin(hx * 1.3 + hy * 0.9 + hz * 2.1) * np.sin(hz * 3.3 - hy * 1.1)
        tcol = np.array([45, 90, 50.]) * (1 + blot)[..., None]
        img[trees] = tcol[trees]
        dist[trees] = tw[trees]
        # aerial haze
        haze = (1 - np.exp(-np.where(np.isfinite(dist), dist, 0) / (500 if self.shot.hazy else 1400)))[..., None]
        img = img * (1 - haze) + self.sky_h * haze
        img += rng.normal(0, 3, img.shape)  # fixed texture grain
        img = np.clip(img, 0, 255).astype(np.uint8)
        self.draw_golfer(img)
        return img

    # golfer: right-hander standing left of the ball, facing +X
    HANDS = np.array([-0.42, 0.0, 0.85])

    def draw_golfer(self, img):
        cam = self.cam
        P = lambda *p: tuple(int(round(c)) for c in cam.project(np.array(p, float))[0][0])
        sc = cam.w / 1920
        col = (55, 50, 45)
        feet_l, feet_r = P(-0.85, 0.25, 0), P(-0.85, -0.25, 0)
        hip = P(-0.8, 0, 0.95)
        sh = P(-0.62, 0, 1.4)
        cv2.line(img, feet_l, hip, col, int(22 * sc), cv2.LINE_AA)
        cv2.line(img, feet_r, hip, col, int(22 * sc), cv2.LINE_AA)
        cv2.line(img, hip, sh, (90, 60, 40), int(48 * sc), cv2.LINE_AA)
        cv2.circle(img, P(-0.55, 0, 1.6), int(20 * sc), (60, 70, 90), -1, cv2.LINE_AA)
        cv2.line(img, sh, P(*self.HANDS), (90, 60, 40), int(16 * sc), cv2.LINE_AA)

    def club_angle(self, t, t_imp):
        if t < t_imp - 0.95:
            return 0.0
        if t < t_imp - 0.25:
            return -170 * (t - (t_imp - 0.95)) / 0.7
        if t < t_imp:
            return -170 * (1 - ((t - (t_imp - 0.25)) / 0.25) ** 2)
        return min(200.0, 200 * (t - t_imp) / 0.35)

    def draw_club(self, img, t, t_imp):
        th = np.radians(self.club_angle(t, t_imp))
        a = np.array([0.42, 0, -0.85]); a /= np.linalg.norm(a)
        b = np.array([0, 1.0, 0])
        head = self.HANDS + 1.0 * (np.cos(th) * a + np.sin(th) * b) - np.array([0, 0, 0.0])
        (h1, h2), _ = self.cam.project(np.stack([self.HANDS, head]))
        sc = self.cam.w / 1920
        cv2.line(img, tuple(np.int32(h1)), tuple(np.int32(h2)), (70, 70, 70), max(2, int(4 * sc)), cv2.LINE_AA)
        cv2.circle(img, tuple(np.int32(h2)), int(9 * sc), (40, 40, 40), -1, cv2.LINE_AA)


def render_ball(img, cam, centres, color=(238, 240, 242)):
    """Composite the motion-blurred ball given sub-exposure centres (K,3) world positions."""
    uv, z = cam.project(centres)
    keep = z > 0.5
    if not keep.any():
        return None
    uv, z = uv[keep], z[keep]
    r = cam.f * flight.RADIUS / z
    pad = int(np.ceil(r.max())) + 4
    x0 = int(np.floor(uv[:, 0].min())) - pad
    y0 = int(np.floor(uv[:, 1].min())) - pad
    x1 = int(np.ceil(uv[:, 0].max())) + pad
    y1 = int(np.ceil(uv[:, 1].max())) + pad
    if x1 < 0 or y1 < 0 or x0 >= cam.w or y0 >= cam.h:
        return None
    S = 4
    hh, ww = (y1 - y0), (x1 - x0)
    alpha = np.zeros((hh, ww))
    ys, xs = np.mgrid[0:hh * S, 0:ww * S]
    ys = (ys + 0.5) / S + y0
    xs = (xs + 0.5) / S + x0
    for (u, v), rr in zip(uv, r):
        if rr >= 1.2:
            cov = (((xs - u) ** 2 + (ys - v) ** 2) <= rr * rr).astype(float)
            alpha += cov.reshape(hh, S, ww, S).mean((1, 3))
        else:
            gy, gx = np.mgrid[0:hh, 0:ww]
            g = np.exp(-(((gx + x0 + 0.5) - u) ** 2 + ((gy + y0 + 0.5) - v) ** 2) / (2 * 0.55 ** 2))
            alpha += g / g.sum() * np.pi * rr * rr
    alpha /= len(uv)
    alpha = cv2.GaussianBlur(alpha, (0, 0), 0.5)
    alpha = np.clip(alpha, 0, 1)
    # clip to image
    ix0, iy0, ix1, iy1 = max(x0, 0), max(y0, 0), min(x1, cam.w), min(y1, cam.h)
    a = alpha[iy0 - y0:iy1 - y0, ix0 - x0:ix1 - x0, None]
    roi = img[iy0:iy1, ix0:ix1].astype(np.float64)
    img[iy0:iy1, ix0:ix1] = np.clip(roi * (1 - a) + np.array(color) * a, 0, 255).astype(np.uint8)
    return float(alpha.max())


def generate(shot: Shot, out_dir: Path):
    out_dir.mkdir(parents=True, exist_ok=True)
    cam = Camera(shot.width, shot.height, pos=(-0.5, -4.0, 1.1), pitch_deg=shot.pitch_deg)
    scene = Scene(shot, cam)
    bg = scene.background()
    rng = np.random.default_rng(shot.seed + 100)

    ts, ps = flight.simulate(shot.speed, shot.elev, shot.azim, shot.backspin, shot.sidespin,
                             wind=shot.wind, cd_scale=shot.cd_scale, cl_scale=shot.cl_scale)
    ps = ps + np.array([0, 0, flight.RADIUS])
    truth_land = flight.landing(ts, ps - np.array([0, 0, flight.RADIUS]))
    t_imp = 1.3 + rng.uniform(0, 1 / shot.fps)       # impact falls between frames
    dur = t_imp + ts[-1] + 0.5
    n = int(dur * shot.fps)

    def ball_at(t):
        if t < t_imp:
            return np.array([0, 0, flight.RADIUS])
        tt = t - t_imp
        if tt >= ts[-1]:
            return None
        return np.array([np.interp(tt, ts, ps[:, i]) for i in range(3)])

    noise_bank = [rng.normal(0, shot.noise, (cam.h, cam.w, 3)).astype(np.float32) for _ in range(8)]
    path = out_dir / f'{shot.name}.mp4'
    writer = imageio_ffmpeg.write_frames(str(path), (cam.w, cam.h), fps=shot.fps, codec='libx264',
                                         pix_fmt_in='bgr24', output_params=['-crf', '18', '-preset', 'veryfast'],
                                         macro_block_size=8)
    writer.send(None)
    frames = []
    bird = np.array([cam.w * 0.15, cam.h * 0.22])
    for i in range(n):
        t = i / shot.fps
        img = bg.copy()
        scene.draw_club(img, t, t_imp)
        subs = [ball_at(t + k * shot.exposure / 4) for k in range(5)]
        subs = [s for s in subs if s is not None]
        info = {'i': i, 't': t, 'visible': False}
        if subs:
            # occlusion by trees
            D = subs[-1] - cam.pos
            dn = np.linalg.norm(D)
            occluded = scene.wall_hits(cam.pos, (D / dn)[None])[0] < dn
            mid = subs[len(subs) // 2]
            (uv,), (z,) = cam.project(mid[None])
            info.update(u=float(uv[0]), v=float(uv[1]), r=float(cam.f * flight.RADIUS / z),
                        world=[float(x) for x in mid], occluded=bool(occluded))
            if not occluded:
                peak = render_ball(img, cam, np.array(subs))
                info['peak_alpha'] = peak
                info['visible'] = bool(peak is not None and 0 <= uv[0] < cam.w and 0 <= uv[1] < cam.h)
        if shot.bird:
            bird += (2.2, -0.3)
            cv2.ellipse(img, tuple(np.int32(bird)), (5, 2), 10 * np.sin(i / 3), 0, 360, (40, 40, 40), -1, cv2.LINE_AA)
        f = img.astype(np.float32) + noise_bank[i % len(noise_bank)]
        if shot.shake_px:
            dx, dy = rng.normal(0, shot.shake_px, 2)
            f = cv2.warpAffine(f, np.float32([[1, 0, dx], [0, 1, dy]]), (cam.w, cam.h), borderMode=cv2.BORDER_REFLECT)
        writer.send(np.clip(f, 0, 255).astype(np.uint8).tobytes())
        frames.append(info)
    writer.close()

    truth = {
        'shot': asdict(shot),
        'camera': {'width': cam.w, 'height': cam.h, 'f': cam.f, 'pos': cam.pos.tolist(), 'pitch': cam.pitch},
        't_impact': t_imp,
        'landing': truth_land,
        'frames': frames,
    }
    (out_dir / f'{shot.name}.json').write_text(json.dumps(truth, indent=1))
    vis = [f for f in frames if f['visible'] and f['t'] > t_imp]
    last = vis[-1] if vis else None
    print(f"{shot.name}: carry {truth_land['carry']:.1f} m, lateral {truth_land['lateral']:.1f} m, "
          f"visible after impact {len(vis)} frames"
          + (f" (last at t={last['t'] - t_imp:.2f}s, r={last['r']:.2f}px)" if last else ''))
    return path


SHOTS = [
    Shot('driver_straight', 62, 12.0, 0.5, 2800, 200, wind=(0.5, -1.0, 0), cd_scale=1.02,
         notes='드라이버, 거의 똑바로, 맑은 하늘'),
    Shot('driver_slice_trees', 60, 11.0, 2.5, 3300, 1500, wind=(1.0, 0.5, 0), cd_scale=0.98, seed=2,
         notes='드라이버 슬라이스, 오른쪽 숲으로'),
    Shot('iron7_draw', 48, 18.0, -1.0, 6800, -700, wind=(-0.5, 1.5, 0), cd_scale=1.03, seed=3,
         notes='7번 아이언, 살짝 드로우'),
    Shot('driver_hazy_shaky', 64, 13.0, -2.0, 2600, -400, wind=(3.0, 0.0, 0), cd_scale=1.05, seed=4,
         hazy=True, shake_px=0.8, bird=True, notes='드라이버, 흐린 하늘(대비 낮음), 손떨림, 새, 옆바람 3m/s'),
    Shot('driver_ball_mismatch', 58, 12.5, -0.5, 3000, 600, wind=(0.0, -4.0, 0), cd_scale=1.06, cl_scale=0.88, seed=5,
         notes='모델과 다른 공(양력 -12%, 항력 +6%), 역풍 4m/s'),
    Shot('driver_slice_trees_4k', 60, 11.0, 2.5, 3300, 1500, wind=(1.0, 0.5, 0), cd_scale=0.98, seed=2,
         width=3840, height=2160, shake_px=0.5, noise=2.5, notes='슬라이스 샷을 4K로 촬영'),
]

if __name__ == '__main__':
    names = sys.argv[1:]
    for s in SHOTS:
        if not names or s.name in names:
            generate(s, Path(__file__).parent / 'out')
