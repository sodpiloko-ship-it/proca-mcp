// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** A one-sided ribbon has a finite reach at every bend. Keep its columns on
 * the same side of the medial axis; smoothing the path cannot enforce this.
 * Requested dimensions remain in the case. The effective widths are reported
 * by the caller, so adapting near a corner or the support edge is visible.
 */
export function finishRibbonWidths(centers,frames,requested,side,{closed=false,project,free=false}={}){
  const count=centers.length,widths=requested.slice(),directions=frames.map(frame=>frame.binormal.clone().multiplyScalar(side));
  const constrain=(i,value)=>{if(Number.isFinite(value)&&value>=0)widths[i]=Math.min(widths[i],value);};
  for(let i=0;i<(closed?count:count-1);i++){
    const j=(i+1)%count,delta=centers[j].clone().sub(centers[i]),turn=directions[j].clone().sub(directions[i]).dot(delta);
    if(turn< -1e-12){const reach=.7*delta.lengthSq()/-turn;constrain(i,reach);constrain(j,reach);}
  }
  // Non-adjacent spans can meet before either local radius of curvature does.
  // Ray/ray approach catches this independently of the number of control points.
  for(let i=0;i<count;i++)for(let j=i+2;j<count;j++){
    if(closed&&i===0&&j===count-1)continue;
    const a=directions[i],b=directions[j],d=centers[j].clone().sub(centers[i]),cos=a.dot(b),den=1-cos*cos;
    if(den<1e-8)continue;
    const ad=a.dot(d),bd=b.dot(d),u=(ad-cos*bd)/den,v=(cos*ad-bd)/den;
    if(u<=0||v<=0||u>requested[i]*1.5||v>requested[j]*1.5)continue;
    const separation=d.clone().addScaledVector(b,v).addScaledVector(a,-u).length();
    if(separation>.05||frames[i].normal.dot(frames[j].normal)<.5)continue;
    constrain(i,.7*u);constrain(j,.7*v);
  }
  if(!free&&project?.directed)for(let i=0;i<count;i++){
    if(project.availableWidth){const available=project.availableWidth(centers[i],directions[i],frames[i].normal,widths[i]);if(available<widths[i])constrain(i,Math.max(0,available-.002));}
    // Trace continuously from the authored line outwards. Never jump across a
    // window to an unrelated piece of Estructura found by a distant ray.
    const sample=width=>project.directed(centers[i].clone().addScaledVector(directions[i],width),0,frames[i].normal);
    const steps=Math.max(12,Math.ceil(widths[i]/.12));let previous=0;
    for(let step=1;step<=steps;step++){
      const at=widths[i]*step/steps;
      try{sample(at);previous=at;}catch(error){
        if(!/sale de Estructura|cruza un borde|ventana/.test(error.message||''))throw error;
        let lo=previous,hi=at;for(let k=0;k<16;k++){const mid=(lo+hi)/2;try{sample(mid);lo=mid;}catch(inner){if(!/sale de Estructura|cruza un borde|ventana/.test(inner.message||''))throw inner;hi=mid;}}
        constrain(i,Math.max(0,lo-.002));break;
      }
    }
  }
  // Bound the width gradient without moving the control spline or its support.
  // Two directional sweeps propagate a small available width smoothly.
  for(let pass=0;pass<(closed?3:2);pass++)for(const reverse of [false,true])for(let k=0;k<count;k++){
    const i=reverse?count-1-k:k,j=reverse?i+1:i-1;
    if(!closed&&(j<0||j>=count))continue;const neighbor=(j+count)%count;
    constrain(i,widths[neighbor]+centers[i].distanceTo(centers[neighbor])*.5);
  }
  if(widths.some(width=>width<.025))throw new Error('La terminación no tiene espacio en este giro o borde. Separa sus puntos dentro de Estructura.');
  return widths;
}
