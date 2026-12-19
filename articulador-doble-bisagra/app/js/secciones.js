// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Movimiento por secciones de una pieza del kit de anatomías. Es el modelo de «Zonas» de las Anatomías HD de
// Codex (motor.js, shape): cada sección (cúspide, borde, ángulo línea, tercio vestibular, cresta, fosa, contacto,
// tronera) se mueve en mesial, vestibular y oclusal con caída gaussiana sobre su radio, amortiguada hacia la base
// cervical. Las secciones alargadas (un ángulo línea de cervical a oclusal, un tercio de la cara vestibular) no
// son esferas sino elipsoides: llevan `radios` [mesial, vestibular, oclusal].
// Los pesos se miden SIEMPRE sobre la forma original del kit: por eso el movimiento es lineal, se suma con el de
// otras secciones y se deshace exacto. Puro: corre en navegador y en node.
export const LIMITE_SECCION = 1.5; // mm por eje
const K = 1.72, CORTE = 3.7, RAMPA = .8, CERVICAL = .25;
const ease = t => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };

// Orden de los grupos en el panel: primero lo que más se mueve en el laboratorio.
export const GRUPOS = ['Cúspides', 'Borde', 'Ángulos línea', 'Perfil vestibular', 'Relieve', 'Proximal', 'Troneras'];
const lugar = g => (GRUPOS.indexOf(g) + 1) || GRUPOS.length + 1;
export const catalogo = pieza => pieza.puntos.map(({ id, label, group, radius, radios, local }) =>
  ({ id, nombre: label, grupo: group, radio: radius, radios: radios ?? [radius, radius, radius], centro: local }))
  .sort((a, b) => lugar(a.grupo) - lugar(b.grupo));

// Peso de una sección en un punto local [mesial, vestibular, oclusal] de la forma original. alto = dim[2].
export function influencia(local, { centro, radio, radios = [radio, radio, radio] }, alto) {
  const r2 = ((local[0] - centro[0]) / radios[0]) ** 2 + ((local[1] - centro[1]) / radios[1]) ** 2 + ((local[2] - centro[2]) / radios[2]) ** 2;
  return r2 > CORTE ? 0 : Math.exp(-K * r2) * ease(local[2] / alto / CERVICAL) * ease((CORTE - r2) / RAMPA);
}

// Deja sólo los movimientos distintos de cero; null si no queda ninguno.
export function limpiar(mov) {
  const r = Object.fromEntries(Object.entries(mov || {}).filter(([, d]) => d.some(x => x)).map(([k, d]) => [k, [...d]]));
  return Object.keys(r).length ? r : null;
}

export function validar(secciones, mov) {
  for (const [id, d] of Object.entries(mov || {})) {
    if (!secciones.some(s => s.id === id)) throw new Error('La pieza no tiene la sección «' + id + '»');
    if (!Array.isArray(d) || d.length !== 3 || !d.every(x => Number.isFinite(x) && Math.abs(x) <= LIMITE_SECCION))
      throw new Error('Sección ' + id + ': tres valores de hasta ±' + LIMITE_SECCION + ' mm');
  }
  return limpiar(mov);
}

// Desplazamiento de todos los vértices (Float32Array, 3 por vértice, en el marco de la malla) para
// mov = { id: [mesial, vestibular, oclusal] } en mm. pos = forma ORIGINAL del kit; marco = marcoPieza(filas4x4).
export function desplazar(pos, { o, M, V, O }, dim, secciones, mov, salida = new Float32Array(pos.length)) {
  salida.fill(0);
  const activas = secciones.filter(s => mov?.[s.id]?.some(x => x)).map(s => ({ s, d: mov[s.id], r: (s.radios ?? [s.radio, s.radio, s.radio]).map(x => x * Math.sqrt(CORTE)) }));
  if (!activas.length) return salida;
  const alto = dim[2];
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i] - o[0], y = pos[i + 1] - o[1], z = pos[i + 2] - o[2];
    const l = [x * M[0] + y * M[1] + z * M[2], x * V[0] + y * V[1] + z * V[2], x * O[0] + y * O[1] + z * O[2]];
    let a = 0, b = 0, c = 0;
    for (const { s, d, r } of activas) {
      if (Math.abs(l[0] - s.centro[0]) > r[0] || Math.abs(l[1] - s.centro[1]) > r[1] || Math.abs(l[2] - s.centro[2]) > r[2]) continue;
      const g = influencia(l, s, alto);
      a += g * d[0]; b += g * d[1]; c += g * d[2];
    }
    if (!a && !b && !c) continue;
    salida[i] = a * M[0] + b * V[0] + c * O[0];
    salida[i + 1] = a * M[1] + b * V[1] + c * O[1];
    salida[i + 2] = a * M[2] + b * V[2] + c * O[2];
  }
  return salida;
}

// Cambia la forma paramétrica de una malla sin tocar lo esculpido encima.
// ctx = { kit0, pos0, pos }: kit0 = forma original del kit; pos0 = kit0 + secciones; pos = pos0 + esculpido.
export function reformar({ kit0, pos0, pos }, desplazamiento) {
  for (let i = 0; i < pos.length; i++) {
    const esculpido = pos[i] - pos0[i], forma = Math.fround(kit0[i] + desplazamiento[i]);
    pos0[i] = forma;
    pos[i] = forma + esculpido;
  }
}

// Dónde queda el centro de cada sección con el movimiento vigente (local): sirve para dibujar y elegir.
export function centros(secciones, dim, mov) {
  return secciones.map(s => {
    let p = [...s.centro];
    for (const t of secciones) { const d = mov?.[t.id]; if (!d) continue; const g = influencia(s.centro, t, dim[2]); p = [p[0] + g * d[0], p[1] + g * d[1], p[2] + g * d[2]]; }
    return { id: s.id, p };
  });
}

export function masCercana(secciones, dim, mov, local, grupo) {
  let mejor = null, min = Infinity;
  for (const { id, p } of centros(secciones, dim, mov)) {
    if (grupo && secciones.find(s => s.id === id).grupo !== grupo) continue;
    const d = Math.hypot(p[0] - local[0], p[1] - local[1], p[2] - local[2]);
    if (d < min) { min = d; mejor = id; }
  }
  return mejor;
}

// ── Simetría ──
// Las piezas de un lado y del otro llevan las mismas secciones en su marco local (mesial es mesial en las dos),
// así que el mismo [mesial, vestibular, oclusal] en la pieza contralateral ES el movimiento en espejo.
// Devuelve las secciones de la contralateral: lo que cambió entre `antes` y `despues` se copia; lo demás se respeta.
export function reflejo(antes, despues, destino) {
  const r = Object.fromEntries(Object.entries(destino || {}).map(([k, d]) => [k, [...d]])), igual = (a, b) => [0, 1, 2].every(k => (a?.[k] || 0) === (b?.[k] || 0));
  for (const id of new Set([...Object.keys(antes || {}), ...Object.keys(despues || {})])) {
    if (igual(antes?.[id], despues?.[id])) continue;
    r[id] = [...(despues?.[id] ?? [0, 0, 0])];
  }
  return limpiar(r);
}
export const simetricas = (a, b) => JSON.stringify(Object.entries(limpiar(a) || {}).sort()) === JSON.stringify(Object.entries(limpiar(b) || {}).sort());

// Resumen para la lectura y para el LLM: cuántas secciones se movieron y el mayor cambio de la superficie.
export function resumen(mov, desplazamiento) {
  let max = 0;
  if (desplazamiento) for (let i = 0; i < desplazamiento.length; i += 3)
    max = Math.max(max, desplazamiento[i] ** 2 + desplazamiento[i + 1] ** 2 + desplazamiento[i + 2] ** 2);
  return { movidas: Object.keys(limpiar(mov) || {}).length, max_mm: Math.sqrt(max) };
}
