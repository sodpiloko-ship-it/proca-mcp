// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three'
import { validateIntersections } from '../../../../harness/studio/modulos/geometry-validator'

export interface FillResult {
  filled: number
  skipped: number
}

/** Geometric ear clipping when coordinates are supplied. Keeps boundary vertices
 * fixed, reverses the directed boundary, and validates the candidate before append.
 * The legacy two-argument adapter remains for Limpieza, whose caller is outside
 * RF4b's authorized write-set. It is NOT a geometric certificate (RF4b #2.0).
 */
export function triangulateLoopZipper(loop: number[], out: number[], positions?: ArrayLike<number>): void {
  if (new Set(loop).size !== loop.length || loop.length < 3) throw new Error('El lazo contiene vertices repetidos o insuficientes.')
  if (positions) {
    const points = loop.map(v => new THREE.Vector3().fromArray(positions as number[], v * 3))
    const normal = new THREE.Vector3()
    for (let i = 0; i < points.length; i++) normal.add(points[i].clone().cross(points[(i + 1) % points.length]))
    if (normal.lengthSq() < 1e-20) throw new Error('El lazo no tiene un plano de triangulacion valido.')
    normal.normalize()
    const u = points[1].clone().sub(points[0]).normalize(), v = normal.clone().cross(u).normalize()
    const projected = points.map(p => { const d = p.clone().sub(points[0]); return new THREE.Vector2(d.dot(u), d.dot(v)) })
    const cross = (a: THREE.Vector2,b: THREE.Vector2,c: THREE.Vector2) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)
    for (let i=0;i<loop.length;i++) for(let j=i+1;j<loop.length;j++) {
      if(j===i+1 || (i===0&&j===loop.length-1)) continue
      const a=projected[i], b=projected[(i+1)%loop.length], c=projected[j], d=projected[(j+1)%loop.length]
      if(cross(a,b,c)*cross(a,b,d)<=0 && cross(c,d,a)*cross(c,d,b)<=0 &&
         Math.max(Math.min(a.x,b.x),Math.min(c.x,d.x))<=Math.min(Math.max(a.x,b.x),Math.max(c.x,d.x)) &&
         Math.max(Math.min(a.y,b.y),Math.min(c.y,d.y))<=Math.min(Math.max(a.y,b.y),Math.max(c.y,d.y))) throw new Error('El lazo proyectado se cruza; no se relleno.')
    }
    const faces = THREE.ShapeUtils.triangulateShape(projected, [])
    if (faces.length !== loop.length-2) throw new Error('No se pudo triangular el lazo completo.')
    const added:number[]=[]
    for(const face of faces) {
      let [a,b,c]=face
      const n=points[b].clone().sub(points[a]).cross(points[c].clone().sub(points[a]))
      if(n.lengthSq()<1e-16 || Math.abs(n.clone().normalize().dot(normal))<.1) throw new Error('El parche del lazo contiene caras degeneradas o plegadas.')
      if(n.dot(normal)>0) [b,c]=[c,b]
      added.push(loop[a],loop[b],loop[c])
    }
    const candidate = { positions: Float32Array.from(positions), indices: Uint32Array.from([...out,...added]) }
    const report = validateIntersections(candidate,{maxPairs:1})
    if(!report.valid) throw new Error('El parche del lazo presenta cruces o caras degeneradas; no se relleno.')
    out.push(...added)
    return
  }
  let ring = loop.slice()
  while (ring.length > 4) {
    const n = ring.length
    const inner: number[] = []
    for (let k = 0; k + 2 < n; k += 2) {
      out.push(ring[k + 2], ring[k + 1], ring[k])
      inner.push(ring[k])
    }
    if (n % 2 === 0) {
      // Último par: cierra con el primer vértice.
      out.push(ring[0], ring[n - 1], ring[n - 2])
      inner.push(ring[n - 2])
    } else {
      inner.push(ring[n - 1])
    }
    ring = inner
  }
  if (ring.length === 4) {
    out.push(ring[2], ring[1], ring[0])
    out.push(ring[0], ring[3], ring[2])
  } else if (ring.length === 3) {
    out.push(ring[2], ring[1], ring[0])
  }
}

/**
 * Cierra los huecos (bordes abiertos) de la malla.
 * Detecta los semi-ejes de frontera (aristas usadas por una sola cara),
 * los encadena en bucles y rellena cada bucle con un abanico de triángulos
 * desde su centroide.
 *
 * `maxLoopEdges` limita el tamaño: solo se cierran huecos cuyo borde tenga
 * como máximo ese número de aristas (para no tapar la zona abierta grande de
 * un escaneo dental). 0 o Infinity = sin límite.
 *
 * Devuelve cuántos huecos se cerraron y cuántos se omitieron por tamaño.
 */
export function fillHoles(geo: THREE.BufferGeometry, maxLoopEdges = Infinity): FillResult {
  const index = geo.getIndex()
  if (!index) return { filled: 0, skipped: 0 }
  const limit = maxLoopEdges > 0 ? maxLoopEdges : Infinity
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const idxArr = index.array
  const triCount = idxArr.length
  const V = pos.count
  const key = (a: number, b: number): number => a * V + b

  // Aristas dirigidas presentes en alguna cara.
  const present = new Set<number>()
  for (let i = 0; i < triCount; i += 3) {
    const a = idxArr[i], b = idxArr[i + 1], c = idxArr[i + 2]
    present.add(key(a, b))
    present.add(key(b, c))
    present.add(key(c, a))
  }

  // Semi-ejes de frontera: u->v sin su gemelo v->u. Un vértice puede tener
  // VARIAS salidas de borde (bucles "mariposa" tras remallar), así que se
  // guardan todas y el recorrido consume aristas, no vértices.
  const outEdges = new Map<number, number[]>()
  const borderList: [number, number][] = []
  for (let i = 0; i < triCount; i += 3) {
    const a = idxArr[i], b = idxArr[i + 1], c = idxArr[i + 2]
    const edges: [number, number][] = [[a, b], [b, c], [c, a]]
    for (const [u, v] of edges) {
      if (present.has(key(v, u))) continue
      let arr = outEdges.get(u)
      if (!arr) outEdges.set(u, (arr = []))
      arr.push(v)
      borderList.push([u, v])
    }
  }
  if (borderList.length === 0) return { filled: 0, skipped: 0 }

  // La cremallera reusa los vértices del borde: no se crean vértices nuevos,
  // así que los colores existentes se conservan tal cual.
  const positions = Array.from(pos.array as Float32Array)
  const newIdx: number[] = Array.from(idxArr as Uint32Array | Uint16Array)
  const usedEdge = new Set<number>()
  let holes = 0
  let skipped = 0

  for (const [su, sv] of borderList) {
    if (usedEdge.has(key(su, sv))) continue

    // Recorre el bucle consumiendo aristas hasta volver al inicio.
    const loop: number[] = [su]
    usedEdge.add(key(su, sv))
    let cur = sv
    let closed = false
    let guard = 0
    while (guard++ <= borderList.length) {
      if (cur === su) {
        closed = true
        break
      }
      loop.push(cur)
      const outs = outEdges.get(cur)
      let next = -1
      if (outs) {
        for (const cand of outs) {
          if (!usedEdge.has(key(cur, cand))) {
            next = cand
            break
          }
        }
      }
      if (next < 0) break
      usedEdge.add(key(cur, next))
      cur = next
    }
    if (!closed || loop.length < 3) continue

    // Limita a huecos pequeños (rango dental): omite los bordes grandes.
    if (loop.length > limit) {
      skipped++
      continue
    }

    // Suaviza ligeramente el borde del hueco (2 pasadas de Laplaciano a lo
    // largo del bucle): elimina el zigzag que produce triángulos peligrosos
    // y parches plegados que se ven negros.
    for (let pass = 0; pass < 2; pass++) {
      const npos = loop.map((vi, k) => {
        const prev = loop[(k - 1 + loop.length) % loop.length]
        const next = loop[(k + 1) % loop.length]
        return [
          positions[vi * 3] * 0.5 + (positions[prev * 3] + positions[next * 3]) * 0.25,
          positions[vi * 3 + 1] * 0.5 + (positions[prev * 3 + 1] + positions[next * 3 + 1]) * 0.25,
          positions[vi * 3 + 2] * 0.5 + (positions[prev * 3 + 2] + positions[next * 3 + 2]) * 0.25
        ]
      })
      loop.forEach((vi, k) => {
        positions[vi * 3] = npos[k][0]
        positions[vi * 3 + 1] = npos[k][1]
        positions[vi * 3 + 2] = npos[k][2]
      })
    }

    try { triangulateLoopZipper(loop, newIdx, positions); holes++ } catch { skipped++ }
  }

  if (holes === 0) return { filled: 0, skipped }

  // FUGA VRAM: libera los WebGLBuffer viejos (position/index/normal aún adjuntos)
  // antes de repoblar. Desde clusterDecimate la geo ya fue dispuesta y los
  // atributos son frescos (sin buffer GPU): el dispose extra es no-op inofensivo.
  geo.dispose()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setIndex(new THREE.Uint32BufferAttribute(newIdx, 1))
  // Por seguridad: si alguna vez cambia el nº de vértices, computeVertexNormals
  // reutilizaría el buffer viejo y los vértices nuevos quedarían negros (NaN).
  geo.deleteAttribute('normal')
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return { filled: holes, skipped }
}
