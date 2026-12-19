"""Pinhole camera looking down the target line (yaw 0), tilted up by `pitch` degrees, no roll."""
import numpy as np


class Camera:
    def __init__(self, width=1920, height=1080, hfov_deg=69.4, pos=(-0.5, -4.0, 1.1), pitch_deg=2.0):
        self.w, self.h = width, height
        self.f = (width / 2) / np.tan(np.radians(hfov_deg) / 2)
        self.cx, self.cy = width / 2, height / 2
        self.pos = np.asarray(pos, float)
        self.set_pitch(pitch_deg)

    def set_pitch(self, pitch_deg):
        self.pitch = pitch_deg
        p = np.radians(pitch_deg)
        self.right = np.array([1.0, 0, 0])
        self.fwd = np.array([0, np.cos(p), np.sin(p)])
        self.down = np.array([0, np.sin(p), -np.cos(p)])
        self.R = np.stack([self.right, self.down, self.fwd])  # world -> camera rows

    def to_cam(self, pts):
        return (np.atleast_2d(pts) - self.pos) @ self.R.T

    def project(self, pts):
        """World points (N,3) -> pixels (N,2) and depth (N,)."""
        c = self.to_cam(pts)
        z = c[:, 2]
        u = self.cx + self.f * c[:, 0] / z
        v = self.cy + self.f * c[:, 1] / z
        return np.stack([u, v], 1), z

    def rays(self, u, v):
        """Unit world directions for pixel arrays u, v."""
        d = np.stack([(u - self.cx) / self.f, (v - self.cy) / self.f, np.ones_like(u)], -1)
        d = d @ self.R
        return d / np.linalg.norm(d, axis=-1, keepdims=True)
