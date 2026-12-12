"""Generate a synthetic demo plan (made-up teeth, nobody's mouth) for screenshots and for trying
the viewer without real data: <out_dir>/data/demo/model.json plus an entry in plans.json.

usage: python3 tools/make_demo.py viewer        then open http://127.0.0.1:8765/#demo

Teeth are sculpted superellipsoids placed on two arch curves; they start crowded and move to the
aligned position over the stages. Lengths are millimetres here and written out in metres.
"""
import base64
import json
import os
import sys

import numpy as np

STAGES = 14
MM = 1e-3
rng = np.random.default_rng(7)


def b64(a, dtype):
    return base64.b64encode(np.ascontiguousarray(a, dtype=dtype).tobytes()).decode()


def spow(a, e):
    return np.sign(a) * np.abs(a) ** e


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def superellipsoid(w, t, z0, z1, e1, e2, n_theta=44, n_phi=64):
    """Closed grid surface; returns (verts, tris). Poles are single vertices."""
    th = np.linspace(0, np.pi, n_theta)[1:-1]
    ph = np.linspace(0, 2 * np.pi, n_phi, endpoint=False)
    T, P = np.meshgrid(th, ph, indexing="ij")
    r = spow(np.sin(T), e1)
    x, y = w / 2 * r * spow(np.cos(P), e2), t / 2 * r * spow(np.sin(P), e2)
    z = (z0 + z1) / 2 + (z1 - z0) / 2 * spow(np.cos(T), e1)
    v = np.concatenate([[[0, 0, z1]], np.stack([x, y, z], -1).reshape(-1, 3), [[0, 0, z0]]])
    rows, tris = n_theta - 2, []
    idx = lambda i, j: 1 + i * n_phi + j % n_phi
    for j in range(n_phi):
        tris.append([0, idx(0, j), idx(0, j + 1)])
        tris.append([len(v) - 1, idx(rows - 1, j + 1), idx(rows - 1, j)])
        for i in range(rows - 1):
            tris += [[idx(i, j), idx(i + 1, j), idx(i + 1, j + 1)], [idx(i, j), idx(i + 1, j + 1), idx(i, j + 1)]]
    return v, np.array(tris)


def crown(kind, w, t, h):
    """A tooth crown in its own frame: x along the arch, y towards the cheek, z towards the biting
    surface, gum margin at z = 0, with a short closed stub below the gum."""
    stub = 3.5
    e1, e2 = {"incisor": (0.5, 0.72), "canine": (0.55, 0.8), "premolar": (0.62, 0.8), "molar": (0.5, 0.58)}[kind]
    v, tris = superellipsoid(w, t, -stub, h, e1, e2)
    x, y, z = v[:, 0].copy(), v[:, 1].copy(), v[:, 2].copy()
    k = np.clip(z / h, 0, 1)
    top = smooth(0.5, 1.0, k)
    if kind == "molar":
        cusps = [(sx * 0.27 * w, sy * 0.26 * t) for sx in (-1, 1) for sy in (-1, 1)]
        sig = 0.18 * min(w, t)
        c = np.max([np.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * sig * sig)) for cx, cy in cusps], axis=0)
        z -= top * 1.7 * (1 - c)
        z -= top * 0.35 * (np.exp(-(x / (0.07 * w)) ** 2) + np.exp(-(y / (0.07 * t)) ** 2))   # grooves
    elif kind == "premolar":
        sig = 0.27 * min(w, t)
        cb = np.exp(-(x ** 2 + (y - 0.24 * t) ** 2) / (2 * sig * sig))
        cl = np.exp(-(x ** 2 + (y + 0.25 * t) ** 2) / (2 * sig * sig))
        z -= top * np.minimum(1.5 * (1 - cb), 1.5 * (1 - cl) + 0.7)
        z -= top * 0.05 * h * (np.abs(x) / (w / 2)) ** 2                        # cusp tip in the middle
    elif kind == "canine":
        z -= smooth(0.3, 1.0, k) * 0.30 * h * (np.abs(x) / (w / 2)) ** 1.5      # sloping shoulders -> pointed cusp
        y = y * (1 - 0.6 * k ** 1.3)
        y = np.where(y < 0, y * (1 - 0.2 * np.sin(np.pi * k)), y)
        x = x * (0.9 + 0.1 * smooth(0.0, 0.5, k))
    else:  # incisor: a wedge that thins to the biting edge, slightly wider there
        y = y * (1 - 0.8 * k ** 1.15)
        y = np.where(y < 0, y * (1 - 0.3 * np.sin(np.pi * k)), y)          # hollow tongue side
        x = x * (0.9 + 0.1 * smooth(0.0, 0.6, k))
        z -= top * 0.25 * (np.abs(x) / (w / 2)) ** 3                        # rounded corners
    if kind in ("molar", "premolar"):
        bulge = 1 + 0.07 * np.sin(np.pi * k)
        x, y = x * bulge, y * bulge
    neck = (0.91 + 0.09 * smooth(-1.0, 0.3 * h, z)) * (1 - 0.3 * np.clip(-z / stub, 0, 1))
    return np.stack([x * neck, y * neck, z], -1), tris


def margin_loop(w, t, kind):
    """10 gum-margin points round the neck: 5 on the cheek face, 5 back along the tongue face."""
    e2 = {"incisor": 0.72, "canine": 0.85, "premolar": 0.8, "molar": 0.58}[kind]
    pts = []
    for deg in (150, 120, 90, 60, 30, -30, -60, -90, -120, -150):
        a = np.radians(deg)
        scallop = 1.9 - 2.2 * np.sin(a) ** 2 if deg > 0 else 1.6 - 1.6 * np.sin(a) ** 2   # high between teeth, low mid-face
        pts.append([0.91 * w / 2 * spow(np.cos(a), e2), 0.91 * t / 2 * spow(np.sin(a), e2), scallop])
    return np.array(pts)


def rot(axis, deg):
    a = np.radians(deg)
    c, s = np.cos(a), np.sin(a)
    x, y, z = axis
    return np.array([[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
                     [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
                     [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)]])


def quat(R):
    w = np.sqrt(max(0, 1 + R[0, 0] + R[1, 1] + R[2, 2])) / 2
    if w > 1e-6:
        return [(R[2, 1] - R[1, 2]) / (4 * w), (R[0, 2] - R[2, 0]) / (4 * w), (R[1, 0] - R[0, 1]) / (4 * w), w]
    i = int(np.argmax(np.diag(R)))
    j, k = (i + 1) % 3, (i + 2) % 3
    s = np.sqrt(max(1e-12, 1 + R[i, i] - R[j, j] - R[k, k])) * 2
    q = [0, 0, 0, (R[k, j] - R[j, k]) / s]
    q[i], q[j], q[k] = s / 4, (R[j, i] + R[i, j]) / s, (R[k, i] + R[i, k]) / s
    return q


# per side, from the midline backwards: kind, width, thickness, crown height, labial tilt (deg)
UPPER = [("incisor", 8.6, 7.0, 9.4, 10), ("incisor", 6.6, 6.2, 8.2, 9), ("canine", 7.6, 8.0, 9.2, 6),
         ("premolar", 7.0, 9.0, 8.0, 0), ("premolar", 6.6, 9.0, 7.4, 0), ("molar", 10.2, 11.0, 7.0, 0), ("molar", 9.4, 10.6, 6.6, 0)]
LOWER = [("incisor", 5.3, 5.8, 7.6, 8), ("incisor", 5.8, 6.0, 7.9, 8), ("canine", 6.8, 7.2, 9.0, 4),
         ("premolar", 7.0, 7.6, 8.0, 0), ("premolar", 7.1, 8.0, 7.6, 0), ("molar", 11.0, 10.4, 7.0, 0), ("molar", 10.4, 10.0, 6.6, 0)]
# height of the biting edge per position (upper hangs down to it, lower rises to it)
EDGE = {"upper": [-1.5, -1.1, -1.0, -0.4, -0.3, -0.2, -0.1], "lower": [0.5, 0.5, 0.8, 0.5, 0.4, 0.3, 0.4]}
ARCH = {"upper": (29.0, 44.0, 0.0), "lower": (26.0, 39.5, 2.0)}   # half width, depth, y offset


def arch_point(arch, s):
    """Point and unit tangent at signed arc length s from the midline along the arch curve."""
    A, D, y0 = ARCH[arch]                       # a quarter ellipse per side, continued straight back
    phi = np.linspace(0, np.pi / 2, 3000)
    xs = np.concatenate([A * np.sin(phi), np.full(400, A)])
    ys = np.concatenate([y0 + D * np.cos(phi), y0 - np.linspace(0.02, 12, 400)])
    L = np.concatenate([[0], np.cumsum(np.hypot(np.diff(xs), np.diff(ys)))])
    x, y = np.interp(abs(s), L, xs), np.interp(abs(s), L, ys)
    x2, y2 = np.interp(abs(s) + 0.05, L, xs), np.interp(abs(s) + 0.05, L, ys)
    tan = np.array([x2 - x, y2 - y, 0]) / np.hypot(x2 - x, y2 - y)
    sign = 1 if s >= 0 else -1
    return np.array([sign * x, y, 0]), np.array([sign * tan[0], tan[1], 0]) * sign


# how far each tooth starts from its final place, per side position:
# (along arch, outward, vertical in mm; twist about its long axis, tip in degrees)
CROWD = {
    "upper": {+1: [(0.2, 0.5, 0.1, -9, 1), (-0.4, -1.5, 0.2, 17, -2), (0.3, 1.2, -1.1, -8, 2), (0.4, 0.2, 0, 5, 0), (0.3, 0, 0, -3, 0), (0.2, 0, 0, 0, 0), (0.1, 0, 0, 0, 0)],
              -1: [(-0.1, -0.3, 0.2, 6, -1), (0.5, 1.0, -0.1, -14, 2), (-0.3, 0.7, -0.6, 9, 1), (-0.4, -0.2, 0, -4, 0), (-0.2, 0, 0, 2, 0), (-0.2, 0, 0, 0, 0), (-0.1, 0, 0, 0, 0)]},
    "lower": {+1: [(0.3, -1.0, 0.2, 16, -2), (-0.2, 0.9, -0.1, -13, 2), (0.3, 0.6, 0.3, 7, 1), (0.3, 0, 0, -3, 0), (0.2, 0, 0, 0, 0), (0.1, 0, 0, 0, 0), (0.1, 0, 0, 0, 0)],
              -1: [(-0.3, 0.8, 0, -11, 1), (0.3, -1.2, 0.3, 15, -2), (-0.3, 0.4, 0.2, -6, 1), (-0.3, 0, 0, 4, 0), (-0.2, 0, 0, 0, 0), (-0.1, 0, 0, 0, 0), (-0.1, 0, 0, 0, 0)]},
}


def main(out):
    model = {"stages": STAGES, "teeth": [], "attachments": [], "ramps": [], "iprs": [], "meta": {"synthetic": True},
             "jaw": {"upper": {"motion": {}, "basis": [0, 0, 0], "articulator": {}, "gingivaPlane": [0, 0, -1, 0.0140]},
                     "lower": {"motion": {}, "basis": [0, 0, 0], "articulator": {}, "gingivaPlane": [0, 0, 1, 0.0140]}}}
    ids = {}
    for arch, spec in (("upper", UPPER), ("lower", LOWER)):
        up = np.array([0, 0, -1.0 if arch == "upper" else 1.0])        # crown direction
        for side in (+1, -1):
            s = 0.0
            for pos, (kind, w, t, h, tilt) in enumerate(spec):
                centre, tan = arch_point(arch, side * (s + w / 2))
                s += w + 0.05
                out_dir = np.array([centre[0], centre[1] - ARCH[arch][1] * 0.35, 0])
                ey = np.cross(up, tan)
                if ey @ out_dir < 0:
                    tan, ey = -tan, -ey
                B = np.stack([tan, ey, up], axis=1) @ rot([1, 0, 0], -tilt)   # tooth frame -> jaw frame
                v, tris = crown(kind, w, t, h)
                v = v * (1 + 0.012 * rng.standard_normal()) + 0.0
                origin = centre + np.array([0, 0, EDGE[arch][pos]]) - up * h    # gum margin, crown reaching the biting edge
                world = v @ B.T + origin
                basis = origin + B @ np.array([0, 0, h * 0.35])
                # universal numbering: upper 1-16 right-to-left, lower 17-32 left-to-right (x > 0 is the patient's left)
                number = (9 + pos if side > 0 else 8 - pos) if arch == "upper" else (24 - pos if side > 0 else 25 + pos)
                dx, dy, dz, twist, tip = CROWD[arch][side][pos]
                R0 = B @ rot([0, 0, 1], twist) @ rot([1, 0, 0], tip) @ B.T
                p0 = B @ np.array([dx, dy, dz])
                settle = STAGES if pos < 3 else int(STAGES * 0.6)           # back teeth finish earlier
                motion = {"0": {"position": (p0 * MM).tolist(), "rotation": quat(R0)},
                          str(settle): {"position": [0, 0, 0], "rotation": [0, 0, 0, 1]}}
                loop = margin_loop(w, t, kind) @ B.T + origin
                tid = f"{arch[0]}{number}"
                ids[(arch, side, pos)] = (tid, B, origin, w, t, h, kind)
                model["teeth"].append({
                    "id": tid, "number": number, "arch": arch, "basis": (basis * MM).tolist(), "motion": motion, "pontic": False,
                    "v": b64(world * MM, "<f4"), "i": b64(tris, "<u4"),
                    "lat": {"frames": [0, STAGES], "v": b64(np.repeat(loop[:, None, :], 2, axis=1) * MM, "<f4")}})
    model["teeth"].sort(key=lambda t: t["number"])

    # attachments: small rounded blocks on the cheek face, shown from stage 1
    n = 0
    for key in [("upper", 1, 2), ("upper", -1, 2), ("upper", 1, 3), ("upper", -1, 3), ("upper", 1, 1), ("upper", -1, 4),
                ("lower", 1, 2), ("lower", -1, 2), ("lower", 1, 3), ("lower", -1, 4), ("lower", 1, 5), ("upper", -1, 5)]:
        tid, B, origin, w, t, h, kind = ids[key]
        tall = key[2] % 2 == 0
        av, at = superellipsoid(1.6 if tall else 3.2, 3.0 if tall else 1.6, 0, 1.1, 0.45, 0.45, 14, 20)   # x, (z), protrusion
        cv, _ = crown(kind, w, t, h)
        face = cv[(np.abs(cv[:, 0]) < 0.6) & (np.abs(cv[:, 2] - 0.45 * h) < 0.6)][:, 1].max()   # cheek surface there
        local = av[:, [0, 2, 1]] + [0, face - 0.35, 0.45 * h]
        world = local @ B.T + origin
        tri = at[:, [0, 2, 1]]                                                   # axis swap flips the winding
        model["attachments"].append({"id": f"a{n}", "parent": tid, "type": "demo", "motion": {}, "visibility": [1, STAGES + 1],
                                     "v": b64(world * MM, "<f4"), "i": b64(tri, "<u4")})
        n += 1

    # a few IPR markers between the lower front teeth
    for a, b in ((("lower", 1, 0), ("lower", -1, 0)), (("lower", 1, 0), ("lower", 1, 1)), (("lower", -1, 0), ("lower", -1, 1))):
        model["iprs"].append({"upperTooth": ids[a][0], "lowerTooth": ids[b][0], "amount": 3 if a[2] == b[2] else 2, "stage": 5})

    os.makedirs(os.path.join(out, "data", "demo"), exist_ok=True)
    with open(os.path.join(out, "data", "demo", "model.json"), "w") as f:
        json.dump(model, f, separators=(",", ":"))
    index = os.path.join(out, "data", "plans.json")
    plans = json.load(open(index)) if os.path.exists(index) else []
    plans = [p for p in plans if p["id"] != "demo"] + [{"id": "demo", "label": "Demo plan (synthetic)", "date": "2000-01-01", "stages": STAGES}]
    with open(index, "w") as f:
        json.dump(sorted(plans, key=lambda p: (p["date"], p["id"])), f, indent=1)
    print(f"demo plan written: {len(model['teeth'])} teeth, {len(model['attachments'])} attachments, {STAGES} stages")


if __name__ == "__main__":
    main(sys.argv[1])
