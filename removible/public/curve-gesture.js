// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
const curveTools=new Set(['gancho','descanso','conector','curva','placa','barra','terminacion','cera','retencion_inferior','retencion_superior','ventana']);

export const isCurveTool=tool=>curveTools.has(tool);

// A clasp follows an open spline; only its tube ends are capped. Also discard
// a duplicated closing control point in definitions from earlier versions.
export function normalizeHook(component){
  if(component?.type!=='gancho')return component;
  let points=component.points||[],radii=component.pointRadii,widths=component.pointWidths,heights=component.pointHeights;
  while(points.length>1&&Math.hypot(...points[0].map((value,i)=>value-points.at(-1)[i]))<=.00001){
    if(radii?.length===points.length)radii=radii.slice(0,-1);
    if(widths?.length===points.length)widths=widths.slice(0,-1);
    if(heights?.length===points.length)heights=heights.slice(0,-1);
    points=points.slice(0,-1);
  }
  return {...component,closed:false,segments:12,profile:['round','oval','pear'].includes(component.profile)?component.profile:'round',elevation:0,points,...(radii?{pointRadii:radii}:{}),...(widths?{pointWidths:widths}:{}),...(heights?{pointHeights:heights}:{})};
}

export function distinctCurvePointCount(points,tolerance=.05){
  const distinct=[];
  for(const point of points){
    if(!distinct.some(other=>Math.hypot(...point.map((value,index)=>value-other[index]))<=tolerance))distinct.push(point);
  }
  return distinct.length;
}
