// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';

const EPS=1e-7,TAU=2*Math.PI;
const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
const area=p=>p.reduce((s,a,i)=>s+cross(a,p[(i+1)%p.length]),0)/2;
const key=p=>`${Math.round(p[0]/EPS)},${Math.round(p[1]/EPS)}`;
const bounds=p=>({minX:Math.min(...p.map(q=>q[0])),maxX:Math.max(...p.map(q=>q[0])),minY:Math.min(...p.map(q=>q[1])),maxY:Math.max(...p.map(q=>q[1]))});
function convexOverlap(a,b){
  const ab=bounds(a),bb=bounds(b);if(ab.maxX<bb.minX-EPS||bb.maxX<ab.minX-EPS||ab.maxY<bb.minY-EPS||bb.maxY<ab.minY-EPS)return false;
  for(const polygon of [a,b])for(let i=0;i<polygon.length;i++){
    const edge=sub(polygon[(i+1)%polygon.length],polygon[i]),axis=[-edge[1],edge[0]],project=p=>p[0]*axis[0]+p[1]*axis[1],ap=a.map(project),bp=b.map(project);
    if(Math.max(...ap)<Math.min(...bp)-EPS||Math.max(...bp)<Math.min(...ap)-EPS)return false;
  }return true;
}

/** Union of convex planar cells. Covered intervals are removed before stitching,
 * so overlapping rings never leave internal walls or coincident contact edges. */
export function unionRetentionCells(polygons){
  const boxes=polygons.map(bounds),segments=[];
  for(let pi=0;pi<polygons.length;pi++){
    const polygon=polygons[pi],box=boxes[pi];
    const neighbors=polygons.map((p,j)=>j).filter(j=>j!==pi&&boxes[j].minX<=box.maxX+EPS&&boxes[j].maxX>=box.minX-EPS&&boxes[j].minY<=box.maxY+EPS&&boxes[j].maxY>=box.minY-EPS);
    for(let i=0;i<polygon.length;i++){
      const a=polygon[i],b=polygon[(i+1)%polygon.length],d=sub(b,a);let remaining=[[0,1]];
      for(const qi of neighbors){
        const other=polygons[qi];let lo=0,hi=1,empty=false;
        for(let j=0;j<other.length;j++){
          const p=other[j],edge=sub(other[(j+1)%other.length],p),constant=cross(edge,sub(a,p)),slope=cross(edge,d);
          if(Math.abs(slope)<1e-12){if(constant< -EPS){empty=true;break;}continue;}
          const t=-constant/slope;if(slope>0)lo=Math.max(lo,t);else hi=Math.min(hi,t);
          if(lo>=hi-EPS){empty=true;break;}
        }
        if(empty)continue;
        // Coincident same-facing edges belong to the first polygon only.
        const middle=[a[0]+d[0]*(lo+hi)/2,a[1]+d[1]*(lo+hi)/2];
        const sameEdge=other.some((p,j)=>{
          const edge=sub(other[(j+1)%other.length],p),length=Math.hypot(...edge),span=Math.hypot(...d);
          // Distance and angular tolerances must not depend on cell-edge length:
          // tiny round-join edges are not coincident just because area is small.
          return Math.abs(cross(edge,sub(middle,p)))<EPS*length&&Math.abs(cross(edge,d))<1e-12*length*span&&edge[0]*d[0]+edge[1]*d[1]>0;
        });
        if(sameEdge&&pi<qi)continue;
        remaining=remaining.flatMap(([s,e])=>hi<=s+EPS||lo>=e-EPS?[[s,e]]:[...(lo>s+EPS?[[s,lo]]:[]),...(hi<e-EPS?[[hi,e]]:[])]);
        if(!remaining.length)break;
      }
      for(const [s,e] of remaining)segments.push([[a[0]+d[0]*s,a[1]+d[1]*s],[a[0]+d[0]*e,a[1]+d[1]*e]]);
    }
  }
  const starts=new Map();for(let i=0;i<segments.length;i++){const k=key(segments[i][0]);if(!starts.has(k))starts.set(k,[]);starts.get(k).push(i);}
  const nearStarts=p=>{
    const x=Math.round(p[0]/EPS),y=Math.round(p[1]/EPS),result=[];
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(const index of starts.get(`${x+dx},${y+dy}`)||[]){
      const q=segments[index][0];if(Math.hypot(p[0]-q[0],p[1]-q[1])<=EPS)result.push(index);
    }
    return result;
  };
  const used=new Set(),loops=[];
  for(let seed=0;seed<segments.length;seed++){
    if(used.has(seed))continue;const loop=[],first=key(segments[seed][0]);let current=seed;
    for(let guard=0;guard<=segments.length;guard++){
      if(used.has(current))throw new Error('La retención forma un contacto ambiguo. Ajusta la separación.');
      used.add(current);const [a,b]=segments[current];loop.push(a);const end=key(b);if(end===first||Math.hypot(b[0]-segments[seed][0][0],b[1]-segments[seed][0][1])<=EPS)break;
      const next=nearStarts(b).filter(n=>!used.has(n));
      if(next.length!==1)throw new Error('La retención no tiene un borde continuo. Ajusta su curva o separación.');
      current=next[0];
    }
    if(loop.length>=3&&Math.abs(area(loop))>EPS)loops.push(loop);
  }
  return loops;
}

function roundedRectangle(center,length,width,angle){
  const radius=Math.min(length,width)*.22,co=Math.cos(angle),si=Math.sin(angle),points=[];
  for(let corner=0;corner<4;corner++){
    const theta=corner*Math.PI/2,cx=(corner===0||corner===3?1:-1)*(length/2-radius),cy=(corner<2?1:-1)*(width/2-radius);
    for(let j=0;j<=6;j++){const a=theta+j*Math.PI/12,x=cx+radius*Math.cos(a),y=cy+radius*Math.sin(a);points.push([center[0]+x*co-y*si,center[1]+x*si+y*co]);}
  }return points;
}
const circle=(center,radius)=>Array.from({length:48},(_,i)=>[center[0]+radius*Math.cos(TAU*i/48),center[1]+radius*Math.sin(TAU*i/48)]);

/** A lateral strip follows the spline, rather than increasing every ring's
 * radius. Ring holes are retained by the later perforation cut; the outer side
 * is straight on a straight spline. Each segment stays convex even when the
 * offset is wider than the local bend radius; planar union trims overlaps. */
function lateralBorderCells(spline,total,closed,innerOffset,outerOffset){
  const count=Math.max(2,Math.ceil(total/.5)),samples=Array.from({length:closed?count:count+1},(_,i)=>{const p=spline.getPointAt(i/count);return[p.x,p.y];});
  // Straight spans need only their ends: avoid thousands of identical strip
  // cells (and redundant planar-union work) on a long straight retention.
  const path=samples.filter((p,i)=>{
    if(!closed&&(i===0||i===samples.length-1))return true;
    const a=sub(p,samples[(i+samples.length-1)%samples.length]),b=sub(samples[(i+1)%samples.length],p);
    return Math.abs(cross(a,b))>1e-10||a[0]*b[0]+a[1]*b[1]<0;
  });
  const directions=path.slice(closed?0:1).map((_,i)=>{const a=path[i],b=path[(i+1)%path.length],d=sub(b,a),length=Math.hypot(...d);if(length<EPS)throw new Error('Separa los puntos del borde.');return d.map(v=>v/length);});
  const contactEdges=[],cells=directions.map((d,i)=>{
    const a=path[i],b=path[(i+1)%path.length],offset=(p,r)=>[p[0]-d[1]*r,p[1]+d[0]*r];
    const outerA=offset(a,outerOffset),outerB=offset(b,outerOffset);
    contactEdges.push([outerA,outerB]);
    return[offset(a,innerOffset),offset(b,innerOffset),outerB,outerA];
  });
  for(let i=closed?0:1;i<(closed?path.length:path.length-1);i++){
    const a=directions[(i+directions.length-1)%directions.length],b=directions[i%directions.length],turn=Math.atan2(cross(a,b),a[0]*b[0]+a[1]*b[1]);
    // On inward bends the rectangles already overlap. On outward bends fill
    // the gap with a round join, never an unbounded spike from a miter.
    if(turn>=-1e-8)continue;
    const p=path[i],start=Math.atan2(a[0],-a[1]),steps=Math.max(1,Math.ceil(-turn/(Math.PI/18)));
    for(let j=0;j<steps;j++){
      const angles=[start+turn*j/steps,start+turn*(j+1)/steps],v=angles.map(t=>[p[0]+outerOffset*Math.cos(t),p[1]+outerOffset*Math.sin(t)]);
      cells.push([p,v[1],v[0]]);
      contactEdges.push([v[0],v[1]]);
    }
  }
  return {cells,contactEdges};
}

function simplifyBorderLoop(loop){
  return loop.filter((p,i)=>{
    const before=sub(p,loop[(i+loop.length-1)%loop.length]),after=sub(loop[(i+1)%loop.length],p);
    return Math.abs(cross(before,after))>EPS*Math.max(1,Math.hypot(...before),Math.hypot(...after))||before[0]*after[0]+before[1]*after[1]<0;
  });
}

/** Constant-time input validation for a slider gesture. This is deliberately
 * not a geometry certificate: the scheduled preview still constructs/checks
 * the planar union, and production validates the resulting solid. */
export function validateContinuousRetentionParameters(c){
  const outer=c.outerRadius??2.4,inner=c.innerRadius??1.4,spacing=c.spacing??2*outer,extra=c.fillInner?(c.borderWidth??.8):0,pattern=c.pattern??'aros';
  if(![outer,inner,spacing,extra].every(Number.isFinite)||outer<.5||outer>20||inner<.1||outer-inner<.2-EPS||spacing<.2||spacing>40||extra<0||extra>6)throw new RangeError('Dimensiones de retención fuera de rango.');
  if(!['aros','cuadrados'].includes(pattern))throw new Error('Selecciona aros o cuadrados redondeados.');
  const length=c.length??2*outer,width=c.width??2*outer,band=outer-inner;
  if(pattern==='cuadrados'&&(![length,width].every(Number.isFinite)||length<.6||width<.6||length>12||width>12||Math.min(length,width)<=2*band+.2))throw new Error('Largo y ancho necesitan espacio para el hueco y la banda.');
  return {outer,inner,spacing,extra,pattern,length,width,band};
}

export function continuousRetentionPlan(c){
  const {outer,inner,spacing,extra,pattern,length,width,band}=validateContinuousRetentionParameters(c);
  const closed=!!c.closed,points=c.points.map(p=>new THREE.Vector3(p[0],p[1],0));
  if(points.length>2&&points[0].distanceTo(points.at(-1))<1e-5)points.pop();
  if(points.length<(closed?3:2))throw new Error(closed?'Añade tres puntos para cerrar la retención.':'Añade dos puntos a la retención.');
  const spline=points.length===2?new THREE.LineCurve3(...points):new THREE.CatmullRomCurve3(points,closed,'centripetal');
  spline.arcLengthDivisions=Math.min(10000,Math.max(200,points.length*100));
  const total=spline.getLength();if(total<.05)throw new Error('Separa los puntos de la retención.');
  let count=closed?Math.max(3,Math.round(total/spacing)):Math.max(2,Math.ceil(total/spacing)+1);
  if(closed&&pattern==='cuadrados'&&count%2)count++;
  if(count>100)throw new Error('La retención supera 100 elementos. Aumenta la separación o acorta la curva.');
  const lateral=c.retentionVersion===3&&!!c.fillInner,ringExtra=lateral?0:extra;
  const rings=Array.from({length:count},(_,i)=>spline.getPointAt(i/(closed?count:count-1)).toArray()),cells=[],holes=[];
  let borderContactEdges;
  for(let i=0;i<count;i++){
    const tangent=spline.getTangentAt(i/(closed?count:count-1)),angle=Math.atan2(tangent.y,tangent.x)+(c.retentionVersion===3?0:(i%2)*Math.PI/4);
    cells.push(pattern==='cuadrados'?roundedRectangle(rings[i],length+2*ringExtra,width+2*ringExtra,angle):circle(rings[i],outer+ringExtra));
    holes.push(pattern==='cuadrados'?roundedRectangle(rings[i],length-2*band,width-2*band,angle):circle(rings[i],inner));
  }
  // A real bridge keeps the whole path connected even when cells are farther
  // apart than their outer diameter, including the closed curve's last span.
  if(lateral){
    // Aligned squares use their transverse half width. The spline tangent
    // defines their longitudinal axis consistently along the whole path.
    const radius=pattern==='cuadrados'?width/2:outer;
    // Fill the lateral half between rings as well. Ring perforations are cut
    // afterwards; this avoids unintended narrow enclosed pockets between a
    // tangent band and adjacent rings.
    const border=lateralBorderCells(spline,total,closed,0,radius+extra);
    cells.push(...border.cells);borderContactEdges=border.contactEdges;
  }
  for(let i=0;!lateral&&i<(closed?count:count-1);i++){
    const a=rings[i],b=rings[(i+1)%count],span=Math.hypot(b[0]-a[0],b[1]-a[1]),half=Math.max(.2,band/2)+extra;
    if(span<EPS)throw new Error('Hay puntos coincidentes en la retención.');
    const nx=-(b[1]-a[1])/span*half,ny=(b[0]-a[0])/span*half;
    cells.push([[a[0]+nx,a[1]+ny],[a[0]-nx,a[1]-ny],[b[0]-nx,b[1]-ny],[b[0]+nx,b[1]+ny]]);
  }
  // Keep perforations separate; coincident or crossed holes create zero-width
  // walls even when the outside outline looks correct.
  for(let i=0;i<holes.length;i++)for(let j=i+1;j<holes.length;j++){
    if(convexOverlap(holes[i],holes[j]))throw new Error('Los huecos de retención se cruzan. Aumenta la separación o reduce su tamaño.');
  }
  const loops=unionRetentionCells(cells).map(p=>lateral?simplifyBorderLoop(p):p),outside=loops.filter(p=>area(p)>0),insideLoops=loops.filter(p=>area(p)<0);
  if(outside.length!==1)throw new Error('La retención debe quedar unida en una sola pieza. Revisa su recorrido.');
  return {closed,continuous:true,retentionVersion:c.retentionVersion===3?3:2,fillInner:!!c.fillInner,lateralBorder:lateral,contour:outside[0],holes:[...insideLoops,...holes],rings,spacing:total/(closed?count:count-1),pattern,outerRadius:outer,innerRadius:inner,borderWidth:extra,...(lateral?{borderContactEdges,borderContactWidth:Math.min(.6,band/2)}:{})};
}
