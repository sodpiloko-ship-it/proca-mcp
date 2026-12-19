// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// CONTACTOS EN VIVO. En coordenadas cilíndricas alrededor del eje bicondilar (x, radio, ángulo), cerrar la boca es
// sumar un ángulo constante: el primer contacto es el mínimo de (ángulo superior − ángulo inferior). Es exacto a la
// resolución de la rejilla y basta para resolverlo en cada cuadro sobre los escaneos completos.
import { v, mul, apl, invRigida } from './mat.js';
import { bisagras, marcoEje, pose, RAD, mmAAngulo } from './motor.js';
import { rotEje } from './mat.js';

const PASO = 0.2, AREA_MIN = 0.16; // mm, mm²
function raster(G, nx, nr, x0, r0, X, R, F, idx, mayor) {
  const inv = 1/PASO;
  for (let i = 0; i < idx.length; i += 3) {
    const a=idx[i], b=idx[i+1], c=idx[i+2];
    const ax=(X[a]-x0)*inv, ay=(R[a]-r0)*inv, bx=(X[b]-x0)*inv, by=(R[b]-r0)*inv, cx=(X[c]-x0)*inv, cy=(R[c]-r0)*inv;
    let i0=Math.ceil(Math.min(ax,bx,cx)), i1=Math.floor(Math.max(ax,bx,cx)), j0=Math.ceil(Math.min(ay,by,cy)), j1=Math.floor(Math.max(ay,by,cy));
    if (i0>i1||j0>j1) continue; if (i0<0) i0=0; if (j0<0) j0=0; if (i1>=nx) i1=nx-1; if (j1>=nr) j1=nr-1;
    const D=(bx-ax)*(cy-ay)-(cx-ax)*(by-ay); if (Math.abs(D)<1e-9) continue; const fa=F[a], fb=F[b], fc=F[c];
    for (let j=j0;j<=j1;j++) for (let k=i0;k<=i1;k++) {
      const u=((k-ax)*(cy-ay)-(cx-ax)*(j-ay))/D, w=((bx-ax)*(j-ay)-(k-ax)*(by-ay))/D;
      if (u<-1e-6||w<-1e-6||u+w>1+1e-6) continue;
      const f=fa+u*(fb-fa)+w*(fc-fa), q=j*nx+k; if (mayor ? f>G[q] : f<G[q]) G[q]=f;
    }
  }
}
export class Oclusion {
  // sup/inf: {pos, idx} YA en el marco del articulador. plano: {p, n} en el mismo marco.
  constructor({ sup, inf, plano, banda = 4, excluir = [], areaMin = AREA_MIN }) {
    this.areaMin = areaMin; // con superficies de CBCT se exige más área: un grano suelto no es un contacto
    this.plano = plano; this.banda = banda;
    const alt = (p,i) => (p[i]-plano.p[0])*plano.n[0]+(p[i+1]-plano.p[1])*plano.n[1]+(p[i+2]-plano.p[2])*plano.n[2];
    const fuera = (p,i) => excluir.some(e => (p[i]-e.p[0])**2+(p[i+1]-e.p[1])**2+(p[i+2]-e.p[2])**2 < e.r*e.r);
    const N = inf.pos.length/3; this.X=new Float32Array(N); this.R=new Float32Array(N); this.F=new Float32Array(N); this.valInf=new Uint8Array(N);
    let x0=1e9,x1=-1e9,r0=1e9,r1=-1e9;
    for (let i=0;i<N;i++) { const x=inf.pos[i*3], y=inf.pos[i*3+1], z=inf.pos[i*3+2], r=Math.hypot(y,z); this.X[i]=x; this.R[i]=r; this.F[i]=Math.atan2(y,z);
      if (alt(inf.pos,i*3)>-banda && !fuera(inf.pos,i*3)) { this.valInf[i]=1; if(x<x0)x0=x; if(x>x1)x1=x; if(r<r0)r0=r; if(r>r1)r1=r; } }
    if (!(x1>x0)) throw new Error('No hay superficie inferior cerca del plano oclusal: revisa el montaje o la altura de la zona de contacto');
    this.x0=x0-.4; this.r0=r0-.4; this.nx=Math.ceil((x1-x0)/PASO)+5; this.nr=Math.ceil((r1-r0)/PASO)+5;
    const n=this.nx*this.nr; this.GL=new Float32Array(n).fill(-9); this.GU=new Float32Array(n);
    const fl=[]; for (let i=0;i<inf.idx.length;i+=3) if (this.valInf[inf.idx[i]]&&this.valInf[inf.idx[i+1]]&&this.valInf[inf.idx[i+2]]) fl.push(inf.idx[i],inf.idx[i+1],inf.idx[i+2]);
    raster(this.GL,this.nx,this.nr,this.x0,this.r0,this.X,this.R,this.F,fl,true);
    // superior: solo caras que miran hacia oclusal, dentro de la zona alcanzable
    const M=sup.pos.length/3, mapa=new Int32Array(M).fill(-1), P=[], I=[], ori=[], lx0=x0-14, lx1=x1+14, lr0=r0-16, lr1=r1+16;
    const util=i=>{ const r=Math.hypot(sup.pos[i*3+1],sup.pos[i*3+2]), x=sup.pos[i*3]; return x>lx0&&x<lx1&&r>lr0&&r<lr1&&alt(sup.pos,i*3)<banda+1; };
    for (let i=0;i<sup.idx.length;i+=3) { const t=[sup.idx[i],sup.idx[i+1],sup.idx[i+2]]; if (!t.every(util)) continue;
      const [a,b,c]=t.map(k=>[sup.pos[k*3],sup.pos[k*3+1],sup.pos[k*3+2]]), nn=v.cruz(v.res(b,a),v.res(c,a)); if (v.dot(nn,plano.n)>0.35*v.norma(nn)) continue;
      for (const k of t) { if (mapa[k]<0) { mapa[k]=ori.length; ori.push(k); P.push(sup.pos[k*3],sup.pos[k*3+1],sup.pos[k*3+2]); } I.push(mapa[k]); } }
    this.SP=new Float32Array(P); this.SI=new Uint32Array(I); this.SO=new Uint32Array(ori); this.SX=new Float32Array(ori.length); this.SR=new Float32Array(ori.length); this.SF=new Float32Array(ori.length);
    if (!I.length) throw new Error('No hay superficie superior cerca del plano oclusal');
    this._sup({ D:[-55,0,0], I:[55,0,0] }); this.g0=this._menor(0).gap; // solape (−) o separación (+) del registro, en mm
  }
  _sup(b) {
    const m=invRigida(marcoEje(b)), p=this.SP, n=this.SX.length;
    for (let i=0,j=0;i<n;i++,j+=3) { const a=p[j],c=p[j+1],d=p[j+2], y=m[4]*a+m[5]*c+m[6]*d+m[7], z=m[8]*a+m[9]*c+m[10]*d+m[11]; this.SX[i]=m[0]*a+m[1]*c+m[2]*d+m[3]; this.SR[i]=Math.sqrt(y*y+z*z); this.SF[i]=Math.atan2(y,z); }
    this.GU.fill(9); raster(this.GU,this.nx,this.nr,this.x0,this.r0,this.SX,this.SR,this.SF,this.SI,false); this.b=b;
  }
  _menor(obj) { // k-ésima separación más pequeña (área mínima de contacto), en mm y como ángulo
    const K=Math.round(this.areaMin/PASO**2), t=new Float64Array(K).fill(1e9), G=new Float64Array(K).fill(1e9);
    for (let j=0,q=0;j<this.nr;j++) { const r=this.r0+j*PASO; for (let i=0;i<this.nx;i++,q++) { const l=this.GL[q], u=this.GU[q]; if (l<-8||u>8) continue;
      const a=(u-l)-obj/r; if (a<t[K-1]) { let k=K-1; while(k>0&&t[k-1]>a){t[k]=t[k-1];G[k]=G[k-1];k--;} t[k]=a; G[k]=(u-l)*r; } } }
    return { theta:t[K-1], gap:G[K-1] };
  }
  // Resuelve la mandíbula para un recorrido de cada cóndilo y una apertura incisal (mm)
  resolver(P, sD, sI, apertura=0, incisal=[0,-40,85]) {
    const b=bisagras(P,sD,sI); this._sup(b);
    const exc=Math.max(Math.abs(sD),Math.abs(sI)), obj=this.g0*Math.exp(-exc/0.5); // el solape del registro solo vale en la mordida registrada
    const c=this._menor(obj), choca=c.theta<1e8, pas=mmAAngulo(P.pasador?.valor||0,incisal), ab=mmAAngulo(apertura,incisal);
    const dientes = choca ? c.theta : 0, tope=Math.min(dientes, -pas||dientes), theta=(pas? Math.min(dientes,-pas) : dientes)-ab;
    this.theta=theta; return { M:mul(marcoEje(b),rotEje([1,0,0],-theta)), theta, b, dientes, libre:dientes-theta, choca };
  }
  // Manchas de contacto con la pose actual. tol = grosor del papel articular (mm)
  contactos(tol=0.1) {
    const { nx,nr,GL,GU,theta }=this, vis=new Uint8Array(nx*nr), res=[], g=q=>{ const l=GL[q],u=GU[q]; return l<-8||u>8?9:(u-l-theta)*(this.r0+Math.floor(q/nx)*PASO); };
    for (let q=0;q<vis.length;q++) { if (vis[q]||g(q)>tol) { continue; }
      const pila=[q]; vis[q]=1; let n=0,sx=0,sr=0,mn=9,qm=q;
      while (pila.length) { const a=pila.pop(), i=a%nx, j=(a/nx)|0, d=g(a); n++; sx+=i; sr+=j; if(d<mn){mn=d;qm=a;}
        for (let dj=-1;dj<=1;dj++) for (let di=-1;di<=1;di++) { const ii=i+di,jj=j+dj; if(ii<0||jj<0||ii>=nx||jj>=nr) continue; const b=jj*nx+ii; if(!vis[b]){ if(g(b)<=tol){vis[b]=1;pila.push(b);} } } }
      const area=n*PASO*PASO; if (area<Math.min(1, this.areaMin)) continue;
      const x=this.x0+(qm%nx)*PASO, r=this.r0+((qm/nx)|0)*PASO, f=GL[qm];
      res.push({ area:+area.toFixed(2), separacion:+mn.toFixed(3), local:[x,r*Math.sin(f),r*Math.cos(f)] }); }
    const M=mul(marcoEje(this.b),rotEje([1,0,0],-theta)); for (const c of res) c.mundo=apl(M,c.local);
    return res.sort((a,b)=>b.area-a.area);
  }
  // Separación por vértice (mm) para pintar. 9 = sin antagonista
  medirEdicion(sup,matriz,pos,ids,out){
    const A=matriz.elements,T=sup?invRigida(marcoEje(this.b)):null;
    for(const i of ids){
      const j=i*3,a=pos[j],b=pos[j+1],c=pos[j+2];
      let x=A[0]*a+A[4]*b+A[8]*c+A[12],y=A[1]*a+A[5]*b+A[9]*c+A[13],z=A[2]*a+A[6]*b+A[10]*c+A[14];
      if(T)[x,y,z]=apl(T,[x,y,z]);
      const r=Math.hypot(y,z),u=Math.round((x-this.x0)/PASO),w=Math.round((r-this.r0)/PASO);
      out[i]=9;
      if(u<0||w<0||u>=this.nx||w>=this.nr)continue;
      const q=w*this.nx+u,t=Math.atan2(y,z),ant=sup?this.GL[q]:this.GU[q];
      if(Math.abs(ant)<8)out[i]=((sup?t-ant:ant-t)-this.theta)*r;
    }
  }
  distInf(out) { const {nx,nr,GU,theta}=this; for (let i=0;i<out.length;i++) { if(!this.valInf[i]){out[i]=9;continue;} const a=Math.round((this.X[i]-this.x0)/PASO), b=Math.round((this.R[i]-this.r0)/PASO), u=a>=0&&b>=0&&a<nx&&b<nr?GU[b*nx+a]:9;
      const prof=a>=0&&b>=0&&a<nx&&b<nr?(this.GL[b*nx+a]-this.F[i])*this.R[i]:9; out[i]=u>8||prof>0.6?9:(u-this.F[i]-theta)*this.R[i]; } return out; }
  distSup(out) { out.fill(9); const {nx,nr,GL,theta}=this; for (let i=0;i<this.SO.length;i++) { const a=Math.round((this.SX[i]-this.x0)/PASO), b=Math.round((this.SR[i]-this.r0)/PASO); if(a<0||b<0||a>=nx||b>=nr) continue; const q=b*nx+a, l=GL[q]; if(l<-8||(this.SF[i]-this.GU[q])*this.SR[i]>0.6) continue; out[this.SO[i]]=(this.SF[i]-l-theta)*this.SR[i]; } return out; }
}
// Excursiones guiadas por los dientes: qué contacta en cada milímetro y qué desocluye
export const EXCURSIONES = { protrusiva:{ nombre:'Protrusiva', d:1, i:1 }, lateral_d:{ nombre:'Lateralidad derecha', d:0, i:1 }, lateral_i:{ nombre:'Lateralidad izquierda', d:1, i:0 } };
export function analizar(oc, P, { incisal, diente, hasta=5, paso=1, tol=0.1 }) {
  const conDiente = cs => cs.map(c => ({ ...c, ...(diente?.(c.local)||{}) }));
  oc.resolver(P,0,0,0,incisal); const mip=conDiente(oc.contactos(tol)), sal={ solape_registro_mm:+(-oc.g0).toFixed(3), mip:resumen(mip), excursiones:{} };
  for (const [k,e] of Object.entries(EXCURSIONES)) { const pasos=[];
    for (let s=paso;s<=hasta+1e-6;s+=paso) { const r=oc.resolver(P,e.d*s,e.i*s,0,incisal), c=conDiente(oc.contactos(tol)), m=apl(r.M,incisal); pasos.push({ condilo_mm:s, incisal:m.map((a,i)=>+(a-incisal[i]).toFixed(2)), contactos:resumen(c) }); }
    const trab=k==='lateral_d'?'derecho':k==='lateral_i'?'izquierdo':null, interf=new Set(), guia=new Set();
    for (const p of pasos) for (const c of p.contactos) { if (trab ? c.lado!==trab && c.sector!=='incisivos' : c.sector==='molares'||c.sector==='premolares') interf.add(c.fdi); else guia.add(c.fdi); }
    sal.excursiones[k]={ pasos, guia:[...guia], interferencias:[...interf] }; }
  return sal;
}
const resumen = cs => { const m=new Map(); for (const c of cs) { const k=c.fdi??'?'; const a=m.get(k)||{ fdi:c.fdi, lado:c.lado, sector:c.sector, area_mm2:0, manchas:0 }; a.area_mm2=+(a.area_mm2+c.area).toFixed(2); a.manchas++; m.set(k,a); } return [...m.values()].sort((a,b)=>b.area_mm2-a.area_mm2); };
