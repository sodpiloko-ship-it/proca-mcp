# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""3Shape DCM (HPS, esquema CE) -> STL binario.
Port en Python del decodificador de Open3SDCM (Boost Software License).
Uso: python -I dcm2stl.py entrada.dcm salida.stl
"""
import base64, hashlib, struct, sys, zlib
import xml.etree.ElementTree as ET
import numpy as np
from cryptography.hazmat.decrepit.ciphers.algorithms import Blowfish
from cryptography.hazmat.primitives.ciphers import Cipher, modes


def ce_key(props):
    key = bytearray(base64.b64decode("YcVXxg16HMEjV0yKbgMRSQ=="))
    key = bytes(b ^ 0x55 for b in key)
    ekid = props.get("EKID", "1")
    pll = props.get("PackageLockList", "")
    if ekid == "1" and pll:
        items = sorted({s for s in pll.split(";") if s})
        canonical = "".join(i + ";" for i in items)
        key += hashlib.md5(canonical.encode()).hexdigest().upper().encode()
    return key


def swap_words(buf: bytes) -> bytes:
    a = np.frombuffer(buf, dtype=">u4").astype("<u4")  # invierte cada palabra de 4 bytes
    return a.tobytes()


def decrypt_ce(data: bytes, props, truncate):
    if len(data) % 8:
        data += b"\0" * (8 - len(data) % 8)
    data = swap_words(data)
    dec = Cipher(Blowfish(ce_key(props)), modes.ECB()).decryptor()
    out = dec.update(data) + dec.finalize()
    out = swap_words(out)
    return out[:truncate] if truncate else out


def decode_facets(raw: bytes, expected: int, use32: bool):
    tris = []
    edges = []          # lista de (start, end)
    cur = 0
    gptr = 0
    off = 0
    n = len(raw)
    fmt, w = ("<I", 4) if use32 else ("<H", 2)

    def read_idx():
        nonlocal off
        v = struct.unpack_from(fmt, raw, off)[0]; off += w; return v

    def read32():
        nonlocal off
        v = struct.unpack_from("<I", raw, off)[0]; off += 4; return v

    def advance(k=1):
        nonlocal cur
        if edges: cur = (cur + k) % len(edges)

    def restart(v0, v1, v2):
        nonlocal edges, cur
        tris.append((v0, v1, v2)); edges = [(v0, v1), (v1, v2), (v2, v0)]; cur = 0

    def extend(v):
        if not edges: return
        s, e = edges[cur]
        tris.append((v, e, s))
        edges[cur:cur + 1] = [(s, v), (v, e)]

    def prev_op():
        nonlocal cur
        if len(edges) < 2: return
        m = len(edges); p = (cur + m - 1) % m; c = cur
        ps, pe = edges[p]; cs, ce_ = edges[c]
        tris.append((cs, ps, ce_))
        hi, lo = max(c, p), min(c, p)
        del edges[hi]; del edges[lo]; edges.insert(lo, (ps, ce_))
        cur = (lo + 1) % len(edges)

    def next_op():
        nonlocal cur
        if len(edges) < 2: return
        c = cur; nx = (c + 1) % len(edges)
        cs, ce_ = edges[c]; ns, ne = edges[nx]
        tris.append((cs, ne, ce_))
        hi, lo = max(c, nx), min(c, nx)
        del edges[hi]; del edges[lo]; edges.insert(lo, (cs, ne))
        cur = (lo + 1) % len(edges)

    def remove_op():
        nonlocal cur
        if not edges: return
        m = len(edges); p = (cur + m - 1) % m; c = cur
        ps, pe = edges[p]; cs, ce_ = edges[c]
        if ps == ce_ and m > 2:
            hi, lo = max(c, p), min(c, p)
            del edges[hi]; del edges[lo]
            if edges:
                np_ = (lo + len(edges) - 1) % len(edges); nc = lo % len(edges)
                edges[np_] = (edges[np_][0], edges[nc][0]); cur = nc
            else:
                cur = 0
        else:
            edges[p] = (ps, ce_); del edges[c]
            cur = 0 if not edges else c % len(edges)

    while off < n:
        if expected and (len(tris) > expected + expected // 10 or len(edges) > expected // 4 + 1000):
            break
        op = raw[off] & 0x0F; off += 1
        if op == 0: extend(gptr); gptr += 1; advance(2)
        elif op == 1: prev_op()
        elif op == 2: next_op()
        elif op == 3: advance(1)
        elif op == 4: restart(gptr, gptr + 1, gptr + 2); gptr += 3
        elif op == 5:
            if off + 3 * w > n: break
            restart(read_idx(), read_idx(), read_idx())
        elif op == 6:
            if off + 12 > n: break
            restart(read32(), read32(), read32())
        elif op == 7:
            if off + w > n: break
            extend(read_idx()); advance(2)
        elif op == 8:
            if off + 4 > n: break
            extend(read32()); advance(2)
        elif op == 9: remove_op()
        elif op == 10: gptr += 1
    return tris


def parse(path):
    root = ET.parse(path).getroot()
    props = {p.get("name"): p.get("value") for p in root.iter("Property")}
    schema = root.findtext(".//Schema", "").strip()
    bd = root.find(".//Binary_data")
    facets = bd.find(".//Facets"); verts = bd.find(".//Vertices")
    fcount = int(facets.get("facet_count")); vcount = int(verts.get("vertex_count"))
    vraw = base64.b64decode("".join(verts.text.split()))
    if schema == "CE":
        vraw = decrypt_ce(vraw, props, vcount * 12)
        cv = verts.get("check_value")
        if cv:
            adler = zlib.adler32(vraw) & 0xFFFFFFFF
            swapped = struct.unpack("<I", struct.pack(">I", adler))[0]
            print(f"check_value esperado {cv}, calculado {swapped} ->", "OK" if int(cv) == swapped else "MISMATCH")
    V = np.frombuffer(vraw[: vcount * 12], dtype="<f4").reshape(-1, 3).copy()
    fraw = base64.b64decode("".join(facets.text.split()))
    tris = decode_facets(fraw, fcount, False)
    mode = "16-bit"
    if len(tris) != fcount:
        tris32 = decode_facets(fraw, fcount, True)
        if len(tris32) == fcount or abs(len(tris32) - fcount) < abs(len(tris) - fcount):
            tris, mode = tris32, "32-bit"
    F = np.asarray(tris, dtype=np.int64)
    print(f"schema={schema} vertices={vcount} facets esperadas={fcount} decodificadas={len(F)} ({mode})")
    return V, F, props


def write_stl(path, V, F, header=b"PROCA dcm2stl"):
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    nrm = np.cross(b - a, c - a)
    ln = np.linalg.norm(nrm, axis=1, keepdims=True); ln[ln == 0] = 1
    nrm = nrm / ln
    data = np.zeros(len(F), dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("attr", "<u2")])
    data["n"] = nrm; data["v"][:, 0] = a; data["v"][:, 1] = b; data["v"][:, 2] = c
    with open(path, "wb") as f:
        f.write(header.ljust(80, b"\0")); f.write(struct.pack("<I", len(F))); f.write(data.tobytes())


if __name__ == "__main__":
    src, dst = sys.argv[1], sys.argv[2]
    V, F, props = parse(src)
    bad = (F < 0) | (F >= len(V))
    print("indices fuera de rango:", int(bad.sum()))
    F = F[~bad.any(axis=1)]
    print("bbox min", V.min(0).round(2), "max", V.max(0).round(2))
    write_stl(dst, V, F)
    print("escrito", dst, "triangulos", len(F))
