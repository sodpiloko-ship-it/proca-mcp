// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import { editorDientes } from './dientes.js';
// Aplicación: une escaneos, CBCT, doble bisagra, contactos y asistente alrededor de UN caso.
import { v, mul, apl, aplDir, invRigida, ajusteRigido, I4 } from './mat.js';
import { PARAMS, FUENTES, ESTANDARES, paramsDef, validarParam, montajePromedio, montajeCondilos, ajusteFino, deRegistro, pose, RAD } from './motor.js';
import { leerMalla, normales, transformar, aSTL } from './mallas.js';
import { leerArcadas, dienteAprox, dienteLeido } from './arcada.js';
import { Mordida, optimizar } from './mordida.js';
import { Oclusion, analizar, EXCURSIONES } from './oclusion.js';
import { LPS_A_ART } from './dicom.js';
import { ES_VOLUMEN } from './formatos.js';
import { datosImpreso, datosMini } from './impreso.js';
import { GUIA, MINIMO, eje, conLargo, cilindro, mallaImplante, mallaCamisa, medirImplante, datosGuia, corte, espacio } from './guia.js';
import { Escena } from './escena.js';
import { calotaOclusal } from './plano.js'; // 2026-12-18: calota de enfilado
import { trazarTrayectorias, mallaTrayectorias, datosMiniTrayectorias } from './trayectorias.js'; // 2026-12-18: trayectorias primero, Mini después
import { Cortes } from './cortes.js';

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const el = (t, p = {}, ...h) => { const e = document.createElement(t); for (const [k, x] of Object.entries(p)) { if (k.startsWith('on')) e[k] = x; else if (k === 'clase') e.className = x; else if (k in e && k !== 'list') e[k] = x; else e.setAttribute(k, x); } e.append(...h.filter(x => x !== null && x !== undefined)); return e; };
const f1 = x => (Math.abs(x) < .05 ? 0 : x).toFixed(1), LADO = { d: 'derecho', i: 'izquierdo' }, clon = x => JSON.parse(JSON.stringify(x));
const vacio = () => ({ esquema: 'pato-articulador/caso/1', alias: '', piezas: {}, baseKit: null, liga: null, anatomia: null, plano: null, mallas: {}, params: paramsDef(), estandar: 'promedio', puntos: null, ajuste: {}, registros: {}, cbct: null, excluir: [], guia: null, mordida: null, dientes: [], chat: [], bitacora: [], capas: {}, banda: 4, papel: .1 });

let S = vacio(), id = null, datos = {}, arc = null, M = null, oc = null, inc = [0,-45,85], contactos = [], ultimo = null, an = null, vol = null, tab = 'art', toma = null, propias = {};
const mov = { d: 0, i: 0, a: 0 };
const E = new Escena($('#visor')), C = new Cortes($('#cortes'), p => tomar(p));
const CAPAS = { superior: 'Arcada superior', inferior: 'Arcada inferior', restauracion: 'Restauración', carillas: 'Carillas', iny_a: 'Guía de inyección A', iny_b: 'Guía de inyección B', craneo: 'Cráneo (CBCT)', mandibula: 'Mandíbula (CBCT)', cbct: 'Hueso sin separar', articulador: 'Articulador', imp_sup: 'Impreso superior', imp_inf: 'Impreso inferior', guia: 'Guía quirúrgica', implante: 'Implante planeado', camisa: 'Camisa', conducto: 'Conducto dentario', calota: 'Calota oclusal (R 100 mm)', tray: 'Trayectorias de los cóndilos' } // 2026-12-18: calota;
const EN_SUP = ['carillas', 'iny_a', 'iny_b'];
const PUNTOS = { incisal: ['1', 'Borde incisal inferior, línea media'], molar_d: ['2', 'Último molar inferior derecho'], molar_i: ['3', 'Último molar inferior izquierdo'], condilo_d: ['CD', 'Centro del cóndilo derecho'], condilo_i: ['CI', 'Centro del cóndilo izquierdo'], porion_d: ['PD', 'Porion derecho (techo del conducto auditivo)'], porion_i: ['PI', 'Porion izquierdo'], orbital: ['Or', 'Orbital (borde inferior de la órbita)'],
  gu_plataforma: ['I', 'Centro del reborde donde entra el implante'], gu_apice: ['A', 'Hacia dónde apunta el implante (ápice)'], gu_mesial: ['M', 'Cara del diente vecino mesial'], gu_distal: ['D', 'Cara del diente vecino distal'], gu_canal: ['N', 'Conducto dentario: marca de 3 a 6 puntos a lo largo'] };

// ── Trabajo pesado en un worker ──────────────────────────────────────────────
const W = new Worker('./js/volumen.worker.js', { type: 'module' }), pend = new Map(); let nId = 0;
W.onmessage = ({ data }) => { const p = pend.get(data.id); if (!p) return; if ('p' in data) return cargando(data.t, data.p); pend.delete(data.id); data.error ? p[1](new Error(data.error)) : p[0](data.r); };
W.onerror = e => { for (const p of pend.values()) p[1](new Error(e.message || 'Falló el cálculo')); pend.clear(); };
const trabajo = (tipo, a = {}, tr = []) => new Promise((ok, no) => { pend.set(++nId, [ok, no]); W.postMessage({ id: nId, tipo, ...a }, tr); });
function cargando(t, p) { const c = $('#carga'); c.hidden = !t; if (t) { c.firstElementChild.textContent = t; p === undefined ? c.lastElementChild.removeAttribute('value') : c.lastElementChild.value = p; } }
let tAv; function avisar(t, mal) { const a = $('#aviso'); a.textContent = t; a.className = mal ? 'mal' : ''; a.hidden = false; clearTimeout(tAv); tAv = setTimeout(() => a.hidden = true, mal ? 9000 : 5000); }
const tarea = async (t, f) => { cargando(t); await new Promise(r => setTimeout(r, 30)); try { return await f(); } catch (e) { console.error(e); avisar(e.message, true); } finally { cargando(); } };

// ── Guardado ─────────────────────────────────────────────────────────────────
const api = async (r, o = {}) => { const x = await fetch(r, o); if (!x.ok) throw new Error((await x.json().catch(() => ({}))).error || `El servidor respondió ${x.status}`); return x; };
const J = (m, b) => ({ method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
let tG; function guardar() { if (!id) return; $('#guardado').textContent = 'Guardando…'; clearTimeout(tG); const i = id; tG = setTimeout(async () => { try { await api(`/api/casos/${i}`, J('PUT', S)); if (i === id) $('#guardado').textContent = 'Guardado'; } catch { $('#guardado').textContent = 'Sin guardar'; avisar('No se pudo guardar: revisa que el servidor siga encendido', true); } }, 500); }
const subir = (n, b) => api(`/api/casos/${id}/archivos/${n}`, { method: 'PUT', body: b });
async function asegurarCaso() { if (!id) { id = (await (await api('/api/casos', J('POST', {}))).json()).id; await api(`/api/casos/${id}`, J('PUT', S)); history.replaceState(0, '', '#' + id); listar(); } }
async function listar() { const l = await (await api('/api/casos')).json(), s = $('#casos'); s.replaceChildren(el('option', { value: '', textContent: l.length ? 'Abrir caso…' : 'Sin casos guardados' }), ...l.map(c => el('option', { value: c.id, textContent: c.alias }))); s.value = id || ''; }
const di = editorDientes({ estado: () => ({ S, datos, arc, M, Minf, id, oc }), E, el, api, avisar, guardar, montar, medirAltura: () => { montar(); _mover(); }, capas: () => { verImp = false; an = null; capas(); }, bajar });
let pedirCBCT = false; const DE_CBCT = ['cbct', 'craneo', 'mandibula']; // el CBCT no existe en pantalla ni en memoria hasta que la persona lo pide
async function traerCBCT() { // volumen, cortes y hueso del caso, a pedido
  if (!S.cbct || vol) return; const i = id;
  await tarea('Abriendo el CBCT', async () => { const b = await (await api(`/api/casos/${i}/archivos/cbct.vol`)).arrayBuffer(), n = S.cbct.dims.reduce((a, x) => a*x, 1); vol = { dims: S.cbct.dims, esp: S.cbct.esp, lps: S.cbct.lps, datos: new Int16Array(b, 0, n) }; await trabajo('volumen', { vol: { ...vol, datos: vol.datos.slice() } }); C.volumen(vol); if (S.cbct.separado) await separarHueso(); else await verHueso(); if (S.guia) pintarGuia(); });
}
function limpiar() { di.limpiar(true); clearTimeout(tG); verImp = false; pedirCBCT = false; S = vacio(); id = null; datos = {}; arc = M = oc = an = ultimo = vol = null; contactos = []; Object.assign(mov, { d: 0, i: 0, a: 0 }); pararCiclo(); for (const k of Object.keys(CAPAS)) E.quitar(k); E.marcar([]); E.contactos([]); E.pose(I4()); C.volumen(null); C.contornos = []; C.marcas = []; $('#cortes').hidden = true; toma = null; history.replaceState(0, '', location.pathname + location.search); $('#guardado').textContent = ''; pintarTodo(); }
async function abrir(i) {
  limpiar(); await tarea('Abriendo caso', async () => {
    const c = await (await api(`/api/casos/${i}`)).json(); if (!c) throw new Error('El caso está vacío'); S = { ...vacio(), ...c }; id = i; history.replaceState(0, '', '#' + i);
    for (const n of ['superior', 'inferior', 'restauracion', ...EN_SUP]) if (S.mallas[n]) { const b = await (await api(`/api/casos/${i}/archivos/${n}.malla`)).arrayBuffer(); prepararMalla(n, leerMalla(b, 'x.' + S.mallas[n].ext)); }
    await di.abrir();
    if (datos.superior && datos.inferior) { leer(); montar(); } await listar(); // el CBCT del caso no se trae aquí: sólo cuando la persona lo pide (traerCBCT)
  }); pintarTodo(); ver('perspectiva'); $('#guardado').textContent = 'Guardado';
}

// ── Escaneos y montaje ───────────────────────────────────────────────────────
function prepararMalla(n, m) { m.nor = normales(m); datos[n] = m; E.malla(n, m, n === 'superior' || EN_SUP.includes(n) ? 'sup' : 'inf'); }
// Sobre la arcada superior: carillas (cuentan en los contactos cuando están prendidas) y guías de inyección (solo se ven)
const conCar = () => !!datos.carillas && S.capas.carillas?.visible !== false;
// Restauración diseñada (corona) sobre la arcada inferior: capa propia. Prendida, los contactos se calculan con ella; apagada, con la preparación.
const conRest = () => !!datos.restauracion && S.capas.restauracion?.visible !== false;
const infFuncional = () => di.funcional(false, conRest() && 'restauracion');
const supFuncional = () => di.funcional(true, conCar() && 'carillas');
async function cargarMalla(n, archivo) {
  await tarea('Leyendo escaneo', async () => { const b = await archivo.arrayBuffer(), m = leerMalla(b, archivo.name); await asegurarCaso(); prepararMalla(n, m); await subir(`${n}.malla`, b); S.mallas[n] = { ext: (archivo.name.split('.').pop() || 'stl').toLowerCase(), caras: m.idx.length/3 }; S.mordida = null; S.impreso = null; verImp = false;
    if (n === 'superior' || n === 'inferior') { // sólo una arcada nueva invalida lectura, puntos, registros y el registro al CBCT; una restauración o carilla se apoya en la arcada sin moverla
      di.limpiar(); S.anatomia = null; S.plano = null; S.dientes = []; if (n === 'superior') for (const x of EN_SUP) { delete S.mallas[x]; delete datos[x]; E.quitar(x); } if (n === 'inferior') { delete S.mallas.restauracion; delete datos.restauracion; E.quitar('restauracion'); } S.puntos = null; S.excluir = []; S.registros = {}; for (const k in S.params) if (S.params[k].fuente === 'registro') S.params[k] = { valor: PARAMS[k].def, fuente: 'promedio' }; if (S.cbct) { S.cbct = { ...S.cbct, reg: null, separado: false }; const o = n === 'superior' ? 'inferior' : 'superior'; if (S.mallas[o]?.origen === 'cbct') { delete S.mallas[o]; delete datos[o]; E.quitar(o); oc = null; M = null; } }
    } 
    if (datos.superior && datos.inferior) { leer(); montar(); ver('perspectiva'); if (arc.avisos.length) avisar(arc.avisos[0], arc.confianza < .4); } guardar(); }); pintarTodo();
}
function leer() { if (S.plano) { arc = { ok: true, plano: { p: S.plano.p, n: S.plano.n }, n: S.plano.n, curva: S.plano.curva, puntos: S.puntos, avisos: [], confianza: 1 }; return; } // caso de anatomía: el plano es el del kit; las bases no son dientes que leer
  arc = leerArcadas(datos.superior, datos.inferior); if (S.puntos) arc.puntos = S.puntos; else if (!arc.puntos) { const p = arc.plano.p; arc.puntos = { incisal: p, molar_d: v.sum(p, [-25,0,-35]), molar_i: v.sum(p, [25,0,-35]) }; } }
const corr = () => S.mordida?.activa ? S.mordida.X : I4(), Minf = () => mul(M, corr());
const regs = () => S.cbct?.reg, condScan = l => regs()?.inf && S.cbct.condilos?.[l] ? apl(mul(corr(), invRigida(regs().inf.M)), S.cbct.condilos[l].centro) : null;
const volArt = k => regs()?.[k] ? mul(k === 'inf' ? Minf() : M, invRigida(regs()[k].M)) : null;
function frankfort() { const p = S.cbct?.puntos, r = regs()?.sup; if (!r || !p?.orbital || !(p.porion_d || p.porion_i)) return null; const i = invRigida(r.M), po = p.porion_d && p.porion_i ? v.medio(p.porion_d, p.porion_i) : p.porion_d || p.porion_i; return [apl(i, po), apl(i, p.orbital)]; }
// Encaje del registro: se mide sólo con los escaneos. Piezas, restauración y carillas cambian los contactos, no lo medido en el paciente.
let g0reg = null, g0cache = null;
function encajeEscaneos(op) { const k = JSON.stringify([M, Minf(), op.banda, op.excluir, op.areaMin]); if (g0cache?.k !== k || g0cache.s !== datos.superior || g0cache.i !== datos.inferior) g0cache = { k, s: datos.superior, i: datos.inferior, g: new Oclusion({ sup: transformar(datos.superior, M), inf: transformar(datos.inferior, Minf()), ...op }).g0 }; return g0cache.g; }
function montar() {
  if (!arc || !datos.superior || !datos.inferior) return; const cD = condScan('d'), cI = condScan('i'); let A;
  if (cD && cI) { const pt = arc.puntos, n = arc.n; let a = v.res(pt.incisal, v.medio(pt.molar_d, pt.molar_i)); a = v.uni(v.res(a, v.esc(n, v.dot(a, n)))); const c = S.params.cant.valor*RAD; A = montajeCondilos(cD, cI, v.sum(v.esc(a, Math.cos(c)), v.esc(n, Math.sin(c))), frankfort()); S.montaje = 'cbct'; }
  else { A = montajePromedio(arc.puntos, arc.n, S.params); S.montaje = 'promedio'; }
  M = ajusteFino(A, S.ajuste); inc = apl(Minf(), arc.puntos.incisal);
  const fS = supFuncional(), fI = infFuncional(), sup = transformar(fS, M), inf = transformar(fI, Minf()), plano = { p: apl(M, arc.plano.p), n: aplDir(M, arc.n) }, op = { plano, banda: S.banda, excluir: S.excluir.map(p => ({ p: apl(Minf(), p), r: 3 })), ...(deCBCT() ? { areaMin: 4 } : {}) };
  try { oc = new Oclusion({ sup, inf, ...op }); g0reg = S.anatomia || (fS === datos.superior && fI === datos.inferior) ? oc.g0 : encajeEscaneos(op); } catch (e) { oc = null; g0reg = null; if (!(S.anatomia && !Object.keys(S.piezas).length)) avisar(e.message, true); }
  di.montar(); E.colocar('superior', M); for (const n of EN_SUP) E.colocar(n, M); E.colocar('inferior', Minf()); E.colocar('restauracion', Minf()); calota(); trayectorias(); let alto = -20; for (let i = 1; i < sup.pos.length; i += 300) alto = Math.max(alto, sup.pos[i]);
  E.foco = E.centro.clone().set(0, inc[1]+4, inc[2]-24); E.centro.set(0, (inc[1]-8)/1.6, inc[2]*.5); hueso(); E.articulador(S.params, inc, alto); S._alto = undefined; alt = alto; if (S.guia && vol) pintarGuia(); an = null; mover();
}
let alt = 0;
// 2026-12-18: calota de enfilado (disco cóncavo, esfera de Monson R 100 mm por el incisal y los dos molares del caso).
// Va con la superior; sólo se dibuja si el caso tiene plano oclusal y puntos. Se ve translúcida por omisión.
function calota() { try { if (!S.plano || !S.puntos?.molar_d) { E.quitar('calota'); return; } const c = calotaOclusal({ p: S.plano.p, n: S.plano.n, puntos: S.puntos }, 100); if (!E.m.calota || E.m.calota.userData.clave !== JSON.stringify([S.plano, S.puntos])) { E.malla('calota', c, 'sup'); E.m.calota.userData.clave = JSON.stringify([S.plano, S.puntos]); S.capas.calota ||= { visible: true, opacidad: .45 }; pintarCapas(); } E.colocar('calota', M); } catch (e) { E.quitar('calota'); } }
// 2026-12-18: trayectorias de los cóndilos (protrusiva verde, laterotrusiva naranja, mediotrusiva morada), trazadas con la
// doble bisagra del caso y sin dientes. Se guardan en casos/<id>/trayectorias.json; el Mini por trayectorias se construye con ellas.
let tray = null, trayClave = null, tT;
function trayectorias() { try { const clave = JSON.stringify([S.params, S.montaje]); if (clave === trayClave && E.m.tray) return; tray = trazarTrayectorias(S.params, { caso: { montaje: S.montaje, condilos: S.cbct?.condilos } }); trayClave = clave; E.malla('tray', mallaTrayectorias(tray), 'sup'); S.capas.tray ||= { visible: true, opacidad: 1 }; pintarCapas(); capas(); const i = id; clearTimeout(tT); if (i) tT = setTimeout(() => subir('trayectorias.json', JSON.stringify(tray)).catch(() => {}), 800); } catch (e) { E.quitar('tray'); } }
function hueso() { // el cráneo sigue a la superior y la mandíbula a la inferior
  if (E.m.craneo && volArt('sup')) E.colocar('craneo', volArt('sup')); if (E.m.mandibula && volArt('inf')) E.colocar('mandibula', volArt('inf'));
  if (E.m.cbct) E.colocar('cbct', volArt('sup') && M ? volArt('sup') : sueltaCBCT()); capas();
}
function sueltaCBCT() { const R = mul(LPS_A_ART, vol.lps), c = apl(R, vol.dims.map((n, i) => n*vol.esp[i]/2)); R[3] -= c[0]; R[7] -= c[1]+40; R[11] -= c[2]-45; return R; }
let vistaOc = null; // en vista oclusal se aísla la arcada que se mira
const ver = n => { vistaOc = n.startsWith('oclusal') ? n.split('_')[1] : null; capas(); E.vista(n); if (tab === 'gu' && S.guia?.plataforma && iGuia()) E.acercar(apl(iGuia(), v.sum(S.guia.plataforma, v.esc(eje(S.guia), 4))), 175); $$('#vistas button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === n)); };
const soloHueso = () => !!(E.m.cbct && !regs()?.sup && tab === 'cb' && S._ver3d);
const deGuia = ['guia', 'implante', 'camisa', 'conducto'];
let verMecanismo=false;
function capas() { di.visibilidad(soloHueso() || verImp, vistaOc); for (const k of Object.keys(CAPAS)) { const c = k==='articulador'?{visible:true,opacidad:1}:S.capas[k] || { visible: true, opacidad: 1 }, solo = soloHueso(); let vis = c.visible && (pedirCBCT || !DE_CBCT.includes(k)); if (k === 'cbct') vis = vis && (solo || !!regs()?.sup); else if (solo) vis = false; if (vistaOc && (k === 'articulador' || k === 'mandibula' || k === 'craneo' || k === 'cbct' || (k === 'restauracion' ? 'inferior' : EN_SUP.includes(k) ? 'superior' : k) !== vistaOc)) vis = false; if (deGuia.includes(k)) vis = c.visible && tab === 'gu'; else if (tab === 'gu' && S.guia && (k === 'articulador' || k === 'craneo' || (k !== S.guia.arcada && ['superior', 'inferior'].includes(k)) || (k === 'mandibula' && S.guia.arcada === 'superior'))) vis = false; else if (k.startsWith('imp_')) vis = c.visible && verImp && !solo && (!vistaOc || (vistaOc === 'superior') === (k === 'imp_sup')); else if (verImp && ['superior', 'inferior', 'restauracion', ...EN_SUP, 'articulador'].includes(k)) vis = false; E.capa(k, { visible: k==='articulador'?vis&&verMecanismo:vis, opacidad: tab === 'gu' && S.guia?.plataforma && [S.guia.arcada, 'mandibula', 'cbct'].includes(k) ? Math.min(c.opacidad, .4) : c.opacidad }); } } // en Guía la arcada se ve translúcida para no tapar el implante
let verImp = false;

// ── Movimiento ───────────────────────────────────────────────────────────────
let cola = 0; const mover = () => { cola ||= requestAnimationFrame(() => { cola = 0; _mover(); }); };
function _mover() {
  for (const k of ['d', 'i', 'a']) { $('#s-'+k).value = mov[k]; $('#o-'+k).textContent = `${f1(mov[k])} mm`; }
  if (!oc) { E.pose(I4()); ultimo = null; lectura(); return; }
  ultimo = oc.resolver(S.params, mov.d, mov.i, mov.a, inc); E.pose(ultimo.M); contactos = oc.contactos(S.papel).map(c => ({ ...c, ...diente(c.local) }));
  E.mapa = tab !== 'cb' && tab !== 'gu' && S.mapa !== false; di.mapa(oc); E.contactos(tab === 'con' ? contactos : []); marcas(); lectura(); if (tab === 'con') listaContactos();
}
function diente(local) { // numeración leída por la IA si existe; si no, estimada por la forma del arco
  const p = apl(invRigida(Minf()), local), t = S.dientes.length && dienteLeido(S.dientes.filter(t => t.arcada === 'inferior'), p); return t || dienteAprox(arc, p) || {};
}
const nomD = c => c.fdi ? (c.leido || S.dientes.some(t => t.fdi === c.fdi) ? '' : '≈') + c.fdi : '?';
function lectura() {
  const p = $('#lectura'); if (!ultimo) { p.textContent = ''; return; } const q = apl(ultimo.M, inc), d = v.res(q, inc), m = new Map(); for (const c of contactos) m.set(nomD(c), (m.get(nomD(c)) || 0)+c.area);
  const l = [...m].sort((a, b) => b[1]-a[1]).map(x => x[0]).slice(0, 8).join(', '), l2 = Math.abs(d[0]) > .05 ? `, ${f1(Math.abs(d[0]))} mm a la ${d[0] < 0 ? 'derecha' : 'izquierda'}` : '';
  p.textContent = (l ? `Contactan ${l}.` : 'Sin contacto entre dientes.')+` Incisal: ${f1(Math.max(0, -d[1]))} mm abajo, ${f1(Math.abs(d[2]))} mm ${d[2] < -.05 ? 'atrás' : 'adelante'}${l2}.`;
}
const FIN = { mip: [0,0,0], protrusiva: [5,5,0], lateral_d: [0,5,0], lateral_i: [5,0,0], apertura: [7,7,36] };
let anima = 0; const quieto = matchMedia('(prefers-reduced-motion: reduce)');
function ir(d, i, a, ms = 650) { cancelAnimationFrame(anima); const o = { ...mov }, t0 = performance.now(), paso = t => { const k = quieto.matches ? 1 : Math.min(1, (t-t0)/ms), s = k*k*(3-2*k); mov.d = o.d+(d-o.d)*s; mov.i = o.i+(i-o.i)*s; mov.a = o.a+(a-o.a)*s; mover(); if (k < 1) anima = requestAnimationFrame(paso); }; anima = requestAnimationFrame(paso); }
let ciclo = 0; function pararCiclo() { cancelAnimationFrame(ciclo); ciclo = 0; $('[data-m=ciclo]').textContent = 'Ciclo'; }
function masticar() { if (ciclo) return pararCiclo(); cancelAnimationFrame(anima); $('[data-m=ciclo]').textContent = 'Detener'; const t0 = performance.now(), f = t => { const x = (t-t0)/1300, lado = Math.floor(x)%4 < 2, k = x%1, abre = Math.sin(Math.PI*k)**1.3, lat = k > .45 ? Math.sin(Math.PI*(k-.45)/.55) : 0; const b = 2.2*abre, o = b+2.6*lat; mov.a = 17*abre; mov.d = lado ? b*.5 : o; mov.i = lado ? o : b*.5; mover(); ciclo = requestAnimationFrame(f); }; ciclo = requestAnimationFrame(f); }

// ── Registros excéntricos ────────────────────────────────────────────────────
async function cargarRegistro(tipo, archivo) {
  if (!M) return avisar('Primero carga las dos arcadas en oclusión', true);
  await tarea('Comparando con la mordida', async () => {
    const b = await archivo.arrayBuffer(), m = leerMalla(b, archivo.name); m.nor = normales(m); const iM = invRigida(M), D = paramsDef(), [a, c] = { protrusiva: [1,1], lateral_d: [0,1], lateral_i: [1,0] }[tipo];
    const inicios = [I4(), ...[2,4,6,8].map(s => mul(iM, mul(pose(D, a*s, c*s, -.03), M)))], q = datos.inferior, r = await trabajo('mallas', { a: { pos: q.pos, nor: q.nor }, b: { pos: m.pos, nor: m.nor }, inicios });
    if (r.rms > .2 || r.usados < .4) throw new Error(`Esa arcada no coincide con la inferior del caso${r.rms < 9 ? ` (diferencia de ${r.rms.toFixed(2)} mm)` : ''}. Revisa que sea la inferior y que el escáner la exporte alineada a la superior.`);
    const X = mul(M, mul(r.M, invRigida(Minf()))), o = deRegistro(tipo, X, S.params); if (!o.valores.length) throw new Error(o.avisos[0] || 'El registro no aporta datos');
    for (const x of o.valores) poner(x.param, x.valor, 'registro', `${EXCURSIONES[tipo].nombre}, ajuste ${r.rms.toFixed(2)} mm`, true);
    S.registros[tipo] = { rms: +r.rms.toFixed(3), M: r.M, valores: o.valores, avisos: o.avisos }; aplicarParams(); guardar(); avisar(o.valores.map(x => `${PARAMS[x.param].nombre}: ${x.valor}${PARAMS[x.param].u}`).join(' · ')+(o.avisos.length ? `. ${o.avisos[0]}` : ''));
  }); pintarTodo();
}

// ── Parámetros ───────────────────────────────────────────────────────────────
function poner(k, valor, fuente = 'manual', nota = '', sinAplicar) {
  const r = validarParam(k, valor); if (!r.ok) { avisar(r.error, true); return r; }
  const antes = S.params[k]; S.params[k] = { valor, fuente, nota }; if (k.startsWith('sci_')) delete S.params['curva_'+k.slice(4)]; if (antes.valor !== valor && fuente !== 'manual') S.bitacora.push({ t: new Date().toISOString(), texto: `${PARAMS[k].nombre}: ${antes.valor} → ${valor} ${PARAMS[k].u} (${FUENTES[fuente].nombre}${nota ? '; '+nota : ''})` });
  if (!sinAplicar) { aplicarParams(k); guardar(); } return r;
}
let tM; function aplicarParams(k) { an = null; if (!k || PARAMS[k].grupo === 'montaje') { clearTimeout(tM); tM = setTimeout(() => { montar(); realidad(); }, k ? 120 : 0); } else { E.articulador(S.params, inc, alt); mover(); } realidad(); }
const enCBCT = k => S.montaje === 'cbct' && (['bonwill', 'balkwill'].includes(k) || (k === 'cant' && frankfort()));
function filaParam(k, nombre) {
  const p = PARAMS[k], x = S.params[k], F = x.fuente === 'cbct' && porConfirmar() ? { nombre: 'CBCT, por confirmar' } : FUENTES[x.fuente], fijo = enCBCT(k), r = el('input', { type: 'range', min: p.min, max: p.max, step: p.paso, value: x.valor, disabled: fijo, 'aria-label': p.nombre }), n = el('input', { type: 'number', min: p.min, max: p.max, step: p.paso, value: x.valor, disabled: fijo, 'aria-label': `${p.nombre}, valor` }), ch = el('span', { clase: 'fte' + (fijo || F.real ? ' real' : x.fuente === 'ia' ? ' ia' : ''), title: x.nota || '', textContent: fijo ? 'Definido por el CBCT' : x.estandar && x.fuente === 'promedio' ? 'Estándar' : F.nombre });
  const pon = (val, fin) => { if (val === '' || !Number.isFinite(+val)) { n.value = S.params[k].valor; return; } const q = poner(k, +val); if (q.ok) { r.value = n.value = +val; ch.textContent = 'Capturado a mano'; ch.className = 'fte real'; } else if (fin) n.value = S.params[k].valor; };
  r.oninput = () => pon(r.value); n.onchange = () => pon(n.value, true); return el('div', { clase: 'par' }, el('div', { clase: 't' }, el('span', { textContent: nombre || p.nombre }), ch), el('div', { clase: 'c' }, r, n, el('span', { clase: 'u', textContent: p.u })));
}
const todosEst = () => ({ ...ESTANDARES, ...propias });
function panelArt() {
  const P = $('#p-art'), est = el('select', { 'aria-label': 'Estándar' }, ...Object.entries(todosEst()).map(([k, e]) => el('option', { value: k, textContent: e.nombre }))); est.value = todosEst()[S.estandar] ? S.estandar : 'promedio';
  const aplica = () => { const e = todosEst()[est.value]; S.estandar = est.value; let n = 0; for (const [k, x] of Object.entries(e.valores)) { if (['cbct', 'registro'].includes(S.params[k].fuente)) { n++; continue; } S.params[k] = { valor: x, fuente: 'promedio', estandar: 1, nota: e.nombre }; if (k.startsWith('sci_')) delete S.params['curva_'+k.slice(4)]; } aplicarParams(); guardar(); panelArt(); avisar(n ? `Estándar aplicado. Se conservaron ${n} valores medidos en el paciente.` : 'Estándar aplicado'); };
  const guardarEst = async () => { const nombre = prompt('Nombre del estándar (por ejemplo, el articulador de tu consultorio)')?.trim(); if (!nombre) return; const k = 'p_'+Date.now().toString(36); propias[k] = { nombre: nombre.slice(0, 50), nota: 'Estándar propio', valores: Object.fromEntries(Object.keys(PARAMS).map(q => [q, S.params[q].valor])) }; try { await api('/api/estandares', J('PUT', propias)); S.estandar = k; guardar(); panelArt(); avisar('Estándar guardado para todos tus casos'); } catch (e) { avisar(e.message, true); } };
  const aj = (k, n, u) => { const i = el('input', { type: 'number', step: .5, min: -30, max: 30, value: S.ajuste[k] || 0, 'aria-label': n }); i.onchange = () => { S.ajuste[k] = Math.max(-30, Math.min(30, +i.value || 0)); i.value = S.ajuste[k]; clearTimeout(tM); montar(); realidad(); guardar(); }; return el('div', { clase: 'par' }, el('div', { clase: 'c', style: 'grid-template-columns:1fr 66px 22px' }, el('span', { textContent: n }), i, el('span', { clase: 'u', textContent: u }))); };
  const cond = l => el('div', { clase: 'lado-'+l }, el('h3', { textContent: `Cóndilo ${LADO[l]}` }), S.params['curva_'+l] ? el('p', { clase: 'ayuda', textContent: 'Sigue la curva de la eminencia medida en el CBCT. Mover el ángulo la reemplaza.' }) : null, filaParam('sci_'+l, 'Inclinación condílea'), filaParam('bennett_'+l, 'Ángulo de Bennett'), filaParam('iss_'+l, 'Desplazamiento lateral inmediato'));
  P.replaceChildren(
    el('section', {}, el('h2', { textContent: 'Estándar' }), el('div', { clase: 'fila', style: 'margin-top:7px' }, est, el('button', { textContent: 'Aplicar', onclick: aplica }), el('button', { textContent: 'Guardar como mío', onclick: guardarEst })), el('p', { clase: 'ayuda', style: 'margin-top:6px', textContent: todosEst()[est.value].nota })),
    el('section', {}, el('h2', { textContent: 'Doble bisagra' }), cond('d'), cond('i')),
    el('section', {}, el('h2', { textContent: 'Montaje' }), ...['dic', 'bonwill', 'balkwill', 'cant'].map(k => filaParam(k)), el('details', { style: 'margin-top:12px', open: Object.values(S.ajuste).some(Boolean) }, el('summary', { textContent: 'Corregir posición (arco facial)' }), aj('x', 'Hacia la izquierda', 'mm'), aj('y', 'Hacia arriba', 'mm'), aj('z', 'Hacia adelante', 'mm'), aj('rx', 'Inclinar adelante', '°'), aj('rz', 'Inclinar de lado', '°'), aj('ry', 'Girar', '°')), el('button', { style: 'margin-top:12px', textContent: toma?.tipo === 'escaneo' ? 'Cancelar puntos' : 'Corregir puntos del escaneo', disabled: !arc, onclick: tomaEscaneo })),
    el('section', {}, el('h2', { textContent: 'Dimensión vertical' }), filaParam('pasador')), seccionImpreso());
  est.onchange = () => P.querySelector('section .ayuda').textContent = todosEst()[est.value].nota;
}

// ── Articulador impreso de este caso ─────────────────────────────────────────
const huella = () => JSON.stringify([S.params, M?.map(x => +x.toFixed(4)), corr().map(x => +x.toFixed(5)), ...(conRest() ? ['con restauración'] : []), ...(conCar() ? ['con carillas'] : [])]); // si cambia, las piezas ya no corresponden al caso
async function generarImpreso(tipo, holgura, altura) {
  await tarea('Construyendo el articulador de este caso; tarda cerca de medio minuto', async () => {
    const datosM = () => datosMini(S.params, { M, Minf: Minf(), plano: { p: apl(M, arc.plano.p), n: aplDir(M, arc.n) }, incisal: inc, molares: ['molar_d', 'molar_i'].map(k => apl(Minf(), arc.puntos[k])), dientes: S.dientes.map(d => ({ fdi: d.fdi, p: apl(d.arcada === 'inferior' ? Minf() : M, d.p) })), resolver: (a, b) => oc.resolver(S.params, a, b, 0, inc).M, opciones: { holgura, altura } });
    const g = { ...mov }, poses = []; for (const e of Object.values(EXCURSIONES)) for (const x of [2, 4, 6]) poses.push({ n: e.nombre, M: oc.resolver(S.params, e.d*x, e.i*x, 0, inc).M }); for (const a of [0, 12, 24, 36]) poses.push({ n: a ? 'Apertura' : 'Mordida', M: oc.resolver(S.params, a/6, a/6, a, inc).M }); Object.assign(mov, g); mover();
    const cuerpo = tipo === 'trayectorias' ? datosMiniTrayectorias(tray, { M, Minf: Minf(), normal: aplDir(M, arc.n), incisal: inc, opciones: { holgura } }) : tipo === 'mini' ? datosM() : datosImpreso(S.params, { M, Minf: Minf(), normal: aplDir(M, arc.n), poses, opciones: { holgura } }); mover(); clearTimeout(tG); await api(`/api/casos/${id}`, J('PUT', S)); const h = huella(), r = await (await api(`/api/casos/${id}/impreso`, J('POST', cuerpo))).json(); // 2026-12-18: Mini por trayectorias
    S.impreso = { ...r, tipo, conRestauracion: conRest() || conCar(), huella: h, mordida: S.mordida?.activa ? 'optimizada' : 'registrada', medidos: items().filter(x => x[1]).length }; guardar(); verImp = true; await cargarImpreso(); ver('perspectiva'); avisar(r.avisos.length ? r.avisos[0] : 'Articulador listo para imprimir', !!r.avisos.length);
  }); panelArt();
}
async function cargarImpreso() { for (const [k, n, g] of [['imp_sup', 'superior', 'sup'], ['imp_inf', 'inferior', 'inf']]) { const m = leerMalla(await (await api(`/api/casos/${id}/impreso/${n}.stl`)).arrayBuffer(), 'x.stl'); E.malla(k, m, g); } pintarCapas(); capas(); }
// 2026-12-18: resultado del Mini por trayectorias: medidas y la verificación (esfera simulada en el superior impreso)
function resultadoTrayectorias(r, v, viejo, baja) {
  const V = r.verificacion, nom = { protrusiva: 'Protrusiva', laterotrusiva: 'Laterotrusiva', mediotrusiva: 'Mediotrusiva' }, ang = t => t.curva === 'mediotrusiva' ? `Bennett ${t.bennett_trazado}° → ${t.bennett_impreso}°` : t.curva === 'protrusiva' ? `${t.inclinacion_trazada}° → ${t.inclinacion_impresa}°` : `dirección ${t.direccion_grados}°`;
  return el('div', {}, viejo ? el('p', { clase: 'nota mal', textContent: 'El montaje cambió después de generarlo. Vuelve a generar antes de imprimir.' }) : null,
    el('p', { clase: V.cumple ? 'nota' : 'nota mal', textContent: V.cumple ? `Traslado verificado: error máximo ${V.peor.mm} mm y ${V.peor.grados}° (meta < 0.1 mm y < 0.5°).` : `No cumple la meta: ${V.peor.mm} mm y ${V.peor.grados}°.` }),
    el('table', {}, el('tr', {}, el('th', { textContent: 'Trayectoria' }), el('th', { textContent: 'Error' }), el('th', { textContent: 'Ángulo trazado → impreso' })),
      ...V.trayectorias.map(t => el('tr', {}, el('td', { textContent: `${nom[t.curva]} ${t.lado === 'd' ? 'der.' : 'izq.'}` }), el('td', { style: 'text-align:right', textContent: `${t.error_max_mm.toFixed(3)} mm · ${t.error_angulo_grados.toFixed(2)}°` }), el('td', { textContent: ang(t) })))),
    el('p', { clase: 'ayuda', style: 'margin-top:6px', textContent: `Esfera de ${r.esfera} mm en el eje real, a ${r.ancho} mm una de otra. Armado ${r.armado.map(Math.round).join(' × ')} mm; superior ${r.piezas.superior.medidas.map(Math.round).join(' × ')}, inferior ${r.piezas.inferior.medidas.map(Math.round).join(' × ')}. Resina: ${Math.round(r.ml)} ml sin soportes. Recorrido ${r.recorrido} mm; abre ${r.apertura.grados}°. Incisal contra el articulador virtual: ${Math.max(...Object.values(V.incisal_contra_motor).map(x => x.incisal_max_mm)).toFixed(3)} mm.` }),
    el('p', { clase: 'ayuda', textContent: 'Uso: el superior descansa sobre las esferas por su peso. En lateralidad, lleva la pieza inferior hacia el lado de trabajo y el cóndilo de trabajo atrás. Sin esa mano, al iniciar la protrusiva queda un juego lateral de ' + Math.max(...V.trayectorias.filter(t => t.curva === 'protrusiva').map(t => t.juego_sin_empuje_mm)) + ' mm.' }),
    r.origen?.resumen !== 'medido' ? el('p', { clase: 'nota ojo', textContent: `Trayectorias con datos ${r.origen?.resumen === 'mixto' ? 'en parte promedio' : 'promedio'}: el impreso copia exacto lo trazado, no al paciente.` }) : null,
    ...r.avisos.map(a => el('p', { clase: 'nota ojo', textContent: a })), r.choques.length ? null : el('p', { clase: 'nota', textContent: `Sin choques en ${r.revisadas} posiciones (excursiones y apertura); el superior se quita levantándolo.` }),
    el('label', { clase: 'linea' }, v, 'Ver el impreso en movimiento'), el('div', { clase: 'fila', style: 'margin-top:8px' }, ...['superior', 'inferior'].map(baja)));
}
function seccionImpreso() {
  const r = S.impreso, mini = r?.tipo === 'mini', tipo = el('select', { 'aria-label': 'Tamaño del articulador' }, el('option', { value: 'trayectorias', textContent: 'Mini por trayectorias (cóndilos exactos)' }), el('option', { value: 'mini', textContent: 'Mini anterior (sigue a los dientes)' }), el('option', { value: 'real', textContent: 'Cóndilos a tamaño real' })), alt = el('input', { type: 'number', min: 10, max: 25, step: 1, value: mini ? Math.max(...r.altura) : 13, style: 'width:60px', 'aria-label': 'Altura del zócalo desde el plano oclusal, en milímetros' }); tipo.value = r?.tipo || 'trayectorias'; const nt = el('p', { clase: 'ayuda' }), dt = () => { nt.textContent = tipo.value === 'trayectorias' ? 'Las guías se construyen barriendo la esfera del cóndilo por las trayectorias trazadas (capa «Trayectorias de los cóndilos»), sin dientes. Esferas en el eje real: repite también la apertura. Se verifica simulando la esfera en la pieza impresa.' : tipo.value === 'mini' ? 'Del tamaño de los modelos y plano sobre la charola, sin soportes. Repite los movimientos con los dientes en contacto; no el arco de apertura.' : 'Esferas en los cóndilos reales: repite también la apertura. Ocupa unas cuatro veces más resina.'; zoc.hidden = tipo.value !== 'mini'; }, zoc = el('span', {}, 'Zócalo ', alt, ' mm'); tipo.onchange = dt; dt(); const hol = el('input', { type: 'number', min: .05, max: .4, step: .05, value: r?.holgura ?? .15, style: 'width:70px', 'aria-label': 'Holgura de la esfera en milímetros' }), b = el('button', { clase: r ? '' : 'principal', disabled: !oc, textContent: r ? 'Volver a generar' : 'Generar articulador impreso', onclick: () => generarImpreso(tipo.value, Math.max(.05, Math.min(.4, +hol.value || .15)), Math.max(10, Math.min(25, +alt.value || 13))) }), n = items().filter(x => x[1]).length; // 2026-12-18: Mini por trayectorias
  const v = el('input', { type: 'checkbox', checked: verImp }); v.onchange = async () => { verImp = v.checked; if (verImp && !E.m.imp_sup) await tarea('Abriendo piezas', cargarImpreso); capas(); };
  const viejo = r && r.huella !== huella(), baja = p => el('a', { clase: 'boton', href: `/api/casos/${id}/impreso/${p}.stl`, download: '', textContent: { superior: 'Superior', inferior: 'Inferior', seguros: 'Seguros', charola: 'Charola completa', superior_impresion: 'Superior', inferior_impresion: 'Inferior' }[p] });
  return el('section', {}, el('h2', { textContent: 'Articulador impreso' }), el('div', { clase: 'fila', style: 'margin:7px 0' }, tipo), nt,
    !r && n < 4 && oc ? el('p', { clase: 'nota ojo', textContent: `Solo ${n} de 8 datos son del paciente. El impreso repetirá valores promedio en lo demás.` }) : null,
    r?.tipo === 'trayectorias' ? resultadoTrayectorias(r, v, viejo, baja) : r && mini ? el('div', {}, viejo ? el('p', { clase: 'nota mal', textContent: 'El montaje cambió después de generarlo. Vuelve a generar antes de imprimir.' }) : null, // 2026-12-18: Mini por trayectorias
      el('table', {}, ...[['Charola', r.charola.map(Math.round).join(' × ')+' mm'], ['Resina', `${Math.round(r.ml)} ml, sin soportes`], ['Capas a 50 µm', r.capas_50], ['Desviación en los dientes', `${r.desviacion_dientes.toFixed(2)} mm como máximo`], ['Mordida', r.mordida], ...(r.conRestauracion ? [['Restauración', 'movimiento calculado con ella puesta; no va impresa']] : [])].map(([a, b]) => el('tr', {}, el('td', { textContent: a }), el('td', { style: 'text-align:right', textContent: b })))),
      ...r.avisos.map(a => el('p', { clase: 'nota ojo', textContent: a })), r.choques.length ? null : el('p', { clase: 'nota', textContent: `Sin choques en ${r.poses} posiciones, hasta ${r.recorrido} mm de recorrido de cada cóndilo.` }), el('p', { clase: 'nota ojo', textContent: `No lo uses para subir la dimensión vertical: al abrir 2 mm, los dientes se desvían hasta ${r.desviacion_apertura_2mm} mm del arco real.` }),
      el('label', { clase: 'linea' }, v, 'Ver el impreso en movimiento'), el('div', { clase: 'fila', style: 'margin-top:8px' }, ...['charola', 'superior_impresion', 'inferior_impresion'].map(baja))) : r ? el('div', {}, viejo ? el('p', { clase: 'nota mal', textContent: 'El montaje cambió después de generarlo. Vuelve a generar antes de imprimir.' }) : null,
      el('table', {}, el('tr', {}, el('th', { textContent: 'Guía condílea' }), el('th', { textContent: 'Caso' }), el('th', { textContent: 'Impreso' })), ...['d', 'i'].map(l => el('tr', {}, el('td', { textContent: l === 'd' ? 'Derecha' : 'Izquierda' }), el('td', { textContent: r.guias[l].angulo_caso+'°' }), el('td', { textContent: r.guias[l].angulo_impreso+'°' })))),
      el('p', { clase: 'ayuda', style: 'margin-top:6px', textContent: `Mordida ${r.mordida}. Esfera de ${r.esfera} mm. Superior ${r.piezas.superior.medidas.map(Math.round).join(' × ')} mm, inferior ${r.piezas.inferior.medidas.map(Math.round).join(' × ')} mm. Resina: ${Math.round(r.piezas.superior.ml+r.piezas.inferior.ml)} ml sin soportes.` }), ...r.avisos.map(a => el('p', { clase: 'nota ojo', textContent: a })), r.choques.length ? null : el('p', { clase: 'nota', textContent: `Sin choques en ${r.poses} posiciones revisadas, incluido el armado.` }),
      el('label', { clase: 'linea' }, v, 'Ver el impreso en movimiento'), el('div', { clase: 'fila', style: 'margin-top:8px' }, ...['superior', 'inferior', 'seguros'].map(baja))) : null,
    el('div', { clase: 'fila', style: 'margin-top:10px' }, 'Holgura', hol, 'mm', zoc), el('div', { style: 'margin-top:8px' }, b));
}

// ── Puntos marcados por la persona ───────────────────────────────────────────
function tomaEscaneo() { if (toma?.tipo === 'escaneo') { toma = null; } else { toma = { tipo: 'escaneo', orden: ['incisal', 'molar_d', 'molar_i'], k: 0, nuevos: {} }; ir(0, 0, 0, 1); ver('oclusal_inferior'); avisar('Haz clic en: '+PUNTOS.incisal[1]); } modoToma(); if (!toma) capas(); panelArt(); }
function modoToma() { $('#visor').classList.toggle('toma', !!toma); $('#cortes').classList.toggle('toma', toma?.tipo === 'cbct'); C.tomando = toma?.tipo === 'cbct'; }
let bajo = null; E.r.domElement.addEventListener('pointerdown', e => bajo = [e.clientX, e.clientY]);
E.r.domElement.addEventListener('pointerup', e => {
  if (!bajo || Math.hypot(e.clientX-bajo[0], e.clientY-bajo[1]) > 4 || !toma) return;
  if (toma.tipo === 'escaneo') { const r = E.rayo(e, ['inferior']); if (!r) return avisar('Haz clic sobre la arcada inferior'); toma.nuevos[toma.orden[toma.k++]] = r.p; if (toma.k < 3) return avisar('Ahora: '+PUNTOS[toma.orden[toma.k]][1]); S.puntos = toma.nuevos; toma = null; modoToma(); leer(); capas(); montar(); guardar(); pintarTodo(); avisar('Montaje recalculado con tus puntos'); }
  else if (toma.tipo === 'cbct') { const r = E.rayo(e, ['cbct', 'craneo', 'mandibula']); if (r) { C.ir(r.p); tomar(r.p); } }
  else if (toma.tipo === 'excluir') { const r = E.rayo(e, ['inferior']); if (r) { S.excluir.push(r.p); toma = null; modoToma(); montar(); guardar(); panelCon(); } }
});
function marcas() { // puntos de referencia según lo que se está haciendo
  const l = []; if (M && arc && (tab === 'cb' && !regs()?.sup)) for (const k of ['incisal', 'molar_d', 'molar_i']) l.push({ p: apl(Minf(), arc.puntos[k]), color: 0x17496b, inf: true, t: PUNTOS[k][0] });
  if (M && tab === 'con' && S.mordida?.verExcesos) for (const e of excesosVis()) l.push({ p: apl(mul(Minf(), invRigida(S.mordida.X)), e.ps), color: 0xd9480f, r: .9, inf: true, t: `${nomD(e)} ${e.mm}` }); E.marcar(soloHueso() ? [] : l); _et = l; etiquetas();
}
let _et = []; function etiquetas() {
  const c = $('#etiquetas'); let l = soloHueso() ? [] : _et.map(m => ({ ...m, dy: -16 })); if (tab === 'con' && contactos.length && !S.mordida?.verExcesos) { const m = new Map(); for (const x of contactos) { const k = nomD(x), a = m.get(k); if (!a || x.area > a.area) m.set(k, x); } l = [...m].map(([t, x]) => ({ p: x.local, inf: true, t, dy: -14 })); }
  c.replaceChildren(...l.map(m => { const q = E.proyectar(m.p, m.inf); return q ? el('span', { textContent: m.t, style: `left:${q[0]}px;top:${q[1]+m.dy}px` }) : null; }).filter(Boolean));
} E.alPintar = etiquetas;

// ── CBCT ─────────────────────────────────────────────────────────────────────
async function cargarCBCT(archivos) {
  if (!archivos.length) return; const uno = archivos.find(a => ES_VOLUMEN.test(a.name)); await tarea('Leyendo archivos', async () => {
    if (uno) { const buf = await uno.arrayBuffer(); return usarCBCT(await trabajo('archivo', { buf, nombre: uno.name }, [buf])); }
    const l = []; for (const a of archivos) if (a.size > 400 && !/\.(jpg|png|txt|pdf|xml|exe|dll|ini|html?)$/i.test(a.name)) l.push({ buf: await a.arrayBuffer() }); if (!l.length) throw new Error('La carpeta no contiene archivos DICOM');
    await usarCBCT(await trabajo('dicom', { archivos: l }, l.map(x => x.buf)));
  }); pintarTodo();
}
async function usarCBCT(V) { await asegurarCaso(); pedirCBCT = true; const { datos: D, ...r } = V; vol = { dims: V.dims, esp: V.esp, lps: V.lps, datos: D }; cargando('Guardando CBCT'); await subir('cbct.vol', D); S.guia = null; S.cbct = { ...r, artAVol: undefined, umbral: 350, puntos: {}, condilos: {}, reg: null, separado: false }; for (const k of ['craneo', 'mandibula']) E.quitar(k); C.volumen(vol); $('#cortes').hidden = false; await verHueso(); cambiarTab('cb'); guardar(); if (!C.axialOk) avisar('La serie no es axial: las orientaciones de los cortes pueden no corresponder', true); else if (r.avisos?.length) avisar(r.avisos[0]); }
const deCBCT = () => S.mallas.superior?.origen === 'cbct' && S.mallas.inferior?.origen === 'cbct';
async function arcadasCBCT() { // nacen en el espacio del CBCT: no necesitan registro
  if ((datos.superior || datos.inferior) && !deCBCT() && !confirm('Esto reemplaza las arcadas que ya cargaste por las del CBCT. ¿Continuar?')) return;
  await tarea('Buscando los dientes en el CBCT', async () => {
    const r = await trabajo('arcadas', { iso: S.cbct.dientes || 950 }); cargando('Montando las arcadas'); for (const n of ['superior', 'inferior']) { prepararMalla(n, r[n]); await subir(`${n}.malla`, aSTL(r[n], I4())); S.mallas[n] = { ext: 'stl', caras: r[n].idx.length/3, origen: 'cbct' }; }
    di.limpiar(); S.dientes = []; S.mordida = null; S.impreso = null; verImp = false; S.puntos = null; S.excluir = []; S.registros = {}; S.cbct.reg = { sup: { M: I4(), rms: 0, usados: 1 }, inf: { M: I4(), rms: 0, usados: 1 } }; S.cbct.separado = false; S.cbct.paso = r.paso; S._ver3d = false; leer(); montar(); cargando('Buscando los cóndilos'); await proponerCondilos(); superponer(); hueso(); ver('perspectiva'); guardar();
    avisar(S.cbct.condilos.d && S.cbct.condilos.i ? 'Arcadas y cóndilos propuestos desde el CBCT. Revísalos en los cortes.' : 'Arcadas listas. Marca los cóndilos en los cortes.');
  }); pintarTodo();
}
async function proponerCondilos() {
  const L = S.cbct.lps, up = [L[8], L[9], L[10]], sem = (g, s) => { const q = []; for (let i = 0; i < g.pos.length; i += 180) q.push(v.sum([g.pos[i], g.pos[i+1], g.pos[i+2]], v.esc(up, s*.8))); return q; }, Mp = mul(montajePromedio(arc.puntos, arc.n, paramsDef()), I4()), r = await trabajo('condilos', { M: Mp, sup: sem(datos.superior, 1), inf: sem(datos.inferior, -1), umbral: S.cbct.umbral });
  for (const l of ['d', 'i']) if (r[l]) { S.cbct.condilos[l] = { centro: r[l].centro, radio: r[l].radio, propuesto: true, seguro: r[l].seguro }; S.cbct.puntos['condilo_'+l] = r[l].centro; } if (r.d && r.i) condilosListos();
}
async function verHueso() { cargando('Dibujando hueso'); const h = await trabajo('hueso', { umbral: S.cbct.umbral }); E.malla('cbct', h, 'sup'); hueso(); cargando(); }
const aVol = k => { const m = transformar(datos[k === 'sup' ? 'superior' : 'inferior'], regs()[k].M); return { pos: m.pos, idx: m.idx, color: k === 'sup' ? '#ffc34d' : '#54d3e8' }; };
function superponer() { C.contornos = regs()?.sup && datos.superior ? [aVol('sup'), aVol('inf')] : []; C.marcas = []; if (tab === 'gu' && S.guia) return cortesGuia(); if (S.cbct) { for (const [k, p] of Object.entries(S.cbct.puntos)) { const c = S.cbct.condilos?.[k.slice(-1)]; C.marcas.push(k.startsWith('condilo') && c ? { p: c.centro, r: c.radio, t: PUNTOS[k][0], color: k.endsWith('d') ? '#ff9a5c' : '#7db4ff' } : { p, t: PUNTOS[k][0], color: '#8ff0b8' }); } } C.pintar(); }
function tomaCBCT(k) { toma = toma?.punto === k ? null : { tipo: 'cbct', punto: k }; if (toma) { if (S.cbct.puntos[k]) C.ir(S.cbct.puntos[k]); if (['incisal', 'molar_d', 'molar_i'].includes(k) && !S._ver3d) ver('oclusal_inferior'); avisar(`Marca en los cortes: ${PUNTOS[k][1]}`); } modoToma(); panelCB(); }
async function tomar(p) {
  if (toma?.tipo !== 'cbct') return; const k = toma.punto; if (k.startsWith('gu_')) return tomarGuia(k.slice(3), p); S.cbct.puntos[k] = p; let sig = null;
  if (k.startsWith('condilo')) { const l = k.slice(-1), L = S.cbct.lps, r = await trabajo('condilo', { clic: p, arriba: [L[8], L[9], L[10]] }).catch(e => ({ error: e.message })); if (r.error) { delete S.cbct.puntos[k]; if (S.cbct.condilos) delete S.cbct.condilos[l]; avisar(r.error, true); superponer(); return panelCB(); } S.cbct.condilos[l] = r; S.cbct.separado = false; if (E.m.craneo) { E.quitar('craneo'); E.quitar('mandibula'); verHueso(); } C.ir(r.centro); if (S.cbct.condilos.d && S.cbct.condilos.i) condilosListos(); }
  else if (k === 'orbital' || k.startsWith('porion')) { if (frankfort()) { montar(); realidad(); if (c2()) avisar('Cambió la horizontal: vuelve a medir la eminencia'); } }
  const o = Object.keys(PUNTOS), g = [o.slice(0, 3), o.slice(3, 5), o.slice(5)].find(x => x.includes(k)); sig = g.find(x => !S.cbct.puntos[x]); toma = null; if (sig) tomaCBCT(sig); else { modoToma(); } superponer(); guardar(); panelCB();
}
const c2 = () => S.cbct.separado && ['d', 'i'].some(l => S.params['sci_'+l].fuente === 'cbct');
function condilosListos() { const a = S.cbct.condilos, d = +v.dist(a.d.centro, a.i.centro).toFixed(1); if (!regs()?.inf) return; const r = validarParam('dic', d); if (!r.ok) { avisar(`Distancia entre cóndilos de ${d} mm: revisa los puntos`, true); return; } poner('dic', d, 'cbct', 'Centros de ambos cóndilos', true); clearTimeout(tM); montar(); realidad(); }
async function registrarCBCT() {
  await tarea('Ajustando al CBCT', async () => {
    const p = S.cbct.puntos, ks = ['incisal', 'molar_d', 'molar_i'], M0 = ajusteRigido(ks.map(k => arc.puntos[k]), ks.map(k => p[k])), res = {}; const error = Math.max(...ks.map(k => v.dist(apl(M0, arc.puntos[k]), p[k]))); if (error > 9) throw new Error(`Los tres puntos no guardan la misma proporción que el escaneo (${error.toFixed(0)} mm de diferencia). Revisa derecha e izquierda.`);
    for (const [k, n] of [['sup', 'superior'], ['inf', 'inferior']]) { const m = datos[n], P = [], N = [], s = 3*Math.max(1, (m.pos.length/3/9000)|0); for (let i = 0; i < m.pos.length; i += s) { const q = [m.pos[i], m.pos[i+1], m.pos[i+2]]; if (Math.abs(v.dot(v.res(q, arc.plano.p), arc.n)) < 5.5) { P.push(q); N.push([m.nor[i], m.nor[i+1], m.nor[i+2]]); } } const r = await trabajo('registrar', { pts: P, nor: N, M0: k === 'inf' && res.sup ? res.sup.M : M0 }); if (r.error) throw new Error(r.error); res[k] = { M: r.M, rms: +r.rms.toFixed(3), usados: +r.usados.toFixed(2) }; }
    S.cbct.reg = res; S.cbct.separado = false; if (S.cbct.condilos.d && S.cbct.condilos.i) condilosListos(); else montar(); superponer(); hueso(); guardar(); const mal = Object.values(res).some(r => r.rms > .4 || r.usados < .4); avisar(mal ? 'El ajuste es débil. Comprueba en los cortes que los contornos sigan el borde de los dientes.' : `Escaneos ajustados al CBCT: ${res.sup.rms} mm superior, ${res.inf.rms} mm inferior`, mal);
  }); pintarTodo();
}
async function separarHueso() {
  const r = regs(), c = S.cbct.condilos, L = S.cbct.lps, up = [L[8], L[9], L[10]], pts = (k, n, s) => { const m = datos[n], R = r[k].M, q = [], dir = v.esc(aplDir(R, arc.n), s), paso = 3*Math.max(1, (m.pos.length/3/6000)|0); for (let i = 0; i < m.pos.length; i += paso) { const p = [m.pos[i], m.pos[i+1], m.pos[i+2]]; if (Math.abs(v.dot(v.res(p, arc.plano.p), arc.n)) < 5) q.push(v.sum(apl(R, p), dir)); } return q; };
  const sem = [[...pts('sup', 'superior', 1.2), ...Object.values(c).map(x => v.sum(x.centro, v.esc(up, x.radio+4)))], [...pts('inf', 'inferior', -1.2), ...Object.values(c).map(x => x.centro)]];
  const h = await trabajo('separar', { semillas: sem, umbral: S.cbct.umbral }); E.quitar('cbct'); E.malla('craneo', h.craneo, 'sup'); E.malla('mandibula', h.mandibula, 'inf'); S.cbct.separado = true; hueso();
}
async function medirGuia() {
  if (frankMal()) return avisar(frankMal(), true);
  await tarea('Separando mandíbula y cráneo', async () => {
    await separarHueso(); cargando('Midiendo la eminencia'); const A = volArt('sup'), av = []; let n = 0;
    for (const l of ['d', 'i']) { const r = await trabajo('eminencia', { A, centro: S.cbct.condilos[l].centro, umbral: S.cbct.umbral }); if (r.error) { av.push(`${LADO[l]}: ${r.error}`); continue; } const q = poner('sci_'+l, Math.max(0, r.sci), 'cbct', `Eminencia a 5 mm de recorrido${frankfort() ? ', respecto a Frankfort' : ', horizontal estimada'}`, true); if (q.ok) { S.params['curva_'+l] = { valor: r.curva, fuente: 'cbct' }; n++; } }
    aplicarParams(); guardar(); avisar(av.length ? av.join(' · ') : 'Guía condílea medida en ambos lados', !!av.length && !n);
  }); pintarTodo();
}
// Frankfort y el plano oclusal guardan una relación conocida: si el ángulo sale de ella, algún punto está mal marcado
function anguloOclusal() { if (S.montaje !== 'cbct' || !M || !frankfort()) return null; const n = aplDir(M, arc.n); return Math.atan2(n[2], n[1])/RAD; }
const frankMal = () => { const a = anguloOclusal(); return a !== null && (a < -5 || a > 22) ? `El plano oclusal queda a ${f1(a)}° de Frankfort; lo habitual es entre 0° y 15°. Revisa porion y orbital: un error ahí pasa completo a los ángulos condíleos.` : ''; };
const desfase = () => { const r = regs(), c = S.cbct?.condilos; if (!r?.sup || !c?.d || !c?.i || !M) return null; return Object.fromEntries(['d', 'i'].map(l => [l, v.dist(apl(volArt('sup'), c[l].centro), apl(volArt('inf'), c[l].centro))])); };
function panelCB() {
  const P = $('#p-cb'); if (!S.cbct) return P.replaceChildren(el('h2', { textContent: 'Sin CBCT en este caso' }), el('p', { clase: 'ayuda', style: 'margin-top:6px', textContent: 'Carga la carpeta DICOM del estudio. Sirve para ubicar los cóndilos reales, medir la distancia entre ellos y seguir la curva de la eminencia. El campo debe incluir las dos articulaciones.' }));
  const c = S.cbct, r = regs(), fila = (k, det) => { const ok = !!c.puntos[k], act = toma?.punto === k; return el('div', { clase: `paso${ok ? ' ok' : ''}${act ? ' act' : ''}` }, el('span', { clase: 'm' }), el('span', {}, `${PUNTOS[k][0]}. ${PUNTOS[k][1]}`, det ? el('small', { textContent: det }) : null), el('span', { clase: 'fila', style: 'gap:4px;justify-content:flex-end' }, k.startsWith('condilo') && c.condilos?.[k.slice(-1)]?.propuesto && !act ? el('button', { clase: 'principal', textContent: 'Confirmar', onclick: () => { const q = c.condilos[k.slice(-1)]; if (!q.visto) { q.visto = true; C.ir(q.centro, 3); avisar('Míralo en los tres cortes. Si el círculo cae en la cabeza del cóndilo, confirma otra vez; si no, usa Corregir.'); } else { delete q.propuesto; guardar(); realidad(); C.ir(q.centro, 1); panelCB(); } } }) : null, el('button', { textContent: act ? 'Cancelar' : ok ? 'Corregir' : 'Marcar', onclick: () => { if (k.startsWith('condilo') && S.cbct.puntos[k]) C.ir(S.cbct.puntos[k], 3); tomaCBCT(k); } }))); };
  const det = l => { const q = c.condilos[l]; return q ? `Radio ${q.radio.toFixed(1)} mm${q.propuesto ? q.seguro ? '. Propuesto: confírmalo en los cortes' : '. Propuesto con duda: revísalo' : ''}` : ''; }, tres = ['incisal', 'molar_d', 'molar_i'].every(k => c.puntos[k]), dos = c.condilos?.d && c.condilos?.i, df = desfase(), dm = df ? Math.max(df.d, df.i) : 0;
  const um = el('input', { type: 'range', min: 0, max: 1500, step: 25, value: c.umbral, style: 'width:100%', 'aria-label': 'Densidad del hueso' }); um.onchange = () => { c.umbral = +um.value; guardar(); c.separado ? tarea('Separando mandíbula y cráneo', separarHueso) : tarea('Dibujando hueso', verHueso); };
  const v3 = el('input', { type: 'checkbox', checked: !!S._ver3d }); v3.onchange = () => { S._ver3d = v3.checked; marcas(); ver(v3.checked ? 'frontal' : 'perspectiva'); };
  const di = el('input', { type: 'range', min: 500, max: 1600, step: 25, value: c.dientes || 950, style: 'width:100%', 'aria-label': 'Densidad de los dientes' }); di.onchange = () => { c.dientes = +di.value; guardar(); if (deCBCT()) arcadasCBCT(); };
  const gen = el('section', {}, el('h2', { textContent: 'Arcadas desde el CBCT' }), el('p', { clase: 'ayuda', textContent: deCBCT() ? `Las arcadas de este caso salieron del CBCT, con detalle de ${(c.paso || c.esp[0]).toFixed(2)} mm. Sirven para montar y ver movimientos; no para márgenes ni contactos finos. Si tienes escaneos, cárgalos encima.` : 'Sin escaneos también puedes montar el caso: separa los dientes superiores e inferiores y propone los cóndilos.' }), el('button', { clase: datos.superior ? '' : 'principal', style: 'margin-top:8px', textContent: deCBCT() ? 'Volver a generar' : 'Generar arcadas', onclick: arcadasCBCT }), el('label', { clase: 'ayuda', style: 'display:block;margin-top:8px' }, 'Densidad de los dientes', di));
  P.replaceChildren(gen, deCBCT() ? '' :
    el('section', {}, el('h2', { textContent: 'Unir los escaneos al CBCT' }), el('p', { clase: 'ayuda', textContent: 'Marca en los cortes los mismos tres puntos que ves numerados en la arcada.' }), ...['incisal', 'molar_d', 'molar_i'].map(k => fila(k)), el('button', { clase: tres && !r ? 'principal' : '', style: 'margin-top:8px', textContent: r ? 'Volver a ajustar' : 'Ajustar', disabled: !tres || !arc, onclick: registrarCBCT }),
      r ? el('p', { clase: 'nota' + (r.sup.rms > .4 || r.inf.rms > .4 ? ' ojo' : ''), textContent: `Diferencia media: ${r.sup.rms.toFixed(2)} mm superior, ${r.inf.rms.toFixed(2)} mm inferior. Confirma en los cortes que los contornos sigan el borde de los dientes.` }) : el('label', { clase: 'linea' }, v3, 'Ver el hueso en 3D y marcar ahí')),
    el('section', {}, el('h2', { textContent: 'Cóndilos' }), fila('condilo_d', det('d')), fila('condilo_i', det('i')), dos && r ? el('p', { clase: 'nota', textContent: `Distancia entre cóndilos: ${v.dist(c.condilos.d.centro, c.condilos.i.centro).toFixed(1)} mm. El montaje usa este eje.` }) : null, df && dm > 1 ? el('p', { clase: 'nota ojo', textContent: `Durante el CBCT los cóndilos estaban a ${f1(df.d)} mm (derecho) y ${f1(df.i)} mm (izquierdo) de su lugar en la mordida escaneada. El estudio no se tomó en la misma mordida.` }) : null),
    el('section', {}, el('h2', { textContent: 'Plano de Frankfort (recomendado)' }), el('p', { clase: 'ayuda', textContent: 'Sin él, la horizontal se estima y los ángulos condíleos pueden variar.' }), ...['porion_d', 'porion_i', 'orbital'].map(k => fila(k)), frankMal() ? el('p', { clase: 'nota mal', textContent: frankMal() }) : anguloOclusal() !== null ? el('p', { clase: 'nota', textContent: `Plano oclusal a ${f1(anguloOclusal())}° de Frankfort.` }) : null),
    el('section', {}, el('h2', { textContent: 'Guía condílea' }), el('p', { clase: 'ayuda', textContent: 'Separa la mandíbula del cráneo y sigue la eminencia de cada lado. La trayectoria es ósea: no incluye el disco.' }), el('button', { clase: r && dos ? 'principal' : '', style: 'margin-top:8px', textContent: 'Medir eminencia', disabled: !r || !dos, onclick: medirGuia })),
    el('section', {}, el('h2', { textContent: 'Densidad del hueso' }), um, el('p', { clase: 'ayuda', textContent: 'En los cortes: rueda para avanzar, Ctrl y rueda para acercar, Mayús y arrastrar para el contraste.' })));
}

// ── Optimizar la mordida ─────────────────────────────────────────────────────
function optimizarMordida() { // parte siempre de la mordida registrada; guarda el resultado sin activarlo
  if (!M || !datos.inferior) throw new Error('Faltan las arcadas en oclusión'); const inf = transformar(datos.inferior, M), iM = invRigida(M), ds = S.dientes.filter(t => t.arcada === 'inferior');
  const puesta = t => conRest() && t.estado === 'preparacion' ? { ...t, estado: 'restaurado' } : t, de = p => { const q = apl(iM, p); return puesta((ds.length && dienteLeido(ds, q)) || dienteAprox(arc, q) || {}); }, libre = p => { const q = apl(iM, p); return !S.excluir.some(e => v.dist(e, q) < 3); };
  const m = new Mordida({ sup: transformar(datos.superior, M), inf, plano: { p: apl(M, arc.plano.p), n: aplDir(M, arc.n) }, banda: S.banda, diente: de, apoya: libre }), r = optimizar(m), aS = e => ({ fdi: e.fdi, mm: e.mm, area: e.area, ps: apl(iM, e.p) }); // ps: punto en el escaneo registrado
  const res = x => ({ cumple: x.cumple, criterios: x.criterios, area: x.area, dientes: x.dientes.filter(t => t.area > .1 || t.enfrentada >= 6).map(t => ({ fdi: t.fdi, area: +t.area.toFixed(1), parte: +t.parte.toFixed(2), separacion: +t.min.toFixed(2) })) });
  S.mordida = { sobreEscaneos:true, X: mul(iM, mul(m.aMatriz(r.q), M)), movimiento: +r.movimiento.toFixed(2), desplazamiento: r.q.map((x, i) => +(i > 2 ? x/RAD : x).toFixed(2)), antes: res(r.antes), despues: res(r.despues), excesos: r.excesos.map(aS), alcanza: r.alcanza, excesosRegistrada: r.excesosRegistrada.map(aS), regAlcanza: r.regAlcanza, pierde: r.pierde, espaciosAntes: r.espaciosAntes, espacios: r.espacios, activa: false, verExcesos: false };
  S.mordida.condilos = Object.fromEntries([['d', -1], ['i', 1]].map(([l, s]) => { const c = [s*S.params.dic.valor/2, 0, 0]; return [l, +v.dist(apl(m.aMatriz(r.q), c), c).toFixed(2)]; })); return S.mordida;
}
const excesosVis = () => (S.mordida.activa ? S.mordida.excesos : S.mordida.excesosRegistrada) ?? [];
function activarMordida(si) { S.mordida.activa = si; an = null; for (const [t, r] of Object.entries(S.registros)) { const o = deRegistro(t, mul(M, mul(r.M, invRigida(Minf()))), S.params); for (const x of o.valores) if (S.params[x.param].fuente === 'registro') S.params[x.param] = { ...S.params[x.param], valor: x.valor }; } if (S.cbct?.condilos?.d && S.cbct.condilos.i && regs()?.inf) condilosListos(); else montar(); hueso(); realidad(); guardar(); }
const resumenMordida = () => { const m = S.mordida; if (m?.importada) return {en_uso:m.activa?'propuesta importada':'registrada'}; return m && { en_uso: m.activa ? 'optimizada' : 'registrada', movimiento_mm: m.movimiento, desplazamiento_condilos_mm: m.condilos, registrada: m.antes, optimizada: m.despues, excesos_si_se_conserva_la_registrada: m.excesosRegistrada.map(({ ps, ...e }) => e), excesos_en_la_optimizada: m.excesos.map(({ ps, ...e }) => e), posteriores_que_dejan_de_tocar: m.pierde, espacio_sobre_preparaciones_mm: m.activa ? m.espacios : m.espaciosAntes }; };
function seccionMordida() {
  const m=S.mordida,bot=el('button',{clase:'principal',style:'margin:8px 0',textContent:'Optimizar mordida',onclick:()=>tarea('Calculando sobre los escaneos',()=>{
    const anterior=S.mordida;
    try{
      if(anterior?.importada)S.mordidaImportada=structuredClone(anterior);
      optimizarMordida();activarMordida(true);panelCon();
    }catch(error){S.mordida=anterior;montar();throw error}
  })});
  if (m?.importada) {
    const toggle=el('button',{onclick:()=>{activarMordida(!m.activa);panelCon();}},m.activa?'Ver escaneo original':'Ver mordida propuesta');
    return el('section',{},el('h2',{},'Mordida propuesta importada'),el('p',{clase:'nota ojo'},'Es el registro de la propuesta anterior, no un registro clínico validado. Al editar las coronas se conserva este montaje.'),toggle,bot);
  }
  if (!m) return el('section', {}, el('h2', { textContent: 'Estabilidad de la mordida' }), el('p', { clase: 'ayuda', textContent: 'Cierra la mandíbula con una fuerza ligera, mide el reparto del apoyo y busca una posición más estable. No modifica tus escaneos.' }), bot);
  const op = (si, t) => el('button', { 'aria-pressed': m.activa === si, textContent: t, onclick: () => { activarMordida(si); panelCon(); } }), A = m.antes.criterios, B = m.despues.criterios, ex = excesosVis(), esp = m.activa ? m.espacios : m.espaciosAntes, sep = f => m.despues.dientes.find(t => t.fdi === f)?.separacion, ve = el('input', { type: 'checkbox', checked: m.verExcesos }); ve.onchange = () => { m.verExcesos = ve.checked; if (ve.checked) ver('oclusal_inferior'); marcas(); guardar(); };
  return el('section', {}, el('h2', { textContent: 'Estabilidad de la mordida' }), el('div', { clase: 'fila opciones', style: 'margin-top:8px' }, op(false, 'Registrada'), op(true, 'Optimizada'), S.mordidaImportada?el('button',{textContent:'Importada',onclick:()=>{S.mordida=structuredClone(S.mordidaImportada);activarMordida(true);panelCon()}}):null),bot,
    el('p',{clase:'ayuda',textContent:'Ajuste de los escaneos sin coronas. Revisa los contactos de las piezas por separado.'}),
    el('table', {}, el('tr', {}, el('th', { textContent: 'Criterio' }), el('th', { textContent: 'Registrada' }), el('th', { textContent: 'Optimizada' })), ...A.map((c, i) => el('tr', {}, el('td', { textContent: c.t }), ...[c, B[i]].map(x => el('td', { clase: x.ok ? 'bien' : 'mal', textContent: x.ok ? 'Cumple' : 'No cumple', title: x.d || '' })))), el('tr', {}, el('td', { textContent: 'Derecha / izquierda' }), ...[A, B].map(q => el('td', { textContent: (q[1].d || '').replace(/ % derecha, /, ' / ').replace(' % izquierda', '') }))), el('tr', {}, el('td', { textContent: 'Área de contacto mm²' }), el('td', { textContent: m.antes.area }), el('td', { textContent: m.despues.area }))),
    el('p', { clase: 'ayuda', style: 'margin-top:7px', textContent: `La optimizada mueve la mandíbula ${m.movimiento} mm como máximo en los dientes y ${Math.max(m.condilos.d, m.condilos.i)} mm en los cóndilos.` }),
    m.pierde.length ? el('p', { clase: 'nota ojo', textContent: `En la optimizada deja de tocar ${m.pierde.map(f => `${nomD({ fdi: f })} (queda a ${sep(f)} mm)`).join(', ')}.` }) : null,
    ...esp.map(p => el('p', { clase: 'nota' + (p.espacio < 1 ? ' mal' : ''), textContent: `Sobre la preparación del ${p.fdi} hay ${p.espacio} mm de espacio.${p.espacio < 1 ? ' Es poco para la mayoría de los materiales de corona: confírmalo antes de diseñar.' : ''}` })),
    ex.length ? el('div', { style: 'margin-top:10px' }, el('h3', { textContent: 'Posibles excesos' }), el('p', { clase: 'ayuda', textContent: (m.activa ? m.alcanza : m.regAlcanza) ? 'Para que todo el apoyo reparta en esta posición, estos puntos sobran:' : 'Aun retirando estos puntos no se logra un contacto repartido en esta posición:' }), el('table', {}, el('tr', {}, el('th', { textContent: 'Diente' }), el('th', { textContent: 'Exceso mm' }), el('th', { textContent: 'Área mm²' })), ...ex.map(e => el('tr', {}, el('td', { textContent: nomD(e) }), el('td', { textContent: e.mm.toFixed(2) }), el('td', { textContent: e.area })))), el('label', { clase: 'linea' }, ve, 'Señalarlos sobre los dientes'), el('p', { clase: 'ayuda', style: 'margin-top:6px', textContent: 'Son del tamaño del error de un escáner. Confírmalos con papel en boca antes de tocar un diente.' })) : null);
}

// ── Guía quirúrgica (simulación) ──────────────────────────────────────────────
const gk = () => S.guia.arcada === 'superior' ? 'sup' : 'inf', volScan = () => invRigida(regs()[gk()].M); // volumen→escaneo
function marcoGuia() { // direcciones del arco en el volumen, junto al implante
  const R = regs()[gk()].M, s = S.guia.arcada === 'inferior' ? 1 : -1, n = v.esc(aplDir(R, arc.n), s), p = apl(volScan(), S.guia.plataforma), c = arc.curva, d = v.res(p, arc.plano.p), u = v.dot(d, c.lat)-c.u0, t = v.uni(v.sum(c.lat, v.esc(c.ant, -2*c.k*u))), m = v.esc(t, u > 0 ? -1 : 1), f0 = v.uni(v.res(c.ant, v.esc(t, v.dot(c.ant, t)))); // m apunta a la línea media
  return { n: v.uni(n), tang: v.uni(aplDir(R, m)), fuera: v.uni(aplDir(R, f0)), plano: apl(R, arc.plano.p) };
}
function iniciarGuia(arcada) { S.guia = { ...GUIA, ...(deCBCT() ? { holgura: .2 } : {}), arcada, canal: [], vecinos: {}, extraer: false }; guardar(); panelGuia(); capas(); tomaGuia('plataforma'); }
function tomaGuia(k) { toma = toma?.punto === 'gu_'+k ? null : { tipo: 'cbct', punto: 'gu_'+k }; modoToma(); if (toma) avisar(`Marca en los cortes: ${PUNTOS['gu_'+k][1]}`); panelGuia(); }
function tomarGuia(k, p) {
  const g = S.guia; if (k === 'plataforma') { const e = g.apice ? eje(g) : null; g.plataforma = p; const m = marcoGuia(); g.apice = v.sum(p, v.esc(e || m.n, -g.largo)); } else if (k === 'apice') { g.apice = p; Object.assign(g, conLargo(g)); } else if (k === 'canal') g.canal.push(p); else g.vecinos[k] = p;
  if (k !== 'canal') { toma = null; modoToma(); const s = { plataforma: 'apice', apice: 'mesial', mesial: 'distal' }[k]; if (s && !(s === 'apice' ? g.dirigido : g.vecinos[s])) { if (s === 'apice') g.dirigido = true; tomaGuia(s); } } g.hecha = null; E.quitar('guia'); guardar(); panelGuia(); pintarGuia();
}
function moverImplante(tipo, x) { const g = S.guia, m = marcoGuia(), e = eje(g), o = v.uni(v.res(m.fuera, v.esc(e, v.dot(m.fuera, e)))), t = v.uni(v.res(m.tang, v.esc(e, v.dot(m.tang, e)))); if (tipo === 'giroV') g.apice = v.sum(g.plataforma, v.esc(v.uni(v.sum(v.esc(e, -1), v.esc(o, Math.tan(x*RAD)))), g.largo)); else if (tipo === 'giroM') g.apice = v.sum(g.plataforma, v.esc(v.uni(v.sum(v.esc(e, -1), v.esc(t, Math.tan(x*RAD)))), g.largo)); else { const d = v.esc({ v: o, m: t, p: v.esc(e, -1) }[tipo], x); g.plataforma = v.sum(g.plataforma, d); g.apice = v.sum(g.apice, d); } g.hecha = null; E.quitar('guia'); guardar(); panelGuia(); pintarGuia(); }
const iGuia = () => volArt(gk());
function pintarGuia() {
  for (const k of ['implante', 'camisa', 'conducto']) E.quitar(k); const g = S.guia; if (!g?.apice || !regs()?.[gk()] || !M) { capas(); return; } const gr = gk(), A = iGuia(), pon = (k, m) => { E.malla(k, m, gr); E.colocar(k, A); };
  pon('implante', mallaImplante(g)); pon('camisa', mallaCamisa(g)); if (g.canal.length > 1) { const P = [], I = []; for (let i = 1; i < g.canal.length; i++) { const d = v.res(g.canal[i], g.canal[i-1]), c = cilindro(g.canal[i-1], v.uni(d), 1.25, v.norma(d), 16), b = P.length/3; P.push(...c.pos); for (const q of c.idx) I.push(q+b); } pon('conducto', { pos: new Float32Array(P), idx: new Uint32Array(I) }); }
  if (E.m.guia) E.colocar('guia', A); extraccion(); pintarCapas(); capas(); cortesGuia();
}
function extraccion() { // quita de la vista el diente por extraer, sin tocar el escaneo
  const g = S.guia, n = g?.arcada, o = n && E.m[n], m = n && datos[n]; if (!o) return; let idx = m.idx; if (tab === 'gu' && g.extraer && g.apice) { const f = marcoGuia(), [a, b] = espacio(g, f.tang), R = regs()[gk()].M, p0 = g.plataforma, l = v.uni(v.cruz(f.n, f.tang)), V = m.pos, fu = new Uint8Array(V.length/3); for (let i = 0; i < V.length; i += 3) { const d = v.res(apl(R, [V[i], V[i+1], V[i+2]]), p0), x = v.dot(d, f.tang); if (x > a && x < b && Math.abs(v.dot(d, l)) < 10 && v.dot(d, f.n) > .8) fu[i/3] = 1; } const r = []; for (let i = 0; i < idx.length; i += 3) if (!(fu[idx[i]] || fu[idx[i+1]] || fu[idx[i+2]])) r.push(idx[i], idx[i+1], idx[i+2]); idx = new Uint32Array(r); }
  E.indices(n, idx);
}
function cortesGuia() { const g = S.guia; C.marcas = []; C.contornos = regs()?.[gk()] ? [aVol(gk())] : []; if (g?.apice) C.contornos.push({ ...mallaImplante(g), color: '#ffd24d' }, { ...mallaCamisa(g), color: '#c9a14a' }); for (const p of g?.canal || []) C.marcas.push({ p, r: 1.25, t: '', color: '#ff6b7d' }); for (const k of ['mesial', 'distal']) if (g?.vecinos?.[k]) C.marcas.push({ p: g.vecinos[k], t: k[0].toUpperCase(), color: '#8ff0b8' }); C.pintar(); }
function dibujarCorte(cv, dir) { const g = S.guia, q = corte(vol, g, dir), x = cv.getContext('2d'), k = 2; cv.width = q.img.width*k; cv.height = q.img.height*k; const t = document.createElement('canvas'); t.width = q.img.width; t.height = q.img.height; t.getContext('2d').putImageData(q.img, 0, 0); x.drawImage(t, 0, 0, cv.width, cv.height); const ca = (p, a, r, col) => { const [x0, y0] = q.aPx(p), [x1, y1] = q.aPx(a), w = r/q.e*k; x.strokeStyle = col; x.lineWidth = 2.5; x.strokeRect(x0*k-w, Math.min(y0, y1)*k, 2*w, Math.abs(y1-y0)*k); }, e = eje(g); ca(g.plataforma, g.apice, g.diametro/2, '#ffd24d'); ca(v.sum(g.plataforma, v.esc(e, g.camisa_offset-g.camisa_alto)), v.sum(g.plataforma, v.esc(e, g.camisa_offset)), g.camisa_exterior/2, '#c9a14a'); x.strokeStyle = '#ff6b7d'; for (let i = 0; i < g.canal.length; i++) { const a = q.aPx(g.canal[i]), b = g.canal[i+1] && q.aPx(g.canal[i+1]); x.beginPath(); if (a[2] < 2.5) { x.arc(a[0]*k, a[1]*k, 1.25/q.e*k, 0, 7); x.stroke(); } else if (b) { const s = r => v.dot(v.res(r, g.plataforma), v.cruz(v.uni(v.res(dir, v.esc(e, v.dot(dir, e)))), e)), u = s(g.canal[i]), w = s(g.canal[i+1]); if (u*w < 0) { const f = u/(u-w); x.arc((a[0]+(b[0]-a[0])*f)*k, (a[1]+(b[1]-a[1])*f)*k, 1.25/q.e*k, 0, 7); x.stroke(); } } } }
async function generarGuia() {
  await tarea('Construyendo la guía sobre los dientes', async () => { const g = S.guia, f = marcoGuia(), d = datosGuia(g, { reg: regs()[gk()].M, n: f.n, tang: f.tang, plano: f.plano, deCBCT: deCBCT() }); clearTimeout(tG); await api(`/api/casos/${id}`, J('PUT', S)); const r = await (await api(`/api/casos/${id}/guia`, J('POST', { ...d, arcada: g.arcada }))).json(); g.hecha = r; guardar(); await verGuia(); avisar(r.avisos[0] || 'Guía simulada lista', !!r.avisos.length); }); panelGuia(); pintarCapas();
}
function encuadrarImplante() { if (S.guia?.plataforma && M && regs()?.[gk()]) C.ir(S.guia.plataforma), ver(apl(iGuia(), S.guia.plataforma)[0] < 0 ? 'derecha' : 'izquierda'); } // desde el lado del implante
async function verGuia() { const m = leerMalla(await (await api(`/api/casos/${id}/guia/guia.stl`)).arrayBuffer(), 'x.stl'); E.malla('guia', m, gk()); E.colocar('guia', iGuia()); S.capas.guia ||= { visible: true, opacidad: .6 }; pintarCapas(); capas(); }
const resumenGuia = () => { const g = S.guia; if (!g?.apice || !vol || !regs()?.[gk()]) return null; const f = marcoGuia(); return { arcada: g.arcada, diente: g.diente || null, diametro: g.diametro, largo: g.largo, extraccion_entre_vecinos: g.extraer, ...medirImplante(vol, g, f.tang, f.fuera), guia: g.hecha ? { orificio: g.hecha.orificio, apoyo_mm2: g.hecha.apoyo_mm2, avisos: g.hecha.avisos } : null, advertencia: 'Simulación: no usar en paciente' }; };
function panelGuia() {
  const P = $('#p-gu'), g = S.guia, av = el('p', { clase: 'nota ojo', textContent: `Simulación para planear y discutir el caso. No la uses en un paciente${deCBCT() ? ': estas arcadas salieron del CBCT y no tienen la precisión de un escáner' : ' sin validar el plan, el sistema de implante y el ajuste de la guía'}.` });
  if (!vol || !regs()?.sup) return P.replaceChildren(el('h2', { textContent: 'Guía quirúrgica' }), el('p', { clase: 'ayuda', style: 'margin-top:6px', textContent: 'Necesita un CBCT unido a las arcadas. Cárgalo en la pestaña CBCT y genera o ajusta las arcadas.' }));
  if (!g) return P.replaceChildren(el('h2', { textContent: 'Guía quirúrgica' }), av, el('p', { clase: 'ayuda', style: 'margin:8px 0', textContent: '¿En qué arcada va el implante?' }), el('div', { clase: 'fila' }, el('button', { clase: 'principal', textContent: 'Inferior', onclick: () => iniciarGuia('inferior') }), el('button', { clase: 'principal', textContent: 'Superior', onclick: () => iniciarGuia('superior') })));
  const fila = (k, ok) => { const act = toma?.punto === 'gu_'+k; return el('div', { clase: `paso${ok ? ' ok' : ''}${act ? ' act' : ''}` }, el('span', { clase: 'm' }), el('span', { textContent: PUNTOS['gu_'+k][1] }), el('button', { textContent: act ? k === 'canal' ? 'Terminar' : 'Cancelar' : ok ? k === 'canal' ? 'Agregar' : 'Corregir' : 'Marcar', onclick: () => tomaGuia(k) })); };
  const num = (k, t, mn, mx, st, u = 'mm') => { const i = el('input', { type: 'number', min: mn, max: mx, step: st, value: g[k], style: 'width:66px', 'aria-label': t }); i.onchange = () => { const x = +i.value; if (!(x >= mn && x <= mx)) { i.value = g[k]; return avisar(`${t}: entre ${mn} y ${mx} ${u}`, true); } g[k] = x; if (k === 'largo' && g.apice) Object.assign(g, conLargo(g)); g.hecha = null; E.quitar('guia'); guardar(); panelGuia(); pintarGuia(); }; return el('div', { clase: 'fila', style: 'margin-top:6px' }, el('span', { clase: 'crece', textContent: t }), i, u); };
  const ex = el('input', { type: 'checkbox', checked: g.extraer }); ex.onchange = () => { g.extraer = ex.checked; g.hecha = null; E.quitar('guia'); guardar(); panelGuia(); pintarGuia(); }; const s = [], listo = !!g.apice, m = listo ? resumenGuia() : null, mu = (t, k, d, u) => [el('span', { textContent: t }), el('button', { textContent: '−', 'aria-label': `${t}: menos`, onclick: () => moverImplante(k, -d) }), el('button', { textContent: '+', 'aria-label': `${t}: más`, onclick: () => moverImplante(k, d) })];
  s.push(el('section', {}, el('h2', { textContent: 'Sitio' }), fila('plataforma', !!g.plataforma), fila('apice', listo && !!g.dirigido), fila('mesial', !!g.vecinos.mesial), fila('distal', !!g.vecinos.distal), g.arcada === 'inferior' ? fila('canal', g.canal.length > 1) : null, g.canal.length ? el('button', { textContent: 'Borrar conducto', onclick: () => { g.canal = []; guardar(); panelGuia(); pintarGuia(); } }) : null, el('label', { clase: 'linea' }, ex, 'Extraer lo que hay entre los dos vecinos')));
  if (listo) {
    const c1 = el('canvas', { 'aria-label': 'Corte transversal del implante' }), c2 = el('canvas', { 'aria-label': 'Corte a lo largo del arco' }), f = marcoGuia(), val = (x, mn) => el('td', { clase: x === undefined ? '' : x < mn ? 'mal' : 'bien', style: 'text-align:right', textContent: x === undefined ? 'Sin marcar' : `${x} mm` });
    s.push(el('section', {}, el('h2', { textContent: 'Implante' }), num('diametro', 'Diámetro', 2.9, 6.5, .1), num('largo', 'Longitud', 6, 18, .5), el('div', { clase: 'cortesg' }, el('div', {}, c1, el('span', { textContent: 'Transversal (vestibular a la derecha)' })), el('div', {}, c2, el('span', { textContent: 'A lo largo (mesial a la derecha)' }))), el('div', { clase: 'mueve' }, ...mu('Vestibular 0.5 mm', 'v', .5), ...mu('Mesial 0.5 mm', 'm', .5), ...mu('Profundidad 0.5 mm', 'p', .5), ...mu('Ápice a vestibular 2°', 'giroV', 2), ...mu('Ápice a mesial 2°', 'giroM', 2))));
    s.push(el('section', {}, el('h2', { textContent: 'Distancias' }), el('table', {}, ...[['Hueso vestibular', m.hueso.vestibular.minimo, MINIMO.hueso], ['Hueso lingual o palatino', m.hueso.lingual.minimo, MINIMO.hueso], ['Diente mesial', m.mesial, MINIMO.diente], ['Diente distal', m.distal, MINIMO.diente], ...(g.arcada === 'inferior' ? [['Conducto dentario', m.conducto, MINIMO.conducto]] : [])].map(([t, x, mn]) => el('tr', {}, el('td', { textContent: t }), val(x, mn)))), ...m.avisos.map(a => el('p', { clase: 'nota ojo', textContent: a }))));
    const r = g.hecha; s.push(el('section', {}, el('h2', { textContent: 'Guía' }), el('p', { clase: 'ayuda', textContent: 'La camisa genérica debe cambiarse por las medidas del sistema que uses.' }), num('camisa_exterior', 'Camisa, diámetro exterior', 3, 9, .05), num('camisa_alto', 'Camisa, altura', 3, 8, .5), num('camisa_offset', 'De la plataforma al tope de la camisa', 7, 16, .5), num('grosor', 'Grosor', 2, 5, .1), num('holgura', 'Holgura con los dientes', .03, .4, .01), num('alcance', 'Alcance desde el implante', 15, 60, 1), el('button', { clase: r ? '' : 'principal', style: 'margin-top:10px', textContent: r ? 'Volver a generar' : 'Generar guía simulada', onclick: generarGuia }),
      r ? el('div', { style: 'margin-top:10px' }, el('table', {}, ...[['Tamaño', r.medidas.map(Math.round).join(' × ')+' mm'], ['Resina', `${r.ml} ml`], ['Orificio', `${r.orificio.diametro} mm, a ${r.orificio.angulo}° del plan`], ['Apoyo en dientes', r.apoyo_mm2.join(' + ')+' mm²']].map(([a, b]) => el('tr', {}, el('td', { textContent: a }), el('td', { style: 'text-align:right', textContent: b })))), ...r.avisos.map(a => el('p', { clase: 'nota ojo', textContent: a })), el('div', { clase: 'fila', style: 'margin-top:8px' }, el('a', { clase: 'boton', href: `/api/casos/${id}/guia/guia_impresion.stl`, download: '', textContent: 'Descargar STL (simulación)' }))) : null)); requestAnimationFrame(() => { dibujarCorte(c1, f.fuera); dibujarCorte(c2, f.tang); });
    if (r && !E.m.guia) verGuia().catch(() => {});
  }
  P.replaceChildren(av, ...s, el('button', { textContent: 'Empezar de nuevo', onclick: () => { if (!confirm('¿Borrar este plan de implante?')) return; for (const k of deGuia) E.quitar(k); S.guia = null; extraccion(); guardar(); cambiarTab('gu'); } }));
}

// ── Contactos ────────────────────────────────────────────────────────────────
function panelCon() {
  const P = $('#p-con'); if (!oc) return P.replaceChildren(el('p', { clase: 'ayuda', textContent: 'Carga las dos arcadas para ver los contactos.' }));
  const map = el('input', { type: 'checkbox', checked: S.mapa !== false }); map.onchange = () => { S.mapa = map.checked; mover(); guardar(); };
  const pap = el('select', { 'aria-label': 'Grosor del papel' }, ...[[.04, '40 µm'], [.1, '100 µm'], [.2, '200 µm']].map(([x, t]) => el('option', { value: x, textContent: t }))); pap.value = S.papel; pap.onchange = () => { S.papel = +pap.value; an = null; mover(); panelCon(); guardar(); };
  const g = -g0reg, ban = el('input', { type: 'number', min: 1, max: 12, step: .5, value: S.banda, style: 'width:66px', 'aria-label': 'Altura de la zona de contacto' }); ban.onchange = () => { S.banda = Math.max(1, Math.min(12, +ban.value || 4)); montar(); guardar(); panelCon(); };
  P.replaceChildren(seccionMordida(),
    el('section', {}, el('h2', { textContent: 'Papel de articular' }), el('div', { clase: 'fila', style: 'margin-top:7px' }, pap, el('label', { clase: 'linea', style: 'margin:0' }, map, 'Pintar sobre los dientes')), el('div', { id: 'l-con', style: 'margin-top:8px' }),
      deCBCT() ? el('p', { clase: 'nota ojo', textContent: 'Arcadas sacadas del CBCT: los contactos son orientativos, no uses esta lista para ajustar la mordida.' }) : g > .3 ? el('p', { clase: 'nota ojo', textContent: `Las arcadas se encajan ${g.toFixed(2)} mm en la mordida escaneada. Es mucho: revisa el registro de mordida antes de confiar en los contactos.` }) : g < -.15 ? el('p', { clase: 'nota ojo', textContent: `Las arcadas no llegan a tocarse: quedan a ${(-g).toFixed(2)} mm en la mordida escaneada.` }) : el('p', { clase: 'ayuda', style: 'margin-top:6px', textContent: `Encaje de la mordida escaneada: ${Math.abs(g).toFixed(2)} mm.` })),
    el('section', {}, el('h2', { textContent: 'Excursiones guiadas por los dientes' }), el('button', { style: 'margin-top:7px', textContent: an ? 'Repetir análisis' : 'Analizar', onclick: () => tarea('Recorriendo excursiones', () => { hacerAnalisis(); panelCon(); }) }), ...(an ? Object.entries(an.excursiones).map(([k, e]) => tablaExc(k, e)) : [])),
    el('section', {}, el('h2', { textContent: 'Numeración de dientes' }), el('p', { clase: 'ayuda', textContent: S.dientes.length ? `${S.dientes.length} dientes leídos por la IA sobre el escaneo. Verifica la numeración.` : 'Los números con ≈ se estiman por la forma del arco y fallan si faltan dientes.' }), el('button', { style: 'margin-top:7px', textContent: S.dientes.length ? 'Volver a leer' : 'Leer dientes con IA', onclick: leerDientes })),
    el('section', {}, el('h2', { textContent: 'Zona de contacto' }), el('div', { clase: 'fila', style: 'margin:7px 0' }, 'Hasta', ban, 'mm del plano oclusal'), el('p', { clase: 'ayuda', textContent: 'Quita de la cuenta encía, artefactos o un diente por tallar.' }), el('div', { clase: 'fila', style: 'margin-top:7px' }, el('button', { textContent: 'Ignorar una zona', onclick: () => { toma = { tipo: 'excluir' }; modoToma(); ver('oclusal_inferior'); avisar('Haz clic en la zona de la arcada inferior que no debe contar'); } }), S.excluir.length ? el('button', { textContent: `Restaurar ${S.excluir.length}`, onclick: () => { S.excluir = []; montar(); guardar(); panelCon(); } }) : null)));
  listaContactos();
}
function listaContactos() { const c = $('#l-con'); if (!c) return; const m = new Map(); for (const x of contactos) { const k = nomD(x), a = m.get(k) || { n: 0, a: 0, fdi: x.fdi }; a.n++; a.a += x.area; m.set(k, a); } c.replaceChildren(m.size ? el('table', {}, el('tr', {}, el('th', { textContent: 'Diente inferior' }), el('th', { textContent: 'Puntos' }), el('th', { textContent: 'Área mm²' })), ...[...m].sort((a, b) => a[1].fdi-b[1].fdi).map(([k, a]) => el('tr', {}, el('td', { textContent: k }), el('td', { textContent: a.n }), el('td', { textContent: a.a.toFixed(1) })))) : el('p', { clase: 'ayuda', textContent: 'Sin contactos en esta posición.' })); }
function tablaExc(k, e) {
  const col = { protrusiva: '#17496b', lateral_d: '#b04a12', lateral_i: '#235a9e' }[k], ds = [...new Set(e.pasos.flatMap(p => p.contactos.map(c => c.fdi)))].sort((a, b) => a-b), n = e.pasos.length, lista = a => a.map(f => nomD({ fdi: f })).join(', ');
  return el('div', { style: 'margin-top:14px' }, el('h3', { textContent: EXCURSIONES[k].nombre }), el('table', {}, el('tr', {}, el('th', { textContent: 'Recorrido' }), ...e.pasos.map(p => el('th', { textContent: p.condilo_mm+' mm' }))), ...ds.map(d => el('tr', {}, el('td', { textContent: nomD({ fdi: d })+(e.interferencias.includes(d) ? ' *' : '') }), ...e.pasos.map(p => { const c = p.contactos.find(x => x.fdi === d); return el('td', c ? { clase: 'x', style: `background:${col};opacity:${Math.min(1, .5+c.area_mm2/3)}`, textContent: c.area_mm2.toFixed(1) } : { textContent: '' }); })))),
    el('p', { clase: 'ayuda', style: 'margin-top:4px', textContent: (e.guia.length ? `Guían ${lista(e.guia)}.` : 'Sin guía del lado esperado.')+(e.interferencias.length ? ` * Contacto ${k === 'protrusiva' ? 'posterior' : 'del lado de balance'}: ${lista(e.interferencias)}.` : ' Sin contactos de balance ni posteriores.') }));
}
function hacerAnalisis() { if (!oc) throw new Error('Faltan las arcadas'); an = analizar(oc, S.params, { incisal: inc, diente: c => diente(c), tol: S.papel }); _mover(); return an; }
async function leerDientes() { await tarea('La IA está leyendo los dientes; puede tardar unos minutos', async () => { clearTimeout(tG); await api(`/api/casos/${id}`, J('PUT', S)); usarColocacion(await (await api(`/api/casos/${id}/dientes`, J('POST', {}))).json()); }); panelCon(); }
function usarColocacion(c) { const T = c.T_escaneo_a_articulador?.flat(); if (T?.length !== 16 || !Array.isArray(c.dientes)) throw new Error('La lectura de dientes no tiene el formato esperado'); const i = invRigida(T); S.dientes = c.dientes.filter(t => Array.isArray(t.punto)).map(t => ({ fdi: t.fdi, arcada: t.arcada, estado: t.estado, confianza: t.confianza, p: apl(i, t.punto) })); S.ausentes = Object.values(c.ausentes || {}).flat().map(a => a.fdi ?? a); an = null; mover(); guardar(); avisar(`${S.dientes.length} dientes identificados`); if (tab === 'con') panelCon(); return S.dientes.length; }

// ── Realidad del caso: qué está medido y cuál es el siguiente dato que más aporta ────────────────────────────────
const porConfirmar = () => S.montaje === 'cbct' && ['d', 'i'].some(l => S.cbct?.condilos?.[l]?.propuesto);
function items() {
  const pc = porConfirmar(), R = k => FUENTES[S.params[k].fuente].real && !(pc && S.params[k].fuente === 'cbct'), cb = S.montaje === 'cbct', aj = Object.values(S.ajuste).some(Boolean);
  return [
    ['Mordida', !!oc && Math.abs(g0reg) < .3, deCBCT() ? `Tomada del CBCT, con detalle de ${(S.cbct.paso || .5).toFixed(2)} mm` : oc ? `Encaje de ${Math.abs(g0reg).toFixed(2)} mm en el registro` : 'Faltan los escaneos en oclusión', 'Carga las dos arcadas en oclusión'],
    ['Posición respecto a los cóndilos', (cb && !pc) || aj, cb && pc ? 'Cóndilos propuestos por el programa, sin confirmar' : cb ? 'Eje tomado de los cóndilos en el CBCT' : aj ? 'Corregida a mano' : 'Promedio: triángulo de Bonwill', pc ? 'Confírmalos en la pestaña CBCT' : 'Carga un CBCT con ambas articulaciones o captura tu arco facial'],
    ['Distancia entre cóndilos', R('dic'), `${S.params.dic.valor} mm`, 'Marca los dos cóndilos en el CBCT'],
    ['Plano horizontal', !!(cb && frankfort() && !frankMal()) || R('cant'), cb && frankfort() ? 'Frankfort medido en el CBCT' : `Plano oclusal a ${S.params.cant.valor}° de Frankfort`, 'Marca porion y orbital en el CBCT'],
    ...['d', 'i'].map(l => [`Inclinación condílea ${l === 'd' ? 'derecha' : 'izquierda'}`, R('sci_'+l), `${S.params['sci_'+l].valor}°${S.params['curva_'+l] ? ', con curva de la eminencia' : ''}`, 'Carga un registro protrusivo de al menos 4 mm, o mide la eminencia en el CBCT']),
    ...['d', 'i'].map(l => [`Bennett ${LADO[l]}`, R('bennett_'+l), `${S.params['bennett_'+l].valor}°`, `Carga el registro de lateralidad ${l === 'd' ? 'izquierda' : 'derecha'}`])];
}
function realidad() { const l = items(), n = l.filter(x => x[1]).length; $('#realidad-n').textContent = `${n} de ${l.length}`; $('#l-real').replaceChildren(...l.map(([t, ok, d, f]) => el('div', { clase: 're' }, el('span', { textContent: t }), el('span', { clase: 'fte'+(ok ? ' real' : ''), textContent: ok ? 'Del paciente' : /sin confirmar/.test(d) || (porConfirmar() && /cóndilos en|condílea/i.test(t+f) && !/Bennett/.test(t)) ? 'Por confirmar' : 'Promedio' }), el('small', { textContent: ok ? d : `${d}. ${f}.` })))); }

// ── Asistente ────────────────────────────────────────────────────────────────
const estadoLLM = () => ({ // solo números del caso: ni alias, ni archivos, ni imágenes
  id, piezas: di.resumen(), liga_al_plano_oclusal: di.liga(), simetria_de_secciones: di.simetria(), anatomia_sin_escaneos: S.anatomia?.kit || null, escaneos: { origen: deCBCT() ? 'generadas desde el CBCT; no sirven para márgenes ni contactos finos' : 'escáner', superior: !!datos.superior, inferior: !!datos.inferior, confianza_lectura: arc ? +arc.confianza.toFixed(2) : null, avisos: arc?.avisos || [] }, montaje: S.montaje || null, ajuste_manual: S.ajuste,
  parametros: Object.fromEntries(Object.entries(PARAMS).map(([k, p]) => [k, { nombre: p.nombre, valor: S.params[k].valor, unidad: p.u, fuente: S.params[k].fuente, nota: S.params[k].nota || undefined, rango: [p.min, p.max], curva_medida: k.startsWith('sci_') && !!S.params['curva_'+k.slice(4)] || undefined }])),
  datos_del_paciente: items().map(([dato, medido, detalle, como]) => ({ dato, medido, detalle, como_obtenerlo: medido ? undefined : como })), registros: Object.fromEntries(Object.entries(S.registros).map(([k, r]) => [k, { ajuste_mm: r.rms, valores: r.valores, avisos: r.avisos }])),
  cbct: S.cbct ? { registrado: regs() ? { superior_mm: regs().sup.rms, inferior_mm: regs().inf.rms } : false, condilos_confirmados_por_la_persona: !porConfirmar(), condilos_radio_mm: Object.fromEntries(Object.entries(S.cbct.condilos || {}).map(([k, c]) => [k, +c.radio.toFixed(1)])), frankfort: !!frankfort(), angulo_plano_oclusal_frankfort: anguloOclusal() === null ? null : +anguloOclusal().toFixed(1), alerta_frankfort: frankMal() || undefined, desfase_condilos_respecto_a_mordida_mm: desfase() } : null,
  solape_registro_mm: oc ? +(-g0reg).toFixed(2) : null, posicion: { condilo_d: +mov.d.toFixed(1), condilo_i: +mov.i.toFixed(1), apertura: +mov.a.toFixed(1), contactos: resumenC() }, dientes_leidos: S.dientes.map(t => ({ fdi: t.fdi, estado: t.estado, confianza: t.confianza })), dientes_ausentes: S.ausentes, analisis: an ? compacto(an) : null, mordida: resumenMordida(), implante: (() => { try { return resumenGuia(); } catch { return null; } })(), bitacora: S.bitacora.slice(-8).map(b => b.texto) });
const resumenC = () => contactos.map(c => ({ diente: nomD(c), lado: c.lado, sector: c.sector, area_mm2: c.area }));
const compacto = a => ({ solape_registro_mm: a.solape_registro_mm, mordida: a.mip, excursiones: Object.fromEntries(Object.entries(a.excursiones).map(([k, e]) => [k, { guia: e.guia, interferencias: e.interferencias, por_mm: e.pasos.map(p => ({ mm: p.condilo_mm, contactos: p.contactos.map(c => `${nomD(c)}:${c.area_mm2}`) })) }])) });
async function ejecutar(accion, a = {}, origen) { // única puerta para lo que pide un LLM, desde el chat o por el puente
  const num = (x, mn, mx, d) => { if (x === null || x === undefined) return d; if (typeof x !== 'number' || !Number.isFinite(x) || x < mn || x > mx) throw new Error(`Valor fuera de rango (${mn} a ${mx})`); return x; };
  switch (accion) {
    case 'leer': return estadoLLM();
    case 'mover': if (!oc) throw new Error('Faltan las arcadas'); pararCiclo(); cancelAnimationFrame(anima); Object.assign(mov, { d: num(a.condilo_d, -1, 10, 0), i: num(a.condilo_i, -1, 10, 0), a: num(a.apertura, 0, 45, 0) }); _mover(); return { posicion: { ...mov }, incisal_mm: v.res(apl(ultimo.M, inc), inc).map(x => +x.toFixed(2)), condilos: Object.fromEntries([['d', -1], ['i', 1]].map(([l, x]) => [l, apl(ultimo.M, [x*S.params.dic.valor/2, 0, 0]).map(q => +q.toFixed(3))])), contactos: resumenC() }; // 2026-12-18: condilos
    case 'analizar': { const r = compacto(hacerAnalisis()); if (tab === 'con') panelCon(); return r; }
    case 'optimizar': { if (!oc) throw new Error('Faltan las arcadas'); const a = S.mordida?.activa; if (a) activarMordida(false); optimizarMordida(); guardar(); if (tab === 'con') panelCon(); return { ...resumenMordida(), nota: 'Es una propuesta: la persona decide si usa la mordida optimizada en la pestaña Contactos' }; }
    case 'vista': if (!$(`[data-v="${a.vista}"]`)) throw new Error('Vista desconocida'); ver(a.vista); return { ok: true };
    case 'captura': return { png: E.captura() };
    case 'colocar_diente':
    case 'colocar_arcada':
    case 'mover_seccion':
    case 'mover_sector':
    case 'asentar_diente':
    case 'mover_diente': agregar({ de: 'ia', prop: di.validar(accion, a), origen }); return { estado: 'propuesto', nota: 'La persona decide si lo aplica' };
    case 'ajustar': { const r = validarParam(a.param, a.valor); if (!r.ok) throw new Error(r.error); agregar({ de: 'ia', prop: { tipo: 'ajustar', param: a.param, valor: a.valor, motivo: String(a.motivo || '') }, origen }); return { estado: 'propuesto', nota: 'La persona decide si lo aplica' }; }
    case 'nota': agregar({ de: 'ia', prop: { tipo: 'nota', texto: String(a.texto || '').slice(0, 1500) }, origen }); return { estado: 'propuesto' };
    case 'decir': agregar({ de: 'ia', texto: String(a.texto || '').slice(0, 6000), origen }); return { ok: true };
    case 'colocacion': return { dientes: usarColocacion(a) };
    default: throw new Error(`Acción desconocida: ${accion}`);
  }
}
function agregar(m) { S.chat.push(m); pintarChat(); guardar(); if (tab !== 'ia') $('[data-t=ia]').textContent = 'Asistente •'; }
function pintarChat() {
  const c = $('#chat'); c.replaceChildren(...(S.chat.length ? S.chat : [{ de: 'ia', texto: 'Cuéntame el caso: qué se va a restaurar, qué registros tienes y qué te preocupa. Leo los datos del montaje, recorro los movimientos y te digo qué falta medir. Los cambios los apruebas tú.' }]).map(m => {
    if (!m.prop) return el('div', { clase: 'msj '+(m.de === 'persona' ? 'persona' : 'ia') }, m.texto || '', m.faltantes?.length ? el('ul', { clase: 'falta' }, ...m.faltantes.map(f => el('li', { textContent: f }))) : null, m.origen ? el('small', { textContent: m.origen }) : null);
    const p = m.prop, P = PARAMS[p.param], dental = ['colocar_diente','mover_diente','asentar_diente','colocar_arcada','mover_seccion','mover_sector'].includes(p.tipo), dec = async ok => { if (ok) { if (dental) { try { await di.ejecutar(p); } catch (e) { return avisar(e.message, true); } } else if (p.tipo === 'nota') S.bitacora.push({ t: new Date().toISOString(), texto: p.texto }); else { const r = poner(p.param, p.valor, 'ia', p.motivo); if (!r.ok) return; panelArt(); } } m.hecho = ok ? 'Aplicado' : 'Descartado'; pintarChat(); guardar(); };
    return el('div', { clase: 'prop' }, dental ? el('span', {}, di.descripcion(p)) : p.tipo === 'nota' ? el('span', { textContent: `Nota para la bitácora: ${p.texto}` }) : el('span', {}, `${P.nombre}: ${S.params[p.param].valor} → `, el('b', { textContent: `${p.valor} ${P.u}` })), p.motivo ? el('p', { clase: 'ayuda', textContent: p.motivo }) : null, p.tipo === 'ajustar' && !m.hecho && ['cbct', 'registro'].includes(S.params[p.param].fuente) ? el('p', { clase: 'nota ojo', textContent: 'Este valor ya está medido en el paciente. Aplicarlo lo reemplaza.' }) : null, m.hecho ? el('p', { clase: 'ayuda', textContent: m.hecho }) : el('div', { clase: 'fila' }, el('button', { clase: 'principal', textContent: 'Aplicar', onclick: () => dec(true) }), el('button', { textContent: 'Descartar', onclick: () => dec(false) })));
  })); c.scrollTop = 1e9;
}
async function enviar(ev) {
  ev.preventDefault(); const t = $('#t-ia'), q = t.value.trim(), b = $('#f-ia button'); if (!q || b.disabled) return; const hist = S.chat.filter(m => m.texto).map(m => ({ de: m.de, texto: m.texto })), caso = id; t.value = ''; agregar({ de: 'persona', texto: q }); b.disabled = true; const e = $('#e-ia'); e.className = 'ayuda'; e.textContent = 'Pensando…';
  try {
    let res = null; for (let vuelta = 0; vuelta < 3; vuelta++) {
      const r = await (await api('/api/llm', J('POST', { estado: estadoLLM(), historial: hist, mensaje: q, resultados: res, motor: $('#motor').value }))).json(); if (caso !== id) return; const med = r.acciones.filter(a => ['mover', 'analizar', 'optimizar', 'vista'].includes(a.tipo)), prop = r.acciones.filter(a => ['ajustar', 'nota', 'colocar_diente', 'mover_diente', 'asentar_diente', 'colocar_arcada', 'mover_seccion', 'mover_sector'].includes(a.tipo)), sal = [];
      for (const a of med) sal.push({ accion: a.tipo, ...(await ejecutar(a.tipo, a).then(x => ({ resultado: x }), x => ({ error: x.message }))) });
      const mide = med.some(a => a.tipo !== 'vista'); if (mide && vuelta < 2) { res = [...(res || []), ...sal]; e.textContent = 'Midiendo en el articulador…'; continue; }
      agregar({ de: 'ia', texto: r.mensaje, faltantes: r.faltantes, origen: { claude: 'Claude', codex: 'Codex' }[r.motor] }); for (const a of prop) await ejecutar(a.tipo, a).catch(x => agregar({ de: 'ia', texto: `No pude proponer un ajuste: ${x.message}` })); break;
    } e.textContent = '';
  } catch (x) { e.className = 'ayuda mal'; e.textContent = x.message; if (caso === id) { if (S.chat.at(-1)?.texto === q) S.chat.pop(); pintarChat(); guardar(); if (!t.value) t.value = q; } } finally { b.disabled = false; motores(); }
}
async function motores() { try { const r = await (await api('/api/llm')).json(), s = $('#motor'), a = s.value; s.replaceChildren(...r.motores.map(m => el('option', { value: m.id, textContent: m.nombre+(m.problema ? ' (no disponible)' : ''), title: m.problema }))); if (a) s.value = a; const p = r.motores.filter(m => m.problema), e = $('#e-ia'); if (!e.textContent && p.length === r.motores.length) e.textContent = p.map(m => `${m.nombre}: ${m.problema}`).join(' · ')+(r.puente ? ' · Hay una sesión de Claude conectada.' : ''); } catch {} }
let uso = Date.now(); for (const e of ['focus', 'pointerdown', 'keydown']) addEventListener(e, () => uso = Date.now());
async function puente() { const sesion = crypto.randomUUID(); let res = []; for (;;) { try { const r = await fetch('/api/puente/app', J('POST', { sesion, caso: !!id, uso, resultados: res })); if (!r.ok) throw 0; res = []; for (const o of await r.json()) { try { if (o.caso && o.caso !== id) throw new Error('El caso abierto cambió. Vuelve a leer el caso antes de seguir.'); if (!id) throw new Error('No hay un caso abierto en el articulador'); const r = await ejecutar(o.accion, o.args, 'Sesión de Claude'); res.push({ id: o.id, caso: id, resultado: r }); } catch (e) { res.push({ id: o.id, error: e.message }); } } } catch { res = []; await new Promise(r => setTimeout(r, 4000)); } } }

// ── Interfaz ─────────────────────────────────────────────────────────────────
let regreso='di';
$('#contactos').onclick=()=>{if(tab!=='con')regreso=tab;cambiarTab(tab==='con'?regreso:'con')};
$('#verCaso').onclick=()=>{ const h=$('#cabecera'); h.hidden=!h.hidden; $('#verCaso').setAttribute('aria-expanded',String(!h.hidden)); }; // 2026-12-18
$('#archivos').onclick=()=>{
 const panel=$('#izq');panel.hidden=!panel.hidden;
 $('#archivos').setAttribute('aria-expanded',String(!panel.hidden));
};
for(const [m,d] of Object.entries({mip:'M3 5h18v5H3zM3 14h18v5H3z',protrusiva:'M12 21V3M5 10l7-7 7 7',lateral_d:'M3 12h18M14 5l7 7-7 7',lateral_i:'M21 12H3M10 5l-7 7 7 7'})){
 const b=document.querySelector('[data-m="'+m+'"]');b.title=b.textContent;b.setAttribute('aria-label',b.title);
 b.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="'+d+'"/></svg><span>'+b.title+'</span>';
}
$('#movToggle').onclick=()=>{
 const on=$('#mando').classList.toggle('abierto');
 $('#movToggle').setAttribute('aria-expanded',String(on));
 $('#movToggle').textContent=on?'Movimientos ⌄':'Movimientos ⌃';
};
function cambiarTab(t) {
 verMecanismo=t==='art';
 if(verMecanismo)vistaOc=null;
 $('#contactos').setAttribute('aria-expanded',String(t==='con'));
 $('#contactos').innerHTML=t==='con'?'‹ Volver · Contactos':'Contactos <span>›</span>';
 if (tab === 'di' && t !== tab) di.salir(); tab = t; if (t === 'di') verImp = false; if (toma && !((t === 'cb' || t === 'gu') && toma.tipo === 'cbct')) { toma = null; modoToma(); } $$('#tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === t)); for (const k of ['art', 'con', 'di', 'cb', 'gu', 'ia']) $('#p-'+k).hidden = k !== t; if (t === 'ia') { $('[data-t=ia]').textContent = 'Asistente'; pintarChat(); motores(); } ({ art: panelArt, con: panelCon, di: di.pintar, cb: panelCB, gu: () => { panelGuia(); pintarGuia(); encuadrarImplante(); } })[t]?.(); capas(); superponer(); extraccion(); if (oc) mover(); else marcas(); }
window.addEventListener('keydown',e=>{
 if(e.repeat||e.ctrlKey||e.altKey||e.metaKey||e.target.closest?.('input:not([type=range]):not([type=checkbox]),textarea,select,[contenteditable=true]')||document.querySelector('dialog[open]'))return;
 const k={a:'superior',s:'inferior'}[e.key.toLowerCase()];
 if(k){e.preventDefault();document.getElementById('c-'+k)?.click()}
});
function pintarCapas() { $('#capas').replaceChildren(...Object.entries(CAPAS).filter(([k]) => k !== 'articulador' && (E.m[k] && (pedirCBCT || !DE_CBCT.includes(k)))).map(([k, t]) => { const n = S.mallas[k]?.nombre || t, c = S.capas[k] ||= { visible: true, opacidad: 1 }, x = el('input', { type: 'checkbox', checked: c.visible, id: 'c-'+k }); x.onchange = () => { c.visible = x.checked; capas(); if (k === 'restauracion' || k === 'carillas') montar(); guardar(); }; const o = k === 'articulador' ? el('span') : el('input', { type: 'range', min: .1, max: 1, step: .05, value: c.opacidad, 'aria-label': `Opacidad: ${n}` }); o.oninput = () => { c.opacidad = +o.value; capas(); guardar(); }; return el('div', { clase: 'capa' }, x, el('label', { htmlFor: 'c-'+k, textContent: n }), o); })); }
function pintarTodo() {
  $('#alias').value = S.alias; $('#vacio').hidden = !!(datos.superior || datos.inferior || vol); $$('[data-arch]').forEach(c => { const m = S.mallas[c.dataset.arch]; c.classList.toggle('lista', !!m); c.querySelector('span').textContent = m ? `${Math.round(m.caras/1000)} mil caras` : 'STL, PLY u OBJ'; }); $$('[data-reg]').forEach(c => { const r = S.registros[c.dataset.reg]; c.classList.toggle('lista', !!r); c.querySelector('span').textContent = r ? r.valores.map(x => x.valor+'°').join(' / ') : { protrusiva: 'Inclinación condílea', lateral_d: 'Bennett izquierdo', lateral_i: 'Bennett derecho' }[c.dataset.reg]; });
  const cb = $('[data-cbct]'); cb.classList.toggle('lista', !!S.cbct); cb.querySelector('span').textContent = S.cbct ? `${S.cbct.cortes} cortes, ${S.cbct.esp[0].toFixed(2)} mm` : 'También puedes arrastrarla aquí'; $('#exportar').disabled = !M; const hayCB = pedirCBCT; $('#sec-cbct').hidden = !hayCB; $('#pedir-cbct').textContent = hayCB ? 'Ocultar CBCT' : S.cbct ? 'Ver el CBCT del caso' : 'Añadir CBCT'; $('[data-t=cb]').hidden = $('[data-t=gu]').hidden = !hayCB; $('#cortes').hidden = !(hayCB && vol); if (!hayCB && (tab === 'cb' || tab === 'gu')) tab = 'art'; pintarCapas(); superponer(); realidad(); cambiarTab(tab); pintarChat();
}
function bajar(n, b, t = 'application/octet-stream') { const u = URL.createObjectURL(new Blob([b], { type: t })); el('a', { href: u, download: n }).click(); setTimeout(() => URL.revokeObjectURL(u), 5000); }
function exportar() { const X = ultimo?.M || I4(), { chat, alias, _ver3d, ...c } = S; bajar('superior-montado.stl', aSTL(datos.superior, M)); bajar('inferior-montado.stl', aSTL(datos.inferior, mul(X, Minf()))); if (datos.restauracion) bajar('restauracion-montada.stl', aSTL(datos.restauracion, mul(X, Minf()))); di.exportar(X); bajar('montaje.json', JSON.stringify({ ...c, marco: '+X izquierda del paciente, +Y craneal, +Z anterior; origen en el punto medio intercondilar; mm', escaneo_a_articulador: M, posicion_exportada: { ...mov, mandibula: X }, datos_del_paciente: items().map(([dato, medido, detalle]) => ({ dato, medido, detalle })), analisis: an }, null, 1), 'application/json'); avisar('Se exportaron los STL en la posición actual y los datos del montaje'); }
// Anatomía completa sin escaneos: el kit v2 sobre sus dos bases, ligado a su plano oclusal y montado con los parámetros del articulador.
async function anatomia() {
  limpiar(); await tarea('Montando la anatomía', async () => {
    const k = await (await api('/api/kits/anatomias-v2')).json(), po = k.plano_oclusal; S.alias = 'Anatomía v2 · 14 + 14'; S.anatomia = { kit: k.kit }; S.plano = { p: po.p, n: po.n, curva: po.curva }; S.puntos = po.puntos; await asegurarCaso();
    for (const n of ['superior', 'inferior']) { const b = await (await api(`/api/kits/${k.kit}/base-${n}.stl`)).arrayBuffer(), m = leerMalla(b, 'base.stl'); prepararMalla(n, m); S.mallas[n] = { ext: 'stl', caras: m.idx.length/3, origen: 'base' }; await subir(`${n}.malla`, b); }
    leer(); montar(); await di.ejecutar({ tipo: 'colocar_arcada', arcada: 'ambas' });
  }); cambiarTab('di'); pintarTodo(); ver('perspectiva'); listar(); guardar();
}
async function demostracion() {
  limpiar(); await tarea('Preparando la demostración', async () => {
    const D = await import('./sintetico.js'), A = D.arcadas(); S.alias = 'Demostración sintética'; await asegurarCaso(); const g = [1,0,0,0, 0,0,-1,0, 0,1,0,0, 0,0,0,1]; // ejes de escáner, distintos a los del articulador
    for (const [n, m] of [['superior', A.sup], ['inferior', A.inf]]) { const x = transformar(m, g); prepararMalla(n, x); S.mallas[n] = { ext: 'stl', caras: x.idx.length/3 }; await subir(`${n}.malla`, aSTL(x, I4())); } leer(); montar(); cargando('Simulando un CBCT'); await new Promise(r => setTimeout(r, 30)); const V = D.cbct(A); delete V.artAVol; await trabajo('volumen', { vol: { ...V, datos: V.datos.slice() } }); await usarCBCT(V);
  }); cambiarTab('art'); pintarTodo(); ver('perspectiva'); listar(); guardar();
}

$('#tabs').onclick = e => { const t = e.target.dataset.t; if(t){
 const panel=document.querySelector('#der');
 if(t==='art' && tab==='art' && !panel.classList.contains('plegado')){cambiarTab('di');return}
 const destino=t==='mg'?'di':t;
 panel.classList.toggle('plegado', t!=='mg' && t===tab && !di.enMargen() && !panel.classList.contains('plegado'));
 cambiarTab(destino);
 if(t==='mg')di.activar('Margen');
 if(t==='di' && di.enMargen())di.activar('Mover');
} };
$('#vistas').onclick = e => { if (e.target.dataset.v) ver(e.target.dataset.v); };
$('.movs').onclick = e => { const m = e.target.closest('[data-m]')?.dataset.m; if (!m || !oc) return; if (m === 'ciclo') return masticar(); pararCiclo(); ir(...FIN[m]); };
for (const k of ['d', 'i', 'a']) $('#s-'+k).oninput = e => { pararCiclo(); cancelAnimationFrame(anima); mov[k] = +e.target.value; mover(); };
$('#rama').onchange = e => { E.mueveSuperior = e.target.checked; if (ultimo) E.pose(ultimo.M); };
$$('[data-arch] input').forEach(i => i.onchange = () => { if (i.files[0]) cargarMalla(i.closest('label').dataset.arch, i.files[0]); i.value = ''; }); $$('[data-reg] input').forEach(i => i.onchange = () => { if (i.files[0]) cargarRegistro(i.closest('label').dataset.reg, i.files[0]); i.value = ''; }); $('[data-vol] input').onchange = e => { cargarCBCT([...e.target.files]); e.target.value = ''; }; $('[data-cbct] input').onchange = e => { cargarCBCT([...e.target.files]); e.target.value = ''; };
$('#alias').onchange = async e => { S.alias = e.target.value.trim(); await asegurarCaso(); clearTimeout(tG); await api(`/api/casos/${id}`, J('PUT', S)); $('#guardado').textContent = 'Guardado'; listar(); };
$('#casos').onchange = e => e.target.value && abrir(e.target.value); $('#nuevo').onclick = () => { limpiar(); listar(); }; $('#demo').onclick = $('#demo2').onclick = demostracion; $('#anatomia').onclick = $('#anatomia2').onclick = anatomia; $('#exportar').onclick = exportar; $('#realidad').onclick = () => { realidad(); $('#d-real').showModal(); };
$('#f-ia').onsubmit = enviar; $('#t-ia').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#f-ia').requestSubmit(); } };
addEventListener('keydown', e => { if (e.key === 'Escape' && toma) { toma = null; modoToma(); capas(); pintarTodo(); } });
// Arrastrar: reconoce superior/inferior por nombre o por la zona donde se suelta; una carpeta se toma como CBCT
const entradas = async it => { const r = [], rec = async x => { if (x.isFile) r.push(await new Promise((a, b) => x.file(a, b))); else { const l = x.createReader(); for (;;) { const p = await new Promise((a, b) => l.readEntries(a, b)); if (!p.length) break; for (const q of p) await rec(q); } } }; for (const x of it) await rec(x); return r; };
addEventListener('dragover', e => { e.preventDefault(); $$('.carga').forEach(c => c.classList.toggle('sobre', c.contains(e.target))); }); addEventListener('dragleave', () => $$('.sobre').forEach(c => c.classList.remove('sobre')));
addEventListener('drop', async e => {
  e.preventDefault(); $$('.sobre').forEach(c => c.classList.remove('sobre')); const z = e.target.closest?.('.carga'), it = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean), fs = it.length ? await entradas(it) : [...e.dataTransfer.files], mallas = fs.filter(f => /\.(stl|ply|obj)$/i.test(f.name)); if (!fs.length) return;
  if (z?.dataset.reg && mallas[0]) return cargarRegistro(z.dataset.reg, mallas[0]); if (z?.dataset.arch && fs.length === 1) return cargarMalla(z.dataset.arch, fs[0]); if (!mallas.length) return cargarCBCT(fs);
  const es = (f, r) => r.test(f.name), s = mallas.find(f => es(f, /upper|superior|maxil|_u\b/i)), i = mallas.find(f => es(f, /lower|inferior|mandib|_l\b/i)); if (!s && !i) return avisar('No distingo cuál es la superior por el nombre: suéltala en su recuadro', true); if (s) await cargarMalla('superior', s); if (i) await cargarMalla('inferior', i);
});
$('#pedir-cbct').onclick = async () => { pedirCBCT = !pedirCBCT; if (pedirCBCT) await traerCBCT(); pintarTodo(); if (pedirCBCT) $('#sec-cbct').scrollIntoView({ block: 'nearest' }); };
// Menús colapsables: cada sección se pliega desde su título y se recuerda por título en este equipo.
const plegadas = new Set(JSON.parse(localStorage.getItem('articulador.plegadas') || '[]')), TITULOS = '#izq section > h2, #der section > h2';
function plegables() { for (const h of $$(TITULOS)) { const p = plegadas.has(h.textContent.trim()); h.parentElement.classList.toggle('plegada', p); h.tabIndex = 0; h.setAttribute('role', 'button'); h.setAttribute('aria-expanded', !p); } }
function plegar(h) { const k = h.textContent.trim(); if (plegadas.has(k)) plegadas.delete(k); else plegadas.add(k); localStorage.setItem('articulador.plegadas', JSON.stringify([...plegadas])); plegables(); }
document.addEventListener('click', e => { const h = e.target.closest?.(TITULOS); if (h) plegar(h); });
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.(TITULOS)) { e.preventDefault(); plegar(e.target); } });
for (const z of ['#izq', '#der']) new MutationObserver(plegables).observe($(z), { childList: true, subtree: true }); plegables();
window.articulador = { get S() { return S; }, get arc() { return arc; }, get M() { return M; }, get oc() { return oc; }, get vol() { return vol; }, E, C, ejecutar, tomar, abrir, cargarMalla, cargarRegistro, cargarCBCT }; // para pruebas
(async () => { pintarTodo(); try { propias = await (await api('/api/estandares')).json(); await listar(); const h = location.hash.slice(1), iniciarDiseno = new URLSearchParams(location.search).get('diseno')==='1'; if (/^[a-z0-9-]{4,40}$/.test(h)) await abrir(h).catch(() => {}); cambiarTab('di'); } catch (e) { avisar(e.message, true); } puente(); })();
