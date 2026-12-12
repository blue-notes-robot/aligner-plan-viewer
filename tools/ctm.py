"""Minimal OpenCTM reader (RAW / MG1 / MG2), enough for Align WCC packages."""
import lzma
import struct

import numpy as np


class Reader:
    def __init__(self, data: bytes):
        self.b = data
        self.p = 0

    def u32(self):
        v = struct.unpack_from("<I", self.b, self.p)[0]
        self.p += 4
        return v

    def f32(self, n=1):
        v = struct.unpack_from("<%df" % n, self.b, self.p)
        self.p += 4 * n
        return v if n > 1 else v[0]

    def tag(self, expect=None):
        t = self.b[self.p:self.p + 4]
        self.p += 4
        if expect and t != expect.encode():
            raise ValueError(f"expected {expect}, got {t!r} at {self.p - 4}")
        return t

    def string(self):
        n = self.u32()
        s = self.b[self.p:self.p + n].decode("utf-8", "replace")
        self.p += n
        return s

    def lzma_block(self, out_size):
        packed = self.u32()
        props = self.b[self.p:self.p + 5]
        self.p += 5
        payload = self.b[self.p:self.p + packed]
        self.p += packed
        alone = props + struct.pack("<Q", out_size) + payload
        raw = lzma.decompress(alone, format=lzma.FORMAT_ALONE)
        if len(raw) != out_size:
            raise ValueError("bad LZMA size")
        return np.frombuffer(raw, dtype=np.uint8)

    def packed_ints(self, count, size, signed):
        raw = self.lzma_block(count * size * 4).reshape(4, size, count)
        # byte planes: plane 0 = most significant byte; [plane, component, element]
        v = (raw[0].astype(np.uint32) << 24) | (raw[1].astype(np.uint32) << 16) | \
            (raw[2].astype(np.uint32) << 8) | raw[3].astype(np.uint32)
        v = v.T.copy()  # -> [element, component]
        if signed:
            v = v.astype(np.int64)
            v = np.where(v & 1, -((v + 1) >> 1), v >> 1)
        return v

    def packed_floats(self, count, size):
        raw = self.lzma_block(count * size * 4).reshape(4, size, count)
        le = np.stack([raw[3], raw[2], raw[1], raw[0]], axis=-1)  # little-endian bytes
        return le.reshape(size, count, 4).copy().view("<f4").reshape(size, count).T


def _restore_indices(idx):
    idx = idx.astype(np.uint32).copy()
    with np.errstate(over="ignore"):
        for i in range(len(idx)):
            if i:
                idx[i, 0] += idx[i - 1, 0]
            idx[i, 2] += idx[i, 0]
            if i and idx[i, 0] == idx[i - 1, 0]:
                idx[i, 1] += idx[i - 1, 1]
            else:
                idx[i, 1] += idx[i, 0]
    return idx


def read(data: bytes):
    r = Reader(data)
    r.tag("OCTM")
    version = r.u32()
    method = r.tag()
    nv, nt, nuv, nattr, flags = (r.u32() for _ in range(5))
    comment = r.string()
    if version != 5:
        raise ValueError(f"unsupported version {version}")

    if method == b"RAW\0":
        r.tag("INDX"); idx = np.frombuffer(r.b, "<u4", nt * 3, r.p).reshape(nt, 3); r.p += nt * 12
        r.tag("VERT"); verts = np.frombuffer(r.b, "<f4", nv * 3, r.p).reshape(nv, 3); r.p += nv * 12
        return verts.astype(np.float32), idx.astype(np.uint32), comment

    if method == b"MG1\0":
        r.tag("INDX"); idx = _restore_indices_mg1(r.packed_ints(nt, 3, False))
        r.tag("VERT"); verts = r.packed_floats(nv, 3)  # MG1 stores verts as plain packed floats
        return verts.astype(np.float32), idx, comment

    if method != b"MG2\0":
        raise ValueError(f"unsupported method {method!r}")

    r.tag("MG2H")
    vprec = r.f32()
    _nprec = r.f32()
    lo = np.array(r.f32(3), dtype=np.float64)
    hi = np.array(r.f32(3), dtype=np.float64)
    div = np.array([r.u32(), r.u32(), r.u32()], dtype=np.int64)

    r.tag("VERT")
    iv = r.packed_ints(nv, 3, False).astype(np.uint32).view(np.int32).astype(np.int64)
    r.tag("GIDX")
    gidx = np.cumsum(r.packed_ints(nv, 1, False)[:, 0].astype(np.uint32).view(np.int32).astype(np.int64))
    r.tag("INDX")
    idx = _restore_indices(r.packed_ints(nt, 3, False))

    size = (hi - lo) / div
    z = gidx // (div[0] * div[1])
    rem = gidx - z * div[0] * div[1]
    y = rem // div[0]
    x = rem - y * div[0]
    origin = lo + np.stack([x, y, z], axis=1) * size

    dx = iv[:, 0].copy()
    for i in range(1, nv):  # delta-x is cumulative within the same grid cell
        if gidx[i] == gidx[i - 1]:
            dx[i] += dx[i - 1]
    verts = np.empty((nv, 3), dtype=np.float64)
    verts[:, 0] = vprec * dx + origin[:, 0]
    verts[:, 1] = vprec * iv[:, 1] + origin[:, 1]
    verts[:, 2] = vprec * iv[:, 2] + origin[:, 2]
    # normals / uv / attrs follow but are not needed (viewer recomputes normals)
    return verts.astype(np.float32), idx.astype(np.uint32), comment, (lo, hi)


def _restore_indices_mg1(idx):
    return _restore_indices(idx)
