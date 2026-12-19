// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
const zirconio=Object.freeze({material:'Zirconio monolítico',minimumThicknessMm:.5,occlusalMinMm:.6,cementGapMm:.08,occlusalCementGapMm:.08,seatBandMm:1,antagonistGapMm:.05});
const campos=[
 ['minimumThicknessMm','Pared axial','mm',1,.01],
 ['occlusalMinMm','Oclusal','mm',1,.01],
 ['cementGapMm','Axial','µm',1000,1],
 ['occlusalCementGapMm','Oclusal','µm',1000,1],
 ['seatBandMm','Banda cervical','mm',1,.01],
 ['antagonistGapMm','Holgura','mm',1,.01]
];
let abierto=false;
export function perfilCaso(S,guardar){
 const box=document.createElement('details');
 box.className='perfilZR';
 box.innerHTML='<summary>Perfil de material <b></b></summary><div class="ajusteZR"><select aria-label="Perfil de material"><option value="">Seleccionar perfil</option><option value="zr">Zirconio monolítico</option></select><div class="valoresZR"></div></div>';
 box.open=abierto;
 box.ontoggle=()=>{if(box.isConnected)abierto=box.open};
 const lista=box.querySelector('select'), body=box.querySelector('.valoresZR');
 const camposActivos=new Map();
 function render(){
  const p=S.perfilFija;
  lista.value=p?'zr':'';
  box.querySelector('b').textContent=p?'Zirconio':'Elegir';
  body.replaceChildren();camposActivos.clear();
  if(!p)return;
  let grupo;
  for(const [k,t,unit,m,step] of campos){
   if(['minimumThicknessMm','cementGapMm','antagonistGapMm'].includes(k)){
    grupo=k==='antagonistGapMm'?'Contacto con antagonista':k==='minimumThicknessMm'?'Grosor mínimo':'Espacio de cemento';
    const h=document.createElement('h3');h.textContent=grupo;body.append(h)
   }
   const row=document.createElement('label');
   row.innerHTML='<span>'+t+'</span><input type="number" required><small>'+unit+'</small>';
   const input=row.querySelector('input');
   input.setAttribute('aria-label',grupo+' · '+t+' ('+unit+')');
   input.min=k==='minimumThicknessMm'||k==='occlusalMinMm'?step:0;
   input.step=step;
   if(k==='antagonistGapMm')input.max=.5;
   const mostrar=()=>input.value=((p[k]??zirconio[k])*m).toFixed(m===1?2:0);
   mostrar();
   input.onchange=()=>{
    if(!input.checkValidity()){input.reportValidity();return}
    p[k]=input.valueAsNumber/m;mostrar();guardar();
   };
   input.onblur=()=>{if(!input.checkValidity())mostrar()};
   input.onkeydown=e=>{e.stopPropagation();if(e.key==='Enter')input.blur()};
   camposActivos.set(k,input);body.append(row)
  }
  const reset=document.createElement('button');reset.textContent='Restablecer zirconio';
  reset.onclick=()=>{S.perfilFija={...zirconio};render();guardar()};
  const aviso=document.createElement('p');aviso.className='ayuda';aviso.textContent='Objetivos del caso. El intradós y los espesores aún requieren cálculo y validación.';
  body.append(reset,aviso);
 }
 lista.onchange=()=>{if(lista.value){S.perfilFija={...zirconio}}else delete S.perfilFija;render();guardar()};
 render();return box;
}
