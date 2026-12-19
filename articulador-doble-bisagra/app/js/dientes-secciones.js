// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Herramienta «Secciones» de la pestaña Dientes: mover cúspides, bordes, ángulos línea, tercios vestibulares,
// crestas, fosas, contactos y troneras de una pieza del kit, en simetría con la pieza contralateral.
// Visor de Codex (selector por caras, zona en naranja) + catálogo y simetría (2026-12-18). La matemática vive en secciones.js; aquí sólo están el panel, los puntos del visor y
// el arrastre. La forma se rehace siempre desde piezas[fdi].secciones: nunca se guardan vértices.
import { BufferGeometry, BufferAttribute, CanvasTexture, Points, PointsMaterial, Vector3 } from 'three';
import { v } from './mat.js';
import { influencia, LIMITE_SECCION, catalogo, desplazar, reformar, resumen, limpiar } from './secciones.js';

const EJES = [
  f => 'Mesial – distal',
  f => 'Vestibular – ' + (f < 30 ? 'palatino' : 'lingual'),
  f => (f % 10 < 4 ? 'Incisal' : 'Oclusal') + ' – cervical',
];
const acotar = x => Math.max(-LIMITE_SECCION, Math.min(LIMITE_SECCION, Math.round(x * 20) / 20));

export function editorSecciones({ E, el, avisar, malla, nombre, marco, pieza, piezas, contexto, refrescar, previa, terminar, aplicar, repintar, simetria }) {
  const aplicado = new WeakMap(); // malla → { clave, max }: qué secciones lleva puestas esa malla
  let sel=null,ui=null,anterior=null,claveZona='',sobre=null;
  const catalogos=new WeakMap();
  function cat(f){
    const m=malla(f),ref=pieza(f),base=catalogo(ref);
    if(!m)return base;
    if(catalogos.has(m))return catalogos.get(m);
    const pos=contexto(f).kit0,[ancho,fondo,alto]=ref.dim;
    // El kit v2 ya trae los ángulos línea medidos (zonas.mjs: franja de cervical a oclusal, iguales en la contralateral).
    // Sólo se calculan aquí para piezas que no los traen (kit HD, coronas propias).
    for(const [a,b,id,nombre] of [[1,1,'AMV','Mesiovestibular'],[1,-1,'AML','Mesiolingual'],[-1,1,'ADV','Distovestibular'],[-1,-1,'ADL','Distolingual']]){
      if(base.some(s=>s.id===id))continue;
      let min=Infinity,centro;
      for(let j=0;j<pos.length;j+=3){
        const q=aLocal(f,pos.subarray(j,j+3));
        const r=(q[0]/ancho-a*.39)**2+(q[1]/fondo-b*.39)**2+(q[2]/alto-.55)**2;
        if(r<min){min=r;centro=q}
      }
      if(centro)base.push({id,nombre,grupo:'Ángulos línea',radio:Math.min(ancho,fondo)*.24,centro});
    }
    for(const s of base){
      const q=aMalla(f,s.centro);
      let min=Infinity;
      for(let j=0;j<pos.length;j+=3){
        const dist=(pos[j]-q[0])**2+(pos[j+1]-q[1])**2+(pos[j+2]-q[2])**2;
        if(dist<min){min=dist;s.vertice=j}
      }
    }
    catalogos.set(m,base);return base;
  }
  const mov = f => piezas()[f]?.secciones ?? null;
  const con = (p, m) => { const q = { ...p }; if (m) q.secciones = m; else delete q.secciones; return q; };

  // Pone en la malla la forma que dicen las secciones de la pieza. Barato si no cambió nada.
  function sincronizar(f) {
    const m = malla(f);
    if (!m || !piezas()[f]) return false;
    const clave = JSON.stringify(mov(f));
    if ((aplicado.get(m)?.clave ?? 'null') === clave) return false;
    const ctx = contexto(f), campo = desplazar(ctx.kit0, marco(f), pieza(f).dim, cat(f), mov(f));
    reformar(ctx, campo);
    aplicado.set(m, { clave, max: resumen(mov(f), campo).max_mm });
    refrescar(f);
    return true;
  }

  const disco = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 32;
    const g = c.getContext('2d'); g.beginPath(); g.arc(16, 16, 12, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 4; g.strokeStyle = '#0b1f2a'; g.stroke();
    return new CanvasTexture(c);
  })();
  const capa = (size, color, orden) => {
    const o = new Points(new BufferGeometry(), new PointsMaterial({ size, color, map: disco, alphaTest: .4, sizeAttenuation: false, depthTest: false, transparent: true }));
    o.renderOrder = orden; o.frustumCulled = false; return o;
  };
  const puntos = capa(13, 0x67e8f9, 15), elegido = capa(20, 0xf59e0b, 16);
  const aMalla = (f, l) => { const { o, M, V, O } = marco(f); return [0, 1, 2].map(k => o[k] + l[0] * M[k] + l[1] * V[k] + l[2] * O[k]); };
  const aLocal = (f, p) => { const { o, M, V, O } = marco(f), d = v.res(p, o); return [v.dot(d, M), v.dot(d, V), v.dot(d, O)]; };
  const caras=['Oclusal/incisal','Vestibular','Mesiodistal','Lingual'];
  const porCara=[
    [],
    ['LV','VC','VM','VO','TMv','TDv','AMV','ADV'],
    ['PM','PD','TMg','TDg','TMo','TDo'],
    ['CI','FO','CA','TMl','TDl','AML','ADL']
  ];
  const caraDe=id=>Math.max(0,porCara.findIndex(ids=>ids.includes(id)));
  let cara=0;
  function visibles(f) {
    const pos=malla(f).pos;
    const c=cat(f);
    if(!c.some(s=>caraDe(s.id)===cara))cara=caraDe(c[0].id);
    const vis=c.filter(s=>caraDe(s.id)===cara).map(s=>({id:s.id,p:aLocal(f,pos.subarray(s.vertice,s.vertice+3))}));
    if (!vis.some(x => x.id === sel)) sel = vis[0].id;
    return vis;
  }
  function zona(f,id){
    const obj=E.m[nombre(f)],attr=obj?.geometry.attributes.zona;
    if(!attr)return;
    if(anterior===attr&&claveZona===id)return;
    if(anterior&&anterior!==attr){anterior.array.fill(0);anterior.needsUpdate=true}
    const s=cat(f).find(t=>t.id===id);
    if(!s)return;
    const pos=contexto(f).kit0,alto=pieza(f).dim[2];
    for(let j=0;j<pos.length;j+=3)attr.array[j/3]=influencia(aLocal(f,pos.subarray(j,j+3)),s,alto);
    anterior=attr;claveZona=id;attr.needsUpdate=true;E.pintar();
  }
  function apuntar(f,e){
    const obj=E.m[nombre(f)];
    if(!obj||!obj.visible)return;
    let id=null,min=12;
    if(e){
      const r=E.r.domElement.getBoundingClientRect();
      for(const c of visibles(f)){
        const q=obj.localToWorld(new Vector3(...aMalla(f,c.p))).project(E.c);
        const d=Math.hypot(r.left+(1+q.x)*r.width/2-e.clientX,r.top+(1-q.y)*r.height/2-e.clientY);
        if(d<min){min=d;id=c.id}
      }
    }
    if(sobre!==id){sobre=id;zona(f,id??sel)}
    return id;
  }
  function dibujar(f) {
    const obj = E.m[nombre(f)];
    if (!obj || !piezas()[f]) return ocultar();
    sobre=null;visibles(f);zona(f,sel);
    const vis = visibles(f), attr = a => new BufferAttribute(new Float32Array(a.flatMap(x => aMalla(f, x.p))), 3);
    puntos.geometry.setAttribute('position', attr(vis.filter(x => x.id !== sel)));
    elegido.geometry.setAttribute('position', attr(vis.filter(x => x.id === sel)));
    for (const o of [puntos, elegido]) if (o.parent !== obj) obj.add(o);
    E.pintar();
  }
  function ocultar() { if(anterior){anterior.array.fill(0);anterior.needsUpdate=true;anterior=null}sobre=null; puntos.removeFromParent(); elegido.removeFromParent(); ui = null; E.pintar(); }

  function iniciar(f, e) {
    const obj = E.m[nombre(f)], rect = E.r.domElement.getBoundingClientRect();
    const pantalla = p => { const q = obj.localToWorld(new Vector3(...p)).project(E.c); return [rect.left + (q.x + 1) / 2 * rect.width, rect.top + (1 - q.y) / 2 * rect.height, q.z]; };
    let cerca = null, min = 16;
    for (const c of visibles(f)) { const [x, y] = pantalla(aMalla(f, c.p)), d = Math.hypot(x - e.clientX, y - e.clientY); if (d < min) { min = d; cerca = c; } }
    if (!cerca) { // clic en la superficie: elige la sección más cercana del grupo
      const hit = E.rayo(e, [nombre(f)]);
      if (!hit) return null;
      const q=aLocal(f,hit.p);
      sel=visibles(f).reduce((a,b)=>v.dist(a.p,q)<v.dist(b.p,q)?a:b).id;
      return { mover() {}, terminar: repintar };
    }
    sel = cerca.id;dibujar(f);
    const z = pantalla(aMalla(f, cerca.p))[2], inv = obj.matrixWorld.clone().invert();
    const punto = ev => new Vector3(2 * (ev.clientX - rect.left) / rect.width - 1, 1 - 2 * (ev.clientY - rect.top) / rect.height, z).unproject(E.c).applyMatrix4(inv).toArray();
    const inicio = punto(e), base = mov(f) ?? {}, d0 = base[sel] ?? [0, 0, 0], { M, V, O } = marco(f);
    let movido = false;
    return {
      mover(ev) {
        const d = v.res(punto(ev), inicio);
        movido = true;
        previa(f, limpiar({ ...base, [sel]: [M, V, O].map((eje, k) => ev.shiftKey && k < 2 ? d0[k] : acotar(d0[k] + v.dot(d, eje))) }));
      },
      terminar() { if (movido) terminar(); else repintar(); },
    };
  }

  // Durante un arrastre no se repinta el panel: sólo se reflejan los valores.
  function reflejar(f) {
    if (!ui) return;
    const d = mov(f)?.[sel] ?? [0, 0, 0];
    ui.campos.forEach(([num, r], k) => { num.value = r.value = d[k]; });
    ui.lectura.textContent = lectura(f);
  }
  function lectura(f) {
    const n = Object.keys(mov(f) ?? {}).length, max = aplicado.get(malla(f))?.max ?? 0;
    return n ? `${n} ${n === 1 ? 'sección movida' : 'secciones movidas'} · cambio máximo ${max.toFixed(2)} mm` : 'Sin secciones movidas';
  }
  function panel(f) {
    const p = piezas()[f], m = mov(f) ?? {}, c = cat(f);
    visibles(f);
    const d = m[sel] ?? [0, 0, 0], campos = [];
    const selector=el('div',{clase:'opciones',style:'display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:8px'},...caras.map((nombre,i)=>
      el('button',{'aria-pressed':String(cara===i),disabled:!c.some(s=>caraDe(s.id)===i),
        onclick:()=>{if(cara!==i){cara=i;sel=null;sobre=null;repintar()}}},nombre)));
    const lista=el('div',{clase:'opciones puntosAnatomia'},...c.filter(s=>caraDe(s.id)===cara).map(s=>{
      const title=s.grupo+' · '+s.nombre;
      return el('button',{title,'aria-label':title,'aria-pressed':String(sel===s.id),style:'padding:4px 0;font-size:12px',
        onmouseenter:()=>{zona(f,s.id);rotulo.textContent=title},onmouseleave:()=>{zona(f,sel);rotulo.textContent=actual.grupo+' · '+actual.nombre},onclick:()=>{sel=s.id;repintar()}},s.id+(m[s.id]?' •':''));
    }));
    const actual=c.find(s=>s.id===sel);
    const rotulo=el('p',{},actual.grupo+' · '+actual.nombre);
    // Simetría: lo que se mueve aquí se mueve igual en la pieza del otro lado.
    const otra = simetria.otra(f), par = simetria.par(f);
    const aviso = par && simetria.activa() && !simetria.iguales(f) ? el('div', { clase: 'fila' }, el('p', { clase: 'nota ojo crece' }, 'La ' + otra + ' tiene secciones distintas.'),
      el('button', { title: 'Copia todas las secciones de esta pieza a la ' + otra, onclick: () => simetria.copiar(f) }, 'Igualar')) : null;
    const cuerpo=el('section',{},el('h2',{},'Anatomía · Secciones'),simetria.casilla(f),aviso,
      selector,rotulo,lista,
      el('p',{clase:'ayuda'},'Naranja indica cuánto se mueve la superficie. Shift limita el arrastre a la altura.'));
    const texto = el('p', { clase: 'ayuda' }, lectura(f));
    cuerpo.append(el('div', { clase: 'fila' },
      el('button', { disabled: !m[sel], onclick: () => aplicar(f, con(p, limpiar({ ...m, [sel]: [0, 0, 0] }))) }, 'Reiniciar sección'),
      el('button', { disabled: !Object.keys(m).length, onclick: () => aplicar(f, con(p, null)) }, 'Reiniciar todas')), texto);
    ui = { campos, lectura: texto };
    return cuerpo;
  }
  return { apuntar, sincronizar, dibujar, ocultar, iniciar, reflejar, panel, con, catalogo: cat, elegir: (f, id) => { cara=caraDe(id);sel=id; } };
}
