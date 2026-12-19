// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Añade a anatomias.json las secciones que no venían en los hitos de Codex y que el laboratorio sí mueve:
//   · Ángulos línea: los cuatro (mesiovestibular, distovestibular, mesiolingual, distolingual), de cervical a oclusal.
//   · Perfil vestibular: los tres tercios (cervical, medio, incisal u oclusal) de la cara vestibular vista de perfil.
// Los centros se MIDEN sobre la malla de cada pieza y se promedian con la pieza contralateral, para que las dos
// lleven exactamente las mismas secciones (la simetría del articulador depende de eso). No son esferas sino
// elipsoides (`radios`, en mesial / vestibular / oclusal). Idempotente. Lo llama construir.py al final; también corre solo:
//   node zonas.mjs            escribe anatomias.json
//   node zonas.mjs --ver      sólo imprime lo que mediría
import { readFileSync, writeFileSync } from 'node:fs';
import { leerMalla } from '../../app/js/mallas.js';
import { marcoPieza } from '../../app/js/piezas.js';

export const GRUPO_ANGULOS = 'Ángulos línea', GRUPO_PERFIL = 'Perfil vestibular';
const r2 = x => +x.toFixed(2), r4 = x => +x.toFixed(4);
const acotar = (x, a, b) => Math.max(a, Math.min(b, x));

// Vértices de la pieza en su marco local [mesial, vestibular, oclusal].
function locales(malla, { o, M, V, O }) {
  const L = [];
  for (let i = 0; i < malla.pos.length; i += 3) {
    const d = [malla.pos[i] - o[0], malla.pos[i + 1] - o[1], malla.pos[i + 2] - o[2]];
    L.push([d[0] * M[0] + d[1] * M[1] + d[2] * M[2], d[0] * V[0] + d[1] * V[1] + d[2] * V[2], d[0] * O[0] + d[1] * O[1] + d[2] * O[2]]);
  }
  return L;
}
const media = a => [0, 1, 2].map(k => a.reduce((s, p) => s + p[k], 0) / a.length);

export function zonas(fdi, pieza, malla) {
  const marco = marcoPieza(pieza.filas4x4), L = locales(malla, marco), [ancho, fondo, alto] = pieza.dim;
  const sup = fdi < 30, anterior = fdi % 10 < 4, lingual = sup ? 'palatino' : 'lingual';
  const punto = (id, label, group, local, radios) => ({ id, label, group, radios, local });
  const salida = [];

  // Ángulos línea: en la franja media de la corona, el punto más saliente en cada diagonal. La sección es una
  // franja vertical centrada a 55 % de la altura, para que tome el ángulo de cervical a oclusal.
  const franja = L.filter(p => p[2] > .45 * alto && p[2] < .7 * alto), rh = acotar(.24 * Math.min(ancho, fondo), 1.6, 2.6);
  for (const [id, sm, sv] of [['AMV', 1, 1], ['ADV', -1, 1], ['AML', 1, -1], ['ADL', -1, -1]]) {
    const apoyo = p => sm * p[0] / (ancho / 2) + sv * p[1] / (fondo / 2);
    const c = media([...franja].sort((a, b) => apoyo(b) - apoyo(a)).slice(0, 12));
    salida.push(punto(id, 'Ángulo línea ' + (sm > 0 ? 'mesio' : 'disto') + (sv > 0 ? 'vestibular' : lingual), GRUPO_ANGULOS, [c[0], c[1], .55 * alto], [rh, rh, .5 * alto]));
  }

  // Perfil vestibular: en la banda central de la cara, el punto más vestibular de cada tercio.
  const tercios = [['VC', 'cervical', 1 / 6], ['VM', 'medio', 1 / 2], ['VO', anterior ? 'incisal' : 'oclusal', 5 / 6]];
  for (const [id, nombre, t] of tercios) {
    const banda = L.filter(p => Math.abs(p[0]) < .2 * ancho && Math.abs(p[2] - t * alto) < .06 * alto && p[1] > 0);
    const c = media([...banda].sort((a, b) => b[1] - a[1]).slice(0, 8));
    salida.push(punto(id, 'Tercio ' + nombre + ' vestibular', GRUPO_PERFIL, [c[0], c[1], t * alto], [.7 * ancho, Math.max(1.8, .3 * fondo), .26 * alto]));
  }
  return salida;
}

// Cierra una sección medida: redondea y la lleva al marco del kit (`montaje`), como los hitos de Codex.
export function cerrar(pieza, { id, label, group, radios, local }) {
  const m = marcoPieza(pieza.filas4x4);
  return { id, label, group, radius: r2(Math.max(...radios)), radios: radios.map(r2), local: local.map(r4),
    montaje: [0, 1, 2].map(k => r4(m.o[k] + local[0] * m.M[k] + local[1] * m.V[k] + local[2] * m.O[k])) };
}
export const contralateral = f => ({ 1: 2, 2: 1, 3: 4, 4: 3 })[Math.floor(f / 10)] * 10 + f % 10;

if (import.meta.url === new URL(process.argv[1], 'file:').href || process.argv[1]?.endsWith('zonas.mjs')) {
  const ruta = new URL('./anatomias.json', import.meta.url), kit = JSON.parse(readFileSync(ruta, 'utf8'));
  const ver = process.argv.includes('--ver');
  const medidas = {};
  for (const [f, p] of Object.entries(kit.piezas)) {
    const b = readFileSync(new URL(`./STL/OD_${f}.stl`, import.meta.url));
    medidas[f] = zonas(+f, p, leerMalla(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), 'pieza.stl'));
  }
  let asimetria = 0;
  for (const [f, p] of Object.entries(kit.piezas)) {
    const otra = medidas[contralateral(+f)];
    const nuevas = medidas[f].map((z, i) => {
      asimetria = Math.max(asimetria, Math.hypot(...z.local.map((x, k) => x - otra[i].local[k])));
      return cerrar(p, { ...z, local: z.local.map((x, k) => (x + otra[i].local[k]) / 2) });
    });
    p.puntos = [...p.puntos.filter(h => ![GRUPO_ANGULOS, GRUPO_PERFIL].includes(h.group)), ...nuevas];
    if (ver) console.log(f, nuevas.map(h => `${h.id}[${h.local.map(x => x.toFixed(1))}] r[${h.radios}]`).join('  '));
  }
  console.log('zonas: mayor diferencia entre un lado y el otro antes de promediar: ' + asimetria.toFixed(2) + ' mm');
  kit.secciones = 'Cada entrada de piezas[fdi].puntos es una sección que se puede mover: id, grupo, centro local y radio de influencia ' +
    '(o radios [mesial, vestibular, oclusal] si es alargada). Los grupos «Ángulos línea» y «Perfil vestibular» los mide zonas.mjs sobre la malla. ' +
    'Las piezas contralaterales llevan las mismas secciones: el mismo movimiento local es su espejo. El modelo vive en app/js/secciones.js.';
  if (!ver) { writeFileSync(ruta, JSON.stringify(kit)); console.log('zonas: 7 secciones nuevas en ' + Object.keys(kit.piezas).length + ' piezas'); }
}
