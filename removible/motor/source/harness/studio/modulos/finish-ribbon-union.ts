// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import {getManifold,toManifold,fromManifoldIndexed} from '../../../core/src/geometry/manifold'
import type {MeshData} from './geometry-validator'

export type FinishRibbonGrid={positions:Float32Array;rings:number;sides:number;closed:boolean}

/** Folded swept ribbons are unions of positive local volumes, never a signed
 * self-intersecting skin. Convexify one adjacent station/column cell at a time;
 * no hull spans a whole contour. Keep all cells and the exact source in the
 * kernel until the single indexed Float32 conversion. Caller must run FULL. */
export async function unionPositiveFinishCells(source:MeshData,grids:FinishRibbonGrid[],other:MeshData[]=[]){
  const started=performance.now(),wasm=await getManifold(),solids:ReturnType<typeof toManifold>[]=[]
  let cells=0,maxCellDiameterMm=0
  try{
    solids.push(toManifold(wasm,source),...other.map(mesh=>toManifold(wasm,mesh)))
    for(const grid of grids){
      const columns=grid.sides/2,segments=grid.closed?grid.rings:grid.rings-1
      if(!Number.isInteger(columns)||columns<2||!Number.isInteger(grid.rings)||grid.rings<2||grid.positions.length!==grid.rings*grid.sides*3)throw new Error('La rejilla de terminación no es válida.')
      if(cells+segments*(columns-1)>10000)throw new Error('La terminación supera el presupuesto de celdas locales.')
      const point=(ring:number,vertex:number)=>Array.from(grid.positions.subarray((ring*grid.sides+vertex)*3,(ring*grid.sides+vertex)*3+3)) as [number,number,number]
      for(let i=0;i<segments;i++)for(let j=0;j<columns-1;j++){
        const next=(i+1)%grid.rings,vertices=[i,next].flatMap(ring=>[point(ring,j),point(ring,j+1),point(ring,grid.sides-2-j),point(ring,grid.sides-1-j)])
        for(let a=0;a<8;a++)for(let b=a+1;b<8;b++)maxCellDiameterMm=Math.max(maxCellDiameterMm,Math.hypot(...vertices[a].map((v,k)=>v-vertices[b][k])))
        const hull=wasm.Manifold.hull(vertices)
        if(hull.status()!=='NoError'||hull.isEmpty()||!Number.isFinite(hull.volume())||hull.volume()<=0){hull.delete();throw new Error('Una celda de terminación no admite un volumen positivo.')}
        solids.push(hull);cells++
      }
    }
    const joined=wasm.Manifold.union(solids)
    try{
      if(joined.status()!=='NoError'||joined.isEmpty())throw new Error('No se pudo unir la terminación por celdas positivas.')
      return {mesh:fromManifoldIndexed(joined),metrics:{method:'positive-local-ribbon-cells',cells,maxCellDiameterMm,sourceOperandIncluded:true,sourceBuffersUnchanged:true,elapsedMs:performance.now()-started}}
    }finally{joined.delete()}
  }finally{for(const solid of solids)solid.delete()}
}
