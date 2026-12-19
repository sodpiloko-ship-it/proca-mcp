// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// MINI DE DOS ETAPAS: lleva el movimiento de los cóndilos a un articulador del tamaño de los modelos SIN usar los dientes.
// Regla: las trayectorias de los cóndilos van al articulador con independencia de la oclusión final.
//
//   Etapa 1 · el CARRO se mueve respecto a la pieza superior como el eje bicondilar del caso:
//             E(sD, sI) = marcoEje(bisagras(P, sD, sI)). Dos libertades: el recorrido de cada cóndilo.
//   Etapa 2 · la pieza INFERIOR gira respecto al carro sobre ese mismo eje (apertura), en rieles en arco centrados en él.
//
// Mandíbula = E(sD, sI) · giro(apertura): la misma descomposición que usa motor.js en pose(). Aquí no entra ningún diente:
// si cambia la oclusión (una restauración, otra dimensión vertical), el articulador impreso sigue moviéndose igual.
import { bisagras, marcoEje } from './motor.js';
import { datosMini } from './impreso.js';

// recorrido: lo que se usa (mm de cada cóndilo). entrada: tramo extra en protrusiva por donde se arma el carro.
export const MINI2 = { recorrido: 5, entrada: 5, abre: 6, cierra: 1.5, seguidor: 6, riel: 4, holgura: .15, pared: 1.8, altura: 13 };

// Mismas entradas que datosMini, menos el «resolver»: la malla de poses es la del EJE, no la de los dientes en contacto.
export function datosMini2(P, { M, Minf, plano, incisal, molares, dientes = [], opciones = {} }) {
  const o = { ...MINI2, ...opciones };
  const base = datosMini(P, { M, Minf, plano, incisal, molares, dientes, resolver: (a, b) => marcoEje(bisagras(P, a, b)),
    opciones: { recorrido: o.recorrido + o.entrada, holgura: o.holgura, pared: o.pared, altura: o.altura } });  // 8 pasos sobre recorrido + entrada
  // eje bicondilar en cierre, en el marco del articulador: pasa por el origen y sigue a +X (motor.js)
  return { ...base, tipo: 'mini2', esfera: o.seguidor, riel: o.riel, abre: o.abre, cierra: o.cierra, trabajo: o.recorrido, entrada: o.entrada, eje: { p: [0, 0, 0], d: [1, 0, 0] } };
}
