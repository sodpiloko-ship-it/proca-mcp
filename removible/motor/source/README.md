# Fuente compartida del motor PPR

Esta carpeta es la fuente editable canónica para escritorio y navegador. Incluye las 33 fuentes propias de procedencia y los módulos de corrección alcanzados por el entry point `harness/studio/worker.ts`. El motor web se sigue generando a partir del bundle de escritorio, mediante `Actualizar-PPR-Web.ps1 -Browser`.

Procedencia: revisión `04eb16837cac62e76e46de4f8acb9209acc427a3` del motor original. Se extrajeron los archivos mediante `git show`; nunca se copiaron los cambios sin commit del árbol experimental. Los imports de geometría de interfaz se adaptaron para seguir apuntando al `public/` de este mismo repositorio. No hay segunda copia de esa geometría. `provenance.json` conserva los hashes de la extracción original, las adaptaciones y los inputs npm; los hashes snapshot describen el punto de partida, no restringen futuras correcciones en estas fuentes.

## Construir y comprobar

Desde la raíz de ppr-nativo:

```powershell
node engine-nativo/build.mjs --outdir <directorio-de-validacion>
node engine-nativo/build.mjs
node engine-nativo/build.mjs --check
```

Sin `--outdir`, el destino es `engine-nativo/ppr-studio-worker.mjs`. `--check` compila en memoria y compara bytes con el destino, sin escribir. Una discrepancia falla: primero revisar y reconstruir el motor, después ejecutar el proceso habitual de build/sincronización web. Nunca modificar a mano `public/pprdemo` en Ops.

El constructor usa las versiones exactas de `package.json`/`package-lock.json` y comprueba hashes de los archivos npm realmente incluidos. Se puede instalar con `npm ci` dentro de esta carpeta. Como alternativa, `PPR_ENGINE_BUILD_MODULES` señala un directorio `node_modules` existente o su carpeta padre. En esta estación se admite como último fallback la instalación npm de `wt-ppr-nativo`; sólo se leen paquetes, no código de producto de ese árbol. El lock conserva el cierre de dependencias del lock de procedencia, incluido el binario de esbuild de Windows x64 validado en esta estación; no se afirma validación en otras plataformas.

`tsconfig.json` conserva la semántica de campos de clase del motor original (`ES2021`, `useDefineForClassFields: false`). El shim de BufferGeometryUtils del build original también se conserva para no introducir cambios geométricos inadvertidos al trasladar la fuente.

La reconstrucción inicial reprodujo exactamente el bundle previo: 2,081,665 bytes, SHA-256 `0bd100e499212dece6be79def15af28806e0e96fed35f588b63d20c16e338595`. Este hash es una referencia histórica; cambiar geometría modifica legítimamente el bundle.
