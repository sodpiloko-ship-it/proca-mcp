# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Añade dos topes tisulares a los extremos distales de las mallas retentivas de un PPR.
Trabaja en el marco oclusal (y = vertical, tejido hacia +y). Lee out/R_occ.npy y out/M_occ.npy.
"""
import sys, json, numpy as np, trimesh
sys.path.insert(0, "tools")
from meshlib import index_mesh

LARGO = 2.5      # mm a lo largo del eje de la malla
ANCHO = 2.5      # mm transversal
EMBEBIDO = 0.4   # mm por debajo de la cara oclusal de la malla
PENETRA = 0.05   # mm dentro del modelo (contacto asegurado)
RES = 0.25       # paso de la rejilla

Ro = np.load("out/R_occ.npy"); Mo = np.load("out/M_occ.npy")
V, F = index_mesh(Ro); Vm, Fm = index_mesh(Mo)
rpd = trimesh.Trimesh(V, F, process=False); modelo = trimesh.Trimesh(Vm, Fm, process=False)
print("RPD watertight", rpd.is_watertight, "modelo watertight", modelo.is_watertight)
ray_r = trimesh.ray.ray_triangle.RayMeshIntersector(rpd)
ray_m = trimesh.ray.ray_triangle.RayMeshIntersector(modelo)


def first_hit(inter, origins, direction):
    """Primer impacto a lo largo de direction (unitaria) desde cada origen; NaN si no hay."""
    dirs = np.tile(direction, (len(origins), 1))
    locs, idx_ray, _ = inter.intersects_location(origins, dirs, multiple_hits=True)
    out = np.full(len(origins), np.nan)
    if len(locs):
        t = ((locs - origins[idx_ray]) * direction).sum(1)
        for r in np.unique(idx_ray):
            m = idx_ray == r
            out[r] = t[m].min()
    return out


def tope(side_sel, nombre):
    P = V[side_sel]
    end = P[np.argmin(P[:, 2])]
    reg = P[P[:, 2] < end[2] + 6]
    c = reg.mean(0)
    w, vec = np.linalg.eigh(np.cov((reg - c).T))
    d = vec[:, -1].copy(); d[1] = 0; d /= np.linalg.norm(d)
    if np.dot(d, end - c) < 0: d = -d          # d apunta a distal
    t = np.array([-d[2], 0.0, d[0]])           # transversal, horizontal
    # extremo real a lo largo de d y centro transversal de los últimos 2.5 mm
    s = (reg - end) @ d
    cap = reg[s > -LARGO]
    u_end = 0.0
    v_c = ((cap - end) @ t).mean()
    print(f"[{nombre}] extremo {end.round(2)} eje distal {d.round(3)} centro transversal {v_c:.2f}")
    # rejilla de la huella en coordenadas (u a lo largo de d, v transversal)
    us = np.arange(-LARGO - 0.1, u_end - 0.1 + 1e-9, RES)
    vs = np.arange(v_c - ANCHO / 2, v_c + ANCHO / 2 + 1e-9, RES)
    U, Vv = np.meshgrid(us, vs, indexing="ij")
    XZ = end[None, :] + U[..., None] * d + Vv[..., None] * t     # y se sobrescribe
    orig = XZ.reshape(-1, 3).copy(); orig[:, 1] = -50.0          # muy por encima (oclusal)
    top_hit = first_hit(ray_r, orig, np.array([0, 1.0, 0]))      # cara oclusal de la malla
    y_top_surf = -50.0 + top_hit
    tej = first_hit(ray_m, orig, np.array([0, 1.0, 0]))          # primera cara del modelo (reborde)
    y_tej = -50.0 + tej
    ok = ~np.isnan(y_top_surf)
    print(f"   columnas {len(orig)}, con malla encima {int(ok.sum())}, tejido y [{np.nanmin(y_tej):.2f},{np.nanmax(y_tej):.2f}]")
    # tapa: sigue la cara oclusal de la malla, embebida; donde no hay malla, interpola con la media
    y_top = np.where(ok, y_top_surf, np.nan)
    y_top = np.where(np.isnan(y_top), np.nanmean(y_top), y_top) + EMBEBIDO
    y_bot = y_tej + PENETRA
    assert not np.isnan(y_bot).any(), "tejido sin impacto bajo la huella"
    assert (y_bot > y_top).all(), "la tapa queda por debajo del tejido"
    alivio = (y_tej - (y_top_surf if ok.all() else y_top)).reshape(U.shape)
    print(f"   altura del tope (tapa->tejido) min {np.min(y_bot - y_top):.2f} max {np.max(y_bot - y_top):.2f} mm")
    # construir sólido tipo campo de alturas
    ni, nj = U.shape
    Ptop = XZ.reshape(-1, 3).copy(); Ptop[:, 1] = y_top
    Pbot = XZ.reshape(-1, 3).copy(); Pbot[:, 1] = y_bot
    verts = np.vstack([Ptop, Pbot]); nb = len(Ptop)
    faces = []
    idx = lambda i, j: i * nj + j
    for i in range(ni - 1):
        for j in range(nj - 1):
            a, b, c2, d2 = idx(i, j), idx(i + 1, j), idx(i + 1, j + 1), idx(i, j + 1)
            faces += [[a, b, c2], [a, c2, d2]]                      # tapa (normal -y)
            faces += [[nb + a, nb + c2, nb + b], [nb + a, nb + d2, nb + c2]]  # fondo
    # paredes
    ring = [idx(0, j) for j in range(nj)] + [idx(i, nj - 1) for i in range(1, ni)] + \
           [idx(ni - 1, j) for j in range(nj - 2, -1, -1)] + [idx(i, 0) for i in range(ni - 2, 0, -1)]
    for k in range(len(ring)):
        a, b = ring[k], ring[(k + 1) % len(ring)]
        faces += [[a, nb + b, b], [a, nb + a, nb + b]]
    bloque = trimesh.Trimesh(verts, np.array(faces), process=True)
    bloque.fix_normals()
    print(f"   bloque watertight {bloque.is_watertight} volumen {bloque.volume:.2f} mm3")
    return bloque, dict(nombre=nombre, extremo=end.round(3).tolist(), eje=d.round(3).tolist(),
                        huella_mm=[LARGO, ANCHO], altura_mm=[float(np.min(y_bot - y_top)), float(np.max(y_bot - y_top))],
                        volumen_mm3=float(bloque.volume))


b1, i1 = tope(V[:, 0] < 0, "izquierdo (x<0)")
b2, i2 = tope(V[:, 0] > 0, "derecho (x>0)")
res = trimesh.boolean.union([rpd, b1, b2], engine="manifold")
print("union: watertight", res.is_watertight, "caras", len(res.faces), "volumen", round(res.volume, 2), "RPD original", round(rpd.volume, 2))
assert res.is_watertight
np.save("out/topes_occ.npy", np.vstack([b1.triangles, b2.triangles]))
res.export("out/rpd_topes_occ.stl")
json.dump([i1, i2], open("out/topes_info.json", "w"), indent=1)
