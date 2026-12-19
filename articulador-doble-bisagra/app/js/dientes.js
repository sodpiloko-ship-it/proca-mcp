// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {icono} from './iconos.js';
import {refinar} from './refinar.js';
import { perfilCaso } from './perfil.js';
import { asentar, ajustarAltura } from './dientes-asentar.js';
import { editorMargen } from './dientes-margen.js';
import { editorEsculpido } from './dientes-esculpir.js';
import { editorSecciones } from './dientes-secciones.js';
import { Vector3, Matrix4 } from 'three';
import { mul, v, apl, invRigida } from './mat.js';
import { ligaPlano, desajuste, marcoOclusal, matrizSector, SECTORES, LIMITES_SECTOR, MOV_SECTOR0, SECTOR_ESPEJO, espejoSector } from './plano.js';
import { validar as validarSecciones, reflejo, simetricas } from './secciones.js';
import { leerMalla, normales, transformar, aSTL } from './mallas.js';
import { POSE0, LIMITES, ordenFDI, esSuperior, marcoPieza, matrizPieza, escalarPieza, contraparte, contralateral, reflejoPose } from './piezas.js';

const campos = { m:'Mesial–distal', v:'Vestibular–lingual', o:'Altura', inclinacion:'Inclinación', torque:'Torque', giro:'Giro' };
const nombre = f => 'pieza_'+f;
const unidad = k => LIMITES[k] === 5 ? 'mm' : '°';
const limitar = (k,x) => Math.max(-LIMITES[k], Math.min(LIMITES[k],x));
// Las piezas nuevas salen del kit v2, ligado al plano oclusal. Las del HD (fase 1) siguen abriendo con su similitud.
const KITS = ['anatomias-hd','anatomias-v2'], KIT_NUEVO = 'anatomias-v2';
const ARCADAS = { ambas:'14 + 14', superior:'Superior', inferior:'Inferior' };
const CAMPOS_SECTOR = { lateral:['Derecha – izquierda','mm'], anterior:['Atrás – adelante','mm'], altura:['Altura sobre el plano','mm'], giro:['Giro','°'] };

export function editorDientes({estado,E,el,api,avisar,guardar,montar,medirAltura,capas,bajar}) {
  const panel = document.querySelector('#p-di'), canvas = E.r.domElement;
  let sel, timer, arrastre, previo, previoPar, lectura, generacion = 0;
  const kits = {};
  const atras = [], adelante = [], controles = {}, bloques = new Map(), medidas = new Map();
  const piezas = () => estado().S.piezas;
  const lista = () => Object.keys(piezas()).map(Number);
  const pieza = f => piezas()[f].referencia ?? kits[piezas()[f].kit].piezas[f];
  const marco = f => marcoPieza(pieza(f).filas4x4);
  const local = f => {
    const p=piezas()[f], {o,M,V,O}=marco(f);
    const A=escalarPieza(matrizPieza(piezas()[f].base,marco(f),piezas()[f].pose),marco(f).o,piezas()[f].escala ?? 1);
    if(!p.ejes)return A;
    const B=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
    for(const [k,u] of [M,V,O].entries())for(let j=0;j<3;j++){
      const t=(p.ejes[k]-1)*u[j];
      for(let l=0;l<3;l++) B[4*j+l]+=t*u[l];
      B[4*j+3]-=t*v.dot(o,u);
    }
    return mul(A,B);
  };
  const montaje = f => esSuperior(f) ? estado().M : estado().Minf();
  const malla = f => piezas()[f] && estado().datos.piezas?.[piezas()[f].kit+':'+f];
  async function traerKit(k) {
    if (!KITS.includes(k)) throw new Error('Kit incompatible');
    return kits[k] ??= await (await api('/api/kits/'+k)).json();
  }
  const casoPlano = () => { const {arc} = estado(); return {p:arc.plano.p, n:arc.n, puntos:arc.puntos}; };
  // La liga al plano oclusal se calcula una vez y vale para todas las piezas v2 del caso.
  function liga() {
    const {S} = estado();
    return S.liga ??= {kit:KIT_NUEVO, base:ligaPlano(kits[KIT_NUEVO].plano_oclusal,casoPlano()), fecha:new Date().toISOString()};
  }

  let herramienta='Mover', editado=false;
  const trazosNuevos=new Set();
  const arcada=f=>estado().datos[esSuperior(f) ? 'superior' : 'inferior'];
  const margen=editorMargen({E,el,montaje,aplicar,piezas,arcada,malla,local,marco,estado,avisar,editor:()=>pincel});
  const pincel=editorEsculpido({E,el,api,estado,avisar,espesor,malla,nombre,marco,local,piezas,aplicar,curvaMargen:margen.curva});
  const sec=editorSecciones({E,el,avisar,malla,nombre,marco,pieza,piezas,contexto:pincel.contexto,refrescar:pincel.refrescar,
    previa:previaSecciones,terminar,aplicar:aplicarSecciones,repintar:()=>pintar(),
    simetria:{activa:simetria, casilla:casillaSimetria, par:parDe, otra:contralateral,
      iguales:f => simetricas(piezas()[f]?.secciones,piezas()[parDe(f)]?.secciones), copiar:f => aplicarSecciones(f,piezas()[f],true,true)}});

  function salir() {
    pincel.cancelar();
    if (arrastre) finalizar();
    if (herramienta==='Esculpir') {
      const r=piezas()[sel]?.esculpido;
      if (r && trazosNuevos.has(r)) {
        estado().S.bitacora.push({t:new Date().toISOString(),
          texto:'Esculpido '+sel+': '+r.trazos+' trazos, cambio máximo '+r.max_mm.toFixed(2)+' mm'});
        guardar();
      }
    }
    trazosNuevos.clear();
    herramienta='Mover';
    pincel.ocultar();
    margen.ocultar();
    sec.ocultar();
  }
  function activar(t) {
    if (t===herramienta) return;
    salir();
    herramienta=t;
    if(t==='Secciones'&&piezas()[sel]?.visible){
      const obj=E.m[nombre(sel)];
      if(obj){
        obj.geometry.computeBoundingSphere();
        const centro=obj.localToWorld(obj.geometry.boundingSphere.center.clone());
        if(centro.distanceTo(E.c.position)>85)E.acercar(centro.toArray(),64);
      }
    }
    capas();
    pintar();
  }
  function limpiar(cerrarCaso=false) {
    salir();
    for(const c of calculos.values()){clearTimeout(c.timer);c.worker.terminate()}calculos.clear();
    pincel.vaciar();
    // Al cambiar de caso app.js cancela la espera de guardar(). Capturar el estado antes de vaciarlo.
    const {id,S}=estado();
    if (cerrarCaso && editado && id) {
      api('/api/casos/'+id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(S)})
        .catch(()=>avisar('No se pudo guardar el caso anterior',true));
    }
    editado=false;
    generacion++;
    clearTimeout(timer);
    for (const f of lista()) E.quitar(nombre(f));
    estado().S.piezas = {};
    estado().S.baseKit = null;
    estado().S.liga = null;
    estado().datos.piezas = {};
    atras.length = adelante.length = 0;
    sel = previo = previoPar = arrastre = previoSector = null;
    E.o.enabled = true;
    medidas.clear();
    bloques.clear();
  }
  async function cargar(f,k) {
    const g = generacion, {datos} = estado();
    if (!ordenFDI.includes(f)) throw new Error('FDI inválido');
    datos.piezas ??= {};
    const propia = k==='restauracion-local' && piezas()[f]?.archivo === 'corona_'+f+'.malla';
    if (!propia) await traerKit(k);
    if (!datos.piezas[k+':'+f]) {
      const p=piezas()[f],dir='/api/casos/'+estado().id+'/archivos/';
      const leer=async ruta=>leerMalla(await (await api(ruta)).arrayBuffer(),'pieza.stl');
      let m=await leer(p?.unionMargen&&k==='anatomias-v2'?dir+'union_'+f+'.malla':propia?dir+p.archivo:'/api/kits/'+k+'/'+f+'.stl');
      const n=p?.esculpido?.vertices;
      if(k==='anatomias-v2' && n && n!==m.pos.length/3){
        const base=p.unionMargen?m:await leer(dir+'union_'+f+'.malla');
        let candidato=refinar(base);
        if(candidato.pos.length/3!==n){
          const seed=new Float32Array(await(await api(dir+'semilla_'+f+'.vol')).arrayBuffer());
          candidato=refinar(base,seed);
        }
        if(candidato.pos.length/3!==n)throw Error('No coincide la topología de la pieza '+f);
        m=candidato;
      }
      m.nor = normales(m);
      datos.piezas[k+':'+f] = m;
    }
    if (g !== generacion) throw new Error('Cambió la arcada');
  }
  async function abrir() {
    for (const f of lista()) {
      await cargar(f,piezas()[f].kit);
      sec.sincronizar(f); // la forma con secciones es la base de lo esculpido: va antes
      await pincel.cargar(f);
    }
    sel = lista()[0];
  }
  const calculos=new Map();
  function espesor(f){
    const obj=E.m[nombre(f)],p=piezas()[f],perfil=estado().S.perfilFija,scan=arcada(f);
    const attr=obj?.geometry.attributes.fino;
    if(!attr)return;
    let c=calculos.get(f);
    if(c&&c.scan!==scan){c.worker.terminate();calculos.delete(f);c=null}
    const aviso=()=>{const n=panel.querySelector('.alertaEspesor');if(n&&sel===f)n.hidden=!obj.userData.delgado};
    if(!perfil||!scan||!p.visible||!p.margen?.cerrado){
      if(c){c.worker.terminate();calculos.delete(f)}
      attr.array.fill(0);attr.needsUpdate=true;obj.userData.delgado=false;aviso();E.pintar();return;
    }
    if(!c){
      const worker=new Worker(new URL('./espesor-worker.js',import.meta.url),{type:'module'});
      c={worker,scan,id:0};calculos.set(f,c);
      worker.postMessage({scan:{pos:scan.pos,idx:scan.idx}});
      worker.onerror=()=>{worker.terminate();calculos.delete(f);avisar('No se pudo estimar el grosor de '+f,true)};
      worker.onmessage=({data})=>{
        c.ocupado=false;
        const actual=E.m[nombre(f)],a=actual?.geometry.attributes.fino;
        if(actual===c.obj && a?.count===data.mask.length && c.perfil===JSON.stringify(estado().S.perfilFija)){
          a.array.set(data.mask);a.needsUpdate=true;actual.userData.delgado=data.total>0;
          const n=panel.querySelector('.alertaEspesor');if(n&&sel===f)n.hidden=!actual.userData.delgado;
          E.pintar();
        }
        if(c.pendiente&&actual&&piezas()[f])espesor(f);
      };
    }
    if(c.ocupado){c.pendiente=true;return}
    c.ocupado=true;c.pendiente=false;c.obj=obj;c.perfil=JSON.stringify(perfil);
    c.worker.postMessage({id:++c.id,A:local(f),pos:obj.geometry.attributes.position.array,margen:p.margen.puntos,perfil,O:marco(f).O,M:marco(f).M});
  }
  function mostrar(f) {
    const n = nombre(f);
    if (!E.m[n]) E.malla(n,malla(f),esSuperior(f) ? 'sup' : 'inf');
    sec.sincronizar(f);
    E.colocar(n,mul(montaje(f),local(f)));espesor(f);
  }
  function visibilidad(ocultar,vista) {
    for (const f of lista()) {
      const visible = piezas()[f].visible && !ocultar && (!vista || esSuperior(f) === (vista === 'superior'));
      E.capa(nombre(f),{visible,opacidad:f===sel && herramienta==='Margen' ? .35 : 1});
    }
  }
  function exportar(X) {
    for (const f of lista()) {
      const A = esSuperior(f) ? montaje(f) : mul(X,montaje(f));
      const m=piezas()[f].margen;
      if (m?.puntos.length) bajar('margen-'+f+'.json',JSON.stringify(margen.exportarMargen(f)),'application/json');
      bajar('pieza-'+f+'-montada.stl',aSTL(malla(f),mul(A,local(f))));
    }
  }

  // El mismo orden sirve para concatenar vértices y repartir las separaciones.
  function funcional(sup,extra) {
    const {datos} = estado(), principal = sup ? 'superior' : 'inferior';
    const partes = [[principal,datos[principal]]];
    if (extra) partes.push([extra,datos[extra]]);
    for (const f of lista()) if (esSuperior(f) === sup && piezas()[f].visible)
      partes.push([nombre(f),transformar(malla(f),local(f)),f]);
    const n = partes.reduce((s,[,m]) => s+m.pos.length,0);
    bloques.set(sup,{tramos:partes.map(([k,m,f]) => [k,m.pos.length/3,f]), dist:new Float32Array(n/3)});
    if (partes.length === 1) return datos[principal];
    const pos = new Float32Array(n), idx = new Uint32Array(partes.reduce((s,[,m]) => s+m.idx.length,0));
    let i = 0, j = 0;
    for (const [,m] of partes) {
      pos.set(m.pos,i);
      for (const x of m.idx) idx[j++] = x+i/3;
      i += m.pos.length;
    }
    return {pos,idx};
  }
  function mapa(oc) {
    for (const [sup,{tramos,dist}] of bloques) {
      if (sup) oc.distSup(dist); else oc.distInf(dist);
      let i = 0;
      for (const [n,len,f] of tramos) {
        const a = dist.subarray(i,i+len);
        E.separaciones(n,b => b.set(a));
        if (f) {
          let min = 9;
          for (const x of a) if (x < min) min = x;
          medidas.set(f,min);
        }
        i += len;
      }
    }
    leer();
  }
  function leer() {
    if (!lectura || !piezas()[sel]) return;
    const x = medidas.get(sel);
    lectura.textContent = !piezas()[sel].visible ? 'Pieza oculta' : x == null ? 'Calculando…' :
      x >= 9 ? 'Sin contacto en la zona medida' :
      (x <= estado().S.papel ? 'Contacto' : 'Sin contacto')+' · Separación mínima '+x.toFixed(2)+' mm';
  }
  function actualizar(soloMargen=false) {
    editado=true;
    if (soloMargen) { lista().forEach(espesor);guardar(); pintar(); return; }
    const {S} = estado();
    if (!S.mordida?.importada && !S.mordida?.sobreEscaneos) S.mordida = null;
    S.impreso = null;
    medidas.clear();
    for (const f of lista()) mostrar(f);
    capas();
    guardar();
    pintar();
    clearTimeout(timer);
    timer = setTimeout(montar,250);
  }
  function guardarPaso(f,antes,cambio) {
    if (cambio) pincel.guardar(f);
    const despues=piezas()[f];
    if (cambio && despues?.esculpido) trazosNuevos.add(despues.esculpido);
    const soloMargen=!!(antes && despues && antes.margen!==despues.margen);
    atras.push({f,antes,despues,cambio,soloMargen});
    adelante.length = 0;
    actualizar(soloMargen);
  }
  function cambiar(f,p) {
    const antes = piezas()[f];
    if (!p || sel!==f) salir();
    if (p) piezas()[f] = p;
    else { delete piezas()[f]; E.quitar(nombre(f)); }
    sel = p ? f : lista()[0];
    return antes;
  }
  function aplicar(f,p,cambio) { guardarPaso(f,cambiar(f,p),cambio); }
  // La nota de un paso de grupo viaja con el paso: deshacerlo la quita de la bitácora y rehacerlo la devuelve.
  function anotar(texto) { const nota = {t:new Date().toISOString(),texto}; estado().S.bitacora.push(nota); return nota; }
  function notaDelPaso(nota,deshacer) {
    const b = estado().S.bitacora, i = b.findIndex(x => x.t === nota.t && x.texto === nota.texto);
    if (deshacer) { if (i >= 0) b.splice(i,1); } else if (i < 0) b.push(nota);
  }
  // ── Simetría (2026-12-18): lo que se mueve en una pieza se mueve igual, en espejo, en la contralateral ──
  // Las dos piezas comparten marco local (mesial es mesial en ambas): el mismo valor es el espejo; los giros cambian de signo.
  function simetria() { return estado().S.simetria !== false; }
  function parDe(f) {
    const c = contralateral(f), p = piezas()[f], q = piezas()[c];
    return p && q && p.kit === q.kit ? c : null;
  }
  // Aplica p en f y su espejo en la contralateral como UN paso. espejar(antes, p, contralateral) → contralateral nueva.
  function aplicarPar(f,p,espejar,simetrica=simetria()) {
    const c = simetrica ? parDe(f) : null;
    if (!c) return aplicar(f,p);
    const antes = cambiar(f,p), antesC = piezas()[c];
    piezas()[c] = espejar(antes,p,antesC);
    pasoGrupo([{f,antes,despues:p},{f:c,antes:antesC,despues:piezas()[c]}],{par:true});
  }
  // todo = copiar TODAS las secciones de f a su contralateral, no sólo lo que cambió.
  function aplicarSecciones(f,p,simetrica,todo=false) {
    aplicarPar(f,p,(antes,q,c) => sec.con(c,todo ? q.secciones ?? null : reflejo(antes.secciones,q.secciones,c.secciones)),simetrica);
  }
  // Pose, escala y proporción por eje: la contralateral recibe lo que cambió (la escala no tiene signo).
  const espejarPose = (antes,q,c) => ({...c,pose:reflejoPose(antes.pose,q.pose,c.pose),
    ...((antes.escala ?? 1) !== (q.escala ?? 1) ? {escala:q.escala} : {}),
    ...(JSON.stringify(antes.ejes ?? null) !== JSON.stringify(q.ejes ?? null) ? {ejes:q.ejes} : {})});
  function aplicarPose(f,p,simetrica) { aplicarPar(f,p,espejarPose,simetrica); }
  function ponerSimetria(x) { estado().S.simetria = !!x; guardar(); pintar(); }
  function casillaSimetria(f) {
    const otra = contralateral(f), par = parDe(f);
    const marca = el('input',{type:'checkbox',checked:simetria() && !!par,disabled:!par,onchange:() => ponerSimetria(marca.checked)});
    return el('div',{clase:'fila'},el('label',{clase:'ver',title:par ? 'Lo que muevas en esta pieza se mueve igual, en espejo, en la '+otra : 'Coloca la '+otra+' para trabajar en simetría'},marca,' Simetría con la '+otra));
  }
  function pasoGrupo(grupo,extra) {
    atras.push({grupo,...extra});
    adelante.length = 0;
    actualizar();
  }
  // ── Arcada completa ligada al plano oclusal ──
  async function colocarArcada(cual) {
    const k = await traerKit(KIT_NUEVO);
    const fs = [...(cual !== 'inferior' ? k.arcadas.superior : []), ...(cual !== 'superior' ? k.arcadas.inferior : [])].filter(f => !piezas()[f]);
    if (!fs.length) throw new Error('Esa arcada ya está colocada');
    for (const f of fs) await cargar(f,KIT_NUEVO);
    if (previo || arrastre || previoSector) throw new Error('Termina el movimiento actual');
    const antesLiga = estado().S.liga, base = liga().base;
    const grupo = fs.map(f => ({f, antes:cambiar(f,{kit:KIT_NUEVO,base,pose:{...POSE0},visible:true}), despues:piezas()[f]}));
    sel = fs[0];
    pasoGrupo(grupo,{liga:{antes:antesLiga,despues:estado().S.liga}});
  }
  function religar() {
    const {S} = estado(), vieja = S.liga, nueva = {kit:KIT_NUEVO, base:ligaPlano(kits[KIT_NUEVO].plano_oclusal,casoPlano()), fecha:new Date().toISOString()};
    const T = mul(nueva.base,invRigida(vieja.base));
    const grupo = lista().filter(f => piezas()[f].kit === KIT_NUEVO).map(f => ({f, antes:cambiar(f,{...piezas()[f],base:mul(T,piezas()[f].base)}), despues:piezas()[f]}));
    S.liga = nueva;
    pasoGrupo(grupo,{liga:{antes:vieja,despues:nueva}});
  }
  function lecturaLiga() {
    const {S} = estado();
    if (!S.liga || !kits[KIT_NUEVO]) return 'La anatomía se coloca ligada al plano oclusal del caso: plano sobre plano, incisal sobre incisal y línea media sobre línea media, sin cambiar de tamaño.';
    const d = desajuste(kits[KIT_NUEVO].plano_oclusal,casoPlano()), mm = x => Math.abs(x).toFixed(1)+' mm';
    if (Math.max(...Object.values(d).map(Math.abs)) <= .05) return 'Ligada al plano oclusal.';
    return 'Ligada al plano oclusal. La arcada del caso es '+mm(d.fondo_mm)+(d.fondo_mm >= 0 ? ' más larga' : ' más corta')+' y '+mm(d.ancho_mm)+
      (d.ancho_mm >= 0 ? ' más ancha' : ' más angosta')+' que la del kit; molares a '+d.molar_d_mm.toFixed(1)+' / '+d.molar_i_mm.toFixed(1)+' mm.';
  }
  // ── Sectores: un grupo de piezas se mueve en rígido sobre el plano oclusal ──
  let sector = null, previoSector = null;
  const sectores = () => Object.keys(SECTORES).filter(k => SECTORES[k].fdi.some(f => piezas()[f]));
  function matrizDeSector(k,mov,de = f => piezas()[f]) {
    const fs = SECTORES[k].fdi.filter(f => piezas()[f]);
    const c = fs.map(f => apl(matrizPieza(de(f).base,marco(f),de(f).pose),marco(f).o));
    return matrizSector(marcoOclusal(casoPlano()),mov,v.esc(c.reduce(v.sum),1/c.length));
  }
  // Con simetría, los posteriores de un lado llevan a los del otro en espejo: [[sector, mov], [espejo, mov en espejo]].
  const espejoDe = k => { const e = SECTOR_ESPEJO[k]; return e && SECTORES[e].fdi.some(f => piezas()[f]) ? e : null; };
  const partesSector = (k,mov,simetrica) => simetrica && espejoDe(k) ? [[k,mov],[espejoDe(k),espejoSector(mov)]] : [[k,mov]];
  let sectorPar = false;
  function previaSector(mov) {
    clearTimeout(timer);
    if (!previoSector) sectorPar = simetria() && !!espejoDe(sector);
    const partes = partesSector(sector,mov,sectorPar);
    previoSector ??= Object.fromEntries(partes.flatMap(([k]) => SECTORES[k].fdi).filter(f => piezas()[f]).map(f => [f,piezas()[f]]));
    for (const [k,m] of partes) {
      const G = matrizDeSector(k,m,f => previoSector[f]);
      for (const f of SECTORES[k].fdi) if (previoSector[f]) {
        piezas()[f] = {...previoSector[f],base:mul(G,previoSector[f].base)};
        mostrar(f);
        E.separaciones(nombre(f),a => a.fill(9));
      }
    }
  }
  const textoSector = (k,mov,par) => 'Sector '+SECTORES[k].nombre+(par ? ' y su espejo ('+SECTORES[SECTOR_ESPEJO[k]].nombre.toLowerCase()+')' : '')+': '+
    Object.entries(CAMPOS_SECTOR).filter(([c]) => mov[c]).map(([c,[t,u]]) => t+' '+mov[c]+(u === '°' ? '°' : ' mm')).join(', ');
  function terminarSector(mov) {
    if (!previoSector) return;
    if (!Object.values(mov).some(x => x)) { // volvió a cero: no hay paso que guardar
      for (const [f,p] of Object.entries(previoSector)) { piezas()[f] = p; mostrar(+f); }
      previoSector = null;
      return pintar();
    }
    const grupo = Object.entries(previoSector).map(([f,antes]) => ({f:+f,antes,despues:piezas()[f]}));
    previoSector = null;
    pasoGrupo(grupo,{nota:anotar(textoSector(sector,mov,sectorPar))});
  }
  function previaSecciones(f,mov) {
    clearTimeout(timer);
    previo ??= piezas()[f];
    piezas()[f] = sec.con(previo,mov);
    sec.sincronizar(f);espesor(f);
    const c = previoPar ? previoPar.f : simetria() ? parDe(f) : null;
    if (c) { // la contralateral acompaña en vivo
      previoPar ??= {f:c,p:piezas()[c]};
      piezas()[c] = sec.con(previoPar.p,reflejo(previo.secciones,mov,previoPar.p.secciones));
      sec.sincronizar(c);espesor(c);
      E.separaciones(nombre(c),a => a.fill(9));
    }
    if (herramienta==='Secciones') sec.dibujar(f);
    sec.reflejar(f);
    E.separaciones(nombre(f),a => a.fill(9));
    if (lectura) lectura.textContent = 'Suelta para calcular contactos';
  }
  window.addEventListener('keydown',e => {
    if (panel.hidden || arrastre || previo || previoSector) return;
    if(e.target.closest?.('input:not([type=range]):not([type=checkbox]),textarea,select,[contenteditable=true]')||document.querySelector('dialog[open]'))return;
    if(!e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.repeat&&piezas()[sel]){
      const key=e.key.toLowerCase(),modo={'1':'agregar','2':'suavizar','3':'morph'}[key];
      if(modo||key==='f'||key==='q'||key==='g'){
        e.preventDefault();
        if(modo)pincel.ajustes.modo=modo;
        activar(key==='q'?'Mover':key==='g'?(herramienta==='Margen'?'Mover':'Margen'):'Esculpir');
        if(modo)pintar();
        if(key==='f')pincel.regular(e.shiftKey,sel);
        return;
      }
    }
    if (herramienta==='Margen' && ['Backspace','Delete'].includes(e.key) &&
        !e.target.matches?.('input,textarea') && margen.borrar(sel)) e.preventDefault();
    if (!e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (!['z','y'].includes(k)) return;
    const deshacer = k === 'z', paso = (deshacer ? atras : adelante).pop();
    if (!paso) return;
    e.preventDefault();
    if (paso.grupo) { // colocar arcada, volver a ligar o mover un sector: varias piezas, un solo paso
      // Simetría: cambian dos piezas sin soltar la herramienta ni la pieza elegida.
      if (paso.par) for (const q of paso.grupo) piezas()[q.f] = deshacer ? q.antes : q.despues;
      else for (const q of paso.grupo) cambiar(q.f,deshacer ? q.antes : q.despues);
      if (paso.liga) estado().S.liga = deshacer ? paso.liga.antes : paso.liga.despues;
      if (paso.nota) notaDelPaso(paso.nota,deshacer);
      sel = piezas()[sel] ? sel : lista()[0];
    } else cambiar(paso.f,deshacer ? paso.antes : paso.despues);
    if (paso.cambio) {
      pincel.restaurar(paso.f,paso.cambio,deshacer ? 'antes' : 'despues');
      pincel.guardar(paso.f);
    }
    (deshacer ? adelante : atras).push(paso);
    if (paso.soloMargen) capas();
    actualizar(paso.soloMargen);
  });

  function validar(tipo,a) {
    if (!estado().M) throw new Error('Carga ambas arcadas');
    if (a.simetria != null && typeof a.simetria !== 'boolean') throw new Error('simetria: verdadero o falso');
    const simetrica = a.simetria ?? simetria(); // simétrico salvo que se pida lo contrario
    if (tipo==='colocar_arcada') {
      const arcada = a.arcada ?? 'ambas';
      if (!ARCADAS[arcada]) throw new Error('Arcada: ambas, superior o inferior');
      return {tipo,arcada};
    }
    if (tipo==='mover_sector') {
      if (!SECTORES[a.sector]?.fdi.some(f => piezas()[f])) throw new Error('Ese sector no tiene piezas colocadas');
      const mov = {};
      for (const [k,max] of Object.entries(LIMITES_SECTOR)) if (a[k] != null) {
        if (!Number.isFinite(a[k]) || Math.abs(a[k]) > max) throw new Error('Valor inválido: '+CAMPOS_SECTOR[k][0]);
        if (a[k]) mov[k] = a[k];
      }
      if (!Object.keys(mov).length) throw new Error('Falta indicar el movimiento');
      return {tipo,sector:a.sector,...mov,simetria:simetrica && !!espejoDe(a.sector)};
    }
    const f = a.fdi;
    if (!ordenFDI.includes(f)) throw new Error('FDI inválido');
    if (tipo==='mover_seccion') {
      if (!piezas()[f]) throw new Error('Falta colocar la pieza');
      const d = [...(piezas()[f].secciones?.[a.seccion] ?? [0,0,0])];
      ['m','v','o'].forEach((k,i) => { if (a[k] != null) d[i] = a[k]; });
      validarSecciones(sec.catalogo(f),{[a.seccion]:d});
      if (!['m','v','o'].some(k => a[k] != null)) throw new Error('Falta indicar el movimiento');
      return {tipo,fdi:f,seccion:a.seccion,m:d[0],v:d[1],o:d[2],simetria:simetrica && !!parDe(f)}; // en simetría sólo si la contralateral está colocada
    }
    const colocar = tipo === 'colocar_diente';
    if (colocar === !!piezas()[f]) throw new Error(colocar ? 'Pieza ya colocada' : 'Falta colocar la pieza');
    if (tipo==='asentar_diente') {
      const {modo}=a, h=a.holgura ?? estado().S.perfilFija?.antagonistGapMm ?? .05;
      if (!['diente','margen','antagonista'].includes(modo)) throw new Error('Modo de asentado inválido');
      if (modo==='margen' && !piezas()[f].margen?.cerrado) throw new Error('Cierra el margen primero.');
      if (!Number.isFinite(h) || h<0 || h>.5 || Math.abs(h*100-Math.round(h*100))>1e-8)
        throw new Error('Holgura de 0 a 0.50 mm en pasos de 0.01.');
      return {tipo,fdi:f,modo,...(modo==='antagonista' ? {holgura:h} : {})};
    }
    const pose = {};
    for (const [k,max] of Object.entries(LIMITES)) if (a[k] != null) {
      if (colocar || !Number.isFinite(a[k]) || Math.abs(a[k]) > max) throw new Error('Valor inválido: '+campos[k]);
      pose[k] = a[k];
    }
    if (!colocar && !Object.keys(pose).length) throw new Error('Falta indicar el movimiento');
    return colocar ? {tipo,fdi:f} : {tipo,fdi:f,...pose,simetria:simetrica && !!parDe(f)};
  }
  function altura(f,h) {
    const p=piezas()[f], {S}=estado(), mordida=S.mordida;
    let temporal=false;
    function medir(o) {
      temporal=true;
      piezas()[f]={...p,pose:{...p.pose,o}};
      S.mordida=null;
      medidas.clear();
      medirAltura();
      return medidas.get(f);
    }
    try {
      const inicial=!p.visible || medidas.get(f)===9 ? 9 :
        mordida?.activa || !medidas.has(f) ? medir(p.pose.o) : medidas.get(f);
      const resultado=ajustarAltura(p,marco(f),h,inicial,medir);
      piezas()[f]=p;
      return resultado;
    } catch (e) {
      piezas()[f]=p;
      S.mordida=mordida;
      if (temporal) { medidas.clear(); montar(); }
      throw e;
    }
  }
  async function ejecutar(a) {
    if (a.tipo==='colocar_arcada') return colocarArcada(validar(a.tipo,a).arcada);
    const {tipo,fdi:f,simetria:enEspejo,...pose} = validar(a.tipo,a);
    if (previo || arrastre || previoSector) throw new Error('Termina el gesto actual.');
    if (tipo==='mover_sector') {
      const {sector:k,...mov} = pose, partes = partesSector(k,mov,enEspejo).map(([s,m]) => [s,matrizDeSector(s,m)]);
      const grupo = partes.flatMap(([s,G]) => SECTORES[s].fdi.filter(x => piezas()[x]).map(x => ({f:x, antes:cambiar(x,{...piezas()[x],base:mul(G,piezas()[x].base)}), despues:piezas()[x]})));
      return pasoGrupo(grupo,{nota:anotar(textoSector(k,mov,partes.length > 1))});
    }
    if (tipo==='mover_seccion') {
      const p = piezas()[f], m = validarSecciones(sec.catalogo(f),{...p.secciones,[pose.seccion]:[pose.m,pose.v,pose.o]});
      sec.elegir(f,pose.seccion);
      return aplicarSecciones(f,sec.con(p,m),!!enEspejo);
    }
    if (tipo==='asentar_diente') {
      if (previo || arrastre) throw new Error('Termina el gesto actual.');
      const q=pose.modo==='antagonista' ? altura(f,pose.holgura) :
        asentar(piezas()[f],marco(f),malla(f).pos,arcada(f),pose.modo==='margen' ? margen.curva(f).poli : null);
      aplicar(f,q);
      return;
    }
    if (tipo === 'colocar_diente') {
      await cargar(f,KIT_NUEVO);
      if (previo || arrastre) throw new Error("Termina el movimiento actual");
      validar(tipo,a);
      aplicar(f,{kit:KIT_NUEVO,base:liga().base,pose:{...POSE0},visible:true});
    } else aplicarPose(f,{...piezas()[f],pose:{...piezas()[f].pose,...pose}},!!enEspejo);
  }
  function descripcion(p) {
    if (p.tipo==='colocar_arcada') return 'Colocar la arcada ('+ARCADAS[p.arcada].toLowerCase()+') ligada al plano oclusal';
    if (p.tipo==='mover_sector') return textoSector(p.sector,p,p.simetria);
    if (p.tipo==='mover_seccion') return 'Sección '+p.seccion+' de '+p.fdi+(p.simetria ? ' y de '+contralateral(p.fdi)+' (simetría)' : '')+': mesial '+p.m+', vestibular '+p.v+', oclusal '+p.o+' mm';
    if (p.tipo==='asentar_diente') return p.modo==='antagonista' ?
      'Altura de '+p.fdi+' al antagonista · holgura '+p.holgura.toFixed(2)+' mm' : 'Asentar '+p.fdi+' en el '+p.modo;
    return p.tipo === 'colocar_diente' ? 'Colocar '+p.fdi : 'Mover '+p.fdi+(p.simetria ? ' y '+contralateral(p.fdi)+' en espejo' : '')+' · '+
      Object.keys(campos).filter(k => p[k] != null).map(k => campos[k]+' '+p[k]+unidad(k)).join(', ');
  }
  function seleccionar(f) {
    if (piezas()[f]) {
      if (sel!==f) { const modo=herramienta; salir(); sel=f; herramienta=modo; capas(); }
      pintar();
    }
    else ejecutar({tipo:'colocar_diente',fdi:f}).catch(e => avisar(e.message,true));
  }
  function previsualizar(pose,extra={}) {
    clearTimeout(timer);
    previo ??= piezas()[sel];
    piezas()[sel] = {...previo,pose,...extra};
    mostrar(sel);
    E.separaciones(nombre(sel),a => a.fill(9));
    const c = previoPar ? previoPar.f : simetria() ? parDe(sel) : null;
    if (c) { // la contralateral acompaña en espejo
      previoPar ??= {f:c,p:piezas()[c]};
      piezas()[c] = espejarPose(previo,piezas()[sel],previoPar.p);
      mostrar(c);
      E.separaciones(nombre(c),a => a.fill(9));
    }
    lectura.textContent = 'Suelta para calcular contactos';
  }
  function terminar() {
    if (!previo) return;
    const antes = previo, par = previoPar;
    previo = previoPar = null;
    if (par) return pasoGrupo([{f:sel,antes,despues:piezas()[sel]},{f:par.f,antes:par.p,despues:piezas()[par.f]}],{par:true});
    guardarPaso(sel,antes);
  }
  function pintar() {
    const enMargen=herramienta==='Margen';
    if(!panel.hidden){
      document.querySelector('[data-t=mg]').setAttribute('aria-selected',String(enMargen));
      document.querySelector('[data-t=di]').setAttribute('aria-selected',String(!enMargen));
    }
    const p = piezas()[sel];
    const seccion=t=>el('section',{},el('h2',{},t));
    const dientes=seccion('Dientes');
    const perfil=perfilCaso(estado().S,()=>{guardar();lista().forEach(espesor)});panel.replaceChildren(dientes,perfil);
    dientes.append(el('div',{clase:'odontograma'},...ordenFDI.map(f =>
      el('button',{clase:piezas()[f] ? 'puesta' : '', 'aria-pressed':String(f === sel), disabled:!estado().M,
        onclick:() => seleccionar(f)},String(f)))));
    const peso = lista().filter(f => piezas()[f].visible).reduce((s,f) => s+(pieza(f).triangulos ?? 82880),0);
    if (peso >= 4e5) dientes.append(el('p',{clase:'nota ojo'},Math.round(peso/1000)+' mil triángulos en piezas. Calcular contactos puede tardar.'));
    if (estado().M) {
      const arcadaPanel=panelArcada(seccion('Arcada completa'));
      panel.append(el('details',{},el('summary',{},'Herramientas de arcada'),arcadaPanel));

    }
    if (!p) return dientes.append(el('p',{clase:'ayuda'},estado().M ? 'Elige un número para colocar la pieza.' : 'Carga ambas arcadas.'));
    const seleccion=seccion(sel+' · '+pieza(sel).nombre), posicion=seccion('Posición');
    posicion.append(casillaSimetria(sel));
    const sections=sec.panel(sel),brush=pincel.panel(sel),edge=margen.panel(sel);
    for(const [node,mode] of [[posicion,'Mover'],[sections,'Secciones'],[brush,'Esculpir'],[edge,'Margen']])node.hidden=mode!==herramienta;
    perfil.after(seleccion,posicion,sections,brush,edge);
    const barra=el('div',{clase:'fila opciones herramientas'});
    for(const t of ['Mover','Secciones','Esculpir']){
      barra.append(icono(el,t,()=>activar(t===herramienta && t==='Secciones'?'Mover':t),t===herramienta));
    }
    seleccion.append(barra,el('p',{clase:'alertaEspesor',hidden:!E.m[nombre(sel)]?.userData.delgado,style:'color:#ab005e;font-size:12px;font-weight:600'},'Magenta · Grosor estimado bajo el mínimo. Sin intradós validado.'));
    if(enMargen){dientes.after(edge);perfil.hidden=true;}
    if(p.unionMargen)seleccion.append(el('p',{clase:'ayuda'},'Unión cervical · Superficie abierta, sin intradós. Solo revisión.'));
    if (p.kit==='restauracion-local') seleccion.append(el('button',{onclick:()=>{
      const f=sel, o=marco(f).o;
      const w=E.m[nombre(f)]?.localToWorld(new Vector3(...o)).toArray();
      if (w) E.acercar(w,46);
    }},'Acercar a esta pieza'));
    if (herramienta==='Margen') margen.dibujar(sel);
    if (herramienta==='Secciones') sec.dibujar(sel);
    for (const [k,t] of Object.entries(campos)) {
      if(["m","v","o"].includes(k))continue;
      const max = LIMITES[k], props = {min:-max,max,step:max === 5 ? .05 : .5,value:p.pose[k],'aria-label':t};
      const num = el('input',{type:'number',...props,style:'width:74px'}), r = el('input',{type:'range',...props});
      controles[k] = [num,r];
      r.oninput = () => { num.value = r.value; previsualizar({...p.pose,[k]:+r.value}); };
      r.onchange = terminar;
      r.onpointerup = r.onpointercancel = terminar;
      num.onchange = () => {
        if (!num.value || !Number.isFinite(+num.value) || Math.abs(+num.value) > max) { num.value = p.pose[k]; return avisar('Revisa el valor de '+t,true); }
        ejecutar({tipo:'mover_diente',fdi:sel,[k]:+num.value}).catch(e => avisar(e.message,true));
      };
      posicion.append(el('div',{clase:'fila'},el('span',{clase:'crece'},t),num,unidad(k)),r);
    }
    lectura = el('p',{clase:'ayuda'});
    const talla=el('input',{type:'number',min:80,max:120,step:.5,value:Math.round((p.escala??1)*200)/2,'aria-label':'Escala uniforme (%)'});
    talla.onchange=()=>{ if (!talla.value || !talla.checkValidity()) { talla.value=100*(p.escala??1); return avisar('Usa una escala de 80 a 120 %. ',true); } aplicarPose(sel,{...p,escala:+talla.value/100}); };
    posicion.append(el('label',{clase:'fila'},el('span',{clase:'crece'},'Escala uniforme (%)'),talla));
    const par=contraparte(sel);
    posicion.append(el('button',{disabled:!piezas()[par],onclick:()=>{
      const q=piezas()[par]; if(!q) return;
      // Reflejar los ángulos de pose de marcos homólogos. No copiar malla ni margen.
      // 2026-12-18: los TRES giros cambian de signo (antes la inclinación se copiaba igual y no quedaba en espejo;
      // lo comprueba pruebas/piezas.test.mjs). Copia de la contralateral hacia ésta: no se refleja de vuelta.
      aplicar(sel,{...p,escala:q.escala??1,pose:reflejoPose(POSE0,q.pose,POSE0)});
    }},'Copiar pose simétrica de '+par));
    if (p.kit==='restauracion-local') posicion.append(el('p',{clase:'nota ojo'},'Borrador. La simetría copia ajustes, no anatomía ni margen. Estos cambios no verifican el intradós ni autorizan fabricación.'));
    posicion.append(el('button',{onclick:() => aplicarPose(sel,{...p,escala:1,ejes:[1,1,1],pose:{...POSE0}})},'Restablecer'));
    const boton=(modo,t,disabled=false)=>el('button',{disabled,onclick:ev=>{
      // El ajuste tarda unos segundos y bloquea la página: avisa en el botón y deja pintar antes de calcular.
      const b=ev.currentTarget, h=modo==='antagonista' ? (estado().S.perfilFija?.antagonistGapMm??.05) : null;
      b.disabled=true; b.textContent='Calculando…';
      setTimeout(()=>ejecutar({tipo:'asentar_diente',fdi:sel,modo,holgura:h})
        .catch(e=>{ avisar(e.message,true); pintar(); }),40);
    }},t);
    posicion.append(boton('diente','Asentar en el diente'),boton('margen','Asentar en el margen',!p.margen?.cerrado),
      boton('antagonista','Altura al antagonista'),
      el('p',{clase:'ayuda'},p.lecturaAsentado ?? ''));
    barra.append(icono(el,p.visible?'Ocultar':'Ver',()=>aplicar(sel,{...p,visible:!p.visible}),p.visible),
      icono(el,'Quitar pieza',()=>p.esculpido?pincel.restablecer(sel,true):aplicar(sel,null)));
    seleccion.append(lectura);
    leer();
  }

  function panelArcada(caja) {
    const hay = k => kits[KIT_NUEVO]?.arcadas[k].every(f => piezas()[f]);
    const boton = (cual,falta) => el('button',{disabled:!!falta,onclick:ev => {
      const b = ev.currentTarget;
      b.disabled = true; b.textContent = 'Colocando…';
      ejecutar({tipo:'colocar_arcada',arcada:cual}).catch(e => { avisar(e.message,true); pintar(); });
    }},cual === 'ambas' ? 'Colocar 14 + 14' : ARCADAS[cual]);
    const v2 = lista().some(f => piezas()[f].kit === KIT_NUEVO);
    caja.append(el('div',{clase:'fila'},boton('ambas',hay('superior') && hay('inferior')),boton('superior',hay('superior')),boton('inferior',hay('inferior'))),
      el('p',{clase:'ayuda'},lecturaLiga()),
      el('button',{disabled:!v2 || !estado().S.liga,title:'Úsalo si cambiaste el plano o los tres puntos de la arcada',onclick:() => { try { religar(); } catch (e) { avisar(e.message,true); } }},'Volver a ligar al plano'));
    const disponibles = sectores();
    if (!disponibles.length) return caja;
    if (!disponibles.includes(sector)) sector = disponibles[0];
    const elegir = el('select',{'aria-label':'Sector',style:'width:100%'},...disponibles.map(k => el('option',{value:k},SECTORES[k].nombre)));
    elegir.value = sector;
    elegir.onchange = () => { sector = elegir.value; };
    caja.append(el('h3',{},'Mover un sector'),elegir);
    const mov = {...MOV_SECTOR0}, campos = {};
    for (const [k,[t,u]] of Object.entries(CAMPOS_SECTOR)) {
      const max = LIMITES_SECTOR[k], valor = el('span',{},'0 '+u);
      const r = campos[k] = el('input',{type:'range',min:-max,max,step:u === '°' ? .5 : .05,value:0,'aria-label':t});
      r.oninput = () => { mov[k] = +r.value; valor.textContent = (+r.value).toFixed(u === '°' ? 1 : 2)+' '+u; previaSector(mov); };
      r.onchange = r.onpointerup = r.onpointercancel = () => terminarSector(mov);
      caja.append(el('div',{clase:'fila'},el('span',{clase:'crece'},t),valor),r);
    }
    const entreLados = el('input',{type:'checkbox',checked:simetria(),onchange:() => ponerSimetria(entreLados.checked)});
    caja.append(el('div',{clase:'fila'},el('label',{clase:'ver',title:'Al mover los posteriores de un lado, los del otro se mueven en espejo'},entreLados,' Simetría entre lados')),
      el('p',{clase:'ayuda'},'Las piezas del sector se mueven juntas, en rígido, sobre el plano oclusal. Con simetría, los posteriores de un lado llevan en espejo a los del otro. Al soltar se aplica y los controles vuelven a cero.'));
    return caja;
  }

  // OrbitControls recibe la pulsación original. Sólo un clic sin arrastre edita al soltar.
  let clicExterior;
  const distanciaClic=e=>Math.hypot(e.clientX-clicExterior.x,e.clientY-clicExterior.y);
  canvas.addEventListener('pointermove',e=>{
    if(clicExterior?.id!==e.pointerId)return;
    if(distanciaClic(e)>4)clicExterior=null;
    else e.stopImmediatePropagation();
  },true);
  for(const tipo of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(tipo,e=>{
    if(clicExterior?.id!==e.pointerId)return;
    const clic=tipo==='pointerup' && distanciaClic(e)<=4 && !panel.hidden;
    const pendiente=clicExterior;
    clicExterior=null;
    if(clic && pendiente.sel===sel && pendiente.herramienta===herramienta)pendiente.accion(e);
  },true);
  canvas.addEventListener('pointerdown',e => {
    if (panel.hidden || arrastre || previo || previoSector || !e.isPrimary) return;
    if(pincel.bloqueado()){e.stopImmediatePropagation();e.preventDefault();return}
    if (herramienta==='Margen' && e.button===2 && margen.borrar(sel,e)) {
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
    if (e.button) return;
    const piezasVisibles=lista().map(nombre);
    const hit=E.rayo(e,[...piezasVisibles,'superior','inferior']);
    const control=herramienta==='Secciones' && sec.apuntar(sel,e) ||
      herramienta==='Margen' && margen.cercano(sel,e)>=0;
    if(!control && (!hit || hit.nombre!==nombre(sel))){
      const otra=hit && piezasVisibles.includes(hit.nombre);
      const punto=!otra && herramienta==='Margen' && margen.iniciar(sel,e);
      clicExterior={id:e.pointerId,x:e.clientX,y:e.clientY,sel,herramienta,accion(ev){
        if(otra){
          seleccionar(+hit.nombre.slice(6));
          if(herramienta==='Esculpir')pincel.apuntar(sel,ev);
        }else if(punto)punto.terminar();
      }};
      return;
    }
    if (herramienta!=='Mover') {
      const editor=herramienta==='Margen' ? margen : herramienta==='Secciones' ? sec : pincel;
      const gesto=editor.iniciar(sel,e);
      if (!gesto) return;
      e.stopImmediatePropagation();
      arrastre={id:e.pointerId,...gesto};
      E.o.enabled=false;
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (!hit || previo) return;
    const f = +hit.nombre.slice(6);
    seleccionar(f);
    e.stopImmediatePropagation();

    const obj = E.m[hit.nombre], cam = E.c;
    const z = obj.localToWorld(new Vector3(...hit.p)).project(cam).z;
    // Invertir grupo mandibular, montaje y escala, sin invertir los giros locales.
    const inv = obj.parent.matrixWorld.clone().multiply(new Matrix4().set(...mul(montaje(f),piezas()[f].base))).invert();
    const rect = canvas.getBoundingClientRect();
    const punto = (x,y) => new Vector3(2*(x-rect.left)/rect.width-1,1-2*(y-rect.top)/rect.height,z)
      .unproject(cam).applyMatrix4(inv);
    const inicio = punto(e.clientX,e.clientY), pose = piezas()[f].pose, {M,V,O} = marco(f);
    const p0=piezas()[f], ejes=p0.ejes??[1,1,1];
    const acotar=x=>Math.max(.8,Math.min(1.2,x));
    let ejeElegido;
    arrastre = {id:e.pointerId,mover(ev) {
      const d = punto(ev.clientX,ev.clientY).sub(inicio), q = {...pose};
      const dx=ev.clientX-e.clientX,dy=e.clientY-ev.clientY;
      if(e.shiftKey){
        if(!e.ctrlKey)return previsualizar(q,{escala:acotar((p0.escala??1)*Math.exp((Math.abs(dx)>Math.abs(dy)?dx:dy)/200))});
        const proy=[M,V,O].map(u=>v.dot(d.toArray(),u));
        if(ejeElegido==null && Math.hypot(dx,dy)>3)ejeElegido=proy.map(Math.abs).indexOf(Math.max(...proy.map(Math.abs)));
        if(ejeElegido==null)return;
        const j=ejeElegido, lado=Math.sign(v.dot(inicio.clone().sub(new Vector3(...marco(f).o)).toArray(),[M,V,O][j]))||1;
        const nuevo=[...ejes];nuevo[j]=acotar(ejes[j]+lado*proy[j]/10);
        previsualizar(q,{ejes:nuevo});
        lectura.textContent=['Mesiodistal','Vestibulolingual','Oclusal'][j]+' '+(nuevo[j]*100).toFixed(1)+'%';
        return;
      }
      if(e.ctrlKey){
        q.giro=limitar('giro',pose.giro+dx*.25);
        q.torque=limitar('torque',pose.torque+dy*.25);
        return previsualizar(q);
      }
      for (const [k,eje] of Object.entries({m:M,v:V,o:O})) {
        const delta = v.dot(d.toArray(),eje);
        q[k] = delta === 0 ? pose[k] : limitar(k,Math.round((pose[k]+delta)*20)/20);
        
      }
      previsualizar(q);
    }};
    E.o.enabled = false;
    canvas.setPointerCapture(e.pointerId);
  },true);
  canvas.addEventListener('pointermove',e => {
    if (panel.hidden) return;
    if(herramienta==='Secciones'&&!arrastre)sec.apuntar(sel,e);
    if (herramienta==='Margen') margen.cursor(e);
    if (arrastre?.id===e.pointerId) arrastre.mover(e);
    else if (!arrastre && herramienta==='Esculpir') pincel.apuntar(sel,e);
  });
  canvas.addEventListener('pointerleave',()=>{ if(!pincel.bloqueado())pincel.ocultar(); margen.cursor(null);if(herramienta==='Secciones'&&!arrastre)sec.apuntar(sel,null); });
  canvas.addEventListener('contextmenu',e=>{
    if (!panel.hidden && herramienta==='Margen') e.preventDefault();
  });
  function finalizar() {
    const gesto=arrastre;
    arrastre=null;
    E.o.enabled=true;
    if (gesto.terminar) gesto.terminar();
    else terminar();
  }
  for (const evento of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(evento,e => {
    if (arrastre?.id===e.pointerId) finalizar();
  });
  return {activar,enMargen:()=>herramienta==="Margen",limpiar,abrir,funcional,mapa,visibilidad,exportar,pintar,validar,ejecutar,descripcion,salir,
    montar:()=>{
      lista().forEach(mostrar);
      if (herramienta==='Margen') margen.dibujar(sel);
      if (herramienta==='Secciones' && piezas()[sel]) sec.dibujar(sel);
    },
    simetria,
    liga:() => { const {S,arc} = estado(); return S.liga && kits[S.liga.kit] && arc ? {kit:S.liga.kit,desajuste:desajuste(kits[S.liga.kit].plano_oclusal,casoPlano())} : null; },
    resumen:() => lista().map(fdi => {
      const {kit,pose,visible,esculpido,asentado,secciones}=piezas()[fdi];
      return {fdi,kit,pose,visible,secciones:secciones ?? null,secciones_disponibles:sec.catalogo(fdi).map(s => s.id),
        esculpido:esculpido ?? null,asentado:asentado ?? null,margen:margen.resumen(fdi)};
    })};
}
