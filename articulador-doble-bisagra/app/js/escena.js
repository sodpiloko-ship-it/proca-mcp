// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Visor 3D: escaneos, hueso, articulador y contactos. El grupo `sup` es fijo; `inf` lleva la pose de la mandíbula.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { trayecto, PARAMS, RAD } from './motor.js';
import { invRigida, mul } from './mat.js';

export const COLOR = { d: 0xc2571a, i: 0x2a66b0 };
const YESO = { superior: 0xe7e0d0, inferior: 0xdde3e6, restauracion: 0xf0cf8a, carillas: 0xf6dfa8, iny_a: 0x7fc4cf, iny_b: 0x9db8e6, craneo: 0xd9cdb4, mandibula: 0xd6c6a4, cbct: 0xdccfb2, imp_sup: 0xe2d6bd, imp_inf: 0xa9c3d6, guia: 0x8fd0c4, implante: 0x8a93a0, camisa: 0xc9a14a, conducto: 0xd0455a };
const m4 = M => new THREE.Matrix4().set(...M);

export class Escena {
  constructor(caja) {
    this.caja = caja; this.r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); this.r.setPixelRatio(Math.min(2, devicePixelRatio)); caja.append(this.r.domElement);
    const gl=this.r.getContext(), dbg=gl.getExtension('WEBGL_debug_renderer_info'), gpu=document.createElement('small');
    gpu.textContent=gl.getParameter(gl.VERSION)+' · '+(dbg?gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER));
    gpu.style='position:absolute;bottom:3px;left:6px;z-index:5;color:#8294ac;font:10px system-ui;pointer-events:none';
    caja.append(gpu);
    this.s = new THREE.Scene(); this.c = new THREE.PerspectiveCamera(24, 1, 5, 4000); this.s.add(this.c);
    const ambiente=new THREE.HemisphereLight(0xffffff,0x8c949b,1.5);this.s.add(ambiente);
    const a = new THREE.DirectionalLight(0xffffff, 1.9); a.position.set(-60, 90, 60); const b = new THREE.DirectionalLight(0xffffff, .7); b.position.set(90, -20, 40); this.c.add(a, a.target, b, b.target); a.target.position.set(0, 0, -100); b.target.position.set(0, 0, -100);
    this.o = new OrbitControls(this.c, this.r.domElement); this.o.enableDamping = false; this.o.addEventListener('change', () => this.pintar()); this.o.minDistance = 60; this.o.maxDistance = 1500;
    this.raiz = new THREE.Group(); this.sup = new THREE.Group(); this.inf = new THREE.Group(); this.eq = [new THREE.Group(), new THREE.Group()]; this.marcas = new THREE.Group(); this.marcasInf = new THREE.Group(); this.cont = new THREE.Group();
    for (const g of [this.sup, this.inf]) g.matrixAutoUpdate = false; this.sup.add(this.eq[0], this.marcas); this.inf.add(this.eq[1], this.cont, this.marcasInf); this.raiz.add(this.sup, this.inf); this.raiz.matrixAutoUpdate = false; this.s.add(this.raiz);
    this.m = {}; this.mueveSuperior = false; this.centro = new THREE.Vector3(0, -40, 45); this.mapa = true; this.M = null;
    this.luces=[ambiente,a,b];
    this.menuVisual();
    new ResizeObserver(() => this.medir()).observe(caja); this.medir(); this.vista('perspectiva');
  }
  medir() { const w = this.caja.clientWidth || 800, h = this.caja.clientHeight || 600; this.r.setSize(w, h); this.c.aspect = w/h; this.c.updateProjectionMatrix(); this.pintar(); }
  pintar() { if (this._p) return; this._p = requestAnimationFrame(() => { this._p = 0; this.r.render(this.s, this.c); this.alPintar?.(); }); }
  acabado(m){
    const [color,rugosidad,metal]=[[null,.62,0],[0xe6dfd3,.96,0],[0xf4f0de,.26,.03],[0xa7b3c6,.37,.42]][this.textura];
    m.color.setHex(color??m.userData.base);
    m.vertexColors=!this.textura&&m.userData.conColor;
    m.roughness=rugosidad;m.metalness=metal;m.needsUpdate=true;
  }
  menuVisual(){
    const menu=document.createElement('nav');menu.id='visualRapido';
    menu.setAttribute('aria-label','Texturas e iluminación');document.body.append(menu);
    const abrir=document.createElement('button');
    abrir.title='Texturas e iluminación';abrir.setAttribute('aria-label',abrir.title);
    abrir.innerHTML='<span class="muestra m0"></span><small>⌃</small>';
    abrir.setAttribute('aria-expanded','false');
    abrir.onclick=()=>abrir.setAttribute('aria-expanded',String(menu.classList.toggle('abierto')));
    menu.append(abrir);
    const grupo=(clave,nombres,aplicar)=>{
      const fila=document.createElement('div');menu.append(fila);
      const elegir=i=>{
        [...fila.children].forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));
        aplicar(i);this.pintar();
        try{localStorage.setItem('proca.'+clave,String(i))}catch{}
      }
      nombres.forEach(([nombre,d],i)=>{
        const b=document.createElement('button');b.title=clave+' · '+nombre;b.setAttribute('aria-label',b.title);
        if(d)b.innerHTML='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="'+d+'"/></svg>';
        else b.innerHTML='<span class="muestra m'+i+'"></span>';
        b.onclick=()=>elegir(i);fila.append(b);
      });
      let i=0;try{i=Number(localStorage.getItem('proca.'+clave))}catch{}
      elegir(nombres[i]?i:0);
    };
    grupo('Textura',[['Original'],['Yeso mate'],['Cerámica'],['Metal']],i=>{
      this.textura=i;abrir.firstChild.className='muestra m'+i;
      for(const o of Object.values(this.m))if(o.material?.userData.mapa)this.acabado(o.material);
    });
    grupo('Iluminación',[
      ['Estándar','M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1'],
      ['Softbox','M3 4h18v12H3zM12 16v5M8 21h8M7 8h10M7 12h10'],
      ['Contraste','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 3v18M15 5v14M18 7v10'],
      ['Fondo negro','M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z']
    ],i=>{
      const valores=[[1.5,1.9,.7],[2.25,1.05,.85],[.65,3,.25],[1.2,2.1,1]][i];
      this.luces.forEach((l,k)=>l.intensity=valores[k]);
      this.luces[1].position.set(...[[-60,90,60],[-30,45,110],[-160,75,0],[-95,110,45]][i]);
      document.body.classList.toggle('fondoOscuro',i===3);
      this.s.background=i===3?new THREE.Color(0x080b10):null;
    });
  }
  material(n, col) {
    const m = new THREE.MeshStandardMaterial({ color: col ? 0xffffff : n.startsWith('pieza_') ? 0x6acbc2 : YESO[n], roughness: .62, metalness: 0, side: THREE.DoubleSide, vertexColors: !!col });
    if (n === 'superior' || n === 'inferior' || n === 'restauracion' || n === 'carillas' || n.startsWith('pieza_')) { // papel articular: separación por vértice → color
      m.userData.base=m.color.getHex();m.userData.conColor=!!col;this.acabado(m);
      m.userData.mapa = { value: 0 };
      m.onBeforeCompile = s => {
        s.uniforms.uMapa = m.userData.mapa;
        s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float sep; attribute float zona; varying float vZona; attribute float fino; varying float vFino; varying float vSep;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSep = sep; vFino = fino; vZona = zona;');
        s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uMapa; varying float vZona; varying float vFino; varying float vSep;').replace('#include <color_fragment>', `#include <color_fragment>
          if (uMapa > 0.5 && vSep < 1.0) { vec3 k = vSep < 0.0 ? vec3(.42,.02,.06) : vSep < .1 ? mix(vec3(.62,.03,.07), vec3(.86,.16,.10), vSep/.1) : vSep < .4 ? mix(vec3(.93,.45,.12), vec3(.95,.76,.30), (vSep-.1)/.3) : mix(vec3(.95,.82,.45), diffuseColor.rgb, (vSep-.4)/.6); diffuseColor.rgb = mix(diffuseColor.rgb, k, vSep < .4 ? .92 : .6); }
          if(vZona>0.) diffuseColor.rgb=mix(diffuseColor.rgb,vec3(1.,.29,.012),.88*sqrt(clamp(vZona,0.,1.)));
          if(vFino>.5) diffuseColor.rgb=vec3(.95,.008,.52);`);
      };
    }
    return m;
  }
  malla(n, datos, grupo) {
    this.quitar(n); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(datos.pos, 3)); g.setIndex(new THREE.BufferAttribute(datos.idx, 1));
    if (datos.nor) g.setAttribute('normal', new THREE.BufferAttribute(datos.nor, 3)); else g.computeVertexNormals();
    if (datos.col) { const c = new Float32Array(datos.col.length); for (let i = 0; i < c.length; i++) c[i] = (datos.col[i]/255)**2.2; g.setAttribute('color', new THREE.BufferAttribute(c, 3)); }
    if (n === 'superior' || n === 'inferior' || n === 'restauracion' || n === 'carillas' || n.startsWith('pieza_')) g.setAttribute('sep', new THREE.BufferAttribute(new Float32Array(datos.pos.length/3).fill(9), 1));
    if(g.attributes.sep)g.setAttribute("zona",new THREE.BufferAttribute(new Float32Array(datos.pos.length/3),1));
    if(g.attributes.sep)g.setAttribute("fino" ,new THREE.BufferAttribute(new Float32Array(datos.pos.length/3),1));
    const o = new THREE.Mesh(g, this.material(n, datos.col)); o.matrixAutoUpdate = false; (grupo === 'inf' ? this.inf : this.sup).add(o); this.m[n] = o; this.pintar(); return o;
  }
  indices(n, idx) { const g = this.m[n]?.geometry; if (g && g.index.array !== idx) { g.setIndex(new THREE.BufferAttribute(idx, 1)); this.pintar(); } }
  quitar(n) { const o = this.m[n]; if (o) { o.removeFromParent(); o.geometry.dispose(); o.material.dispose(); delete this.m[n]; this.pintar(); } }
  colocar(n, M) { if (this.m[n]) { this.m[n].matrix.copy(m4(M)); this.m[n].matrixWorldNeedsUpdate = true; this.pintar(); } }
  capa(n, { visible, opacidad }) { const o = n === 'articulador' ? null : this.m[n]; if (!o) { if (n === 'articulador') { this.eq.forEach(g => g.visible = visible); this.pintar(); } return; } o.visible = visible && opacidad > 0; const t = opacidad < 1; o.material.transparent = t; o.material.opacity = opacidad; o.material.depthWrite = !t; o.material.side = t && !n.startsWith('pieza_') ? THREE.FrontSide : THREE.DoubleSide; o.renderOrder = t ? 5 : 0; o.material.needsUpdate = true; this.pintar(); }
  pose(M) { this.M = M; this.inf.matrix.copy(m4(M)); this.inf.matrixWorldNeedsUpdate = true; this.raiz.matrix.copy(this.mueveSuperior ? m4(invRigida(M)) : new THREE.Matrix4()); this.raiz.matrixWorldNeedsUpdate = true; this.pintar(); }
  separaciones(n, f) { const o = this.m[n]; if (!o) return; const a = o.geometry.getAttribute('sep'); f(a.array); a.needsUpdate = true; o.material.userData.mapa.value = this.mapa ? 1 : 0; this.pintar(); }
  contactos(cs) { // anillos discretos sobre cada mancha
    this.cont.clear(); if (!this.mapa) return; this._gC ??= new THREE.SphereGeometry(.45, 10, 8); this._mC ??= new THREE.MeshBasicMaterial({ color: 0x8c0d18, depthTest: false, transparent: true, opacity: .9 });
    for (const c of cs.slice(0, 60)) { const e = new THREE.Mesh(this._gC, this._mC); e.position.set(...c.local); e.scale.setScalar(Math.min(2, .7+Math.sqrt(c.area)*.5)); e.renderOrder = 9; this.cont.add(e); } this.pintar();
  }
  marcar(lista) { // [{p, color, inf}] en el marco del articulador
    this.marcas.clear(); this.marcasInf.clear(); for (const { p, color, r = 1.1, inf } of lista) { const e = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: .85 })); e.position.set(...p); e.renderOrder = 10; (inf ? this.marcasInf : this.marcas).add(e); } this.pintar();
  }
  // El articulador físico: rama inferior con postes y esferas; rama superior con cajas condíleas inclinadas según el caso
  articulador(P, inc, alto) {
    for (const g of this.eq) g.traverse(o => o.geometry?.dispose()); this.eq.forEach(g => g.clear());
    const val = k => P[k]?.valor ?? PARAMS[k].def, h = val('dic')/2, metal = new THREE.MeshStandardMaterial({ color: 0xc3cacf, roughness: .5, metalness: .15 }), osc = new THREE.MeshStandardMaterial({ color: 0x7d878f, roughness: .5, metalness: .15 });
    const caja = (g, w, a, l, x, y, z, m = metal) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, a, l), m); o.position.set(x, y, z); g.add(o); return o; }, cil = (g, r, l, x, y, z, m = metal) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, l, 28), m); o.position.set(x, y, z); g.add(o); return o; };
    const [U, L] = this.eq, yb = inc[1]-44, yt = Math.max(18, alto+14), zf = inc[2]+16;
    caja(L, 2*h+10, 4, 16, 0, yb, 0); caja(L, 16, 4, zf+8, 0, yb, zf/2); caja(L, 26, 3, 18, 0, yb+10, zf); cil(L, 3.5, 12, 0, yb+5, zf, osc); // base y mesa incisal
    caja(U, 2*h+14, 5, 9, 0, yt, -9); caja(U, 12, 4, zf+14, 0, yt, zf/2-3); const lp = yt-(yb+13)+10; cil(U, 2, lp, 0, yt+10-lp/2, zf, osc); // rama superior y pasador
    for (const [l, S] of [['d', -1], ['i', 1]]) {
      const col = new THREE.MeshStandardMaterial({ color: COLOR[l], roughness: .4, metalness: .15 }); cil(L, 3, -yb-3, S*h, yb/2-2, 0); cil(L, 2.6, 8, S*h, -4, 0, osc); const e = new THREE.Mesh(new THREE.SphereGeometry(5, 32, 24), col); e.position.set(S*h, 0, 0); L.add(e);
      const [y1, z1] = trayecto(P, l, 6), g = new THREE.Group(); g.position.set(S*h, 0, 0); g.rotation.x = Math.atan2(-y1, z1); U.add(g); const vid = new THREE.MeshStandardMaterial({ color: COLOR[l], roughness: .4, transparent: true, opacity: .38, depthWrite: false });
      const t = new THREE.Mesh(new THREE.BoxGeometry(15, 2.6, 24), vid); t.position.set(0, 6.6, 5); g.add(t); const p = new THREE.Mesh(new THREE.BoxGeometry(1.8, 10, 24), vid); p.position.set(-S*7.2, 1.5, 5); p.rotation.y = -S*val('bennett_'+l)*RAD; g.add(p);
      caja(U, 7, Math.max(2, yt-9), 5, S*h, 8+(yt-9)/2, -9);
      const pts = []; for (let s = 0; s <= 10; s += .5) { const [y, z] = trayecto(P, l, s); pts.push(new THREE.Vector3(S*(h+7), y, z)); } const tr = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, .55, 8), new THREE.MeshBasicMaterial({ color: COLOR[l] })); U.add(tr);
    }
    this.pintar();
  }
  vista(n) {
    const c = this.centro, D = { frontal: [0,.06,1], derecha: [-1,.04,0], izquierda: [1,.04,0], oclusal_superior: [0,-1,.001], oclusal_inferior: [0,1,.001], perspectiva: [-.62,.34,.82], condilo_d: [-1,.05,.25], condilo_i: [1,.05,.25] }[n] || [0,0,1];
    const cerca = n.startsWith('oclusal'), t = cerca && this.foco ? this.foco : c, d = cerca ? 250 : n.startsWith('condilo') ? 190 : 430; this.o.target.copy(n === 'condilo_d' ? new THREE.Vector3(-50, -2, 4) : n === 'condilo_i' ? new THREE.Vector3(50, -2, 4) : t);
    this.c.up.set(0, 1, 0); this.c.position.copy(this.o.target).add(new THREE.Vector3(...D).normalize().multiplyScalar(d*Math.max(1, 1.25/this.c.aspect))); this.o.update(); this.pintar();
  }
  acercar(p, d) { const u = this.c.position.clone().sub(this.o.target).normalize(); this.o.target.set(...p); this.c.position.copy(this.o.target).addScaledVector(u, d*Math.max(1, 1.2/this.c.aspect)); this.o.update(); this.pintar(); }
  rayo(ev, nombres) { // punto en coordenadas propias de la malla tocada
    const b = this.r.domElement.getBoundingClientRect(), q = new THREE.Raycaster(); q.setFromCamera(new THREE.Vector2((ev.clientX-b.left)/b.width*2-1, 1-(ev.clientY-b.top)/b.height*2), this.c); this.s.updateMatrixWorld(true);
    const h = q.intersectObjects(nombres.map(n => this.m[n]).filter(o => o?.visible), false)[0]; if (!h) return null; const p = h.object.worldToLocal(h.point.clone()); return { cara:[h.face.a,h.face.b,h.face.c], nombre: Object.keys(this.m).find(k => this.m[k] === h.object), p: [p.x, p.y, p.z] };
  }
  proyectar(p, inf) { this.s.updateMatrixWorld(true); const q = new THREE.Vector3(...p).applyMatrix4((inf ? this.inf : this.sup).matrixWorld).project(this.c), b = this.r.domElement; return q.z > 1 ? null : [(q.x+1)/2*b.clientWidth, (1-q.y)/2*b.clientHeight]; }
  captura(max = 1100) { this.r.render(this.s, this.c); const a = this.r.domElement, k = Math.min(1, max/a.width), c = document.createElement('canvas'); c.width = a.width*k; c.height = a.height*k; const g = c.getContext('2d'); g.fillStyle = '#dfe4e7'; g.fillRect(0, 0, c.width, c.height); g.drawImage(a, 0, 0, c.width, c.height); return c.toDataURL('image/png'); }
}
