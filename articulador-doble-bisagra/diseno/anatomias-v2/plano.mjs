// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Lee el plano oclusal del kit v2 con el MISMO lector que el articulador usa con los escaneos.
// Lo llama construir.py después de escribir los STL. Imprime JSON.
import { readFileSync } from 'node:fs';
import { leerMalla } from '../../app/js/mallas.js';
import { leerArcadas } from '../../app/js/arcada.js';

const fdi = q => Array.from({ length: 7 }, (_, i) => 10 * q + i + 1);
function arcada(cuadrantes) {
  const partes = cuadrantes.flatMap(fdi).map(f => {
    const b = readFileSync(new URL(`./STL/OD_${f}.stl`, import.meta.url));
    return leerMalla(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), 'pieza.stl');
  });
  const pos = new Float32Array(partes.reduce((s, m) => s + m.pos.length, 0));
  const idx = new Uint32Array(partes.reduce((s, m) => s + m.idx.length, 0));
  let i = 0, j = 0;
  for (const m of partes) { pos.set(m.pos, i); for (const x of m.idx) idx[j++] = x + i / 3; i += m.pos.length; }
  return { pos, idx };
}
const r = leerArcadas(arcada([1, 2]), arcada([4, 3]));
process.stdout.write(JSON.stringify(r));
