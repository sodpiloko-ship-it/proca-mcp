// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Cliente JSON-RPC por stdio (una línea JSON por trama) hacia un MCP hijo. Sin dependencias. */
import { spawn } from 'node:child_process'

export class HijoMcp {
  constructor({ comando, args, env, nombre }) {
    this.cfg = { comando, args, env, nombre }
    this.proc = null
    this.listo = null
    this.sig = 1
    this.pend = new Map()
    this.buf = ''
  }

  _arrancar() {
    const { comando, args, env, nombre } = this.cfg
    const p = spawn(comando, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (d) => {
      this.buf += d
      let i
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const linea = this.buf.slice(0, i).trim()
        this.buf = this.buf.slice(i + 1)
        if (!linea) continue
        let m
        try { m = JSON.parse(linea) } catch { continue }
        const w = this.pend.get(m.id)
        if (!w) continue
        this.pend.delete(m.id)
        clearTimeout(w.t)
        m.error ? w.rej(new Error(m.error.message || JSON.stringify(m.error))) : w.res(m.result)
      }
    })
    p.stderr.on('data', (d) => process.stderr.write(`[${nombre}] ${d}`))
    p.on('exit', () => {
      for (const w of this.pend.values()) { clearTimeout(w.t); w.rej(new Error(`${nombre} terminó`)) }
      this.pend.clear()
      this.proc = null
      this.listo = null
    })
    this.proc = p
  }

  _pedir(method, params, ms) {
    return new Promise((res, rej) => {
      const id = this.sig++
      const t = setTimeout(() => { this.pend.delete(id); rej(new Error(`${this.cfg.nombre}: ${method} sin respuesta en ${ms} ms`)) }, ms)
      this.pend.set(id, { res, rej, t })
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  /** Arranque diferido: el hijo nace en la primera llamada y se reinicia solo si muere. */
  async asegurar() {
    if (this.proc && this.listo) return this.listo
    this._arrancar()
    this.listo = (async () => {
      await this._pedir('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'proca-mcp-hub', version: '0.1.0' } }, 30000)
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    })()
    try { await this.listo } catch (e) { this.cerrar(); throw e }
    return this.listo
  }

  async llamar(method, params, ms = 60000) {
    await this.asegurar()
    return this._pedir(method, params, ms)
  }

  cerrar() { try { this.proc?.kill() } catch { /* ya muerto */ } this.proc = null; this.listo = null }
}
