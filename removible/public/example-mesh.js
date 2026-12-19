// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
/** Public, procedural example authored for PROCA. No external mesh or patient data.
 * A single-valued synthetic training surface, in millimeters, with an open planar rim.
 * Its only purpose is demonstrating the workflow; it is not a patient anatomy. */
export function createExampleMesh() {
  const rings=12, segments=64, positions=new Float32Array((1+rings*segments)*3), triangles=[];
  positions.set([0,0,5]);
  for(let ring=1;ring<=rings;ring++)for(let j=0;j<segments;j++){
    const r=ring/rings,angle=2*Math.PI*j/segments;
    const ridge=20*(1-r)*Math.exp(-Math.pow((r-.74)/.16,2))*(.7+.3*Math.pow(Math.cos(angle*7),2));
    positions.set([35*r*Math.cos(angle),27*r*Math.sin(angle),5*(1-r*r)+ridge],(1+(ring-1)*segments+j)*3);
  }
  for(let j=0;j<segments;j++)triangles.push(0,1+j,1+(j+1)%segments);
  for(let ring=1;ring<rings;ring++)for(let j=0;j<segments;j++){
    const a=1+(ring-1)*segments+j,b=1+(ring-1)*segments+(j+1)%segments,c=a+segments,d=b+segments;
    triangles.push(a,c,d,a,d,b);
  }
  return {positions,indices:new Uint32Array(triangles)};
}
