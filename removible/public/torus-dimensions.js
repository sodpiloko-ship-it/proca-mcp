// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Defaults for newly placed torus retentions only. Saved radii remain explicit. */
export const TORUS_DEFAULTS=Object.freeze({outerRadius:1.75,innerRadius:1,thickness:.8,elevation:.8,layout:'surface',ringScale:1});

const validRadii=(outer,inner)=>Number.isFinite(outer)&&Number.isFinite(inner)&&outer>=.5-1e-10&&outer<=20+1e-10&&inner>=.1-1e-10&&inner<=19+1e-10&&outer-inner>=.2-1e-10;

/** Absolute slider value relative to this torus's current scale anchor. Both
 * diameters and the annular band change by the same factor; never clamp them
 * separately, which would silently change the designer's proportions. */
export function scaledTorusDimensions(component,value) {
  const current=component?.ringScale??1;
  if(!Number.isFinite(value)||value<=0||!Number.isFinite(current)||current<=0||!validRadii(component?.outerRadius,component?.innerRadius))return null;
  const ratio=value/current,outerRadius=component.outerRadius*ratio,innerRadius=component.innerRadius*ratio;
  return validRadii(outerRadius,innerRadius)?{outerRadius,innerRadius,ringScale:value}:null;
}

/** Valid global slider bounds, including the existing minimum annular band. */
export function torusScaleRange(component,{min=.25,max=4}={}) {
  const current=component?.ringScale??1,outer=component?.outerRadius,inner=component?.innerRadius;
  if(!Number.isFinite(current)||current<=0||!validRadii(outer,inner)||!Number.isFinite(min)||!Number.isFinite(max)||min<=0||max<min)return null;
  const lower=current*Math.max(.5/outer,.1/inner,.2/(outer-inner));
  const upper=current*Math.min(20/outer,19/inner);
  const start=Math.max(min,lower),end=Math.min(max,upper);
  return start<=end?{min:start,max:end}:null;
}

/** Scale the lower pattern's dimensions together without moving its spline or
 * changing its clearance/thickness. Repeated input events use an absolute
 * anchor, so dragging back to the initial value restores the proportions. */
export function scaledLowerRetentionDimensions(component,value) {
  if(value>1.25)return null;
  const dimensions=scaledTorusDimensions(component,value);if(!dimensions)return null;
  const ratio=value/(component.ringScale??1);
  for(const [key,fallback] of [['spacing',2*component.outerRadius],['length',2*component.outerRadius],['width',2*component.outerRadius],['borderWidth',0]])dimensions[key]=(component[key]??fallback)*ratio;
  if(!Object.values(dimensions).every(Number.isFinite)||dimensions.spacing<.2||dimensions.spacing>40||dimensions.borderWidth<0||dimensions.borderWidth>6)return null;
  if(Math.min(dimensions.length,dimensions.width)<.6||Math.max(dimensions.length,dimensions.width)>12)return null;
  if(component.pattern==='cuadrados'&&Math.min(dimensions.length,dimensions.width)<=2*(dimensions.outerRadius-dimensions.innerRadius)+.2)return null;
  return {...dimensions,retentionVersion:3};
}

export function lowerRetentionScaleRange(component) {
  const range=torusScaleRange(component,{max:1.25});if(!range)return null;
  const current=component.ringScale??1,spacing=component.spacing??2*component.outerRadius,extra=component.borderWidth??0;
  range.min=Math.max(range.min,current*.2/spacing);range.max=Math.min(range.max,current*40/spacing,extra>0?current*6/extra:Infinity);
  const small=Math.min(component.length??2*component.outerRadius,component.width??2*component.outerRadius),large=Math.max(component.length??2*component.outerRadius,component.width??2*component.outerRadius);
  range.min=Math.max(range.min,current*.6/small);range.max=Math.min(range.max,current*12/large);
  if(component.pattern==='cuadrados'){
    const opening=small-2*(component.outerRadius-component.innerRadius);
    if(opening<=0)return null;
    range.min=Math.max(range.min,current*.6/small,current*(.2+1e-8)/opening);range.max=Math.min(range.max,current*12/large);
  }
  return Number.isFinite(range.min)&&Number.isFinite(range.max)&&range.min<=range.max?range:null;
}

export function lowerRetentionDiameterLimits(component) {
  const outer=component.outerRadius,inner=component.innerRadius,square=component.pattern==='cuadrados',small=Math.min(component.length??2*outer,component.width??2*outer),large=Math.max(component.length??2*outer,component.width??2*outer);
  const openingMax=square&&small/outer<2?2*(2*inner-.2-1e-6)/(2-small/outer):Infinity;
  return {innerMin:Math.max(.2,square?2*outer-small+.2+1e-6:.2),innerMax:Math.min(38,2*(outer-.2)),outerMin:Math.max(1,2*(inner+.2),square?2*outer*.6/small:1),outerMax:Math.min(40,square?2*outer*12/large:40,openingMax)};
}

export function changedLowerRetentionDiameter(component,key,diameter) {
  if(!['outerRadius','innerRadius'].includes(key)||!Number.isFinite(diameter))return null;
  const result={...component,[key]:diameter/2,retentionVersion:3};
  if(!validRadii(result.outerRadius,result.innerRadius))return null;
  if(key==='outerRadius'&&component.pattern==='cuadrados'){
    const ratio=result.outerRadius/component.outerRadius;
    result.length=(component.length??2*component.outerRadius)*ratio;
    result.width=(component.width??2*component.outerRadius)*ratio;
  }
  return result;
}

/** Reject missing support and finite but discontinuous ray projections at rims.
 * No nearest-point fallback and no stitching across another surface sheet. */
export function projectTorusPatch(points,faces,projectZ){
  const message='El torus alcanza un borde o un salto de superficie. Muévelo hacia dentro o reduce su tamaño.';
  const height=(x,y)=>{const z=projectZ(x,y);if(!Number.isFinite(z))throw new Error(message);return z;};
  const heights=points.map(([x,y])=>height(x,y)),edges=new Set();
  for(const face of faces)for(let j=0;j<3;j++){
    const a=face[j],b=face[(j+1)%3],key=a<b?`${a}:${b}`:`${b}:${a}`;if(edges.has(key))continue;edges.add(key);
    const [x,y]=points[a],[u,v]=points[b],span=Math.hypot(u-x,v-y),dz=heights[b]-heights[a];
    if(span<1e-9||Math.hypot(span,dz)>span*4)throw new Error(message);
    for(const t of [.25,.5,.75]){const z=height(x+(u-x)*t,y+(v-y)*t);if(Math.abs(z-(heights[a]+dz*t))>Math.max(.15,span*.5))throw new Error(message);}
  }
  return heights;
}
