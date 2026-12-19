// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {esSuperior} from './piezas.js';
import {icono} from './iconos.js';
import {ampliar} from './refinar.js';
import { BufferGeometry, LineLoop, LineBasicMaterial, Vector3 } from 'three';
import { apl } from './mat.js';
import { invSimilitud } from './piezas.js';
import { prepararEsculpido, pesosCervicales, iniciarGesto, cambioGesto, aplicarMuestra, LIMITE_FORMA,
  cambioMaximo, recalcularNormales } from './esculpido.js';

export function editorEsculpido({E,el,api,estado,avisar,espesor,malla,nombre,marco,local,piezas,aplicar,curvaMargen}) {
  const contextos=new WeakMap(), pendientes=new Map(), colas=new Map();
  const ajustes={modo:'agregar',radio:1.2,fuerza:.1};
  const anillo=new LineLoop(new BufferGeometry().setFromPoints(Array.from({length:64},(_,i)=>{
    const a=i*Math.PI/32;
    return new Vector3(Math.cos(a),Math.sin(a),0);
  })),new LineBasicMaterial({color:0x00e5ff,transparent:true,depthTest:false}));
  anillo.renderOrder=14;
  function contexto(f) {
    const m=malla(f);
    if (!contextos.has(m)) contextos.set(m,prepararEsculpido(m));
    return contextos.get(m);
  }
  const ruta=f=>'/api/casos/'+estado().id+'/archivos/'+(piezas()[f]?.unionMargen?'ajuste_':'esc_')+f+'.vol';
  async function cargar(f) {
    const p=piezas()[f];
    if (!p.esculpido) return;
    const ctx=contexto(f), url=ruta(f);
    try {
      await colas.get(url);
      const bytes=await (await api(url)).arrayBuffer();
      if (bytes.byteLength!==p.esculpido.vertices*12)
        throw new Error('No coincide el número de vértices');
      const delta=ampliar(new Float32Array(bytes),malla(f));
      if (!delta.every(Number.isFinite) || (p.kit!=="anatomias-v2" && cambioMaximo(delta,new Float32Array(delta.length))>LIMITE_FORMA+.0001))
        throw new Error('Desplazamiento inválido');
      for (let i=0; i<delta.length; i++) ctx.pos[i]=ctx.pos0[i]+delta[i];
      recalcularNormales(ctx);
    } catch (e) {
      throw new Error("No se pudo recuperar el esculpido "+f+": "+e.message);

    }
  }
  // Serializar por URL: un PUT lento no debe resucitar una forma borrada.
  function guardar(f) {
    const url=ruta(f), datos=piezas()[f]?.esculpido;
    clearTimeout(pendientes.get(url)?.timer);
    const ctx=datos && contexto(f);
    const body=datos && ctx.pos.map((x,i)=>x-ctx.pos0[i]);
    function enviar() {
      pendientes.delete(url);
      const tarea=(colas.get(url) ?? Promise.resolve()).then(async ()=>{
        if (body) await api(url,{method:'PUT',body});
        else {
          const r=await fetch(url,{method:'DELETE'});
          if (!r.ok && r.status!==404) throw new Error('No se pudo borrar la forma');
        }
      }).catch(e=>avisar('Esculpido '+f+': '+e.message,true))
        .finally(()=>{ if (colas.get(url)===tarea) colas.delete(url); });
      colas.set(url,tarea);
    }
    if (body) pendientes.set(url,{timer:setTimeout(enviar,1000),enviar});
    else enviar();
  }
  function vaciar() {
    for (const {timer,enviar} of pendientes.values()) { clearTimeout(timer); enviar(); }
  }
  function refrescar(f,final=true) {
    const g=E.m[nombre(f)]?.geometry;
    if (final) recalcularNormales(contexto(f));
    if (!g) return;
    g.attributes.position.needsUpdate=true;
    if (final) g.attributes.normal.needsUpdate=true;
    g.boundingSphere=null;
    g.boundingBox=null;
    if(!final)espesor(f);
    E.pintar();
  }
  function restaurar(f,cambio,lado) {
    const {pos}=contexto(f), a=cambio[lado];
    cambio.ids.forEach((i,j)=>pos.set(a.subarray(3*j,3*j+3),3*i));
    refrescar(f);
  }
  function restablecer(f,quitar=false) {
    const p={...piezas()[f]};
    delete p.esculpido;
    const {pos,pos0}=contexto(f), ids=[];
    for (let i=0; i<pos.length; i+=3)
      if (pos[i]!==pos0[i] || pos[i+1]!==pos0[i+1] || pos[i+2]!==pos0[i+2]) ids.push(i/3);
    const cambio=cambioGesto({pos:pos0},{inicio:pos,alcance:new Set(ids)});
    restaurar(f,cambio,'despues');
    aplicar(f,quitar ? null : p,cambio);
  }
  const escala=A=>Math.hypot(A[0],A[4],A[8]);
  function ocultar() { anillo.removeFromParent(); E.pintar(); }
  let cara;
  function apuntar(f,e) {
    if(ajuste)return;
    const obj=E.m[nombre(f)], hit=E.rayo(e,[nombre(f)]);
    if (!hit) return ocultar();
    if (anillo.parent!==obj) obj.add(anillo);
    anillo.position.set(...hit.p);
    anillo.scale.setScalar(ajustes.radio/escala(local(f)));
    obj.getWorldQuaternion(anillo.quaternion).invert().multiply(E.c.quaternion);
    E.pintar();
    cara=hit.cara;return hit.p;
  }
  let x=null, ultimo=null, ajuste=null;
  const aviso=document.createElement('output');
  aviso.style='position:fixed;top:16%;left:44%;padding:9px 16px;background:#142433;color:white;border-radius:8px;pointer-events:none;z-index:9999';
  function cancelar(){ajuste=null;aviso.remove()}
  function regular(shift,f){
    if(ajuste)return;
    if(ultimo && ultimo.target===E.r.domElement)apuntar(f,ultimo);
    const k=shift?'fuerza':'radio';
    ajuste={k,x,v:ajustes[k],f};
    document.body.append(aviso);
    actualizar(x);
  }
  function actualizar(px){
    const {k,v}=ajuste,r=k==='radio';
    ajuste.x??=px;
    const valor=v+((px??0)-(ajuste.x??0))*(r?.012:.0015);
    ajustes[k]=Math.max(r?.3:.02,Math.min(r?4:.5,valor));

    const input=document.querySelector('#p-di input[aria-label="'+(r?'Radio':'Fuerza')+'"]');
    if(input){input.value=ajustes[k];input.dispatchEvent(new Event('input'))}
    aviso.textContent=(r?'Radio ':'Potencia ')+ajustes[k].toFixed(2)+' mm';
    if(anillo.parent){
      anillo.scale.setScalar(ajustes.radio/escala(local(ajuste.f)));
      E.pintar();
    }
  }
  window.addEventListener('pointermove',ev=>{ultimo=ev;x=ev.clientX;if(ajuste)actualizar(x)},true);
  window.addEventListener('keyup',ev=>{if(ev.key.toLowerCase()==='f')cancelar()});
  window.addEventListener('blur',cancelar);
  function iniciar(f,e) {
    const centro=apuntar(f,e);
    if (!centro) return;
    const ctx=contexto(f), gesto=iniciarGesto(ctx), p=piezas()[f], m=p.margen;
    const A=local(f), inv=invSimilitud(A), s=escala(A);
    const curva=m && curvaMargen(f).poli.map(q=>apl(inv,q));
    const peso=pesosCervicales(ctx,{kit:p.kit,modo:ajustes.modo,curva,cerrado:m?.cerrado,marco:marco(f),banda:(p.unionMargen?.08:.4)/s,rampa:(p.unionMargen?.32:.6)/s});
    const sep=E.m[nombre(f)].geometry.attributes.sep.array;
    const objP=E.m[nombre(f)],sup=esSuperior(f);
    const medir=ids=>{
      const oc=estado().oc;
      if(!oc||!Number.isFinite(oc.theta))return;
      oc.medirEdicion(sup,objP.matrix,ctx.pos,ids,sep);
      objP.geometry.attributes.sep.needsUpdate=true;
      E.pintar();
    };
    const tope=estado().oc && Number.isFinite(estado().oc.theta) && {sep:sep.map(x=>x/s),holgura:(estado().S.perfilFija?.antagonistGapMm??.05)/s};
    const opciones={libreKit:p.kit==='anatomias-v2',modo:e.shiftKey&&ajustes.modo==='agregar'?'quitar':ajustes.modo,radio:ajustes.radio/s,fuerza:ajustes.fuerza/s,peso,tope,gesto};
    let anterior;
    function muestra(q,intenso=false) {
      if (!q) return;
      if(anterior && Math.hypot(...q.map((x,i)=>x-anterior[i]))<opciones.radio*.18)return;
      anterior=q;
      const paso=iniciarGesto(ctx);
      aplicarMuestra(ctx,{...opciones,centro:q,cara,intenso,gesto:paso});
      for(const i of paso.alcance.keys())gesto.alcance.set(i,1);
      medir(paso.alcance.keys());
      if(tope)for(const i of paso.alcance.keys())tope.sep[i]=sep[i]/s;
      recalcularNormales(ctx);
      E.m[nombre(f)].geometry.attributes.normal.needsUpdate=true;
      refrescar(f,false);
    }
    const morph=opciones.modo==='morph';
    let mover=ev=>{
      if(ajustes.modo==='agregar')opciones.modo=ev.shiftKey?'quitar':'agregar';
      muestra(apuntar(f,ev),ev.ctrlKey);
    };
    if(morph){
      const obj=E.m[nombre(f)],cam=E.c,rect=E.r.domElement.getBoundingClientRect();
      const z=obj.localToWorld(new Vector3(...centro)).project(cam).z;
      const inv=obj.matrixWorld.clone().invert();
      const punto=ev=>new Vector3(2*(ev.clientX-rect.left)/rect.width-1,1-2*(ev.clientY-rect.top)/rect.height,z).unproject(cam).applyMatrix4(inv);
      const origen=punto(e);
      aplicarMuestra(ctx,{...opciones,centro,cara});
      if(!gesto.alcance.size)avisar('Zona protegida del margen');
      const libre=p.kit==='anatomias-v2';
      mover=ev=>{
        const d=punto(ev).sub(origen).multiplyScalar(ajustes.fuerza/.1);
        for(const [i,w] of gesto.alcance){
          const j=3*i, a=new Vector3().fromArray(gesto.inicio,j), base=new Vector3().fromArray(ctx.pos0,j);
          const delta=d.clone().multiplyScalar(w);
          if(tope){
            const n=new Vector3().fromArray(ctx.nor,j),salida=delta.dot(n);
            if(salida>0)delta.multiplyScalar(Math.min(1,Math.max(0,tope.sep[i]-tope.holgura)/salida));
          }
          a.add(delta);
          if(!libre)a.sub(base).clampLength(0,LIMITE_FORMA).add(base);
          a.toArray(ctx.pos,j);
        }
        medir(gesto.alcance.keys());
        anillo.position.set(...centro).add(d);
        const g=obj.geometry;
        g.computeVertexNormals();
        g.attributes.normal.needsUpdate=true;
        refrescar(f,false);
      };
    }else muestra(centro,e.ctrlKey);
    return {
      mover,
      terminar() {
        if (!gesto.alcance.size || !ctx.pos.some((x,i)=>x!==gesto.inicio[i])) return;
        refrescar(f);
        const esculpido={vertices:ctx.pos.length/3,trazos:(p.esculpido?.trazos ?? 0)+1,
          max_mm:cambioMaximo(ctx.pos,ctx.pos0)*s,fecha:new Date().toISOString()};
        aplicar(f,{...p,esculpido},cambioGesto(ctx,gesto));
      }
    };
  }
  let shift=false,agregar;
  function signo(valor){
    shift=valor;
    if(!agregar)return;
    const resta=shift&&ajustes.modo==='agregar';
    const icon=icono(el,resta?'quitar':'agregar');
    agregar.innerHTML=icon.innerHTML;agregar.title=icon.title;agregar.setAttribute('aria-label',icon.title);
    agregar.style.background=resta?'#b04136':'';
  }
  for(const tipo of ['keydown','keyup'])window.addEventListener(tipo,e=>{if(e.key==='Shift'&&!e.repeat)signo(e.shiftKey)});
  window.addEventListener('blur',()=>signo(false));
  function mostrarCtrl(ctrl){
    const nodo=document.getElementById('modoSuave');
    const activo=ctrl && ajustes.modo==='suavizar';
    if(nodo){
      nodo.textContent=activo?'Súper suavizar · Ctrl activo':'Ctrl + arrastre para súper suavizar';
      nodo.style.color=activo?'#1456bf':'';
    }
    anillo.material.color.setHex(activo?0xff9c32:0x00e5ff);
    E.pintar();
  }
  for(const tipo of ['keydown','keyup'])window.addEventListener(tipo,e=>{if(e.key==='Control')mostrarCtrl(e.ctrlKey)});
  window.addEventListener('blur',()=>mostrarCtrl(false));
  function panel(f) {
    const r=piezas()[f].esculpido;
    function rango(k,t,min,max,step) {
      const lectura=el('span',{}), input=el('input',{type:'range',min,max,step,value:ajustes[k],'aria-label':t});
      input.oninput=()=>{ ajustes[k]=+input.value; lectura.textContent=ajustes[k].toFixed(2)+' mm'; };
      input.oninput();
      return el('div',{},el('div',{clase:'fila'},icono(el,t,()=>input.focus()),lectura),input);
    }
    const modos=el('div',{clase:'fila opciones'});
    for (const modo of ['agregar','suavizar','morph','surco']) {
      const b=icono(el,modo,null,ajustes.modo===modo);
      if(modo==="agregar"){agregar=b;signo(shift)}
      b.onclick=()=>{
        ajustes.modo=modo;signo(shift);
        for (const x of modos.children) x.setAttribute('aria-pressed',String(x===b));
      };
      modos.append(b);
    }
    return el('section',{},el('h2',{},'Esculpir'),modos,el('p',{id:'modoSuave',clase:'ayuda'},'Ctrl + arrastre para súper suavizar'),
      rango('radio','Radio',.3,4,.1),rango('fuerza','Fuerza',.02,.5,.01),
      el('button',{disabled:!r,onclick:()=>restablecer(f)},'Restablecer forma'),
      el('p',{clase:'ayuda'},(r?.trazos ?? 0)+' trazos · cambio máximo '+(r?.max_mm ?? 0).toFixed(2)+' mm'));
  }
  return {ajustes,regular,cancelar,bloqueado:()=>!!ajuste,panel,apuntar,iniciar,ocultar,restaurar,restablecer,guardar,cargar,vaciar,contexto,refrescar};
}
