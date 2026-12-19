# Motor de removible

Toma el escaneo de una arcada y los componentes trazados (placa, ganchos, retenciones, terminación) y genera las
mallas. No tiene interfaz, no pide cuenta y no usa la red.

```powershell
node generar.mjs pedido.json
```

El pedido y las etapas están descritos al inicio de `generar.mjs`. Desde el asistente: `removible_generar`.

`motor/ppr-studio-worker.mjs` es el paquete compilado; su fuente está en `motor/source` y se compila con
`node motor/build.mjs` después de instalar las dependencias de `motor/source/package.json`.

Nada está validado en clínica. La pieza la revisa el profesional responsable.
