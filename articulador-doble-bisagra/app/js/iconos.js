// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
const trazos={
 Mover:['Mover · Q · Ctrl girar · Shift escalar','M12 2v20M2 12h20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3'],
 Secciones:['Secciones','M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5'],
 Esculpir:['Esculpir · 1 / 2 / 3','M9 14L19 3q4-2 2 2L11 16M9 14c-6-1-3 5-7 6 9 3 12-4 7-6Z'],
 Ver:['Mostrar pieza','M3 3l18 18M4 8l-2 4q5 8 13 6M9 6q8-2 13 6l-2 3'],
 Ocultar:['Ocultar pieza','M2 12Q12-2 22 12Q12 26 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'],
 'Quitar pieza':['Quitar pieza','M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7'],
 agregar:['Agregar · 1','M4 12h16M12 4v16'],
 quitar:['Quitar material · Shift + arrastre al agregar','M4 12h16'],
 suavizar:['Suavizar · 2 · Ctrl para súper suavizar','M2 8Q7 2 12 8T22 8M2 15Q7 9 12 15T22 15'],
 morph:['Morph · 3','M2 19C9 19 6 8 12 8S15 19 22 19M12 13V2M8 6l4-4 4 4'],
 surco:['Surco','M2 6q6 0 10 14Q16 6 22 6'],
 Radio:['Radio · F','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 12l6-6'],
 Fuerza:['Potencia · Shift + F','M14 2L4 14h7l-1 8 10-13h-7z']
};
export function icono(el,id,onclick,activo){
 const [title,d]=trazos[id],b=el('button',{clase:'iconoCAD',title,'aria-label':title,onclick});
 if(activo!==undefined)b.setAttribute('aria-pressed',String(activo));
 b.innerHTML='<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+d+'"/></svg>';
 return b;
}
