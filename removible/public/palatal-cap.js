// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';
import { improveTriangles } from './palatal-triangulation.js';

// Use a rotation-equivariant separating direction only when every original
// triangle lies on the same oriented sheet. Bounds are checked before repair.
export function capChart(base, faces, checkBudget = () => {}) {
  const normals = faces.map(([a, b, c]) =>
    new THREE.Vector3()
      .subVectors(base[b], base[a])
      .cross(new THREE.Vector3().subVectors(base[c], base[a]))
      .normalize(),
  );
  const axis = new THREE.Vector3();
  for (const n of normals) axis.add(n);
  axis.normalize();
  const delta = new THREE.Vector3();
  for (let it = 0; it < 200; it++) {
    if ((it & 7) === 0) checkBudget();
    let minimum = Infinity,
      extreme;
    for (const n of normals) {
      const d = axis.dot(n);
      if (d < minimum) {
        minimum = d;
        extreme = n;
      }
    }
    delta.subVectors(extreme, axis);
    const t = -axis.dot(delta) / delta.lengthSq();
    if (!(t > 1e-8)) break;
    axis.addScaledVector(delta, Math.min(1, t));
  }
  axis.normalize();
  return normals.every((n) => n.dot(axis) > 0.001) ? axis : null;
}

// Solve the projected signed-area constraints on the cap and its rim. A
// correction lies in the local tangent plane, preserving perpendicular height.
export const adjustCapDirections = (top, base, normals, faces, loops, heights, chart, checkBudget) => {
  const count = top.length;
  const constraints = [];
  const cross = (a, b, c) => new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  // The angular margin covers the final Float32 rounding at scan coordinates.
  const h = heights,
    cone = Math.tan(Math.PI / 6 - Math.PI / 180000);
  function add(a, b, c, direction, target) {
    constraints.push([a, b, c, direction, target]);
  }
  const refScale = 0.25;
  for (const [a, b, c] of faces) {
    const v = cross(base[a], base[b], base[c]);
    const area = v.dot(chart);
    add(
      a,
      b,
      c,
      chart,
      Math.max(
        refScale * area,
        1.5e-6 * Math.max(base[a].distanceTo(base[b]), base[b].distanceTo(base[c]), base[c].distanceTo(base[a])),
      ),
    );
  }
  for (const loop of loops)
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i],
        b = loop[(i + 1) % loop.length],
        e = new THREE.Vector3().subVectors(base[b], base[a]),
        n = normals[a].clone().add(normals[b]).normalize();
      const side = e.clone().cross(n).normalize(),
        m = e.length() * Math.min(h[a], h[b]) * refScale;
      add(a + count, b + count, b, side, m);
      add(a + count, b, a, side, m);
    }
  const pos = (i) => (i < count ? top[i] : base[i - count]);
  const grads = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
    t1 = new THREE.Vector3(),
    t2 = new THREE.Vector3();
  let failures = 0;
  for (let iter = 0; iter < 400; iter++) {
    failures = 0;
    if ((iter & 7) === 0) checkBudget();
    for (let j = 0; j < constraints.length; j++) {
      const [a, b, c, n, minimum] = constraints[iter % 2 ? constraints.length - j - 1 : j],
        p = pos(a),
        q = pos(b),
        r = pos(c);
      const actual = t1.subVectors(q, p).cross(t2.subVectors(r, p)).dot(n),
        delta = minimum - actual;
      if (delta <= 0) continue;
      failures++;
      grads[0].subVectors(q, r).cross(n);
      grads[1].subVectors(r, p).cross(n);
      grads[2].subVectors(p, q).cross(n);
      let sq = 0;
      const vs = [a, b, c];
      for (let k = 0; k < 3; k++) {
        const v = vs[k],
          g = grads[k];
        if (v < count) {
          g.addScaledVector(normals[v], -g.dot(normals[v]));
          sq += g.lengthSq();
        } else g.set(0, 0, 0);
      }
      if (!sq) continue;
      for (let k = 0; k < 3; k++) {
        const v = vs[k];
        if (v >= count) continue;
        top[v].addScaledVector(grads[k], Math.min((0.95 * delta) / sq, 1500));
        const nn = normals[v],
          tangent = t1.subVectors(top[v], base[v]);
        tangent.addScaledVector(nn, -tangent.dot(nn)).clampLength(0, cone * h[v] - 0.0000001);
        top[v].copy(base[v]).addScaledVector(nn, h[v]).add(tangent);
      }
    }
    if (!failures) break;
  }
  for (let i = 0; i < count; i++) {
    const normal = normals[i],
      tangent = t1.subVectors(top[i], base[i]);
    tangent.addScaledVector(normal, -tangent.dot(normal)).clampLength(0, cone * h[i]);
    top[i].copy(base[i]).addScaledVector(normal, h[i]).add(tangent);
  }
  return failures;
};

export function retriangulateCap(P, faces, topologyAxis, checkBudget) {
  // Extend each fold by three rings to obtain an oriented polygonal margin.
  // Triangulate its outer loop and holes, then reinsert all interior pairs.
  const axis = topologyAxis,
    u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(u.dot(axis)) > 0.95) u.set(0, 1, 0);
  u.cross(axis).normalize();
  const v = axis.clone().cross(u);
  const ref = P[0],
    threshold = 1e-13;
  const uv = P.map((p) => new THREE.Vector2(p.clone().sub(ref).dot(u), p.clone().sub(ref).dot(v)));
  const area = (a, b, c) => {
    const A = uv[a],
      B = uv[b],
      C = uv[c];
    return (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x);
  };
  const incident = P.map(() => []);
  faces.forEach((f, i) => f.forEach((id) => incident[id].push(i)));
  let marked = new Set();
  for (let i = 0; i < faces.length; i++) if (area(...faces[i]) <= threshold) marked.add(i);
  if (!marked.size) return { faces, changed: new Set() };

  for (let k = 0; k < 3; k++) {
    const next = new Set(marked);
    for (const f of marked) for (const i of faces[f]) for (const j of incident[i]) next.add(j);
    marked = next;
  }
  const visited = new Set(),
    replacement = [];
  for (const f of marked) {
    if (visited.has(f)) continue;
    checkBudget();
    const list = [f],
      edges = new Map(),
      verts = new Set();
    visited.add(f);
    const key = (a, b) => Math.min(a, b) * P.length + Math.max(a, b);
    for (let z = 0; z < list.length; z++) {
      const j = list[z],
        tri = faces[j];
      for (let k = 0; k < 3; k++) {
        const a = tri[k],
          b = tri[(k + 1) % 3];
        verts.add(a);
        const ek = key(a, b);
        if (edges.has(ek)) edges.delete(ek);
        else edges.set(ek, [a, b]);
        for (const h of incident[a])
          if (marked.has(h) && !visited.has(h) && faces[h].includes(b)) {
            visited.add(h);
            list.push(h);
          }
      }
    }
    const borders = new Map([...edges.values()]);
    if (borders.size !== edges.size)
      throw Error('La tapa del palatino no se puede dividir en regiones continuas.');
    const loops = [];
    while (borders.size) {
      const start = borders.keys().next().value,
        L = [];
      let cur = start;
      do {
        L.push(cur);
        const next = borders.get(cur);
        if (next === undefined) throw Error('La tapa del palatino tiene un borde abierto.');
        borders.delete(cur);
        cur = next;
      } while (cur !== start);
      loops.push(L);
    }
    const signed = (L) => L.reduce((sum, a, i) => sum + uv[a].cross(uv[L[(i + 1) % L.length]]), 0) / 2;
    loops.sort((a, b) => signed(b) - signed(a));
    if (signed(loops[0]) <= 0 || loops.slice(1).some((L) => signed(L) >= 0))
      throw Error('La región de la tapa del palatino es ambigua.');
    const ids = loops.flat(),
      boundary = new Set(ids);
    const raw = THREE.ShapeUtils.triangulateShape(
        loops[0].map((i) => uv[i]),
        loops.slice(1).map((L) => L.map((i) => uv[i])),
      ),
      tri = raw.map((row) => row.map((i) => ids[i]));
    for (const row of tri) if (area(...row) < 0) [row[1], row[2]] = [row[2], row[1]];
    for (const id of verts) {
      if (boundary.has(id)) continue;
      checkBudget();
      let j = -1;
      for (let i = 0; i < tri.length; i++) {
        const [a, b, c] = tri[i];
        if (area(a, b, id) >= -threshold && area(b, c, id) >= -threshold && area(c, a, id) >= -threshold) {
          j = i;
          break;
        }
      }
      if (j < 0) throw Error('Un vértice de la tapa queda fuera de su región proyectada.');
      const [a, b, c] = tri[j];
      tri[j] = [a, b, id];
      tri.push([b, c, id], [c, a, id]);
    }
    const good = improveTriangles(
      uv.map((p) => [p.x, p.y]),
      tri,
    );
    if (good.some((t) => area(...t) <= 0))
      throw Error('No se pudieron orientar las caras de la tapa del palatino.');
    if (good.length !== list.length) throw Error('La tapa del palatino no conserva su topología.');
    for (const triangle of good) replacement.push(triangle);
  }
  return { faces: [...faces.filter((_, i) => !marked.has(i)), ...replacement], changed: marked };
}
