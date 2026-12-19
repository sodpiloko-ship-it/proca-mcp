// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Cortes del CBCT (axial, coronal, sagital) con cursor enlazado, contorno de los escaneos registrados y toma de puntos.
// Convención radiológica: la derecha del paciente queda a la izquierda de la pantalla.
const PLANOS = { axial: { u: 0, w: 1, f: 2, nombre: 'Axial' }, coronal: { u: 0, w: 2, f: 1, nombre: 'Coronal' }, sagital: { u: 1, w: 2, f: 0, nombre: 'Sagital' } };

export class Cortes {
  constructor(caja, alPunto) {
    this.caja = caja; this.alPunto = alPunto; this.V = null; this.c = [0,0,0]; this.ven = [-400, 2200]; this.marcas = []; this.contornos = []; this.lienzos = {};
    for (const [k, P] of Object.entries(PLANOS)) {
      const d = document.createElement('div'); d.className = 'corte'; d.innerHTML = `<canvas aria-label="Corte ${P.nombre.toLowerCase()}"></canvas><span class="corte-n">${P.nombre}</span><span class="corte-l izq"></span><span class="corte-l der"></span><input type="range" aria-label="Posición del corte ${P.nombre.toLowerCase()}">`; caja.append(d);
      const cv = d.querySelector('canvas'), sl = d.querySelector('input'); this.lienzos[k] = { d, cv, sl, zoom: 1, px: 0, py: 0 };
      sl.oninput = () => { this.c[P.f] = +sl.value*this.V.esp[P.f]; this.pintar(); };
      cv.addEventListener('wheel', e => { e.preventDefault(); const L = this.lienzos[k]; if (!this.V) return; if (e.ctrlKey) { L.zoom = Math.max(1, Math.min(8, L.zoom*(e.deltaY < 0 ? 1.15 : .87))); this.pintar(k); } else { this.mover(P.f, Math.sign(e.deltaY)*-1); } }, { passive: false });
      let ini = null; const arr = e => { const p = this.punto(k, e); if (!p) return; this.c = p; this.pintar(); };
      cv.onpointerdown = e => { if (!this.V) return; cv.setPointerCapture(e.pointerId); if (this.tomando) { const p = this.punto(k, e); if (p) { this.c = p; this.pintar(); this.alPunto(p); } } else if (e.button === 2 || e.shiftKey) { ini = [e.clientX, e.clientY, ...this.ven]; } else { ini = 'c'; arr(e); } };
      cv.onpointermove = e => { if (ini === 'c') arr(e); else if (ini) { const c = (ini[2]+ini[3])/2+(e.clientY-ini[1])*6, a = Math.max(100, ini[3]-ini[2]+(e.clientX-ini[0])*8); this.ven = [c-a/2, c+a/2]; this.pintar(); } };
      cv.onpointerup = () => ini = null; cv.oncontextmenu = e => e.preventDefault(); new ResizeObserver(() => this.pintar(k)).observe(d);
    }
  }
  mover(eje, n) { this.c[eje] = Math.max(0, Math.min((this.V.dims[eje]-1)*this.V.esp[eje], this.c[eje]+n*this.V.esp[eje])); this.pintar(); }
  volumen(V) { // signo de cada eje respecto al paciente para dibujar siempre igual
    this.V = V; if (!V) return; this.c = V.dims.map((n, i) => (n-1)*V.esp[i]/2); this.sg = [V.lps[0] >= 0, V.lps[5] >= 0, V.lps[10] >= 0]; this.axialOk = Math.min(Math.abs(V.lps[0]), Math.abs(V.lps[5]), Math.abs(V.lps[10])) > .85;
    for (const [k, P] of Object.entries(PLANOS)) { const L = this.lienzos[k]; L.sl.max = V.dims[P.f]-1; L.zoom = 1; L.d.querySelector('.izq').textContent = k === 'sagital' ? 'A' : 'D'; L.d.querySelector('.der').textContent = k === 'sagital' ? 'P' : 'I'; }
    this.pintar();
  }
  marco(k) { const P = PLANOS[k], L = this.lienzos[k], V = this.V, W = L.cv.clientWidth, H = L.cv.clientHeight, a = V.dims[P.u]*V.esp[P.u], b = V.dims[P.w]*V.esp[P.w], e = Math.min(W/a, H/b)*L.zoom, fu = !this.sg[P.u], fw = P.w === 2 ? this.sg[2] : !this.sg[1];
    const cu = fu ? a-this.c[P.u] : this.c[P.u], cw = fw ? b-this.c[P.w] : this.c[P.w], ox = L.zoom > 1 ? W/2-cu*e : (W-a*e)/2, oy = L.zoom > 1 ? H/2-cw*e : (H-b*e)/2; return { P, a, b, e, fu, fw, ox, oy, W, H, x: u => ox+(fu ? a-u : u)*e, y: w => oy+(fw ? b-w : w)*e }; }
  punto(k, ev) { if (!this.V) return null; const m = this.marco(k), r = this.lienzos[k].cv.getBoundingClientRect(), x = (ev.clientX-r.left-m.ox)/m.e, y = (ev.clientY-r.top-m.oy)/m.e; if (x < 0 || y < 0 || x > m.a || y > m.b) return null; const p = [...this.c]; p[m.P.u] = m.fu ? m.a-x : x; p[m.P.w] = m.fw ? m.b-y : y; return p; }
  ir(p, zoom) { this.c = [...p]; if (zoom) for (const k in this.lienzos) this.lienzos[k].zoom = zoom; this.pintar(); }
  // contornos: [{pos, idx, color}] con vértices YA en mm del volumen
  segmentos(C, f, val, u, w) { const { pos, idx } = C, r = []; for (let i = 0; i < idx.length; i += 3) { const a = idx[i]*3, b = idx[i+1]*3, c = idx[i+2]*3, A = pos[a+f]-val, B = pos[b+f]-val, D = pos[c+f]-val; if ((A > 0) === (B > 0) && (B > 0) === (D > 0)) continue; const q = []; for (const [p, o, P, O] of [[a,b,A,B],[b,c,B,D],[c,a,D,A]]) if ((P > 0) !== (O > 0)) { const t = P/(P-O); q.push(pos[p+u]+t*(pos[o+u]-pos[p+u]), pos[p+w]+t*(pos[o+w]-pos[p+w])); } r.push(q); } return r; }
  pintar(solo) { if (solo) (this._s ??= new Set()).add(solo); else this._s = new Set(Object.keys(PLANOS)); if (this._r) return; this._r = requestAnimationFrame(() => { this._r = 0; const s = this._s; this._s = null; for (const k of s) this._uno(k); }); }
  _uno(k) {
    const L = this.lienzos[k], cv = L.cv, dpr = Math.min(2, devicePixelRatio), W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return; if (cv.width !== Math.round(W*dpr) || cv.height !== Math.round(H*dpr)) { cv.width = Math.round(W*dpr); cv.height = Math.round(H*dpr); } const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#0c0f11'; g.fillRect(0, 0, W, H); if (!this.V) return;
    const V = this.V, m = this.marco(k), { P } = m, nu = V.dims[P.u], nw = V.dims[P.w], s = [1, V.dims[0], V.dims[0]*V.dims[1]], n = Math.max(0, Math.min(V.dims[P.f]-1, Math.round(this.c[P.f]/V.esp[P.f]))), im = new ImageData(nu, nw), D = V.datos, [a, b] = this.ven, e = 255/(b-a); L.sl.value = n;
    for (let j = 0, o = 0; j < nw; j++) { const jj = m.fw ? nw-1-j : j; let q = n*s[P.f]+jj*s[P.w]+(m.fu ? nu-1 : 0)*s[P.u]; const d = m.fu ? -s[P.u] : s[P.u]; for (let i = 0; i < nu; i++, o += 4, q += d) { const x = (D[q]-a)*e; im.data[o] = im.data[o+1] = im.data[o+2] = x; im.data[o+3] = 255; } }
    const t = L.tmp ??= document.createElement('canvas'); t.width = nu; t.height = nw; t.getContext('2d').putImageData(im, 0, 0); g.imageSmoothingQuality = 'high'; g.drawImage(t, m.ox, m.oy, m.a*m.e, m.b*m.e);
    for (const C of this.contornos) { g.strokeStyle = C.color; g.lineWidth = 1.4; g.beginPath(); for (const [x1, y1, x2, y2] of this.segmentos(C, P.f, this.c[P.f], P.u, P.w)) { g.moveTo(m.x(x1), m.y(y1)); g.lineTo(m.x(x2), m.y(y2)); } g.stroke(); }
    g.strokeStyle = 'rgba(255,255,255,.28)'; g.lineWidth = 1; g.beginPath(); const cx = m.x(this.c[P.u]), cy = m.y(this.c[P.w]); g.moveTo(cx, 0); g.lineTo(cx, H); g.moveTo(0, cy); g.lineTo(W, cy); g.stroke();
    for (const q of this.marcas) { const d = Math.abs(q.p[P.f]-this.c[P.f]), r = q.r || 1.2; if (d > Math.max(r, 2)) continue; const R = q.r ? Math.sqrt(Math.max(0, r*r-d*d))*m.e : 4; g.strokeStyle = g.fillStyle = q.color; g.lineWidth = 2; g.beginPath(); g.arc(m.x(q.p[P.u]), m.y(q.p[P.w]), Math.max(2, R), 0, 7); q.r ? g.stroke() : g.fill(); g.font = '600 11px "Segoe UI",sans-serif'; g.fillText(q.t || '', m.x(q.p[P.u])+Math.max(6, R+4), m.y(q.p[P.w])+4); }
  }
}
