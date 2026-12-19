// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Hilo de trabajo de la página: colocar y, enseguida, generar. El servidor lo mata y lanza otro
 *  cada vez que cambia el trabajo, así que nunca hay dos cálculos a la vez. */
import { parentPort, workerData } from 'node:worker_threads'
import { planear, generar } from './trabajo.mjs'

try {
  const plan = planear(workerData.def)
  const mallas = {}
  const colocacion = { ...plan.colocacion, unidades: plan.colocacion.unidades.map(({ mallaEnDisco, ...u }) => { mallas[u.id] = mallaEnDisco; return u }) }
  parentPort.postMessage({ tipo: 'plan', colocacion, mallas })
  const resultado = generar(workerData.def, (pct, etapa) => parentPort.postMessage({ tipo: 'progreso', pct, etapa }), plan)
  parentPort.postMessage({ tipo: 'resultado', resultado })
} catch (e) {
  parentPort.postMessage({ tipo: 'error', error: e.message })
}
