"""Convert an Align WCC treatment package (zip of OpenCTM + JSON) into a plan the viewer can show:
<out_dir>/data/<plan>/model.json, an entry in <out_dir>/data/plans.json, and STL exports per arch
for the first and last stage in <out_dir>/exports/<plan>/.

usage: python3 convert.py <case.wcc> <out_dir> [plan-name] [label]

The plan name defaults to the date the package was exported (e.g. 2026-02-03); converting a
package with the same name again replaces that plan, any other name is added next to it.
"""
import datetime
import base64
import json
import os
import struct
import sys
import zipfile

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ctm  # noqa: E402


def b64(arr):
    return base64.b64encode(np.ascontiguousarray(arr).tobytes()).decode()


def quat_mat(q):
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


def slerp(a, b, t):
    a, b = np.array(a, float), np.array(b, float)
    d = np.dot(a, b)
    if d < 0:
        b, d = -b, -d
    if d > 0.9995:
        r = a + t * (b - a)
        return r / np.linalg.norm(r)
    th = np.arccos(d)
    return (np.sin((1 - t) * th) * a + np.sin(t * th) * b) / np.sin(th)


def pose_at(motion, stage):
    """Interpolate a {stage: {position, rotation}} keyframe dict."""
    keys = sorted(int(k) for k in motion)
    if not keys:
        return np.zeros(3), np.array([0, 0, 0, 1.0])
    if stage <= keys[0]:
        k = motion[str(keys[0])]
        return np.array(k["position"]), np.array(k["rotation"])
    if stage >= keys[-1]:
        k = motion[str(keys[-1])]
        return np.array(k["position"]), np.array(k["rotation"])
    for a, b in zip(keys, keys[1:]):
        if a <= stage <= b:
            t = (stage - a) / (b - a)
            ka, kb = motion[str(a)], motion[str(b)]
            p = (1 - t) * np.array(ka["position"]) + t * np.array(kb["position"])
            return p, slerp(ka["rotation"], kb["rotation"], t)


def write_stl(path, tris):
    with open(path, "wb") as f:
        f.write(b"aligner-plan-viewer export".ljust(80, b"\0"))
        f.write(struct.pack("<I", len(tris)))
        for t in tris:
            n = np.cross(t[1] - t[0], t[2] - t[0])
            ln = np.linalg.norm(n)
            n = n / ln if ln else n
            f.write(struct.pack("<12fH", *n, *t[0], *t[1], *t[2], 0))


def main(src, out, name=None, label=None):
    z = zipfile.ZipFile(src)
    date = datetime.date(*max(i.date_time for i in z.infolist())[:3])
    name = name or date.isoformat()
    if not name.replace("-", "").replace("_", "").isalnum():
        sys.exit("plan name may only contain letters, digits, - and _")
    label = label or f"Plan {date.day} {date:%b %Y}"
    J = lambda n: json.loads(z.read(n))  # noqa: E731
    mesh = lambda n: ctm.read(z.read(n))[:2]  # noqa: E731

    teeth = J("teeth.json")
    jaws = J("jaws.json")[0]
    upper_id, lower_id = jaws["upper"]["id"], jaws["lower"]["id"]
    stages = J("staging.json")
    n_stages = max(max((max(map(int, t["motion"])) for t in teeth)), 0)
    names = set(z.namelist())

    model = {"stages": n_stages, "teeth": [], "attachments": [], "ramps": [],
             "jaw": {arch: {"motion": jaws[arch].get("motion", {}), "basis": jaws[arch].get("basis", [0, 0, 0]),
                            "gingivaPlane": jaws[arch].get("gingivaPlane"),
                            "articulator": jaws[arch].get("extensions", {}).get("articulator", {}).get("motion", {})}
                     for arch in ("upper", "lower")},
             "info": {"upperJaw": upper_id, "lowerJaw": lower_id}}

    # gum-line control points: 10 per tooth per stage, tooth-local, stored point-major
    lats, lat_verts = {}, None
    if "gingiva.ctm" in names and "gingiva.json" in names:
        lat_verts = mesh("gingiva.ctm")[0]
        lats = {l["Lat"]["parent"]: l["Lat"] for l in J("gingiva.json")["Lats"] if "Lat" in l}

    tooth_by_id = {}
    for t in teeth:
        fn = f"Tooth-{t['id']}.ctm"
        if fn not in names:
            continue
        v, i = mesh(fn)
        arch = "upper" if t["parent"] == upper_id else "lower"
        tooth_by_id[t["id"]] = dict(t, arch=arch, verts=v, idx=i)
        model["teeth"].append({
            "id": t["id"], "number": t["number"], "arch": arch, "basis": t["basis"],
            "motion": t["motion"], "pontic": t.get("isPontic", False),
            "v": b64(v.astype("<f4")), "i": b64(i.astype("<u4")),
        })
        lat = lats.get(t["id"])
        if lat and not t.get("isPontic"):
            n = len(lat["frames"])
            pts = lat_verts[lat["vert"]:lat["vert"] + 10 * n].reshape(10, n, 3)
            model["teeth"][-1]["lat"] = {"frames": lat["frames"], "v": b64(pts.astype("<f4"))}

    for a in J("attachments.json"):
        for side in ("AttachmentTop", "AttachmentBottom"):
            fn = f"Attachment-{a['id']}-{side}.ctm"
            if fn in names and a["parent"] in tooth_by_id:
                v, i = mesh(fn)
                model["attachments"].append({
                    "id": a["id"], "parent": a["parent"], "type": a.get("type"), "motion": a.get("motion", {}),
                    "visibility": a.get("visibility"), "v": b64(v.astype("<f4")), "i": b64(i.astype("<u4"))})

    index = J("ctm-index.json")
    for r in J("biteRamps.json") if "biteRamps.json" in names else []:
        frames = index.get(r["id"], {}).get("frames", [])
        meshes = {}
        for s, fn in enumerate(frames):
            if fn and fn in names:
                v, i = mesh(fn)
                meshes[s] = {"v": b64(v.astype("<f4")), "i": b64(i.astype("<u4"))}
        model["ramps"].append({"id": r["id"], "parent": r.get("parent"), "motion": r["motion"], "frames": meshes,
                               "visibility": r.get("visibility")})

    model["iprs"] = J("intervals.json").get("iprs", []) if "intervals.json" in names else []

    info = J("info.json")
    model["meta"] = {k: info[k] for k in ("BiteClass", "BiteInfo") if k in info}
    model["meta"]["stagesPerTooth"] = stages.get("teeth_movement_stages")

    os.makedirs(os.path.join(out, "data", name), exist_ok=True)
    with open(os.path.join(out, "data", name, "model.json"), "w") as f:
        json.dump(model, f, separators=(",", ":"))
    index = os.path.join(out, "data", "plans.json")
    plans = json.load(open(index)) if os.path.exists(index) else []
    plans = [p for p in plans if p["id"] != name] + [{"id": name, "label": label, "date": date.isoformat(), "stages": n_stages}]
    with open(index, "w") as f:
        json.dump(sorted(plans, key=lambda p: (p["date"], p["id"])), f, indent=1)

    # STL exports (metres -> millimetres), per arch, first and final stage
    exp = os.path.join(out, "exports", name)
    os.makedirs(exp, exist_ok=True)
    for stage in (0, n_stages):
        for arch in ("upper", "lower"):
            tris = []
            for t in tooth_by_id.values():
                if t["arch"] != arch:
                    continue
                p, q = pose_at(t["motion"], stage)
                R, b = quat_mat(q), np.array(t["basis"])
                w = (t["verts"] - b) @ R.T + b + p
                jaw = model["jaw"][arch]
                if jaw["articulator"]:  # inner: per-stage jaw articulation (about origin)
                    jp, jq = pose_at(jaw["articulator"], stage)
                    w = w @ quat_mat(jq).T + jp
                if jaw["motion"]:  # outer: jaw placement, rotated about the jaw basis
                    jp, jq = pose_at(jaw["motion"], stage)
                    jb = np.array(jaw["basis"])
                    w = (w - jb) @ quat_mat(jq).T + jb + jp
                tris.append(w[t["idx"]])
            if tris:
                write_stl(os.path.join(exp, f"{arch}_stage{stage:02d}.stl"), np.concatenate(tris) * 1000.0)
    print(f"plan={name} ({label}) stages={n_stages} teeth={len(model['teeth'])} attachments={len(model['attachments'])} "
          f"ramps={len(model['ramps'])} gum control sets={sum('lat' in t for t in model['teeth'])}")


if __name__ == "__main__":
    main(*sys.argv[1:5])
