// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Lectura de STL (binario/ASCII), PLY (binario/ASCII, con color) y OBJ. Devuelve malla soldada {pos, idx, col?}
const txt = b => new TextDecoder().decode(b);
export function leerMalla(buf, nombre='') {
  const u8=new Uint8Array(buf), cab=txt(u8.subarray(0,Math.min(600,u8.length)));
  if (cab.includes('<HPS')) throw new Error('Este .dcm es una malla propietaria de 3Shape, no un CBCT ni un formato abierto. Expórtala como STL o PLY desde 3Shape y vuelve a cargarla.');
  if (txt(u8.subarray(128,132))==='DICM') throw new Error('Este archivo es DICOM (CBCT): cárgalo en la zona de CBCT.');
  if (cab.startsWith('ply')) return ply(buf,u8);
  if (/\.obj$/i.test(nombre)) return obj(txt(u8));
  const dv=new DataView(buf); if (buf.byteLength>=84 && 84+dv.getUint32(80,true)*50===buf.byteLength) return stlBin(dv);
  if (cab.trimStart().startsWith('solid')) return stlTxt(txt(u8));
  if (buf.byteLength>=84 && 84+dv.getUint32(80,true)*50<=buf.byteLength) return stlBin(dv);
  throw new Error('Formato no reconocido. Se aceptan STL, PLY y OBJ.');
}
function soldar(tri) { // une vértices idénticos (1 µm)
  const n=tri.length/3, cap=1<<Math.ceil(Math.log2(n*2+16)), H=new Int32Array(cap).fill(-1), pos=new Float32Array(tri.length), idx=new Uint32Array(n); let m=0;
  for (let i=0;i<n;i++) { const x=tri[i*3],y=tri[i*3+1],z=tri[i*3+2], a=Math.round(x*1e3),b=Math.round(y*1e3),c=Math.round(z*1e3); let h=(Math.imul(a,73856093)^Math.imul(b,19349663)^Math.imul(c,83492791))&(cap-1);
    for (;;) { const k=H[h]; if (k<0) { H[h]=m; pos[m*3]=x;pos[m*3+1]=y;pos[m*3+2]=z; idx[i]=m++; break; } if (Math.round(pos[k*3]*1e3)===a&&Math.round(pos[k*3+1]*1e3)===b&&Math.round(pos[k*3+2]*1e3)===c) { idx[i]=k; break; } h=(h+1)&(cap-1); } }
  const ok=[]; for (let i=0;i<n;i+=3) if (idx[i]!==idx[i+1]&&idx[i+1]!==idx[i+2]&&idx[i]!==idx[i+2]) ok.push(idx[i],idx[i+1],idx[i+2]);
  return valida({ pos:pos.slice(0,m*3), idx:new Uint32Array(ok) });
}
function valida(m) { if (!m.idx.length) throw new Error('El archivo no contiene una superficie (solo puntos o está vacío)'); for (let i=0;i<m.pos.length;i++) if (!Number.isFinite(m.pos[i])) throw new Error('La malla tiene coordenadas inválidas'); return m; }
function stlBin(dv) { const n=dv.getUint32(80,true), t=new Float32Array(n*9); for (let i=0,o=84;i<n;i++,o+=50) for (let k=0;k<9;k++) t[i*9+k]=dv.getFloat32(o+12+k*4,true); return soldar(t); }
function stlTxt(s) { const t=[], re=/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g; let m; while((m=re.exec(s))) t.push(+m[1],+m[2],+m[3]); return soldar(new Float32Array(t)); }
function obj(s) { const p=[],t=[]; for (const l of s.split('\n')) { if (l.startsWith('v ')) { const a=l.trim().split(/\s+/); p.push(+a[1],+a[2],+a[3]); } else if (l.startsWith('f ')) { const a=l.trim().split(/\s+/).slice(1).map(x=>{const k=parseInt(x);return k<0?p.length/3+k:k-1;}); for(let i=2;i<a.length;i++) t.push(a[0],a[i-1],a[i]); } } return valida({ pos:new Float32Array(p), idx:new Uint32Array(t) }); }
const TAM={char:1,int8:1,uchar:1,uint8:1,short:2,int16:2,ushort:2,uint16:2,int:4,int32:4,uint:4,uint32:4,float:4,float32:4,double:8,float64:8};
function ply(buf,u8) {
  let fin=0; const s=txt(u8.subarray(0,Math.min(20000,u8.length))), m=/end_header\r?\n/.exec(s); if(!m) throw new Error('PLY sin encabezado válido'); fin=m.index+m[0].length;
  const el=[]; let fmt='ascii'; for (const l of s.slice(0,m.index).split(/\r?\n/)) { const a=l.trim().split(/\s+/); if(a[0]==='format') fmt=a[1]; else if(a[0]==='element') el.push({n:a[1],c:+a[2],p:[]}); else if(a[0]==='property') el.at(-1).p.push(a[1]==='list'?{l:1,tc:a[2],ti:a[3],n:a[4]}:{t:a[1],n:a[2]}); }
  let pos,col,nv=0; const idx=[], le=fmt!=='binary_big_endian', dv=new DataView(buf); let o=fin, tk, ti=0; if(fmt==='ascii') tk=txt(u8.subarray(fin)).split(/\s+/).filter(Boolean);
  const lee=t=>{ if(tk) return +tk[ti++]; const q=o; o+=TAM[t]; switch(t){case'char':case'int8':return dv.getInt8(q);case'uchar':case'uint8':return u8[q];case'short':case'int16':return dv.getInt16(q,le);case'ushort':case'uint16':return dv.getUint16(q,le);case'int':case'int32':return dv.getInt32(q,le);case'uint':case'uint32':return dv.getUint32(q,le);case'float':case'float32':return dv.getFloat32(q,le);default:return dv.getFloat64(q,le);} };
  for (const e of el) { if (e.n==='vertex') { nv=e.c; pos=new Float32Array(nv*3); const hay=e.p.some(p=>p.n==='red'||p.n==='diffuse_red'); if(hay) col=new Uint8Array(nv*3); const C={x:0,y:1,z:2}, K={red:0,green:1,blue:2,diffuse_red:0,diffuse_green:1,diffuse_blue:2};
      for(let i=0;i<nv;i++) for(const p of e.p){ if(p.l){const n=lee(p.tc);for(let k=0;k<n;k++)lee(p.ti);continue;} const x=lee(p.t); if(p.n in C) pos[i*3+C[p.n]]=x; else if(p.n in K) col[i*3+K[p.n]]=p.t.startsWith('f')?x*255:x; } }
    else for(let i=0;i<e.c;i++) for(const p of e.p){ if(!p.l){lee(p.t);continue;} const n=lee(p.tc), a=[]; for(let k=0;k<n;k++)a.push(lee(p.ti)); if(e.n==='face'&&/vertex_ind/.test(p.n)) for(let k=2;k<n;k++) idx.push(a[0],a[k-1],a[k]); } }
  const r=valida({ pos, idx:new Uint32Array(idx) }); if(col) r.col=col; return r;
}
export function normales({ pos, idx }) { const n=new Float32Array(pos.length); for (let i=0;i<idx.length;i+=3) { const a=idx[i]*3,b=idx[i+1]*3,c=idx[i+2]*3, ux=pos[b]-pos[a],uy=pos[b+1]-pos[a+1],uz=pos[b+2]-pos[a+2],wx=pos[c]-pos[a],wy=pos[c+1]-pos[a+1],wz=pos[c+2]-pos[a+2], x=uy*wz-uz*wy,y=uz*wx-ux*wz,z=ux*wy-uy*wx; for(const k of [a,b,c]){n[k]+=x;n[k+1]+=y;n[k+2]+=z;} } for(let i=0;i<n.length;i+=3){const l=Math.hypot(n[i],n[i+1],n[i+2])||1;n[i]/=l;n[i+1]/=l;n[i+2]/=l;} return n; }
export function transformar(m, M) { const p=m.pos, r=new Float32Array(p.length); for(let i=0;i<p.length;i+=3){const x=p[i],y=p[i+1],z=p[i+2]; r[i]=M[0]*x+M[1]*y+M[2]*z+M[3]; r[i+1]=M[4]*x+M[5]*y+M[6]*z+M[7]; r[i+2]=M[8]*x+M[9]*y+M[10]*z+M[11];} return { ...m, pos:r }; }
export function aSTL(m, M) { const { pos, idx }=transformar(m,M), n=idx.length/3, b=new ArrayBuffer(84+n*50), d=new DataView(b); d.setUint32(80,n,true); for(let i=0,o=84;i<n;i++,o+=50) for(let k=0;k<3;k++) for(let j=0;j<3;j++) d.setFloat32(o+12+k*12+j*4,pos[idx[i*3+k]*3+j],true); return b; }
