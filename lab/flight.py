"""Golf ball flight model: gravity, drag and Magnus lift with spin decay.

World frame: origin at the ball, X to the right of the target line, Y along the
target line, Z up. Units: metres, seconds.
"""
import numpy as np

MASS = 0.04593          # kg
RADIUS = 0.021335       # m
AREA = np.pi * RADIUS ** 2
RHO = 1.2               # air density, kg/m^3
G = 9.81
SPIN_TAU = 20.0         # s, spin decay time constant
RPM = 2 * np.pi / 60


def coeffs(speed, omega, cd_scale=1.0, cl_scale=1.0):
    s = RADIUS * omega / max(speed, 1e-6)           # spin factor
    cd = (0.22 + 0.25 * s) * cd_scale
    cl = (0.46 * s ** 0.4 if s > 0 else 0.0) * cl_scale
    return cd, cl


def launch_state(speed, elev_deg, azim_deg, backspin_rpm, sidespin_rpm):
    """Initial position, velocity and spin vector.

    azim: degrees to the right of the target line. sidespin > 0 curves right (fade/slice).
    """
    e, a = np.radians(elev_deg), np.radians(azim_deg)
    v = speed * np.array([np.cos(e) * np.sin(a), np.cos(e) * np.cos(a), np.sin(e)])
    vh = v / speed
    # backspin axis: horizontal, perpendicular to flight, pointing right of travel,
    # so that spin x velocity points up (lift)
    right = np.cross(vh, np.array([0, 0, 1.0]))
    right /= np.linalg.norm(right)
    # sidespin: spin about the downward axis curves the ball right
    w = backspin_rpm * RPM * right + sidespin_rpm * RPM * np.array([0, 0, -1.0])
    return np.zeros(3), v, w


def simulate(speed, elev_deg, azim_deg, backspin_rpm, sidespin_rpm,
             dt=0.005, t_max=12.0, wind=(0.0, 0.0, 0.0), cd_scale=1.0, cl_scale=1.0):
    """Returns times (N,), positions (N,3) until the ball lands (z<0 after leaving)."""
    p, v, w0 = launch_state(speed, elev_deg, azim_deg, backspin_rpm, sidespin_rpm)
    wind = np.asarray(wind, float)

    def acc(t, v):
        w = w0 * np.exp(-t / SPIN_TAU)
        vr = v - wind
        sp = np.linalg.norm(vr)
        om = np.linalg.norm(w)
        cd, cl = coeffs(sp, om, cd_scale, cl_scale)
        k = 0.5 * RHO * AREA / MASS
        a = np.array([0, 0, -G]) - k * cd * sp * vr
        if om > 0 and sp > 0:
            lift_dir = np.cross(w, vr)
            n = np.linalg.norm(lift_dir)
            if n > 0:
                a += k * cl * sp * sp * lift_dir / n
        return a

    ts, ps = [0.0], [p.copy()]
    t = 0.0
    while t < t_max:
        # RK4 on (p, v)
        k1v = acc(t, v);               k1p = v
        k2v = acc(t + dt / 2, v + dt / 2 * k1v); k2p = v + dt / 2 * k1v
        k3v = acc(t + dt / 2, v + dt / 2 * k2v); k3p = v + dt / 2 * k2v
        k4v = acc(t + dt, v + dt * k3v);         k4p = v + dt * k3v
        p_new = p + dt / 6 * (k1p + 2 * k2p + 2 * k3p + k4p)
        v = v + dt / 6 * (k1v + 2 * k2v + 2 * k3v + k4v)
        t += dt
        if p_new[2] < 0 and t > 0.2:
            # interpolate the landing point
            f = p[2] / (p[2] - p_new[2])
            ts.append(t - dt + f * dt)
            ps.append(p + f * (p_new - p))
            break
        p = p_new
        ts.append(t)
        ps.append(p.copy())
    return np.array(ts), np.array(ps)


def landing(ts, ps):
    land = ps[-1]
    return {
        'carry': float(np.hypot(land[0], land[1])),
        'lateral': float(land[0]),
        'forward': float(land[1]),
        'apex': float(ps[:, 2].max()),
        'flight_time': float(ts[-1]),
    }


if __name__ == '__main__':
    # sanity check against typical launch-monitor numbers
    for name, args in [
        ('driver tour', (74, 10.9, 0, 2686, 0)),
        ('driver amateur', (59, 13, 0, 3000, 0)),
        ('7-iron', (50, 17, 0, 6500, 0)),
        ('driver slice', (59, 12, 2, 3200, 1200)),
    ]:
        ts, ps = simulate(*args)
        print(name, {k: round(v, 1) for k, v in landing(ts, ps).items()})
