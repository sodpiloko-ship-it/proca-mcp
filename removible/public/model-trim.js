// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';

const SVG_NS='http://www.w3.org/2000/svg';
const EPS=1e-8;
const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);

function point(value){
  if(!Array.isArray(value)||value.length!==2||value.some(v=>!Number.isFinite(v)||Math.abs(v)>1.000001))throw new Error('El corte debe quedar dentro del visor.');
  return [...value];
}

export function viewProjectionOf(camera){
  camera.updateMatrixWorld(true);
  return new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).toArray();
}

function matrix(value){
  if(!Array.isArray(value)||value.length!==16||value.some(v=>!Number.isFinite(v)))throw new Error('La vista de corte no es válida.');
  const m=new THREE.Matrix4().fromArray(value);
  if(Math.abs(m.determinant())<1e-18)throw new Error('La vista de corte no es válida.');
  return m;
}

/** Positive is the left side of the directed line in NDC (Y points up). */
export function planeTrimPayload(points,viewProjection,remove='positive'){
  if(!Array.isArray(points)||points.length!==2||!['positive','negative'].includes(remove))throw new Error('El plano necesita dos puntos.');
  const [a,b]=points.map(point);
  if(distance(a,b)<1e-5)throw new Error('Separa los puntos del plano.');
  const dx=b[0]-a[0],dy=b[1]-a[1];
  // Pull a screen line back into world space: clip line · VP · world = 0.
  // It works for perspective and orthographic cameras without far-plane loss.
  const equation=new THREE.Vector4(-dy,dx,0,dy*a[0]-dx*a[1]).applyMatrix4(matrix(viewProjection).transpose());
  const length=Math.hypot(equation.x,equation.y,equation.z);
  if(length<EPS)throw new Error('No se pudo definir el plano.');
  return {kind:'plane',normal:[equation.x/length,equation.y/length,equation.z/length],constant:equation.w/length,remove};
}

function onSegment(a,b,p){return Math.abs(cross(a,b,p))<EPS&&p[0]>=Math.min(a[0],b[0])-EPS&&p[0]<=Math.max(a[0],b[0])+EPS&&p[1]>=Math.min(a[1],b[1])-EPS&&p[1]<=Math.max(a[1],b[1])+EPS;}
function intersects(a,b,c,d){
  const x=cross(a,b,c),y=cross(a,b,d),z=cross(c,d,a),w=cross(c,d,b);
  return ((x>EPS&&y<-EPS||x<-EPS&&y>EPS)&&(z>EPS&&w<-EPS||z<-EPS&&w>EPS))||onSegment(a,b,c)||onSegment(a,b,d)||onSegment(c,d,a)||onSegment(c,d,b);
}

export function polygonTrimPayload(points,viewProjection,remove='inside'){
  if(!Array.isArray(points)||points.length<3||points.length>64||!['inside','outside'].includes(remove))throw new Error('El lazo necesita entre 3 y 64 puntos.');
  const polygon=points.map(point);matrix(viewProjection);
  let area=0;
  for(let i=0;i<polygon.length;i++){
    const a=polygon[i],b=polygon[(i+1)%polygon.length];
    if(distance(a,b)<1e-5)throw new Error('Separa los puntos del lazo.');
    area+=a[0]*b[1]-a[1]*b[0];
    for(let j=i+1;j<polygon.length;j++){
      if(j===i+1||i===0&&j===polygon.length-1)continue;
      if(intersects(a,b,polygon[j],polygon[(j+1)%polygon.length]))throw new Error('El lazo se cruza. Corrige sus puntos.');
    }
  }
  if(Math.abs(area)<1e-6)throw new Error('El lazo necesita superficie.');
  return {kind:'polygon',points:polygon,viewProjection:[...viewProjection],remove};
}

/** Visible rectangle clipped to the removable half-plane. */
export function planePreviewPolygon(points,remove='positive'){
  if(points.length!==2||distance(points[0],points[1])<1e-5)return [];
  const [a,b]=points,sign=remove==='positive'?1:-1,rectangle=[[-1,-1],[1,-1],[1,1],[-1,1]],result=[];
  for(let i=0;i<rectangle.length;i++){
    const p=rectangle[i],q=rectangle[(i+1)%rectangle.length],fp=sign*cross(a,b,p),fq=sign*cross(a,b,q);
    if(fp>=0)result.push(p);
    if((fp>=0)!==(fq>=0)){const t=fp/(fp-fq);result.push([p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t]);}
  }
  return result;
}

/** A frozen camera volume; the selection stays on the model as the view moves. */
export function compileTrimRegion(cut){
  if(cut.kind==='plane')return p=>(cut.normal[0]*p.x+cut.normal[1]*p.y+cut.normal[2]*p.z+cut.constant)*(cut.remove==='positive'?1:-1)>=0;
  const m=new THREE.Matrix4().fromArray(cut.viewProjection),clip=new THREE.Vector4(),polygon=cut.points;
  return p=>{clip.set(p.x,p.y,p.z,1).applyMatrix4(m);if(clip.w<=1e-8)return false;const x=clip.x/clip.w,y=clip.y/clip.w;let inside=false;
    for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){const a=polygon[i],b=polygon[j];if(onSegment(a,b,[x,y]))return cut.remove==='inside';if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;}
    return inside===(cut.remove==='inside');};
}
function simplifyLasso(points,tolerance){
  if(points.length<3)return points;
  const a=points[0],b=points.at(-1),dx=b[0]-a[0],dy=b[1]-a[1];let best=-1,max=tolerance;
  for(let i=1;i<points.length-1;i++){const t=THREE.MathUtils.clamp(((points[i][0]-a[0])*dx+(points[i][1]-a[1])*dy)/(dx*dx+dy*dy||1),0,1),d=Math.hypot(points[i][0]-a[0]-t*dx,points[i][1]-a[1]-t*dy);if(d>max){max=d;best=i;}}
  return best<0?[a,b]:[...simplifyLasso(points.slice(0,best+1),tolerance).slice(0,-1),...simplifyLasso(points.slice(best),tolerance)];
}

/** Collect cuts in separate camera frames, then apply a single transaction. */
export function createModelTrim({camera,domElement,onChange=()=>{},onError=()=>{}}){
  const doc=domElement.ownerDocument,host=domElement.parentElement,svg=doc.createElementNS(SVG_NS,'svg');
  svg.classList.add('model-trim-overlay');svg.setAttribute('aria-hidden','true');svg.setAttribute('viewBox','-1 -1 2 2');svg.setAttribute('preserveAspectRatio','none');
  Object.assign(svg.style,{position:'absolute',pointerEvents:'none',zIndex:'3',overflow:'hidden',display:'none'});svg.hidden=true;host.appendChild(svg);
  let kind=null,points=[],hover=null,inverted=false,press=null,projection=null,error='',initialSize=null,regions=[],revision=0,navigation=false,freehand=false;
  const active=()=>kind!==null,ready=()=>regions.length>0&&!points.length&&!press;
  const removal=()=>kind==='plane'?(inverted?'negative':'positive'):(inverted?'outside':'inside');
  const notify=()=>onChange({active:active(),kind,ready:ready(),inverted,count:points.length,regionCount:regions.length,error});
  function fit(){const r=domElement.getBoundingClientRect(),p=host.getBoundingClientRect();Object.assign(svg.style,{left:`${r.left-p.left}px`,top:`${r.top-p.top}px`,width:`${r.width}px`,height:`${r.height}px`});return r;}
  function ndc(e){const r=fit();return [THREE.MathUtils.clamp((e.clientX-r.left)/Math.max(1,r.width)*2-1,-1,1),THREE.MathUtils.clamp(1-(e.clientY-r.top)/Math.max(1,r.height)*2,-1,1)];}
  function element(name,attributes){const n=doc.createElementNS(SVG_NS,name);for(const[k,v]of Object.entries(attributes))n.setAttribute(k,String(v));svg.appendChild(n);return n;}
  const path=list=>list.map((p,i)=>`${i?'L':'M'}${p[0]} ${-p[1]}`).join(' ');
  function draw(){
    const r=fit();svg.replaceChildren();svg.hidden=!active();svg.style.display=active()?'block':'none';if(!active())return;
    svg.dataset.kind=kind;svg.dataset.ready=String(ready());svg.dataset.remove=removal();svg.dataset.regions=String(regions.length);
    let visible=[...points];if(hover&&(!freehand||!press)&&(kind==='polygon'||visible.length===1))visible.push(hover);
    if(kind==='plane'&&!visible.length&&press&&hover)visible=[ndc(press),hover];
    const fill=kind==='plane'?planePreviewPolygon(visible.slice(0,2),removal()):visible;
    if(fill.length>=3)element('path',{d:(kind==='polygon'&&inverted?'M-1 -1H1V1H-1Z ':'')+path(fill)+' Z',fill:'#ef705b','fill-opacity':.22,'fill-rule':'evenodd'});
    if(visible.length>1)element('path',{d:path(visible),fill:'none',stroke:error?'#ffac63':'#ffe6c2','stroke-width':2,'vector-effect':'non-scaling-stroke','stroke-dasharray':'6 4'});
    for(const p of points)element('ellipse',{cx:p[0],cy:-p[1],rx:8/Math.max(1,r.width),ry:8/Math.max(1,r.height),fill:'#fff3da'});
  }
  function fail(message){error=message;draw();onError(message);notify();return false;}
  function clearDraft(){points=[];hover=null;press=null;projection=null;inverted=false;freehand=false;error='';}
  function cancelDraft(){clearDraft();draw();notify();}
  function reset(){kind=null;clearDraft();regions=[];revision++;navigation=false;initialSize=null;draw();notify();}
  function start(value,{preserve=false}={}){if(!['plane','polygon'].includes(value))throw new Error('Herramienta de corte desconocida.');kind=value;clearDraft();if(!preserve){regions=[];revision++;}navigation=false;const r=fit();initialSize=[r.width,r.height];draw();notify();}
  function payload(){if(!ready())throw new Error('Termina el trazo antes de aplicar.');return regions.length===1?structuredClone(regions[0]):{kind:'batch',cuts:structuredClone(regions)};}
  function finish(){
    if(!active())return false;if(!points.length)return regions.length>0;
    try{if(regions.length>=64)throw new Error('Aplica estas selecciones antes de añadir más.');const cut=kind==='plane'?planeTrimPayload(points,projection,removal()):polygonTrimPayload(points,projection,removal());regions.push(cut);revision++;}
    catch(e){return fail(e.message);}
    clearDraft();draw();notify();return true;
  }
  function add(value){
    if(!projection)projection=viewProjectionOf(camera);
    if(points.length&&distance(points.at(-1),value)<1e-4)return false;
    if(kind==='polygon'&&points.length>=3&&distance(points[0],value)<.015)return finish();
    if(points.length>=64)return fail('El lazo admite hasta 64 puntos.');
    points.push(value);error='';if(kind==='plane'&&points.length===2)return finish();draw();notify();return true;
  }
  function invert(){if(!active())return false;if(!points.length&&regions.length){const last=regions.at(-1);last.remove=({inside:'outside',outside:'inside',positive:'negative',negative:'positive'})[last.remove];revision++;}else inverted=!inverted;draw();notify();return true;}
  function undoPoint(){if(!active())return false;if(points.length){points.pop();if(!points.length)projection=null;}else if(regions.length){regions.pop();revision++;}hover=null;press=null;error='';draw();notify();return true;}
  function setNavigation(value){if(value&&points.length&&!finish())return false;navigation=!!value;hover=null;draw();notify();return true;}
  function pointerDown(e){if(!active()||navigation||e.button!==0)return false;press={clientX:e.clientX,clientY:e.clientY};if(!projection)projection=viewProjectionOf(camera);freehand=false;hover=ndc(e);draw();notify();return true;}
  function pointerMove(e){
    if(!active()||navigation||e.buttons&&e.buttons!==1)return false;
    if(press&&kind==='polygon'&&(freehand||!points.length)&&Math.hypot(e.clientX-press.clientX,e.clientY-press.clientY)>5){
      if(!freehand){points=[ndc(press)];freehand=true;}
      const p=ndc(e),r=fit();if(distance(points.at(-1),p)>6/Math.max(1,Math.min(r.width,r.height)))points.push(p);
    }
    hover=ndc(e);draw();return true;
  }
  function pointerUp(e){
    if(!active()||navigation||e.button!==0)return false;if(!press)return true;
    const down=press;press=null;if(e.detail>1)return true;
    if(freehand){const r=fit();let tolerance=4/Math.max(1,Math.min(r.width,r.height)),raw=points;points=simplifyLasso(raw,tolerance);while(points.length>64){tolerance*=1.5;points=simplifyLasso(raw,tolerance);}if(points.length>3&&distance(points[0],points.at(-1))<tolerance)points.pop();freehand=false;finish();}
    else if(kind==='plane'&&!points.length&&Math.hypot(e.clientX-down.clientX,e.clientY-down.clientY)>5){add(ndc(down));add(ndc(e));}
    else add(ndc(e));return true;
  }
  function doubleClick(e){if(!active()||navigation||e.button!==0)return false;finish();return true;}
  function keyDown(e){if(!active())return false;if(e.key==='Escape'){reset();return true;}if(e.target?.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(e.target?.tagName))return false;if(e.key==='Enter'){finish();return true;}if(e.key==='Backspace'||(e.ctrlKey||e.metaKey)&&!e.shiftKey&&e.key.toLowerCase()==='z'){undoPoint();return true;}return false;}
  function resize(){const r=fit();if(active()&&initialSize&&(Math.abs(r.width-initialSize[0])>.5||Math.abs(r.height-initialSize[1])>.5)){if(points.length){clearDraft();onError('La vista cambió. Repite el trazo actual.');}initialSize=[r.width,r.height];notify();}draw();}
  const observer=typeof ResizeObserver==='function'?new ResizeObserver(resize):null;observer?.observe(domElement);
  return {start,reset,invert,finish,undoPoint,payload,pointerDown,pointerMove,pointerUp,doubleClick,keyDown,resize,setNavigation,cancelDraft,
    get active(){return active();},get ready(){return ready();},get kind(){return kind;},get remove(){return removal();},get inverted(){return inverted;},get count(){return points.length+regions.length;},get draftCount(){return points.length;},get regionCount(){return regions.length;},get regions(){return regions;},get revision(){return revision;},get canNavigate(){return !press&&!points.length;},get navigation(){return navigation;},get drawing(){return !!press;},get error(){return error;},
    destroy(){observer?.disconnect();svg.remove();}};
}
