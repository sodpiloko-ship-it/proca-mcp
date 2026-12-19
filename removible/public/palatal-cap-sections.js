// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

const TOLERANCE = 0.00002;
const cross = (a, b, c, d) => a * d - b * c;
const key = (a, b, n) => Math.min(a, b) * n + Math.max(a, b);
const vector = () => new THREE.Vector3();
const average = (points, [a, b, c], weights) =>
  points[a]
    .clone()
    .multiplyScalar(weights[0])
    .addScaledVector(points[b], weights[1])
    .addScaledVector(points[c], weights[2]);
const sample = (bottom, top, normals, face, weights) => {
  const p = average(bottom, face, weights),
    direction = average(top, face, weights).sub(p).normalize(),
    normal = average(normals, face, weights).normalize();
  return { p, direction, alignment: normal.dot(direction) };
};
const treeFor = (points, faces) => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(
      points.flatMap((p) => p.toArray()),
      3,
    ),
  );
  geometry.setIndex(faces.flat());
  return new MeshBVH(geometry, { indirect: true });
};
const measured = (tree, { p, direction, alignment }) => {
  const hit = tree.raycastFirst(new THREE.Ray(p, direction), THREE.DoubleSide);
  return hit ? hit.distance * alignment : null;
};

// Find a genuine, disjoint-face crossing before replacing a previously usable
// upper triangulation. Native publication still requires its normal FULL check.
export function hasCapCrossing(top, faces, base, loops, checkBudget = () => {}) {
  const n = base.length,
    points = [...base, ...top],
    shell = faces.map((f) => f.map((i) => i + n));
  for (const loop of loops)
    for (let j = 0; j < loop.length; j++) {
      const a = loop[j],
        b = loop[(j + 1) % loop.length];
      shell.push([a, b, b + n], [a, b + n, a + n]);
    }
  const tree = treeFor(points, shell);
  let candidates = 0;
  try {
    return tree.bvhcast(tree, new THREE.Matrix4(), {
      intersectsTriangles: (a, b, ia, ib) => {
        if ((++candidates & 8191) === 0) checkBudget();
        const i = tree.resolveTriangleIndex(ia),
          j = tree.resolveTriangleIndex(ib);
        return i < j && !shell[i].some((v) => shell[j].includes(v)) && a.intersectsTriangle(b);
      },
    });
  } finally {
    tree.geometry.dispose();
  }
}

// Build the upper convex hull over ONE projected face with protected section
// sites. Concavity of its height field proves clearance on the entire segment
// between any two sites. Only faces crossed by a deficient section get sites.
function faceRoof(base, sites, uv, points, axis) {
  const [a, b, c] = base,
    A = uv[a],
    B = uv[b],
    C = uv[c];
  const x = B.x - A.x,
    y = B.y - A.y,
    xx = C.x - A.x,
    yy = C.y - A.y,
    det = cross(x, y, xx, yy);
  const coords = new Map([
    [a, [0, 0, 0]],
    [b, [1, 0, 0]],
    [c, [0, 1, 0]],
  ]);
  const origin = points[a],
    ab = points[b].clone().sub(origin).dot(axis),
    ac = points[c].clone().sub(origin).dot(axis);
  let maxLift = 0;
  for (const { id, edge } of sites) {
    const u = uv[id].x - A.x,
      v = uv[id].y - A.y;
    let s = cross(u, v, xx, yy) / det,
      t = cross(x, y, u, v) / det;
    if (edge === 0) t = 0;
    if (edge === 1) t = 1 - s;
    if (edge === 2) s = 0;
    const height = points[id].clone().sub(origin).dot(axis) - ab * s - ac * t;
    coords.set(id, [s, t, height]);
    maxLift = Math.max(height, maxLift);
  }
  if (maxLift < 1e-9) return [base];
  for (const xyz of coords.values()) xyz[2] /= maxLift;
  let roof = [base];
  for (const { id } of sites) {
    const P = coords.get(id),
      horizon = new Map(),
      retained = [];
    for (const row of roof) {
      const [i, j, k] = row,
        I = coords.get(i),
        J = coords.get(j),
        K = coords.get(k);
      const dx = J[0] - I[0],
        dy = J[1] - I[1],
        ex = K[0] - I[0],
        ey = K[1] - I[1],
        du = P[0] - I[0],
        dv = P[1] - I[1];
      const visible =
        cross(dx, dy, ex, ey) * (P[2] - I[2]) -
        cross(du, dv, ex, ey) * (J[2] - I[2]) -
        cross(dx, dy, du, dv) * (K[2] - I[2]);
      if (visible <= 1e-13) {
        retained.push(row);
        continue;
      }
      for (let z = 0; z < 3; z++) {
        const from = row[z],
          to = row[(z + 1) % 3],
          k = key(from, to, points.length);
        if (horizon.has(k)) horizon.delete(k);
        else horizon.set(k, [from, to]);
      }
    }
    for (const [from, to] of horizon.values()) {
      const F = coords.get(from),
        T = coords.get(to);
      if (cross(T[0] - F[0], T[1] - F[1], P[0] - F[0], P[1] - F[1]) > 1e-12) retained.push([from, to, id]);
    }
    roof = retained;
  }
  return roof;
}

export function protectCapSections(
  bottom,
  ideal,
  top,
  sourceFaces,
  capFaces,
  normals,
  heights,
  profile,
  axis,
  checkBudget,
) {
  const U = vector().set(1, 0, 0);
  if (Math.abs(U.dot(axis)) > 0.95) U.set(0, 1, 0);
  U.cross(axis).normalize();
  const V = axis.clone().cross(U).normalize(),
    project = (p) => new THREE.Vector2(p.dot(U), p.dot(V));
  const original = treeFor(ideal, sourceFaces);
  const sorted = (f) => [...f].sort((a, b) => a - b).join('/');
  const kept = new Set(capFaces.map(sorted));
  // Raycast four barycentric sections per contact triangle. All four must
  // meet the ramp floor. A retriangulated centroid must also retain its
  // former observed section up to the requested body thickness.
  const samples = [],
    weights = [
      [1 / 3, 1 / 3, 1 / 3],
      [0.5, 0.25, 0.25],
      [0.25, 0.5, 0.25],
      [0.25, 0.25, 0.5],
    ];
  for (const f of sourceFaces) {
    if ((samples.length & 4095) === 0) checkBudget();
    const changed = !kept.has(sorted(f));
    for (const w of weights) {
      const probe = sample(bottom, top, normals, f, w),
        desired = f.reduce((s, id, k) => s + heights[id] * w[k], 0);
      const compareProfile = changed && w === weights[0];
      const previous = compareProfile ? measured(original, sample(bottom, ideal, normals, f, w)) : desired;
      const goal = compareProfile
        ? Math.max(profile.edgeThickness, Math.min(profile.thickness, desired, previous ?? desired))
        : profile.edgeThickness;
      samples.push({ ...probe, goal, desired, changed: compareProfile });
    }
  }
  original.geometry.dispose();
  const originalCount = top.length;
  let profileValues = heights.slice();
  let faces = capFaces;
  for (let pass = 0; pass <= 3; pass++) {
    checkBudget();
    const current = treeFor(top, faces),
      needed = [];
    let minimum = Infinity,
      maxDeficit = 0;
    try {
      for (const [index, p] of samples.entries()) {
        if ((index & 4095) === 0) checkBudget();
        const depth = measured(current, p);
        if (depth === null) {
          needed.push(p);
          continue;
        }
        minimum = Math.min(minimum, depth);
        if (p.changed) maxDeficit = Math.max(maxDeficit, p.goal - depth);
        if ((p.changed && p.goal - depth > TOLERANCE) || depth < profile.edgeThickness - 0.000002) needed.push(p);
      }
    } finally {
      current.geometry.dispose();
    }
    if (!needed.length)
      return {
        top,
        faces,
        profileValues,
        stats: {
          checkedSections: samples.length,
          minSectionMm: minimum,
          maxProtectedDeficitMm: maxDeficit,
          addedCapVertices: top.length - originalCount,
        },
      };
    if (pass === 3 || needed.length * faces.length > 25000000)
      throw Error('No se pudo certificar el perfil de grosor de la tapa local del palatino.');
    const uv = top.map(project),
      edges = new Map(),
      inside = new Map(),
      points = top.slice();
    for (const [a, b, c] of faces)
      for (const [i, j] of [
        [a, b],
        [b, c],
        [c, a],
      ]) {
        const k = key(i, j, top.length);
        if (!edges.has(k)) edges.set(k, { a: i, b: j, sites: [] });
      }
    const attributes = profileValues.slice();
    function site(ids, pos, value) {
      if (ids.some((i) => points[i].distanceToSquared(pos) < 1e-10)) return;
      if (points.length - originalCount > 16000) throw Error('La tapa excede el presupuesto de muestras locales.');
      ids.push(points.length);
      points.push(pos);
      uv.push(project(pos));
      attributes.push(value);
    }
    for (const p of needed) {
      checkBudget();
      // Intersect the entire projected ray segment, including its endpoint.
      // A nearer facet can obstruct it before the originally paired triangle.
      const height = Math.max(profile.edgeThickness + 0.0015, Math.min(p.desired, p.goal) + 0.0005);
      const end = p.p.clone().addScaledVector(p.direction, height / p.alignment),
        L = project(p.p),
        R = project(end),
        rx = R.x - L.x,
        ry = R.y - L.y;
      for (const e of edges.values()) {
        const A = uv[e.a],
          B = uv[e.b],
          ex = B.x - A.x,
          ey = B.y - A.y,
          det = cross(rx, ry, ex, ey);
        if (Math.abs(det) < 1e-13) continue;
        const dx = A.x - L.x,
          dy = A.y - L.y,
          t = cross(dx, dy, ex, ey) / det,
          s = cross(dx, dy, rx, ry) / det;
        if (t <= 0 || t >= 1 || s <= 1e-8 || s >= 1 - 1e-8) continue;
        const old = top[e.a].clone().lerp(top[e.b], s),
          target = p.p.clone().lerp(end, t),
          lift = target.sub(old).dot(axis);
        if (lift > 8e-6) {
          site(
            e.sites,
            old.addScaledVector(axis, lift + 0.003),
            (1 - s) * profileValues[e.a] + s * profileValues[e.b],
          );
        }
      }
      for (let i = 0; i < faces.length; i++) {
        const [a, b, c] = faces[i],
          A = uv[a],
          B = uv[b],
          C = uv[c];
        if (
          R.x < Math.min(A.x, B.x, C.x) ||
          R.x > Math.max(A.x, B.x, C.x) ||
          R.y < Math.min(A.y, B.y, C.y) ||
          R.y > Math.max(A.y, B.y, C.y)
        )
          continue;
        const bx = B.x - A.x,
          by = B.y - A.y,
          cx = C.x - A.x,
          cy = C.y - A.y,
          dx = R.x - A.x,
          dy = R.y - A.y,
          det = cross(bx, by, cx, cy);
        const s = cross(dx, dy, cx, cy) / det,
          t = cross(bx, by, dx, dy) / det;
        if (Math.min(s, t, 1 - s - t) <= 1e-8) continue;
        const prev = top[a]
          .clone()
          .multiplyScalar(1 - s - t)
          .addScaledVector(top[b], s)
          .addScaledVector(top[c], t);
        if (end.clone().sub(prev).dot(axis) > 8e-6) {
          if (!inside.has(i)) inside.set(i, []);
          site(
            inside.get(i),
            end.clone().addScaledVector(axis, 0.003),
            (1 - s - t) * profileValues[a] + s * profileValues[b] + t * profileValues[c],
          );
        }
      }
    }
    const repaired = [];
    for (let f = 0; f < faces.length; f++) {
      const row = faces[f],
        sites = [];
      for (let k = 0; k < 3; k++)
        for (const id of edges.get(key(row[k], row[(k + 1) % 3], top.length)).sites) sites.push({ id, edge: k });
      for (const id of inside.get(f) || []) sites.push({ id, edge: -1 });
      if (sites.length) repaired.push(...faceRoof(row, sites, uv, points, axis));
      else repaired.push(row);
    }
    const used = new Set(repaired.flat()),
      map = new Map();
    if ([...Array(originalCount).keys()].some((i) => !used.has(i)))
      throw Error('La tapa ya no contiene todos los vértices pareados del palatino.');
    top = points.filter((_, id) => {
      if (!used.has(id)) return false;
      map.set(id, map.size);
      return true;
    });
    profileValues = attributes.filter((_, id) => used.has(id));
    faces = repaired.map((row) => row.map((id) => map.get(id)));
  }
}
