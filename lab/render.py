"""Result video (tracer + predicted path + top-down inset) and a summary sheet."""
import json
import sys
from pathlib import Path

import cv2
import imageio_ffmpeg
import numpy as np
from PIL import Image, ImageDraw, ImageFont

import flight
from camera import Camera
from synth import FW, WALL_X, WALL_Y0

OUT = Path(__file__).parent / 'out'
FONT = 'C:/Windows/Fonts/malgunbd.ttf'
YEL = (0, 212, 255)     # BGR
CYAN = (255, 230, 120)
RED = (60, 60, 230)


def font(sz):
    return ImageFont.truetype(FONT, sz)


def put_text(img, lines, xy, size, color=(255, 255, 255), box=True):
    pil = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    d = ImageDraw.Draw(pil, 'RGBA')
    f = font(size)
    x, y = xy
    wmax = max(d.textlength(t, font=f) for t in lines)
    if box:
        d.rounded_rectangle([x - 12, y - 10, x + wmax + 12, y + len(lines) * size * 1.35 + 4], 10, fill=(8, 40, 28, 200))
    for i, t in enumerate(lines):
        d.text((x, y + i * size * 1.35), t, font=f, fill=color)
    img[:] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)


def ellipse_pts(mean, cov, k=2.0, n=60):
    w, v = np.linalg.eigh(np.asarray(cov))
    t = np.linspace(0, 2 * np.pi, n)
    circ = np.stack([np.cos(t), np.sin(t)], 1) * (k * np.sqrt(np.maximum(w, 1e-9)))
    return circ @ v.T + np.asarray(mean)


def topdown(est, truth, w=300, h=560, t_split=None):
    """Bird's-eye map: fairway, trees, predicted path and landing area, true landing."""
    img = np.full((h, w, 3), (45, 110, 60), np.uint8)
    ymax = 280.0
    s = (h - 30) / ymax
    X = lambda x: int(w / 2 + x * s)
    Y = lambda y: int(h - 15 - y * s)
    cv2.rectangle(img, (X(-FW), Y(ymax)), (X(FW), Y(-10)), (80, 165, 100), -1)
    for sx in (-1, 1):
        cv2.rectangle(img, (X(sx * WALL_X), Y(ymax)), (X(sx * (WALL_X + 12)), Y(WALL_Y0)), (30, 70, 38), -1)
    for yy in range(50, int(ymax), 50):
        cv2.line(img, (X(-FW), Y(yy)), (X(FW), Y(yy)), (100, 185, 120), 1)
        cv2.putText(img, f'{yy}', (X(FW) + 3, Y(yy) + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.35, (230, 240, 230), 1, cv2.LINE_AA)
    path = np.array(est['path'])
    pt = np.array(est['path_t'])
    P = [(X(p[0]), Y(p[1])) for p in path]
    k = int(np.searchsorted(pt, t_split)) if t_split is not None else len(P)
    if k > 1:
        cv2.polylines(img, [np.int32(P[:k])], False, YEL, 3, cv2.LINE_AA)
    for a in range(k, len(P) - 1, 6):
        cv2.line(img, P[a], P[min(a + 3, len(P) - 1)], (255, 255, 255), 2, cv2.LINE_AA)
    el = ellipse_pts(est['spread_mean'], est['spread_cov'])
    ov = img.copy()
    cv2.fillPoly(ov, [np.int32([(X(x), Y(y)) for x, y in el])], YEL)
    img = cv2.addWeighted(ov, 0.35, img, 0.65, 0)
    cv2.polylines(img, [np.int32([(X(x), Y(y)) for x, y in el])], True, YEL, 2, cv2.LINE_AA)
    tx, ty = truth['xy']
    c = (X(tx), Y(ty))
    cv2.line(img, (c[0] - 7, c[1] - 7), (c[0] + 7, c[1] + 7), RED, 3, cv2.LINE_AA)
    cv2.line(img, (c[0] - 7, c[1] + 7), (c[0] + 7, c[1] - 7), RED, 3, cv2.LINE_AA)
    cv2.circle(img, (X(0), Y(0)), 5, (255, 255, 255), -1, cv2.LINE_AA)
    return img


def side_text(row):
    side = lambda x: f"오른쪽 {x:.0f}m" if x >= 0.5 else (f"왼쪽 {-x:.0f}m" if x <= -0.5 else "가운데")
    return side


def make_video(name, scale=0.5):
    truth = json.loads((OUT / f'{name}.json').read_text())
    track = json.loads((OUT / f'{name}.track.json').read_text())
    est = json.loads((OUT / f'{name}.est.json').read_text())
    row = json.loads((OUT / f'{name}.row.json').read_text())
    W, H = truth['camera']['width'], truth['camera']['height']
    cam = Camera(W, H, hfov_deg=est.get('hfov', 69.4), pos=est['camera_pos'],
                 pitch_deg=est.get('camera_pitch', truth['camera']['pitch']))
    fps = track['fps']
    gone = track['gone_frame']
    tau = est['params']['tau']
    path = np.array(est['path']) + np.array([0, 0, flight.RADIUS])
    pt = np.array(est['path_t'])
    puv, pz = cam.project(path)
    pts = [p for p in track['points'] if not p.get('outlier')]
    last_t = (pts[-1]['frame'] - gone) / fps + tau
    side = side_text(row)
    ow, oh = int(W * scale) // 2 * 2, int(H * scale) // 2 * 2
    sc = ow / 960
    cap = cv2.VideoCapture(str(OUT / f'{name}.mp4'))
    wr = imageio_ffmpeg.write_frames(str(OUT / f'{name}_result.mp4'), (ow, oh), fps=fps, codec='libx264',
                                     pix_fmt_in='bgr24', output_params=['-crf', '20', '-preset', 'veryfast'],
                                     macro_block_size=2)
    wr.send(None)
    i = -1
    hold = int(fps * 3)
    last = None
    while True:
        ok, fr = cap.read()
        if not ok:
            break
        i += 1
        img = cv2.resize(fr, (ow, oh), interpolation=cv2.INTER_AREA)
        tnow = (i - gone) / fps + tau if gone is not None else -1
        if tnow > 0:
            seen = [(p['u'] * scale, p['v'] * scale) for p in pts if p['frame'] <= i]
            if len(seen) > 1:
                cv2.polylines(img, [np.int32(seen)], False, YEL, max(2, int(3 * sc)), cv2.LINE_AA)
            if tnow > last_t:
                # predicted continuation, dashed, revealed progressively
                k0 = int(np.searchsorted(pt, last_t))
                k1 = int(np.searchsorted(pt, min(tnow, pt[-1])))
                q = puv[k0:k1 + 1] * scale
                for a in range(0, len(q) - 1, 4):
                    cv2.line(img, tuple(np.int32(q[a])), tuple(np.int32(q[min(a + 2, len(q) - 1)])), CYAN, max(2, int(2 * sc)), cv2.LINE_AA)
            lines = [f"공 추적 {min(tnow, last_t):.2f}초" + ("  → 이후는 예측" if tnow > last_t else "")]
            if tnow > last_t:
                lines += [f"예상 캐리 {est['landing']['carry']:.0f}m · {side(est['landing']['lateral'])}"]
            put_text(img, lines, (int(20 * sc), int(18 * sc)), int(22 * sc))
            if tnow > last_t:
                inset = topdown(est, est['truth'], int(150 * sc) // 2 * 2, int(280 * sc) // 2 * 2, last_t)
                ih, iw = inset.shape[:2]
                img[oh - ih - int(12 * sc):oh - int(12 * sc), ow - iw - int(12 * sc):ow - int(12 * sc)] = inset
        wr.send(img.tobytes())
        last = img
    # hold the last frame with the comparison
    tl = truth['landing']
    put_text(last, [f"실제 캐리 {tl['carry']:.0f}m · {side(tl['lateral'])}  (빨간 X)",
                    f"예측 오차 {row['error_m']:.1f}m"], (int(20 * sc), int(100 * sc)), int(20 * sc), color=(255, 225, 120))
    for _ in range(hold):
        wr.send(last.tobytes())
    wr.close()
    return last


def summary(names):
    tiles = []
    for n in names:
        est = json.loads((OUT / f'{n}.est.json').read_text())
        row = json.loads((OUT / f'{n}.row.json').read_text())
        t = topdown(est, est['truth'], 300, 560, row['track_time'])
        canvas = np.full((800, 340, 3), 250, np.uint8)
        canvas[20:580, 20:320] = t
        side = side_text(row)
        put_text(canvas, [row['notes'][:18], row['notes'][18:36]] if len(row['notes']) > 18 else [row['notes']],
                 (20, 600), 17, color=(20, 40, 30), box=False)
        put_text(canvas, [f"추적 {row['track_time']:.2f}초 ({row['n_points']}점)",
                          f"실제 {row['true_carry']:.0f}m · {side(row['true_lateral'])}",
                          f"예측 {row['est_carry']:.0f}m · {side(row['est_lateral'])}",
                          f"오차 {row['error_m']:.1f}m"],
                 (20, 655), 17, color=(20, 40, 30), box=False)
        tiles.append(canvas)
    sheet = np.hstack(tiles)
    head = np.full((70, sheet.shape[1], 3), 250, np.uint8)
    put_text(head, ['노란 영역: 예측 낙하 범위(약 95%) · 노란 선: 추적 구간 · 흰 점선: 예측 구간 · 빨간 X: 실제 낙하 지점'],
             (20, 22), 19, color=(20, 40, 30), box=False)
    sheet = np.vstack([head, sheet])
    cv2.imwrite(str(OUT / 'summary.png'), sheet)


if __name__ == '__main__':
    names = sys.argv[1:]
    summary(names)
    for n in names:
        make_video(n, scale=0.5 if '4k' not in n else 0.25)
        print('video', n)
