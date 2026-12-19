// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Todo el cálculo pesado del CBCT vive aquí, fuera del hilo de la interfaz.
import { armarVolumen } from './dicom.js';
import { leerVolumen } from './formatos.js';
import { arcadasDesdeCBCT } from './arcadascbct.js';
import * as K from './volumen.js';
import { registrarMallas } from './registro.js';
let V = null, W = null, E = null; // volumen completo, reducido y etiquetas

const op = {
  dicom({ archivos }, pr) { V = armarVolumen(archivos, { progreso: pr }); W = K.reducir(V); E = null; const { recortar, ...r } = V; return { ...r, datos: V.datos.slice() }; },
  async archivo({ buf, nombre }, pr) { pr(.3, 'Leyendo volumen'); V = await leerVolumen(buf, nombre); W = K.reducir(V); E = null; const { recortar, ...r } = V; return { ...r, datos: V.datos.slice() }; },
  arcadas({ iso }, pr) { return arcadasDesdeCBCT(V, { iso, progreso: pr }); },
  condilos({ M, sup, inf, umbral }) { return K.buscarCondilos(V, W, M, sup, inf, umbral); },
  volumen({ vol }) { V = vol; W = K.reducir(V); E = null; return {}; },
  mallas({ a, b, inicios }) { return registrarMallas(a, b, inicios); },
  hueso({ umbral }) { return K.superficie(W, null, 0, umbral); },
  registrar({ pts, nor, M0 }, pr) { return K.registrarBorde(V, pts, nor, M0, { progreso: p => pr(p, 'Ajustando al CBCT') }); },
  condilo({ clic, arriba }) { return K.ajustarCondilo(V, clic, arriba); },
  separar({ semillas, umbral }) { E = K.separar(W, semillas, umbral); return { craneo: K.superficie(W, E, 1, umbral), mandibula: K.superficie(W, E, 2, umbral) }; },
  eminencia({ A, centro, umbral }) { if (!E) throw new Error('Primero separa la mandíbula'); return K.guiaEminencia(W, E, A, centro, umbral); },
};
const buffers = (o, r = []) => { for (const k in o) { const x = o[k]; if (ArrayBuffer.isView(x)) r.push(x.buffer); else if (x && typeof x === 'object' && !Array.isArray(x)) buffers(x, r); } return r; };
self.onmessage = async ({ data: { id, tipo, ...a } }) => {
  try { const r = await op[tipo](a, (p, t) => self.postMessage({ id, p, t })); self.postMessage({ id, r }, buffers(r)); }
  catch (e) { self.postMessage({ id, error: e.message }); }
};
