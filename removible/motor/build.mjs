// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire, isBuiltin } from 'node:module'
import { fileURLToPath } from 'node:url'
import { adaptManifoldForCsp } from './manifold-csp.mjs'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const SOURCE = path.join(ROOT, 'source')
const args = process.argv.slice(2)
let outdir = ROOT
let check = false
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--check') check = true
  else if (args[i] === '--outdir' && args[i + 1]) outdir = path.resolve(args[++i])
  else throw new Error('Usage: node engine-nativo/build.mjs [--outdir DIRECTORY] [--check]')
}
const provenance = JSON.parse(await fs.readFile(path.join(SOURCE, 'provenance.json'), 'utf8'))
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
// Only dependencies may come from an external installation. All product source is canonical.
const candidates = [process.env.PPR_ENGINE_BUILD_MODULES, path.join(SOURCE, 'node_modules'),
  path.join(ROOT, '..', 'node_modules'), path.join(ROOT, '..', '..', '..', 'wt-ppr-nativo', 'node_modules')].filter(Boolean)
let require, modules, dependencyError
for (const candidate of candidates) {
  const directory = path.resolve(candidate)
  const dependencyRoot = path.basename(directory) === 'node_modules' ? directory : path.join(directory, 'node_modules')
  try {
    for (const [name, version] of Object.entries(provenance.packages)) {
      const actual = JSON.parse(await fs.readFile(path.join(dependencyRoot, name, 'package.json'), 'utf8')).version
      if (actual !== version) throw new Error(name + ': expected ' + version + ', found ' + actual)
    }
    for (const input of provenance.dependencyFiles) {
      if (hash(await fs.readFile(path.join(dependencyRoot, input.path))) !== input.sha256) {
        throw new Error('Dependency content differs from locked baseline: ' + input.path)
      }
    }
    require = createRequire(path.join(dependencyRoot, '..', 'package.json'))
    modules = dependencyRoot
    break
  } catch (error) {
    dependencyError = error
    if (process.env.PPR_ENGINE_BUILD_MODULES) throw error
  }
}
if (!require) throw new Error('Install source/package-lock.json dependencies or set PPR_ENGINE_BUILD_MODULES. ' + dependencyError?.message)
const { build } = require('esbuild')
const threeEntry = require.resolve('three')
const threeRoot = path.resolve(path.dirname(threeEntry), '..')
const threeMeshBvhEntry = require.resolve('three-mesh-bvh')
const singleThreePlugin = {
  name: 'single-three',
  setup(build) {
    build.onResolve({ filter: /^three$/ }, () => ({ path: threeEntry }))
    build.onResolve({ filter: /^three\/addons\/utils\/BufferGeometryUtils\.js$/ }, () => ({ path: 'BufferGeometryUtils.js', namespace: 'three-addon-shim' }))
    build.onResolve({ filter: /^three\/addons\// }, args => ({ path: path.join(threeRoot, args.path.slice('three/'.length)) }))
    build.onResolve({ filter: /^three-mesh-bvh$/ }, () => ({ path: threeMeshBvhEntry }))
    build.onResolve({ filter: /^[^./]/ }, async args => {
      if (args.pluginData?.lockedResolution || path.isAbsolute(args.path)) return
      if (isBuiltin(args.path)) return { path: args.path, external: true }
      // Resolve import/exports conditions from the verified installation only.
      return build.resolve(args.path, { kind: args.kind, resolveDir: path.dirname(modules),
        pluginData: { lockedResolution: true } })
    })
    build.onLoad({ filter: /^BufferGeometryUtils\.js$/, namespace: 'three-addon-shim' }, () => ({
      loader: 'js',
      contents: `
        import * as THREE from 'three';
        export function mergeGeometries(geometries) {
          const positions = [];
          const indices = [];
          let vertexOffset = 0;
          for (const geometry of geometries) {
            const position = geometry.getAttribute('position');
            if (!position) throw new Error('mergeGeometries: falta position');
            for (let i = 0; i < position.array.length; i++) positions.push(position.array[i]);
            const index = geometry.getIndex();
            if (index) for (let i = 0; i < index.array.length; i++) indices.push(index.array[i] + vertexOffset);
            else for (let i = 0; i < position.count; i++) indices.push(i + vertexOffset);
            vertexOffset += position.count;
          }
          const out = new THREE.BufferGeometry();
          out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
          out.setIndex(indices);
          out.computeVertexNormals();
          return out;
        }
        export function mergeVertices(geometry) {
          return geometry.index ? geometry : geometry.toNonIndexed ? geometry.toNonIndexed() : geometry;
        }
      `,
    }))
  },
}

const result = await build({
  entryPoints: { 'ppr-studio-worker': path.join(SOURCE, 'harness/studio/worker.ts') },
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  minify: true,
  logLevel: 'warning',
  legalComments: 'none',
  banner: { js: '// PROCA MCP - Copyright (C) 2026 PROCA - https://procaed.com - SPDX-License-Identifier: AGPL-3.0-only - fuente en motor/source' },
  nodePaths: [modules],
  write: false,
  metafile: true,
  plugins: [singleThreePlugin, { name: 'manifold-csp', setup(builder) {
    builder.onLoad({ filter: /[\\/]manifold-3d[\\/]manifold\.js$/ }, async args => ({
      contents: adaptManifoldForCsp(await fs.readFile(args.path, 'utf8')),
      loader: 'js',
      resolveDir: path.dirname(args.path),
    }))
  } }],
})
// Verify the actual bundle inputs, including transitive relative imports and
// symlinked installations. Merely checking a nodePaths directory is insufficient.
const verifiedInputs = new Map()
for (const input of provenance.dependencyFiles) {
  verifiedInputs.set(await fs.realpath(path.join(modules, input.path)), input.sha256)
}
const sourceRoot = await fs.realpath(SOURCE), publicRoot = await fs.realpath(path.join(ROOT, '..', 'public')).catch(() => sourceRoot)
for (const input of Object.keys(result.metafile.inputs)) {
  if (input.startsWith('three-addon-shim:')) continue
  const file = await fs.realpath(path.resolve(input))
  if ([sourceRoot, publicRoot].some(root => file.startsWith(root + path.sep))) continue
  if (!verifiedInputs.has(file) || hash(await fs.readFile(file)) !== verifiedInputs.get(file)) {
    throw new Error('Unverified dependency in bundle: ' + input)
  }
}
for (const output of result.outputFiles) {
  if (check) {
    const expected = await fs.readFile(output.path)
    if (!expected.equals(Buffer.from(output.contents))) throw new Error('Engine is stale: ' + output.path + '; run build without --check')
  } else {
    await fs.mkdir(path.dirname(output.path), { recursive: true })
    await fs.writeFile(output.path, output.contents)
  }
  console.log(JSON.stringify({ check, file: output.path, bytes: output.contents.length, sha256: hash(output.contents) }))
}
