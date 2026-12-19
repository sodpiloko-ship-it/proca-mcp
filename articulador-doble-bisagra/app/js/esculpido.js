// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { normales } from './mallas.js';
import { v } from './mat.js';
import { distanciaAPolilinea } from './margen.js';

export const LIMITE_FORMA = 1.5;
const suave = t => t*t*t*(10+t*(6*t-15));
const punto = (a,i) => [a[3*i],a[3*i+1],a[3*i+2]];

export function recalcularNormales(malla) {
  const n = normales(malla);
  if (malla.nor) malla.nor.set(n);
  else malla.nor = n;
  return malla.nor;
}

export function prepararEsculpido(malla) {
  const {pos,idx} = malla;
  const vecinos = Array.from({length:pos.length/3},()=>[]);
  for (let i=0; i<idx.length; i+=3) for (let j=0; j<3; j++) {
    const a=idx[i+j], b=idx[i+(j+1)%3];
    if (!vecinos[a].includes(b)) vecinos[a].push(b);
    if (!vecinos[b].includes(a)) vecinos[b].push(a);
  }
  // kit0 = forma original del kit; pos0 = kit0 + secciones (la base de lo esculpido); pos = pos0 + esculpido.
  return {pos,idx,pos0:pos.slice(),kit0:pos.slice(),vecinos,nor:recalcularNormales(malla)};
}

export function cambioMaximo(pos,pos0) {
  let max=0;
  for (let i=0; i<pos.length; i+=3)
    max=Math.max(max,(pos[i]-pos0[i])**2+(pos[i+1]-pos0[i+1])**2+(pos[i+2]-pos0[i+2])**2);
  return Math.sqrt(max);
}

export function pesosCervicales({pos},{kit,modo,curva,cerrado=true,banda=.4,rampa=.6,marco}) {
  const peso = new Float32Array(pos.length/3);
  // El plano del kit es un pivote de colocación, no un margen trazado.
  if(kit==="anatomias-v2" && !curva?.length)return peso.fill(1);
  // Descartar tramos lejanos por su caja antes de medir cada segmento.
  const cajas=[];
  if (curva?.length) {
    const poli=cerrado ? [...curva,curva[0]] : curva;
    for (let i=0; i<Math.max(1,poli.length-1); i+=12) {
      const tramo=poli.slice(i,i+13);
      const min=[], max=[];
      for (let k=0; k<3; k++) {
        const coords=tramo.map(p=>p[k]);
        min.push(Math.min(...coords)-banda-rampa);
        max.push(Math.max(...coords)+banda+rampa);
      }
      cajas.push({min,max,tramo});
    }
  }
  for (let i=0; i<peso.length; i++) {
    const p=punto(pos,i);
    let d=cajas.length ? Infinity : v.dot(v.res(p,marco.o),marco.O);
    for (const {min,max,tramo} of cajas) {
      if (p[0]<min[0] || p[0]>max[0] || p[1]<min[1] || p[1]>max[1] || p[2]<min[2] || p[2]>max[2]) continue;
      d=Math.min(d,distanciaAPolilinea(p,tramo,false));
      if (d<=banda) break;
    }
    peso[i]=d<=banda ? 0 : d>=banda+rampa ? 1 : suave((d-banda)/rampa);
  }
  return peso;
}

// Compartir el gesto entre muestras conserva sólo la mayor influencia por vértice.
export const iniciarGesto = ctx => ({inicio:ctx.pos.slice(), alcance:new Map()});
export function cambioGesto(ctx,gesto) {
  const ids=Uint32Array.from(gesto.alcance.keys());
  const extraer = a => {
    const r=new Float32Array(ids.length*3);
    ids.forEach((i,j)=>r.set(a.subarray(i*3,i*3+3),j*3));
    return r;
  };
  return {ids,antes:extraer(gesto.inicio),despues:extraer(ctx.pos)};
}

export function trazo(ctx,opciones) {
  const gesto=iniciarGesto(ctx);
  aplicarMuestra(ctx,{...opciones,gesto});
  recalcularNormales(ctx);
  return cambioGesto(ctx,gesto);
}

export function aplicarMuestra(ctx,{modo,centro,radio,fuerza,peso,tope,gesto,cara,intenso=false,libreKit=false}) {
  const {pos,pos0,nor,vecinos}=ctx;
  const {inicio,alcance}=gesto;
  const directo=cara?.length===3;
  let raiz=-1, min=radio*radio;
  if(!directo)
  for (let i=0; i<pos.length; i+=3) {
    const d=(pos[i]-centro[0])**2+(pos[i+1]-centro[1])**2+(pos[i+2]-centro[2])**2;
    if (d<min) { min=d; raiz=i/3; }
  }
  const cola=new Set(directo ? cara : raiz<0 ? [] : [raiz]);
  const media=(i,leer) => v.esc(vecinos[i].reduce((s,j)=>v.sum(s,leer(j)),[0,0,0]),1/(vecinos[i].length||1));
  const original=i=>punto(inicio,i);
  const suavizado=[];
  for (const i of cola) {
    const t=v.dist(punto(pos,i),centro)/radio;
    if (t>=1) continue;
    for (const j of vecinos[i]) cola.add(j);
    const surco=modo==='surco';
    if (surco && t>=.85) continue;
    const factor=(peso?.[i] ?? 1)*suave(1-t)*(surco ? Math.exp(-4.5*t*t) : 1);
    if (factor<=(alcance.get(i) ?? 0)) continue;
    if(modo==='morph'){alcance.set(i,factor);continue}
    if(modo==='suavizar'){suavizado.push([i,factor]);continue}
    const a=original(i), base=punto(pos0,i);
    const normal=v.uni(v.sum(punto(nor,i),media(i,j=>punto(nor,j))));
    let delta=v.esc(normal,(modo==='agregar' ? 1 : -1)*factor*fuerza);
    // Aproximación con la última separación calculada, fija durante el gesto.
    const salida=v.dot(delta,normal);
    if (tope && salida>0) delta=v.esc(delta,Math.min(1,Math.max(0,tope.sep[i]-tope.holgura)/salida));
    // Recortar sobre la trayectoria para respetar también el tope y la fuerza.
    const r=v.res(a,base), dd=v.dot(delta,delta), rd=v.dot(r,delta);
    if (!dd) continue;
    const libre=Math.max(0,LIMITE_FORMA**2-v.dot(r,r));
    const k=libreKit?1:Math.min(1,(Math.sqrt(rd*rd+dd*libre)-rd)/dd);
    const q=v.sum(a,v.esc(delta,k)).map(Math.fround);
    if (v.dist(a,q)===0) continue;
    pos.set(q,i*3);
    alcance.set(i,factor);
  }

  if(!suavizado.length)return;
  // Actualización simultánea para evitar que la dirección del trazo sesgue la malla.
  const tmp=new Float32Array(suavizado.length*3);
  const vueltas=intenso?16:4;
  const potencia=Math.min(.86,1-Math.exp(-fuerza*(intenso?16:9)));
  for(let paso=0;paso<vueltas;paso++){
    let k=0;
    for(const [i,w] of suavizado){
      const j=i*3, lista=vecinos[i];
      let x=0,y=0,z=0;
      for(const l of lista){x+=pos[l*3];y+=pos[l*3+1];z+=pos[l*3+2]}
      const n=lista.length||1;
      x=x/n-pos[j];y=y/n-pos[j+1];z=z/n-pos[j+2];
      const nx=nor[j],ny=nor[j+1],nz=nor[j+2],h=x*nx+y*ny+z*nz;
      const t=w*potencia*(paso%2===0?.75:-.71);
      let dx=pos[j]-inicio[j]+t*(.25*x+.75*h*nx);
      let dy=pos[j+1]-inicio[j+1]+t*(.25*y+.75*h*ny);
      let dz=pos[j+2]-inicio[j+2]+t*(.25*z+.75*h*nz);
      const salida=dx*nx+dy*ny+dz*nz;
      const g=tope&&salida>0?Math.min(1,Math.max(0,tope.sep[i]-tope.holgura)/salida):1;
      const a=inicio[j]+dx*g,b=inicio[j+1]+dy*g,c=inicio[j+2]+dz*g;
      const l=libreKit?1:Math.min(1,LIMITE_FORMA/(Math.hypot(a-pos0[j],b-pos0[j+1],c-pos0[j+2])||1));
      tmp[k++]=pos0[j]+(a-pos0[j])*l;
      tmp[k++]=pos0[j+1]+(b-pos0[j+1])*l;
      tmp[k++]=pos0[j+2]+(c-pos0[j+2])*l;
    }
    k=0;
    for(const [i,w] of suavizado){
      pos[3*i]=tmp[k++];pos[3*i+1]=tmp[k++];pos[3*i+2]=tmp[k++];
      if(paso===vueltas-1)alcance.set(i,w);
    }
  }
}
