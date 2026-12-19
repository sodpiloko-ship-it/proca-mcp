// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {ajustarBorde,bordeAbierto} from './ajuste-cervical.js';
import {iniciarGesto,cambioGesto,cambioMaximo} from './esculpido.js';
import {crearCorte} from './corte-margen.js';
import { CanvasTexture, BufferGeometry, Line, LineBasicMaterial, Points, PointsMaterial, Vector3 } from 'three';
import { apl } from './mat.js';
import { esSuperior } from './piezas.js';
import { spline, longitud, remuestrear, segmentoMasCercano } from './margen.js';

import { zona, indiceTriangulos, proyectarCurva } from './superficie.js';

// Con pocos puntos el spline cruza troneras y se aleja más de 1.5 mm: se busca superficie hasta 4 mm.
const ALCANCE=4;
export function editorMargen({E,el,montaje,aplicar,piezas,arcada,malla,local,marco,estado,avisar,editor}) {
  const cache=new WeakMap();
  function curva(f,m=actual(f)) {
    if (!cache.has(m)) {
      const indices=[], poli=spline(m.puntos,m.cerrado,.15,indices,m.tension);
      const r=m.sobre_superficie!==false && poli.length ?
        proyectarCurva(indiceTriangulos(arcada(f),zona(poli,ALCANCE)),poli,ALCANCE) : {poli,max:0,sueltas:0};
      cache.set(m,{...r,indices});
    }
    return cache.get(m);
  }
  function resumen(f,m=piezas()[f].margen) {
    if (!m) return null;
    return {puntos:m.puntos.length,cerrado:m.cerrado,sobre_superficie:m.sobre_superficie!==false,
      longitud_mm:longitud(curva(f,m).poli,m.cerrado)};
  }
  function exportarMargen(fdi) {
    const m=actual(fdi), {poli,max}=curva(fdi,m);
    return {fdi,marco:'escaneo',cerrado:m.cerrado,puntos_control:m.puntos,curva_360:remuestrear(poli,360,m.cerrado),
      longitud_mm:longitud(poli,m.cerrado),sobre_superficie:m.sobre_superficie!==false,separacion_spline_max_mm:max};
  }
  const linea=new Line(new BufferGeometry(),new LineBasicMaterial({color:0xff7215,transparent:true,depthTest:false}));
  const disco=document.createElement('canvas');
  disco.width=disco.height=64;
  const ctx=disco.getContext('2d');
  ctx.fillStyle='white';ctx.beginPath();ctx.arc(32,32,30,0,2*Math.PI);ctx.fill();
  const map=new CanvasTexture(disco);
  let plano,corte;
  function proyectar(f,m,poli){
    if(!plano)return;
    const c=plano.getContext('2d');
    c.setTransform(2,0,0,2,0,0);c.clearRect(0,0,260,170);
    const xy=p=>{const [x,y]=apl(montaje(f),p);return [x,-y]};
    const pts=m.puntos.map(xy),line=poli.map(xy),todos=pts.concat(line);
    plano.onclick=null;
    if(!pts.length)return;
    const limites=k=>{const a=todos.map(p=>p[k]);return [Math.min(...a),Math.max(...a)]};
    const [l,r]=limites(0),[t,b]=limites(1),esc=Math.min(230/Math.max(.01,r-l),142/Math.max(.01,b-t));
    const pos=([x,y])=>[130+(x-(l+r)/2)*esc,85+(y-(t+b)/2)*esc];
    c.beginPath();line.forEach(p=>c.lineTo(...pos(p)));
    c.strokeStyle='#e66b18';c.lineWidth=2;c.stroke();
    pts.forEach((p,i)=>{
      c.beginPath();c.arc(...pos(p),i===seleccion?6:4,0,Math.PI*2);
      c.fillStyle=i===seleccion?'#ffad12':'#00546a';c.fill();c.strokeStyle='white';c.lineWidth=1;c.stroke();
    });
    plano.onclick=e=>{
      const rect=plano.getBoundingClientRect();
      let best=11,j=-1;
      pts.forEach((p,i)=>{const [x,y]=pos(p),d=Math.hypot(x-260*(e.clientX-rect.left)/rect.width,y-170*(e.clientY-rect.top)/rect.height);if(d<best){best=d;j=i}});
      if(j>=0)elegir(f,j);
    };
  }
  const nodos=new Points(new BufferGeometry(),new PointsMaterial({map,alphaTest:.35,color:0x00546a,size:10,sizeAttenuation:false,transparent:true,depthTest:false}));
  linea.renderOrder=12;
  nodos.renderOrder=13;
  const activo=new Points(new BufferGeometry(),new PointsMaterial({map,alphaTest:.35,color:0xffad12,size:15,sizeAttenuation:false,transparent:true,depthTest:false}));
  activo.renderOrder=14;
  let cursor,seleccion=-1,piezaUI,botones=[],quitar;
  function elegir(f,i){
    seleccion=i;
    botones.forEach((b,j)=>b.setAttribute('aria-pressed',String(j===i)));
    quitar.disabled=i<0;
    dibujar(f);
  }
  const actual=f=>piezas()[f].margen ?? {puntos:[],cerrado:false};
  function guardar(f,puntos,cerrado) {
    const p={...piezas()[f]};
    if (puntos.length) p.margen={...actual(f),sobre_superficie:actual(f).sobre_superficie!==false,puntos,cerrado:cerrado && puntos.length>=4};
    else delete p.margen;
    aplicar(f,p);
  }
  function ocultar() {
    cursor=null;activo.removeFromParent();
    linea.removeFromParent();
    nodos.removeFromParent();
    E.pintar();
  }
  function dibujar(f,m=actual(f)) {
    const grupo=esSuperior(f) ? E.sup : E.inf, A=montaje(f);
    const poli=cache.has(m) || m===piezas()[f].margen ? curva(f,m).poli.slice() : spline(m.puntos,m.cerrado,.15,null,m.tension);
    if (m.cerrado && poli.length) poli.push(poli[0]);
    proyectar(f,m,poli);
    corte?.(arcada(f),m,seleccion,malla(f),local(f),marco(f).O,estado().S.perfilFija);
    for (const [obj,ps] of [[linea,poli],[nodos,m.puntos],[activo,m.puntos[seleccion]?[m.puntos[seleccion]]:[]]]) {
      obj.geometry.dispose();
      obj.geometry=new BufferGeometry().setFromPoints(ps.map(p=>new Vector3(...apl(A,p))));
      obj.visible=!!ps.length;
      grupo.add(obj);
    }
    E.pintar();
  }
  function cercano(f,e) {
    if (!e || !nodos.visible) return -1;
    const rect=E.r.domElement.getBoundingClientRect(), A=montaje(f);
    let min=8, indice=-1;
    actual(f).puntos.forEach((p,i)=>{
      const q=E.proyectar(apl(A,p),!esSuperior(f));
      if (!q) return;
      const d=Math.hypot(q[0]+rect.left-e.clientX,q[1]+rect.top-e.clientY);
      if (d<min) { min=d; indice=i; }
    });
    return indice;
  }
  function borrar(f,e=cursor) {
    const i=cercano(f,e), {puntos,cerrado}=actual(f);
    if (i<0) return false;
    seleccion=-1;
    guardar(f,puntos.filter((_,j)=>j!==i),cerrado);
    return true;
  }
  function iniciar(f,e) {
    const i=cercano(f,e), {puntos,cerrado}=actual(f);
    const escaneo=ev=>E.rayo(ev,[esSuperior(f) ? 'superior' : 'inferior'])?.p;
    const p=i<0 && escaneo(e);
    if (i<0 && !p) return;
    if(i>=0)elegir(f,i);
    const nuevos=puntos.slice();
    let movido=false;
    return {
      mover(ev) {
        movido ||= Math.hypot(ev.clientX-e.clientX,ev.clientY-e.clientY)>3;
        if (!movido || i<0) return;
        const q=escaneo(ev);
        if (q) { nuevos[i]=q; dibujar(f,{...actual(f),puntos:nuevos,cerrado}); }
      },
      terminar() {
        if (movido) {
          if (i>=0 && nuevos[i]!==puntos[i]) guardar(f,nuevos,cerrado);
        } else if (i===0 && puntos.length>=4 && !cerrado) guardar(f,puntos,true);
        else if (i<0) {
          const {indices,poli}=curva(f);
          const {indice,distancia}=segmentoMasCercano(p,poli,cerrado);
          seleccion=indice>=0 && (cerrado || distancia<1) ? indices[indice]+1 : nuevos.length;
          nuevos.splice(seleccion,0,p);
          guardar(f,nuevos,cerrado);
        }
      }
    };
  }
  function panel(f) {
    const m=actual(f), r=resumen(f,m);
    if(piezaUI!==f || seleccion>=r.puntos)seleccion=-1;
    piezaUI=f;
    if(seleccion<0 && r.puntos)seleccion=0;
    const lateral=el('canvas',{width:520,height:300,clase:'corteMargen','aria-label':'Corte transversal del escaneo'});
    const lectura=el('p',{clase:'ayuda',style:'font-variant-numeric:tabular-nums'});
    corte=crearCorte(lateral,lectura);
    const ajustar=el('button',{disabled:!m.cerrado||!bordeAbierto(malla(f)).length||m.sobre_superficie===false,onclick:()=>{
      try{
        const p=piezas()[f],s=curva(f);
        if(s.sueltas)throw Error('Hay tramos fuera del escaneo. Revisa el margen.');
        const ed=editor(),ctx=ed.contexto(f),g=iniciarGesto(ctx);
        const propuesta=ajustarBorde(malla(f),local(f),s.poli);
        if(!propuesta.ids.length)return avisar('El borde ya coincide con el margen.');
        for(const i of propuesta.ids)g.alcance.set(i,1);
        ctx.pos.set(propuesta.pos);ed.refrescar(f);
        aplicar(f,{...p,esculpido:{vertices:ctx.pos.length/3,trazos:(p.esculpido?.trazos??0)+1,max_mm:cambioMaximo(ctx.pos,ctx.pos0),fecha:new Date().toISOString()}},cambioGesto(ctx,g));
      }catch(e){avisar(e.message,true)}
    }},'Ajustar borde al margen');
    plano=el('canvas',{width:520,height:340,clase:'planoMargen','aria-label':'Margen 2D de '+f,title:'Selecciona un punto del margen'});
    botones=m.puntos.map((_,i)=>el('button',{'aria-pressed':String(seleccion===i),onclick:()=>elegir(f,i)},String(i+1)));
    quitar=el('button',{disabled:seleccion<0,onclick:()=>{
      const i=seleccion;if(i<0)return;
      seleccion=-1;guardar(f,m.puntos.filter((_,j)=>j!==i),m.cerrado);
    }},'Eliminar punto');
    const valor=el('span',{},Math.round((m.tension??0)*100)+'%');
    return el('section',{},el('h2',{},'Margen · '+f),plano,lateral,
      el('div',{style:'display:flex;gap:10px;font-size:11px;font-weight:600'},el('span',{style:'color:#00546a'},'Preparación'),el('span',{style:'color:#7441b4'},'Corona'),el('span',{style:'color:#996000'},'Cemento objetivo')),
      lectura,ajustar,
      el('p',{clase:'ayuda'},'Selecciona o arrastra un punto. Clic en el escaneo para insertar. Clic derecho sobre un punto para eliminarlo.'),
      el('div',{clase:'opciones',style:'display:grid;grid-template-columns:repeat(6,1fr);gap:3px;max-height:115px;overflow:auto'},...botones),
      quitar,
      el('label',{clase:'fila'},'Tensión',el('input',{type:'range',min:0,max:100,value:Math.round((m.tension??0)*100),disabled:!r.puntos,
        oninput:e=>{valor.textContent=e.target.value+'%';const preview={...m,tension:+e.target.value/100};curva(f,preview);dibujar(f,preview)},
        onchange:e=>aplicar(f,{...piezas()[f],margen:{...m,tension:+e.target.value/100}})}),valor),
      piezas()[f].unionMargen?el('p',{clase:'ayuda'},'El ajuste modifica el borde exterior. El intradós sigue pendiente.'):el('span',{}),
      el('label',{clase:'linea'},el('input',{type:'checkbox',checked:r.sobre_superficie,
        onchange:e=>aplicar(f,{...piezas()[f],margen:{...m,sobre_superficie:e.target.checked}})}),'Seguir la superficie'),
      el('p',{clase:'ayuda'},'Pega la curva al escaneo. No busca la línea de terminación, tú la ubicas con tus puntos.'),
      el('div',{clase:'fila'},el('button',{disabled:r.cerrado || r.puntos<4,onclick:()=>guardar(f,m.puntos,true)},'Cerrar'),
        el('button',{disabled:!r.puntos,onclick:()=>guardar(f,[],false)},'Borrar margen')),
      el('p',{clase:'ayuda'},r.puntos+' puntos · '+r.longitud_mm.toFixed(1)+' mm · '+(r.cerrado ? 'cerrado' : 'abierto')+
        (r.sobre_superficie && r.puntos ? ' · el spline se separaba hasta '+curva(f,m).max.toFixed(2)+' mm'+
          (curva(f,m).sueltas ? ' · '+curva(f,m).sueltas+' tramos sin superficie cerca: añade puntos ahí' : '') : '')));
  }
  return {cercano,curva,resumen,exportarMargen,panel,dibujar,ocultar,iniciar,borrar,cursor:e=>{ cursor=e; }};
}
