// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'; import assert from 'node:assert/strict';
import { v, apl, I4 } from '../app/js/mat.js'; import { arcadas } from '../app/js/sintetico.js'; import { transformar, normales } from '../app/js/mallas.js'; import { registrarMallas } from '../app/js/registro.js'; import { paramsDef, pose, deRegistro } from '../app/js/motor.js';
test('registro protrusivo con otra malla (distinto teselado) recupera la inclinación condílea', () => {
  const a = arcadas(.25).inf, b = arcadas(.31).inf, P = paramsDef(); P.sci_d.valor = 42; P.sci_i.valor = 27; const M = pose(P, 5, 5, -.04), B = transformar(b, M); a.nor = normales(a); B.nor = normales(B);
  const D = paramsDef(), ini = [I4(), ...[2,4,6,8].map(s => pose(D, s, s, -.03))], r = registrarMallas(a, B, ini); const e = v.dist(apl(r.M, [0,-50,80]), apl(M, [0,-50,80])); console.log('error', e.toFixed(3), 'rms', r.rms.toFixed(3)); assert.ok(e < .15);
  const o = Object.fromEntries(deRegistro('protrusiva', r.M, D).valores.map(x => [x.param, x.valor])); console.log(o); assert.ok(Math.abs(o.sci_d-42) < 3 && Math.abs(o.sci_i-27) < 3);
});
