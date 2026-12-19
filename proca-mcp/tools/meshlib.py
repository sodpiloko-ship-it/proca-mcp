# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import struct, numpy as np


def read_stl(path):
    with open(path, "rb") as f:
        head = f.read(80); n = struct.unpack("<I", f.read(4))[0]
        data = np.frombuffer(f.read(n * 50), dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])
    return data["v"].astype(np.float64).copy()  # (n,3,3) soup


def write_stl(path, tri, header=b"PROCA"):
    tri = np.asarray(tri, dtype=np.float64)
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    nrm = np.cross(b - a, c - a); ln = np.linalg.norm(nrm, axis=1, keepdims=True); ln[ln == 0] = 1
    data = np.zeros(len(tri), dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])
    data["n"] = nrm / ln; data["v"] = tri
    with open(path, "wb") as f:
        f.write(header.ljust(80, b"\0")); f.write(struct.pack("<I", len(tri))); f.write(data.tobytes())


def index_mesh(tri, tol=1e-5):
    """soup -> (V, F) fusionando vértices coincidentes."""
    P = tri.reshape(-1, 3)
    q = np.round(P / tol).astype(np.int64)
    _, idx, inv = np.unique(q, axis=0, return_index=True, return_inverse=True)
    V = P[idx]; F = inv.reshape(-1, 3)
    return V, F


def face_normals(V, F):
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    n = np.cross(b - a, c - a); ln = np.linalg.norm(n, axis=1, keepdims=True); ln[ln == 0] = 1
    return n / ln


def project_png(path, meshes, axis_up, axis_right, title="", colors=None, s=0.3):
    """Proyección ortográfica por puntos (centroides de caras) coloreados por profundidad."""
    import matplotlib; matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(9, 9))
    for k, m in enumerate(meshes):
        C = m.mean(axis=1) if m.ndim == 3 else m
        depth_axis = [i for i in range(3) if i not in (axis_up, axis_right)][0]
        ax.scatter(C[:, axis_right], C[:, axis_up], c=C[:, depth_axis] if colors is None else colors[k], s=s, cmap="viridis", alpha=0.6)
    ax.set_aspect("equal"); ax.set_title(title); ax.set_xlabel("xyz"[axis_right]); ax.set_ylabel("xyz"[axis_up]); ax.grid(True, alpha=0.3)
    fig.savefig(path, dpi=110); plt.close(fig)
