// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { lowerRetentionPlan } from './lower-retention.js';
import { normalizeHook } from './curve-gesture.js';
import { curveDimensionAt } from './curve-dimensions.js';
import {refinePalatalSurface,palatalThicknessProfile} from './palatal-surface.js';
import {improveTriangles,weldPlanarTriangles,validatePalatalSolid} from './palatal-triangulation.js';
import {finishRibbonWidths} from './finish-width.js';
import {rectangularPivotGeometry} from './rectangular-pivot.js';
import {sprueSamplingParameters, sprueRadialSegments} from './sprue-quality.js';

const v = p => new THREE.Vector3(...p);
const smooth = t => { t = THREE.MathUtils.clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const elevationOf = c => {
  const elevation = c.elevation ?? 0;
  if (!Number.isFinite(elevation) || elevation < 0 || elevation > 5) throw new RangeError('Elevación: introduce un valor entre 0 y 5 mm.');
  return elevation;
};

export function radiusAt(c, t) {
  c = normalizeHook(c);
  if (c.pointRadii?.length === c.points.length) {
    const p = t * (c.closed ? c.points.length : c.points.length - 1), i = Math.floor(p), j = c.closed ? (i + 1) % c.points.length : Math.min(i + 1, c.points.length - 1);
    return THREE.MathUtils.lerp(c.pointRadii[Math.min(i, c.points.length - 1)], c.pointRadii[j], smooth(p - i));
  }
  return c.closed ? c.radius : THREE.MathUtils.lerp(c.radius, c.tipRadius ?? c.radius, t);
}

// Every frame belongs to the same projected sample as its section. Three's
// computeFrenetFrames samples tangents by arc length, which is a different
// parameter from getPoint(t) and pinches unequal spline spans in the preview.
export function sectionFrames(centers, normals, closed, alignSurface, tangentReach = null) {
  const count = centers.length, tangents = [], axes = [], rotation = new THREE.Quaternion();
  // A scan's sub-section texture must not turn an entire ring. Measure its
  // direction across a physical neighbourhood, without moving the guide or
  // reducing the requested width/height. Arc distance avoids bias from knots
  // clustered near one end of an otherwise long spline span.
  const along = (index, direction, reach) => {
    let previous = centers[index], remaining = reach;
    for (let step = 1; step < count; step++) {
      const nextIndex = index + direction * step;
      if (!closed && (nextIndex < 0 || nextIndex >= count)) return previous;
      const next = centers[(nextIndex + count) % count], distance = previous.distanceTo(next);
      if (distance >= remaining) return previous.clone().lerp(next, remaining / distance);
      remaining -= distance; previous = next;
    }
    return previous;
  };
  for (let i = 0; i < count; i++) {
    const before = tangentReach ? along(i, -1, tangentReach[i]) : centers[closed ? (i + count - 1) % count : Math.max(0, i - 1)];
    const after = tangentReach ? along(i, 1, tangentReach[i]) : centers[closed ? (i + 1) % count : Math.min(count - 1, i + 1)];
    const tangent = after.clone().sub(before);
    if (tangent.lengthSq() < 1e-12) tangent.copy(after).sub(centers[i]);
    if (tangent.lengthSq() < 1e-12) tangent.copy(centers[i]).sub(before);
    if (tangent.lengthSq() < 1e-12) throw new Error('Separa los puntos de la curva para definir su dirección.');
    tangents.push(tangent.normalize());
  }
  for (let i = 0; i < count; i++) {
    const tangent = tangents[i], transported = i ? axes[i - 1].clone().applyQuaternion(rotation.setFromUnitVectors(tangents[i - 1], tangent)) : null;
    const axis = alignSurface || !i ? normals[i].clone() : transported.clone();
    axis.addScaledVector(tangent, -axis.dot(tangent));
    if (axis.lengthSq() < 1e-12 && transported) axis.copy(transported).addScaledVector(tangent, -transported.dot(tangent));
    if (axis.lengthSq() < 1e-12) {
      axis.set(0, 0, 1).addScaledVector(tangent, -tangent.z);
      if (axis.lengthSq() < 1e-12) axis.set(0, 1, 0).addScaledVector(tangent, -tangent.y);
    }
    axis.normalize();
    // The sign of a section axis is arbitrary. Keep its transported sign so
    // noisy supporting normals cannot turn adjacent oval rings inside out.
    if (transported && axis.dot(transported) < 0) axis.negate();
    if(alignSurface&&transported){const angle=transported.angleTo(axis);if(angle>Math.PI/12){const turn=Math.sign(tangent.dot(transported.clone().cross(axis)));axis.copy(transported).applyAxisAngle(tangent,turn*Math.PI/12);}axis.normalize();}
    axes.push(axis);
  }
  if (closed && !alignSurface) {
    const seam = axes.at(-1).clone().applyQuaternion(rotation.setFromUnitVectors(tangents.at(-1), tangents[0]));
    const correction = Math.atan2(tangents[0].dot(seam.clone().cross(axes[0])), seam.dot(axes[0]));
    axes.forEach((axis, i) => axis.applyAxisAngle(tangents[i], correction * i / count));
  }
  return axes.map((normal, i) => ({normal, binormal: tangents[i].clone().cross(normal).normalize(), tangent: tangents[i]}));
}

function tubeControlData(c, project, closed) {
  const elevation = elevationOf(c), normals = [];
  const points = c.points.map(point => {
    const raw = v(point), center = project(raw.clone(), elevation);
    normals.push(project(raw, elevation + 1).sub(center).normalize());
    return center;
  });
  const base=points.length===2?new THREE.LineCurve3(...points):new THREE.CatmullRomCurve3(points,closed,'centripetal');
  if(!c.routeSpans||!Object.keys(c.routeSpans).length)return {points,normals,curve:base};
  const spans=Object.fromEntries(Object.entries(c.routeSpans).map(([index,controls])=>[index,new THREE.CatmullRomCurve3(controls.map(v),false,'centripetal')]));
  const curve=new THREE.Curve();curve.getPoint=(t,target=new THREE.Vector3())=>{const at=THREE.MathUtils.clamp(t,0,1)*(points.length-1),index=Math.min(points.length-2,Math.floor(at));return spans[index]?spans[index].getPoint((1+at-index)/3,target):base.getPoint(t,target);};
  return {points,normals,curve};
}

/** The visible guide and the tube must use this same control-bound path. */
export function tubeSpline(c, project = p => p.clone()) {
  c = normalizeHook(c);
  const base=tubeControlData(c, project, Boolean(c.closed) && c.points.length > 2).curve;if(c.free||c.type==='cuele')return base;const fitted=new THREE.Curve();fitted.getPoint=(t,target=new THREE.Vector3())=>target.copy(project(base.getPoint(t),elevationOf(c)));return fitted;
}

function curveSections(c, project, closed) {
  const elevation = elevationOf(c);
  // Project the continuous path as well as its controls, so interpolation
  // cannot bury the centerline inside a convex tooth. Frames follow the same
  // samples and limit abrupt roll between neighbouring oval sections.
  const directed = (c.profile === 'ramp' || c.type === 'terminacion') && typeof project.directed === 'function';
  const anchored = directed || c.profile !== 'ramp' && c.type !== 'terminacion';
  const controls = anchored ? tubeControlData(c, project, closed) : null;
  const points = controls?.points ?? c.points.map(v), anchorNormals = controls?.normals;
  const curve = controls?.curve ?? (points.length === 2 ? new THREE.LineCurve3(...points) : new THREE.CatmullRomCurve3(points, closed, 'centripetal'));
  const n = c.type === 'cuele' && !closed ? 0 : Math.min(480, Math.max(24, Math.ceil(curve.getLength() * 3))), centers = [], normals = [], parameters = [];
  const surfaceTube = !c.free && c.type !== 'cuele' && c.profile !== 'ramp' && c.type !== 'terminacion';
  const samples = c.type === 'cuele' && !closed
    ? sprueSamplingParameters(c, curve, t => Math.max(curveDimensionAt(c,'width',t),curveDimensionAt(c,'height',t)) / 2)
    : Array.from({length:closed?n:n+1}, (_,i) => surfaceTube ? curve.getUtoTmapping(i/n) : i/n);
  if(surfaceTube){for(let i=0;i<(closed?points.length:points.length-1);i++)samples.push(i/(closed?points.length:points.length-1));samples.sort((a,b)=>a-b);}
  for (const t of samples) {
    const point = curve.getPoint(t);
    const span=t*(closed?points.length:points.length-1),a=Math.min(Math.floor(span),points.length-1),b=(a+1)%points.length;
    const guide=directed?anchorNormals[a].clone().lerp(anchorNormals[b],smooth(span-Math.floor(span))).normalize():null;
    const fit=(p,o)=>directed?project.directed(p,o,guide):project(p,o);
    const center = c.free||c.type==='cuele' ? point : fit(point.clone(), elevation);
    if (centers.length && centers.at(-1).distanceToSquared(center) < 1e-12) continue;
    centers.push(center); parameters.push(t);
    if (anchored&&(c.free||c.type==='cuele')) {
      const span = t * (closed ? points.length : points.length - 1), a = Math.min(Math.floor(span), points.length - 1), b = (a + 1) % points.length;
      const normal = anchorNormals[a].clone().lerp(anchorNormals[b], smooth(span - Math.floor(span)));
      normals.push(normal.lengthSq() > 1e-12 ? normal.normalize() : anchorNormals[a].clone());
    } else normals.push(fit(point, elevation + 1).sub(center).normalize());
  }
  if (closed && centers.length > 1 && centers[0].distanceToSquared(centers.at(-1)) < 1e-12) {centers.pop(); normals.pop(); parameters.pop();}
  if (centers.length < (closed ? 3 : 2)) throw new Error('La proyección concentra la curva en un punto. Separa sus puntos.');
  const tangentReach = surfaceTube ? parameters.map(t=>Math.max(.35, Math.min(1.5, Math.max(curveDimensionAt(c,'width',t),curveDimensionAt(c,'height',t))*.5))) : null;
  return {centers, parameters, frames: sectionFrames(centers, normals, closed, (c.profile || 'round') !== 'round' || !!c.pointWidths || !!c.pointHeights, tangentReach)};
}

export function tubeGeometry(c, project = p => p.clone(), options = {}) {
  c = normalizeHook(c);
  elevationOf(c);
  if (c.points.length < 2) return null;
  if (c.profile === 'ramp' || c.type === 'terminacion') return terminationGeometry(c, project, options);
  const closed = Boolean(c.closed) && c.points.length > 2;
  const sides = c.type === 'cuele' ? sprueRadialSegments(Math.max(...c.points.map((_, i) => Math.max(curveDimensionAt(c,'width',i/(c.points.length-1)),curveDimensionAt(c,'height',i/(c.points.length-1))) / 2))) : c.segments ?? 32;
  if(!Number.isInteger(sides)||sides<8||sides>64)throw new RangeError('Segmentos: usa un entero entre 8 y 64.');
  const {centers, frames, parameters} = curveSections(c, project, closed);
  const verts = [], faces = [], rings = [];
  function addRing(center, normal, binormal, parameter, capScale = 1) {
    const ring = [], width = curveDimensionAt(c, 'width', parameter), height = curveDimensionAt(c, 'height', parameter);
    for (let j = 0; j < sides; j++) {
      const a = j * 2 * Math.PI / sides, pear = c.profile === 'pear' ? 1 - .35 * Math.max(Math.sin(a), 0) : 1;
      const x = Math.cos(a) * width * .5 * pear * capScale;
      const y = Math.sin(a) * height * .5 * capScale;
      const p = center.clone().addScaledVector(binormal, x).addScaledVector(normal, y);
      ring.push(verts.length / 3); verts.push(...p);
    }
    return ring;
  }
  for (let i = 0; i < centers.length; i++) {
    const {normal, binormal} = frames[i];
    rings.push({ ids: addRing(centers[i], normal, binormal, parameters[i]), normal, binormal });
  }
  const connect = (a, b, reverse = false) => { for (let j = 0; j < sides; j++) { const k = (j + 1) % sides; if (reverse) faces.push(a[j], b[k], b[j], a[j], a[k], b[k]); else faces.push(a[j], b[j], b[k], a[j], b[k], a[k]); } };
  for (let i = 0; i < (closed ? rings.length : rings.length - 1); i++) connect(rings[i].ids, rings[(i + 1) % rings.length].ids);
  if (!closed) for (const end of [0, 1]) {
    const at = end ? centers.length - 1 : 0, frame = rings[at], axis = frames[at].tangent.clone().multiplyScalar(end ? 1 : -1);
    let previous = frame.ids;
    const capLength = Math.min(curveDimensionAt(c, 'width', end), curveDimensionAt(c, 'height', end)) * .5;
    for (let k = 1; k <= 5; k++) {
      const a = k / 6 * Math.PI / 2, center = centers[at].clone().addScaledVector(axis, Math.sin(a) * capLength), next = addRing(center, frame.normal, frame.binormal, end, Math.cos(a));
      connect(previous, next, !end); previous = next;
    }
    const pole = verts.length / 3; verts.push(...centers[at].clone().addScaledVector(axis, capLength));
    for (let j = 0; j < sides; j++) end ? faces.push(previous[j], pole, previous[(j + 1) % sides]) : faces.push(previous[j], previous[(j + 1) % sides], pole);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3)); g.setIndex(faces); g.computeVertexNormals();
  g.userData.tube = {rings: centers.length, sides, centers: centers.map(p => p.toArray()), parameters, projection:c.free||c.type==='cuele'?'free':'surface'};
  return g;
}

export function terminationGeometry(c, project = p => p.clone(), options = {}) {
  const width = c.width ?? 1.6, height = c.height ?? .8;
  if (![width, height].every(value => Number.isFinite(value) && value >= .2 && value <= 10)) throw new RangeError('Ancho y alto: introduce valores entre 0.2 y 10 mm.');
  // Internal exact-union retry: deepen only the buried base, never its visible
  // profile. This is not a saved design parameter or a change to normal previews.
  const extraEmbedMm=options.extraEmbedMm??0;
  if(!Number.isFinite(extraEmbedMm)||extraEmbedMm<0||extraEmbedMm>.01)throw new RangeError('La profundidad adicional de unión debe estar entre 0 y 0.01 mm.');
  const closed = Boolean(c.closed) && c.points.length > 2;
  const {centers, frames, parameters} = curveSections({...c, profile:'ramp'}, project, closed);
  const area = centers.reduce((sum, a, i) => {const b = centers[(i + 1) % centers.length]; return sum + a.x * b.y - b.x * a.y;}, 0);
  // tangent × normal points right: outside a counter-clockwise contour.
  const side = (closed && area < 0 ? -1 : 1) * (c.flip ? -1 : 1), embed = .08;
  const distances = [0];
  for (let i = 1; i < centers.length; i++) distances.push(distances.at(-1) + centers[i].distanceTo(centers[i-1]));
  const endRamp = closed ? 0 : Math.min(Math.max(width, height*2), distances.at(-1)*.45);
  const columns = 13, sides = columns*2, vertices = [], indices = [];
  const requestedWidths=parameters.map(parameter=>c.pointWidths?curveDimensionAt(c,'width',parameter):width*radiusAt({...c,radius:c.radius??.4},parameter)/(c.radius??.4));
  const effectiveWidths=finishRibbonWidths(centers,frames,requestedWidths,side,{closed,project,free:c.free});
  for (let i = 0; i < centers.length; i++) {
    const scale = radiusAt({...c, radius:c.radius ?? .4}, parameters[i]) / (c.radius ?? .4);
    const fade = closed ? 1 : smooth(Math.min(distances[i], distances.at(-1)-distances[i])/Math.max(endRamp, 1e-9));
    const localWidth = effectiveWidths[i];
    const localHeight = c.pointHeights ? curveDimensionAt(c,'height',parameters[i]) : height*scale;
    const top = [], bottom = [];
    for(let j=0;j<columns;j++) {
      const t=j/(columns-1), raw=centers[i].clone().addScaledVector(frames[i].binormal,side*localWidth*t);
      let anchor=raw, axis=frames[i].normal;
      if(!c.free) {
        const fit=(p,o)=>project.directed?project.directed(p,o,frames[i].normal):project(p,o);
        anchor=fit(raw.clone(),0); axis=fit(raw.clone(),1).sub(anchor);
        if(axis.lengthSq()<1e-12)axis=frames[i].normal.clone();else axis.normalize();
        if(axis.dot(frames[i].normal)<=0)throw new Error('La terminación cruza un borde o una ventana. Acerca sus puntos a la estructura.');
        anchor.addScaledVector(axis,elevationOf(c)*fade);
      }
      const sink=embed*.25*Math.max(scale,.25);
      top.push(anchor.clone().addScaledVector(axis,(localHeight+sink)*(1-smooth(t))*fade-sink));
      bottom.push(anchor.clone().addScaledVector(axis,-embed*Math.max(scale,.25)-Math.min(extraEmbedMm,extraEmbedMm*Math.max(scale,.25))));
    }
    for(const point of [...top,...bottom.reverse()])vertices.push(...point);
  }
  for (let i = 0; i < (closed ? centers.length : centers.length - 1); i++) for (let j = 0; j < sides; j++) {
    const a = i * sides + j, b = i * sides + (j + 1) % sides, d = ((i + 1) % centers.length) * sides + j, e = ((i + 1) % centers.length) * sides + (j + 1) % sides;
    indices.push(a, b, e, a, e, d);
  }
  if (!closed) {
    const end = (centers.length - 1) * sides;
    for(let j=0;j<columns-1;j++) {
      const a=j,b=j+1,c=sides-2-j,d=sides-1-j;
      indices.push(a,d,c,a,c,b,end+a,end+b,end+c,end+a,end+c,end+d);
    }
  }
  // Orient both the closed shell and end caps consistently outward.
  if (side < 0) for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3)); g.setIndex(indices); g.computeVertexNormals();
  const adaptedSections=effectiveWidths.filter((effective,i)=>effective<requestedWidths[i]-.005).length;
  g.userData.termination = {width, height, flip:Boolean(c.flip), embed, endRamp, rings:centers.length, sides, profile:'ramp',effectiveWidthMin:Math.min(...effectiveWidths),widthAdapted:adaptedSections>0,adaptedSections};
  return g;
}

function palatalSegmentsIntersect(a,b,c,d){
  if(Math.max(a[0],b[0])<Math.min(c[0],d[0])-1e-9||Math.max(c[0],d[0])<Math.min(a[0],b[0])-1e-9||Math.max(a[1],b[1])<Math.min(c[1],d[1])-1e-9||Math.max(c[1],d[1])<Math.min(a[1],b[1])-1e-9)return false;
  const turn=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const on=(p,a,b)=>Math.abs(turn(a,b,p))<=1e-9*Math.max(1,Math.hypot(b[0]-a[0],b[1]-a[1]))&&p[0]>=Math.min(a[0],b[0])-1e-9&&p[0]<=Math.max(a[0],b[0])+1e-9&&p[1]>=Math.min(a[1],b[1])-1e-9&&p[1]<=Math.max(a[1],b[1])+1e-9;
  const abC=turn(a,b,c),abD=turn(a,b,d),cdA=turn(c,d,a),cdB=turn(c,d,b);
  return abC*abD<0&&cdA*cdB<0||on(c,a,b)||on(d,a,b)||on(a,c,d)||on(b,c,d);
}
function palatalSegmentDistance(a,b,c,d){
  if(palatalSegmentsIntersect(a,b,c,d))return 0;
  const pointSegment=(p,u,v)=>{const dx=v[0]-u[0],dy=v[1]-u[1],t=Math.max(0,Math.min(1,((p[0]-u[0])*dx+(p[1]-u[1])*dy)/(dx*dx+dy*dy)));return Math.hypot(p[0]-u[0]-t*dx,p[1]-u[1]-t*dy);};
  return Math.min(pointSegment(a,c,d),pointSegment(b,c,d),pointSegment(c,a,b),pointSegment(d,a,b));
}
function palatalWindowContours(c,outer){
  let minBarWidthMm=Infinity;
  const minBar=1; // Manufacturing minimum, explicitly rejected below; never move a window silently.
  const requireBar=(a,b,c,d)=>{const width=palatalSegmentDistance(a,b,c,d);minBarWidthMm=Math.min(minBarWidthMm,width);if(width<minBar-1e-6)throw new RangeError(`Barra del palatino ${width.toFixed(3)} mm: necesita al menos ${minBar.toFixed(3)} mm entre ventanas y borde.`);};
  const windows=c.windows||[];if(!Array.isArray(windows)||windows.length>8)throw new RangeError('El palatino admite hasta ocho ventanas.');
  const boundaries=[],outerXY=outer.map(p=>[p.x,p.y]),crossing=palatalSegmentsIntersect;
  for(const window of windows){
    if(!Array.isArray(window.points)||window.points.length<3)throw new RangeError('La ventana necesita al menos tres puntos.');
    const polygon=palatalContour({...window,boundaryMode:window.boundaryMode??c.boundaryMode}).map(p=>[p.x,p.y]);
    if(polygon.length>2000)throw new RangeError('El contorno de ventana es demasiado extenso.');
    const area=polygon.reduce((sum,a,i)=>{const b=polygon[(i+1)%polygon.length];return sum+a[0]*b[1]-b[0]*a[1];},0)/2;
    if(Math.abs(area)<.01)throw new RangeError('La ventana necesita un contorno con superficie.');
    for(let i=0;i<polygon.length;i++){
      const a=polygon[i],b=polygon[(i+1)%polygon.length];
      for(let j=i+2;j<polygon.length;j++){if(i===0&&j===polygon.length-1)continue;if(crossing(a,b,polygon[j],polygon[(j+1)%polygon.length]))throw new RangeError('El contorno de la ventana se cruza.');}
      if(!contourInside(a,outerXY)||contourDistance(a,outerXY)<.02)throw new RangeError('La ventana debe quedar dentro del palatino, separada de su borde.');
      for(let j=0;j<outerXY.length;j++)requireBar(a,b,outerXY[j],outerXY[(j+1)%outerXY.length]);
    }
    for(const previous of boundaries){
      if(polygon.some(point=>contourInside(point,previous)||contourDistance(point,previous)<.02)||previous.some(point=>contourInside(point,polygon)))throw new RangeError('Las ventanas deben quedar separadas, sin cruces ni solapes.');
      for(let i=0;i<polygon.length;i++)for(let j=0;j<previous.length;j++)requireBar(polygon[i],polygon[(i+1)%polygon.length],previous[j],previous[(j+1)%previous.length]);
    }
    boundaries.push(polygon);
  }const result=boundaries.map(polygon=>polygon.map(point=>new THREE.Vector2(...point)));result.minBarWidthMm=minBarWidthMm;return result;
}

export function palatalContour(c){return palatalContour3D(c).map(p=>new THREE.Vector2(p.x,p.y));}
export function palatalContour3D(c){
  const controls=c.points.map(v),result=[];
  if(controls.length>2&&controls[0].distanceTo(controls.at(-1))<1e-5)controls.pop();
  if(controls.length<3)throw new RangeError('El palatino necesita al menos tres puntos de contorno.');
  const linear=c.boundaryMode==='polyline',curve=linear?null:new THREE.CatmullRomCurve3(controls,true,'centripetal');
  for(let i=0;i<controls.length;i++){
    const a=controls[i],b=controls[(i+1)%controls.length];
    if(![a.x,a.y,a.z].every(Number.isFinite)||a.distanceTo(b)<1e-5)throw new RangeError('El contorno del palatino tiene puntos repetidos o inválidos.');
    const steps=Math.max(linear?1:2,Math.ceil(a.distanceTo(b)/.3));
    for(let j=0;j<steps;j++){const p=linear?a.clone().lerp(b,j/steps):curve.getPoint((i+j/steps)/controls.length);result.push(p);}
  }
  if(result.length>12000)throw new Error('El contorno del palatino es demasiado extenso.');
  return result;
}
export function validatePalatalWindows(c){
  const contour=palatalContour(c);
  const xy=contour.map(p=>[p.x,p.y]);
  if(Math.abs(THREE.ShapeUtils.area(contour))<.001)throw new Error('El palatino necesita un contorno con superficie.');
  for(let i=0;i<xy.length;i++)for(let j=i+2;j<xy.length;j++){
    if(i===0&&j===xy.length-1)continue;const a=xy[i],b=xy[(i+1)%xy.length],c=xy[j],d=xy[(j+1)%xy.length];
    if(palatalSegmentsIntersect(a,b,c,d))throw new Error('El contorno del palatino se cruza o se toca a sí mismo.');
  }
  if (!THREE.ShapeUtils.isClockWise(contour)) contour.reverse();
  const windows=palatalWindowContours(c,contour);
  return {contour,windows};
}

const palatalPlans = new Map();
const palatalSurfaces = new WeakMap();
function palatalPlan(c) {
  // Designing a spline only needs its smooth envelope. The final mask is
  // applied to the finished structure, so legacy texture settings never
  // increase preview tessellation or change its dimensions.
  const spacing = c.adaptSurface===false?(c.interactive?2:c.preview?1.4:.8):.8, maxEdge = spacing;
  const key = JSON.stringify([c.points, c.boundaryMode, spacing, (c.windows||[]).map(window=>[window.points,window.boundaryMode])]);
  if (palatalPlans.has(key)) { const plan = palatalPlans.get(key); palatalPlans.delete(key); palatalPlans.set(key, plan); return plan; }
  const {contour,windows}=validatePalatalWindows(c),boundaries=[contour,...windows];
  // Linear mask edges are sampled for projection/outline display. Feeding all
  // almost-collinear samples to Earcut can create microscopic slivers whose
  // vertices collapse together in float32. Triangulate the same straight edge
  // using its endpoints; conforming surface refinement adds useful samples.
  const rings=boundaries.map(ring=>ring.filter((p,i)=>{
    const a=ring[(i+ring.length-1)%ring.length],b=ring[(i+1)%ring.length],dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);
    return length<1e-10||Math.abs((p.x-a.x)*dy-(p.y-a.y)*dx)>1e-9*length||(p.x-a.x)*dx+(p.y-a.y)*dy<0||(p.x-b.x)*dx+(p.y-b.y)*dy>0;
  }));
  let points = rings.flat().map(p => [p.x, p.y]), triangles = THREE.ShapeUtils.triangulateShape(rings[0],rings.slice(1));
  for (let pass = 0; pass < 10; pass++) {
    const mids = new Map(), refined = [], edgeKey=(a,b)=>a<b?`${a}:${b}`:`${b}:${a}`;
    for (const tri of triangles) for (let j=0;j<3;j++) {const a=tri[j],b=tri[(j+1)%3],key=edgeKey(a,b);if(!mids.has(key)&&Math.hypot(points[a][0]-points[b][0],points[a][1]-points[b][1])>maxEdge){mids.set(key,points.length);points.push([(points[a][0]+points[b][0])/2,(points[a][1]+points[b][1])/2]);}}
    if (!mids.size) break;
    if (triangles.length > 150000) break;
    for (const tri of triangles) {
      const [a,b,c]=tri,m=[mids.get(edgeKey(a,b)),mids.get(edgeKey(b,c)),mids.get(edgeKey(c,a))],count=m.filter(x=>x!==undefined).length;
      if(!count){refined.push(tri);continue;}
      if(count===3){const [ab,bc,ca]=m;refined.push([a,ab,ca],[ab,b,bc],[ca,bc,c],[ab,bc,ca]);continue;}
      if(count===1){const j=m.findIndex(x=>x!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],mid=m[j];refined.push([x,mid,z],[mid,y,z]);continue;}
      const j=m.findIndex((_,i)=>m[i]!==undefined&&m[(i+1)%3]!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],xy=m[j],yz=m[(j+1)%3];refined.push([x,xy,yz],[x,yz,z],[xy,y,yz]);
    }
    triangles=improveTriangles(points,refined);
  }
  ({points,triangles}=weldPlanarTriangles(points,triangles));
  const distance = p => { let best = Infinity,gradient=[0,0]; for(const contour of boundaries)for (let i = 0; i < contour.length; i++) { const a = contour[i], b = contour[(i + 1) % contour.length], dx = b.x - a.x, dy = b.y - a.y, t = THREE.MathUtils.clamp(((p[0] - a.x) * dx + (p[1] - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1), ex = p[0] - a.x - dx * t, ey = p[1] - a.y - dy * t,squared=ex*ex+ey*ey;if(squared<best){best=squared;gradient=[ex,ey];} } const d=Math.sqrt(best);return {distance:d,gradient:d>1e-10?gradient.map(value=>value/d):[0,0]}; };
  const edgeCounts = new Map(), edgeKey = (a,b) => a<b?`${a}:${b}`:`${b}:${a}`;
  for(const triangle of triangles)for(let j=0;j<3;j++){const key=edgeKey(triangle[j],triangle[(j+1)%3]);edgeCounts.set(key,(edgeCounts.get(key)||0)+1);}
  const boundary = new Set();
  for(const [key,count] of edgeCounts)if(count===1)for(const vertex of key.split(':'))boundary.add(Number(vertex));
  const interiorMids = new Map();
  for(const [key,count] of edgeCounts){const [a,b]=key.split(':').map(Number);if(count===2&&boundary.has(a)&&boundary.has(b)){interiorMids.set(key,points.length);points.push([(points[a][0]+points[b][0])/2,(points[a][1]+points[b][1])/2]);}}
  const interiorSplit=[];
  for(const tri of triangles){
    const [a,b,c]=tri,m=[interiorMids.get(edgeKey(a,b)),interiorMids.get(edgeKey(b,c)),interiorMids.get(edgeKey(c,a))],count=m.filter(x=>x!==undefined).length;
    if(!count){interiorSplit.push(tri);continue;}
    if(count===3){const[ab,bc,ca]=m;interiorSplit.push([a,ab,ca],[ab,b,bc],[ca,bc,c],[ab,bc,ca]);continue;}
    if(count===1){const j=m.findIndex(x=>x!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],mid=m[j];interiorSplit.push([x,mid,z],[mid,y,z]);continue;}
    const j=m.findIndex((_,i)=>m[i]!==undefined&&m[(i+1)%3]!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],xy=m[j],yz=m[(j+1)%3];interiorSplit.push([x,xy,yz],[x,yz,z],[xy,y,yz]);
  }
  triangles=interiorSplit;
  // A boundary-only ear would collapse into two coincident triangles when the
  // upper edge meets the model. Give it one interior sample before welding.
  const filled = [];
  for(const triangle of triangles){if(triangle.every(index=>boundary.has(index))){const middle=points.length;points.push([triangle.reduce((sum,index)=>sum+points[index][0],0)/3,triangle.reduce((sum,index)=>sum+points[index][1],0)/3]);for(let j=0;j<3;j++)filled.push([triangle[j],triangle[(j+1)%3],middle]);}else filled.push(triangle);}
  triangles = filled;
  const fields=points.map((point,index)=>boundary.has(index)?{distance:0,gradient:[0,0]}:distance(point)),distances=fields.map(field=>field.distance),gradients=fields.map(field=>field.gradient);
  const plan = { points, triangles, distances, gradients, boundary, distanceAt:distance, interiorReach: distances.reduce((largest, value) => Math.max(largest, value), 0) };
  palatalPlans.set(key, plan);
  while (palatalPlans.size > 4 || (palatalPlans.size > 1 && [...palatalPlans.values()].reduce((sum, item) => sum + item.points.length, 0) > 250000)) palatalPlans.delete(palatalPlans.keys().next().value);
  return plan;
}

export function palatalGeometry(c, projectZ) {
  const elevation = elevationOf(c);
  if (c.points.length < 3) return null;
  const base=palatalPlan(c);
  const profile=palatalThicknessProfile(c,base.interiorReach);
  const {thickness,reinforcement,taperWidth,edgeRamp,edgeThickness,effectiveTaper,effectiveEdgeRamp}=profile;
  const weldedRim=edgeThickness===0,skinKey=JSON.stringify([thickness,reinforcement,taperWidth,edgeRamp,edgeThickness]);
  const skinHeight=(p,boundary)=>profile.height(boundary?0:base.distanceAt(p).distance);
  let cache=palatalSurfaces.get(base);if(!cache){cache=new WeakMap();palatalSurfaces.set(base,cache);}
  let variants=cache.get(projectZ);if(!variants){variants=new Map();cache.set(projectZ,variants);}
  let fitted=c.adaptSurface===false?{...base,heights:base.points.map(p=>projectZ(...p))}:variants.get(skinKey);
  if(!fitted&&c.adaptSurface!==false)for(const candidate of variants.values()){
    const tested=candidate.testedSkin;
    if(tested&&tested.edgeRamp===edgeRamp&&tested.edgeThickness===edgeThickness&&tested.taperWidth===taperWidth&&tested.thickness<=thickness&&tested.reinforcement<=reinforcement){fitted=candidate;break;}
  }
  if(!fitted){
    fitted=refinePalatalSurface(base,projectZ,{skinHeight});
    const fields=fitted.points.map((p,i)=>fitted.boundary.has(i)?{distance:0,gradient:[0,0]}:base.distanceAt(p));
    fitted.distances=fields.map(f=>f.distance);fitted.gradients=fields.map(f=>f.gradient);
    fitted.interiorReach=base.interiorReach;fitted.testedSkin={thickness,reinforcement,taperWidth,edgeRamp,edgeThickness};variants.set(skinKey,fitted);while(variants.size>2)variants.delete(variants.keys().next().value);
  }
  const {points,triangles,distances,gradients,boundary}=fitted;
  // Follow the support locally: a global horizontal rim would add the entire
  // support height difference to the low side, overriding the chosen thickness.
  // A narrow connector cannot accommodate the requested edge ramp. Shorten
  // that ramp to its available interior so the specified reinforcement is
  // still reached at the center, rather than silently reducing its thickness.
  const vertices = [], values = [], topIndices = [], heights = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i], z = fitted.heights[i] + elevation;
    let height = profile.height(distances[i]);
    if(c.type==='placa'&&projectZ.normal){
      const alignment=projectZ.normal(...p).z;
      if(alignment<Math.cos(Math.PI/6))throw Object.assign(new Error(`Grosor perpendicular ${(height*alignment).toFixed(3)} mm menor que ${profile.edgeThickness.toFixed(3)} mm; requiere parche por normales.`),{code:'palatal_projection_requires_patch'});
      height/=alignment; // Preserve the requested perpendicular profile.
    }
    // Keep the first interior sample representable after float32 storage;
    // only the actual boundary is shared. Ten nanometres is below mesh scale.
    if(weldedRim && !boundary.has(i))height=Math.max(height,1e-5);
    vertices.push(p[0],p[1],z); heights.push(height); values.push(height);
  }
  for(let i=0;i<points.length;i++){
    if(weldedRim && boundary.has(i)){topIndices.push(i);continue;}
    topIndices.push(vertices.length/3); vertices.push(points[i][0],points[i][1],vertices[i*3+2]+heights[i]);values.push(heights[i]);
  }
  const indices = [], edges = new Map();
  for (let [a, b, c] of triangles) { const pa = points[a], pb = points[b], pc = points[c]; if ((pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]) < 0) [b, c] = [c, b]; indices.push(c, b, a, topIndices[a], topIndices[b], topIndices[c]); for (const [u, w] of [[a, b], [b, c], [c, a]]) { const key = u < w ? `${u}:${w}` : `${w}:${u}`; const edge = edges.get(key); if (edge) edge.count++; else edges.set(key, { a: u, b: w, count: 1 }); } }
  if (!weldedRim) for (const { a, b, count } of edges.values()) if (count === 1) indices.push(a, b, topIndices[b], a, topIndices[b], topIndices[a]);
  const positions=new Float32Array(vertices);validatePalatalSolid(positions,indices);
  // Report the actual local Z section of the generated float32 geometry.
  for(let i=0;i<points.length;i++)values[i]=values[topIndices[i]]=(positions[topIndices[i]*3+2]-positions[i*3+2])*(c.type==='placa'&&projectZ.normal?projectZ.normal(...points[i]).z:1);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(positions, 3)); g.setAttribute('pprThickness', new THREE.Float32BufferAttribute(values, 1)); g.setIndex(indices); g.computeVertexNormals();
  if(c.type==='cera'&&(edgeRamp||projectZ.normal)){
    // Earcut's long thin fans are refined for shape, but their uneven face
    // weights must not create spokes in the specular reflection. Shade the
    // known smooth height field analytically, without adding triangles or
    // sampling the supporting model again during every control-point move.
    const baseNormals=new Float64Array(points.length*3),normals=new Float32Array(g.attributes.normal.array);
    if(projectZ.normal){
      if(!fitted.normals)fitted.normals=points.map(p=>projectZ.normal(...p).toArray());
      fitted.normals.forEach((n,i)=>baseNormals.set(n,i*3));
    }
    else for(const[a,b,c]of triangles){
      const ab=[vertices[b*3]-vertices[a*3],vertices[b*3+1]-vertices[a*3+1],vertices[b*3+2]-vertices[a*3+2]],ac=[vertices[c*3]-vertices[a*3],vertices[c*3+1]-vertices[a*3+1],vertices[c*3+2]-vertices[a*3+2]];
      let nx=ab[1]*ac[2]-ab[2]*ac[1],ny=ab[2]*ac[0]-ab[0]*ac[2],nz=ab[0]*ac[1]-ab[1]*ac[0];if(nz<0){nx=-nx;ny=-ny;nz=-nz;}
      for(const index of[a,b,c]){baseNormals[index*3]+=nx;baseNormals[index*3+1]+=ny;baseNormals[index*3+2]+=nz;}
    }
    for(let i=0;i<points.length;i++){
      // Keep the closed side wall's normal contribution at a positive rim.
      if(!weldedRim&&boundary.has(i))continue;
      let nx=baseNormals[i*3],ny=baseNormals[i*3+1],nz=baseNormals[i*3+2],length=Math.hypot(nx,ny,nz);if(length<1e-15){nx=0;ny=0;nz=1;length=1;}nx/=length;ny/=length;nz/=length;
      normals[i*3]=-nx;normals[i*3+1]=-ny;normals[i*3+2]=-nz;
      const slope=profile.slope(distances[i]),[dx,dy]=gradients[i],tx=nx-nz*slope*dx,ty=ny-nz*slope*dy,tl=Math.hypot(tx,ty,nz)||1,index=topIndices[i];
      normals[index*3]=tx/tl;normals[index*3+1]=ty/tl;normals[index*3+2]=nz/tl;
    }
    g.setAttribute('normal',new THREE.BufferAttribute(normals,3));
  }
  g.userData.palatal = {thickness, reinforcement, taperWidth, effectiveTaperWidth: effectiveTaper, edgeRamp, edgeThickness, effectiveEdgeRamp, baseVertices:points.length, topIndices, boundaryIndices:[...boundary],rimPlaneZ:null,windows:(c.windows||[]).length,minBarWidthMm:validatePalatalWindows(c).windows.minBarWidthMm};
  return g;
}

export function attachmentGeometry(c) {
  let g;
  if(c.shape==='rectangular')g=rectangularPivotGeometry(c);
  else if (c.shape === 'y' || c.shape === 'v') {
    const joint=c.shape==='v'?[0,0,-c.height/2]:[0,0,0];
    const endpoints=[[-c.branchLength*.65,0,c.height/2],[c.branchLength*.65,0,c.height/2]];
    if(c.shape==='y')endpoints.push([0,0,-c.height/2]);
    const pieces = endpoints.map(endpoint => tubeGeometry({ points:[joint,endpoint], radius: c.radius, tipRadius: c.radius, profile: 'round' }));
    const rawCenter=new THREE.SphereGeometry(c.radius*1.12,24,12);rawCenter.deleteAttribute('uv');const center=mergeVertices(rawCenter);rawCenter.dispose();center.translate(...joint);pieces.push(center);
    g = mergeGeometries(pieces); pieces.forEach(p => p.dispose());
  } else if(c.shape==='stacked') {
    const radius=c.radius??1,height=c.height??4,levels=c.levels??3,discRadius=c.discRadius??1.5,discHeight=Math.min(c.discHeight??.5,height/(levels*1.5));
    const body=new THREE.CylinderGeometry(radius,radius,height,32,1,false);body.rotateX(Math.PI/2);
    const pieces=[body];
    for(let i=0;i<levels;i++){const disc=new THREE.CylinderGeometry(discRadius,discRadius,discHeight,32,1,false);disc.rotateX(Math.PI/2);disc.translate(0,0,-height/2+discHeight/2+(height-discHeight)*i/(levels-1));pieces.push(disc);}
    g=mergeGeometries(pieces);pieces.forEach(piece=>piece.dispose());
  } else { g = new THREE.CylinderGeometry(c.radius, c.radius, c.height, 32, 1, false); g.rotateX(Math.PI / 2); }
  const matrix = new THREE.Matrix4().compose(v(c.points[0]), new THREE.Quaternion().setFromEuler(new THREE.Euler(...(c.rotation || [0, 0, 0]).map(THREE.MathUtils.degToRad), 'XYZ')), v(c.scale || [1, 1, 1]));
  g.applyMatrix4(matrix); g.computeVertexNormals(); return g;
}

function contourInside([x,y],polygon){let hit=false;for(let i=0;i<polygon.length;i++){const a=polygon[i],b=polygon[(i+1)%polygon.length];if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])hit=!hit;}return hit;}
function contourDistance(p,polygon){let distance=Infinity;for(let i=0;i<polygon.length;i++){const a=polygon[i],b=polygon[(i+1)%polygon.length],dx=b[0]-a[0],dy=b[1]-a[1],t=THREE.MathUtils.clamp(((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy||1),0,1);distance=Math.min(distance,Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy));}return distance;}
const waxFootprints=new Map();
function waxPolygon(contour){
  const key=JSON.stringify(contour.points);let polygon=waxFootprints.get(key);
  if(!polygon){
    const points=contour.points.map(v),spline=new THREE.CatmullRomCurve3(points,true,'centripetal');polygon=[];
    // Same per-span samples as Blender's catmull_rom(..., .3, True).
    for(let i=0;i<points.length;i++){const steps=Math.max(2,Math.ceil(points[i].distanceTo(points[(i+1)%points.length])/.3));for(let j=0;j<steps;j++){const p=spline.getPoint((i+j/steps)/points.length);polygon.push([p.x,p.y]);}}
    waxFootprints.set(key,polygon);while(waxFootprints.size>32)waxFootprints.delete(waxFootprints.keys().next().value);
  }return polygon;
}
export function waxContainsXY(point,contours){
  for(const contour of contours||[]){
    if(contour.points.length<3)continue;
    const polygon=waxPolygon(contour);
    if(contourInside(Array.isArray(point)?point:[point.x,point.y],polygon))return true;
  }return false;
}
export function waxProjectionWeight(point,contours){
  const p=Array.isArray(point)?point:[point.x,point.y];let weight=0;
  for(const contour of contours||[]){
    if(contour.points.length<3)continue;const polygon=waxPolygon(contour);
    if(!contourInside(p,polygon))continue;
    const transition=Math.max(.4,Math.min(1.5,(contour.edgeRamp??.5)+.2));
    weight=Math.max(weight,smooth(contourDistance(p,polygon)/transition));
  }return weight;
}
function planarSpline(c,closed){
  const points=c.points.map(p=>new THREE.Vector3(p[0],p[1],0));
  if(points.length<(closed?3:2))return null;
  const spline=points.length===2?new THREE.LineCurve3(...points):new THREE.CatmullRomCurve3(points,closed,'centripetal');
  return spline;
}

/** Flat layout controls are sampled first; projecting never changes ring diameters. */
export function retentionCurvePlan(c){
  if(c.type==='retencion_inferior')return lowerRetentionPlan(c);
  const spline=planarSpline(c,true);if(!spline)return null;
  const count=Math.min(2500,Math.max(32,Math.ceil(spline.getLength()/.3))),contour=Array.from({length:count},(_,i)=>{const p=spline.getPoint(i/count);return[p.x,p.y];});
  const orient=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const area=contour.reduce((sum,a,i)=>{const b=contour[(i+1)%contour.length];return sum+a[0]*b[1]-b[0]*a[1];},0)/2;
  if(Math.abs(area)<.01)throw new RangeError('La retención superior necesita un contorno con superficie.');
  for(let i=0;i<contour.length;i++)for(let j=i+2;j<contour.length;j++){if(i===0&&j===contour.length-1)continue;const a=contour[i],b=contour[(i+1)%contour.length],c=contour[j],d=contour[(j+1)%contour.length];if(orient(a,b,c)*orient(a,b,d)<-1e-10&&orient(c,d,a)*orient(c,d,b)<-1e-10)throw new RangeError('El contorno de retención se cruza. Ordena los puntos alrededor del borde.');}
  const radius=(c.cellSize??3.2)/2,width=c.barWidth??.8,border=c.borderWidth??1,rotation=(c.rotation??0)*Math.PI/180,co=Math.cos(rotation),si=Math.sin(rotation),pitch=2*radius+width;
  const local=contour.map(([x,y])=>[co*x+si*y,-si*x+co*y]),xs=local.map(p=>p[0]),ys=local.map(p=>p[1]),minx=Math.min(...xs),maxx=Math.max(...xs),miny=Math.min(...ys),maxy=Math.max(...ys),nx=Math.ceil((maxx-minx)/pitch)+1,ny=Math.ceil((maxy-miny)/pitch)+1;
  if(nx*ny>900)throw new RangeError('Demasiados huecos; aumenta su diámetro o reduce el contorno.');
  let centers=[];
  // Try both grid parities before giving up usable central rows or columns.
  // The winning layout preserves complete holes and the requested border.
  for(const phaseY of [0,.5])for(const phaseX of [0,.5]){
    const candidate=[],x0=Math.ceil(-(maxx-minx)/(2*pitch)-phaseX),x1=Math.floor((maxx-minx)/(2*pitch)-phaseX),y0=Math.ceil(-(maxy-miny)/(2*pitch)-phaseY),y1=Math.floor((maxy-miny)/(2*pitch)-phaseY);
    for(let row=y0;row<=y1;row++)for(let col=x0;col<=x1;col++){
      const x=(minx+maxx)/2+(col+phaseX)*pitch,y=(miny+maxy)/2+(row+phaseY)*pitch,center=[co*x-si*y,si*x+co*y];
      if(contourInside(center,contour)&&contourDistance(center,contour)>=radius+border)candidate.push(center);
    }
    if(candidate.length>centers.length)centers=candidate;
  }
  const segments=c.pattern==='hexagonos'?6:Math.max(24,Math.ceil(2*Math.PI*radius/.3/4)*4),holes=centers.map(center=>Array.from({length:segments},(_,j)=>[center[0]+radius*Math.cos(rotation+2*Math.PI*j/segments),center[1]+radius*Math.sin(rotation+2*Math.PI*j/segments)]));
  return {closed:true,contour,holes,centers,borderWidth:border,cellSize:radius*2};
}

function improvePlanarTriangles(points,triangles){
  const orient=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  // Flip only unconstrained diagonals of strictly convex quadrilaterals. All
  // boundary/hole edges and all vertices remain exact; Z is projected later.
  for(let pass=0;pass<32;pass++){
    const edges=new Map(),changed=new Set();let flips=0;
    for(let f=0;f<triangles.length;f++)for(let j=0;j<3;j++){
      const a=triangles[f][j],b=triangles[f][(j+1)%3],key=a<b?`${a}:${b}`:`${b}:${a}`,prior=edges.get(key);
      if(prior===undefined){edges.set(key,f);continue;}
      if(changed.has(f)||changed.has(prior))continue;
      const c=triangles[f].find(v=>v!==a&&v!==b),d=triangles[prior].find(v=>v!==a&&v!==b);
      if(c===undefined||d===undefined||c===d)continue;
      const A=points[a],B=points[b],C=points[c],D=points[d],side=orient(A,B,C);
      if(side*orient(A,B,D)>=-1e-16||orient(C,D,A)*orient(C,D,B)>=-1e-16)continue;
      const ax=A[0]-D[0],ay=A[1]-D[1],bx=B[0]-D[0],by=B[1]-D[1],cx=C[0]-D[0],cy=C[1]-D[1];
      const det=(ax*ax+ay*ay)*(bx*cy-by*cx)-(bx*bx+by*by)*(ax*cy-ay*cx)+(cx*cx+cy*cy)*(ax*by-ay*bx);
      const scale=Math.max(1,ax*ax+ay*ay,bx*bx+by*by,cx*cx+cy*cy);
      if(det*Math.sign(side)<=1e-12*scale*scale)continue;
      const winding=orient(...triangles[f].map(v=>points[v])),first=[c,d,b],second=[d,c,a];
      if(orient(...first.map(v=>points[v]))*winding<0)first.reverse();
      if(orient(...second.map(v=>points[v]))*winding<0)second.reverse();
      triangles[f]=first;triangles[prior]=second;changed.add(f);changed.add(prior);flips++;
    }
    if(!flips)break;
  }
  return triangles;
}

function refinePlanar(points,input,maxEdge,improve=false){
  let triangles=improve?improvePlanarTriangles(points,input):input;const edgeKey=(a,b)=>a<b?`${a}:${b}`:`${b}:${a}`;
  for(let pass=0;pass<12;pass++){
    const mids=new Map(),next=[];
    for(const tri of triangles)for(let j=0;j<3;j++){const a=tri[j],b=tri[(j+1)%3],key=edgeKey(a,b);if(!mids.has(key)&&Math.hypot(points[a][0]-points[b][0],points[a][1]-points[b][1])>maxEdge){mids.set(key,points.length);points.push([(points[a][0]+points[b][0])/2,(points[a][1]+points[b][1])/2]);}}
    if(!mids.size)break;
    if(points.length>200000)throw new RangeError('Retención demasiado extensa para previsualizar.');
    for(const tri of triangles){const m=tri.map((a,j)=>mids.get(edgeKey(a,tri[(j+1)%3]))),count=m.filter(x=>x!==undefined).length;
      if(!count){next.push(tri);continue;}
      if(count===3){const[a,b,c]=tri,[ab,bc,ca]=m;next.push([a,ab,ca],[ab,b,bc],[ca,bc,c],[ab,bc,ca]);continue;}
      if(count===1){const j=m.findIndex(x=>x!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],mid=m[j];next.push([x,mid,z],[mid,y,z]);continue;}
      const j=m.findIndex((_,i)=>m[i]!==undefined&&m[(i+1)%3]!==undefined),x=tri[j],y=tri[(j+1)%3],z=tri[(j+2)%3],xy=m[j],yz=m[(j+1)%3];next.push([x,xy,yz],[x,yz,z],[xy,y,yz]);
    }triangles=improve?improvePlanarTriangles(points,next):next;
  }return triangles;
}

/** Smooth each skin without averaging a sharp sidewall into its cap.
 * Splits only crease vertices; positions and triangles stay identical. This
 * is display geometry, never the indexed mesh used by a sculpt operation.
 */
export function creaseGeometryNormals(geometry,creaseAngle=Math.PI/3){
  if(!geometry.index){geometry.computeVertexNormals();return geometry;}
  const position=geometry.getAttribute('position'),index=geometry.index.array,vertexCount=position.count,faceCount=index.length/3;
  const heads=new Int32Array(vertexCount).fill(-1),next=new Int32Array(index.length),cross=new Float32Array(index.length),magnitudes=new Float32Array(faceCount);
  for(let f=0;f<faceCount;f++){
    const i=f*3,a=index[i],b=index[i+1],c=index[i+2],ax=position.getX(b)-position.getX(a),ay=position.getY(b)-position.getY(a),az=position.getZ(b)-position.getZ(a),bx=position.getX(c)-position.getX(a),by=position.getY(c)-position.getY(a),bz=position.getZ(c)-position.getZ(a);
    cross[i]=ay*bz-az*by;cross[i+1]=az*bx-ax*bz;cross[i+2]=ax*by-ay*bx;magnitudes[f]=Math.hypot(cross[i],cross[i+1],cross[i+2]);
    for(let j=0;j<3;j++){const corner=i+j,v=index[corner];next[corner]=heads[v];heads[v]=corner;}
  }
  const remapped=new Uint32Array(index),baseNormals=new Float32Array(vertexCount*3),extraSources=[],extraNormals=[],cosine=Math.cos(creaseAngle);
  for(let v=0;v<vertexCount;v++){
    const corners=[];for(let corner=heads[v];corner!==-1;corner=next[corner])corners.push(corner);
    const visited=new Uint8Array(corners.length);let groupNumber=0;
    for(let seed=0;seed<corners.length;seed++){
      if(visited[seed])continue;
      const members=[seed];visited[seed]=1;let nx=0,ny=0,nz=0;
      for(let cursor=0;cursor<members.length;cursor++){
        const member=members[cursor],face=Math.floor(corners[member]/3),at=face*3;nx+=cross[at];ny+=cross[at+1];nz+=cross[at+2];
        for(let candidate=0;candidate<corners.length;candidate++){
          if(visited[candidate])continue;
          const other=Math.floor(corners[candidate]/3),bt=other*3,denominator=magnitudes[face]*magnitudes[other];
          if(denominator>1e-20&&(cross[at]*cross[bt]+cross[at+1]*cross[bt+1]+cross[at+2]*cross[bt+2])/denominator>=cosine-1e-6){visited[candidate]=1;members.push(candidate);}
        }
      }
      const length=Math.hypot(nx,ny,nz)||1;nx/=length;ny/=length;nz/=length;
      const target=groupNumber?vertexCount+extraSources.length:v;
      if(groupNumber){extraSources.push(v);extraNormals.push(nx,ny,nz);}else{baseNormals[v*3]=nx;baseNormals[v*3+1]=ny;baseNormals[v*3+2]=nz;}
      for(const member of members)remapped[corners[member]]=target;
      groupNumber++;
    }
  }
  if(extraSources.length){
    for(const[name,attribute]of Object.entries(geometry.attributes)){
      if(name==='normal')continue;
      const size=attribute.itemSize,values=new attribute.array.constructor((vertexCount+extraSources.length)*size);values.set(attribute.array);
      for(let i=0;i<extraSources.length;i++)for(let j=0;j<size;j++)values[(vertexCount+i)*size+j]=attribute.array[extraSources[i]*size+j];
      geometry.setAttribute(name,new THREE.BufferAttribute(values,size,attribute.normalized));
    }
    geometry.setIndex(new THREE.BufferAttribute(remapped,1));
  }
  const normals=new Float32Array((vertexCount+extraSources.length)*3);normals.set(baseNormals);normals.set(extraNormals,baseNormals.length);geometry.setAttribute('normal',new THREE.BufferAttribute(normals,3));
  return geometry;
}

function extrudedPlanarGeometry(points,triangles,projectZ,thickness,elevation,bottomClearance){
  const vertices=[],indices=[],edges=new Map(),count=points.length,upper=[];
  for(const [x,y]of points){const surface=projectZ(x,y),height=surface+elevation;vertices.push(x,y,bottomClearance?surface+bottomClearance(x,y):height);upper.push(height+thickness);}
  for(let i=0;i<count;i++)vertices.push(vertices[i*3],vertices[i*3+1],upper[i]);
  for(let[a,b,c]of triangles){const pa=points[a],pb=points[b],pc=points[c];if((pb[0]-pa[0])*(pc[1]-pa[1])-(pb[1]-pa[1])*(pc[0]-pa[0])<0)[b,c]=[c,b];indices.push(c,b,a,a+count,b+count,c+count);for(const[u,v]of[[a,b],[b,c],[c,a]]){const key=u<v?`${u}:${v}`:`${v}:${u}`,edge=edges.get(key);if(edge)edge.count++;else edges.set(key,{a:u,b:v,count:1});}}
  for(const{a,b,count:n}of edges.values())if(n===1)indices.push(a,b,b+count,a,b+count,a+count);
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));g.setIndex(indices);return creaseGeometryNormals(g);
}

/** Extend only the lateral foot to the supporting surface. Ring clearances,
 * perforations and the complete top skin retain their requested dimensions. */
function retentionBorderClearance(plan,elevation){
  if(!plan.lateralBorder||!plan.borderContactEdges?.length||elevation===0)return null;
  const width=plan.borderContactWidth,plateau=width*.25;
  const segments=plan.borderContactEdges.map(([a,b])=>({x:a[0],y:a[1],dx:b[0]-a[0],dy:b[1]-a[1],length2:(b[0]-a[0])**2+(b[1]-a[1])**2,minX:Math.min(a[0],b[0])-width,maxX:Math.max(a[0],b[0])+width,minY:Math.min(a[1],b[1])-width,maxY:Math.max(a[1],b[1])+width}));
  return (x,y)=>{
    let distance2=width*width;
    for(const s of segments){
      if(x<s.minX||x>s.maxX||y<s.minY||y>s.maxY)continue;
      const t=s.length2?Math.max(0,Math.min(1,((x-s.x)*s.dx+(y-s.y)*s.dy)/s.length2)):0;
      distance2=Math.min(distance2,(x-s.x-t*s.dx)**2+(y-s.y-t*s.dy)**2);
    }
    const fraction=Math.max(0,Math.min(1,(Math.sqrt(distance2)-plateau)/(width-plateau)));
    return elevation*fraction*fraction*(3-2*fraction);
  };
}

function retentionRingsOnSurface(c,support){
  const tree=support.geometry.boundsTree,world=support.matrixWorld,inverse=world.clone().invert(),nm=new THREE.Matrix3().getNormalMatrix(world),pos=support.geometry.attributes.position,ix=support.geometry.index;
  if(!c.points.length)return null;
  const outer=c.outerRadius??2.4,inner=c.innerRadius??1.4,spacing=c.spacing??2*outer;
  if(![outer,inner,spacing].every(Number.isFinite)||outer<.5||outer>20||inner<.1||outer-inner<.2-1e-8||spacing<.2||spacing>40)throw new RangeError('Dimensiones de retención fuera de rango.');
  const controls=c.points.map(v),curve=controls.length===1?null:controls.length===2?new THREE.LineCurve3(...controls):new THREE.CatmullRomCurve3(controls,false,'centripetal');
  const count=curve?Math.max(2,Math.ceil(curve.getLength()/spacing)+1):1;if(count>100)throw new Error('La retención supera 100 aros.');
  const around=Math.max(48,Math.ceil(2*Math.PI*outer/.35/4)*4),radial=Math.max(3,Math.ceil((outer-inner)/.35));
  const pieces=[],centers=[];
  for(let ring=0;ring<count;ring++){
    const t=count===1?0:ring/(count-1),seed=curve?curve.getPointAt(t):controls[0],h=tree.closestPointToPoint(seed.clone().applyMatrix4(inverse),{}),center=h.point.clone().applyMatrix4(world),f=h.faceIndex*3;
    const a=new THREE.Vector3().fromBufferAttribute(pos,ix.getX(f)),b=new THREE.Vector3().fromBufferAttribute(pos,ix.getX(f+1)),d=new THREE.Vector3().fromBufferAttribute(pos,ix.getX(f+2));
    const normal=b.sub(a).cross(d.sub(a)).applyMatrix3(nm).normalize(),x=curve?curve.getTangentAt(t):new THREE.Vector3(1,0,0);x.addScaledVector(normal,-x.dot(normal));if(x.lengthSq()<1e-10)x.set(Math.abs(normal.x)<.8?1:0,Math.abs(normal.x)<.8?0:1,0).cross(normal);x.normalize();const y=new THREE.Vector3().crossVectors(normal,x).normalize();
    const decode=(u,w,z)=>center.clone().addScaledVector(x,u).addScaledVector(y,w).addScaledVector(normal,z),reach=outer*3,ray=new THREE.Ray();
    const project=(u,w)=>{ray.origin.copy(decode(u,w,reach)).applyMatrix4(inverse);ray.direction.copy(decode(u,w,-reach).applyMatrix4(inverse)).sub(ray.origin);const length=ray.direction.length();ray.direction.normalize();let best=null,error=Infinity;for(const hit of tree.raycast(ray,THREE.DoubleSide,0,length)){const height=hit.point.clone().applyMatrix4(world).sub(center).dot(normal);if(Math.abs(height)<error){error=Math.abs(height);best=height;}}if(best===null){const near=tree.closestPointToPoint(decode(u,w,0).applyMatrix4(inverse),{});if(!near)throw new Error('Un aro sale de Trabajo.');const point=near.point.clone().applyMatrix4(world);if(point.distanceTo(decode(u,w,0))>outer)throw new Error('Un aro sale de Trabajo. Reduce su tamaño.');best=point.sub(center).dot(normal);}return best;};
    const points=[],triangles=[];for(let row=0;row<=radial;row++)for(let j=0;j<around;j++){const r=inner+(outer-inner)*row/radial,angle=j*2*Math.PI/around;points.push([r*Math.cos(angle),r*Math.sin(angle)]);}
    for(let row=0;row<radial;row++)for(let j=0;j<around;j++){const k=(j+1)%around,a=row*around+j,b=(row+1)*around+j,d=row*around+k,e=(row+1)*around+k;triangles.push([a,b,e],[a,e,d]);}
    const g=extrudedPlanarGeometry(points,triangles,project,c.thickness??.8,c.elevation??.8),p=g.attributes.position;
    for(let i=0;i<p.count;i++){const q=decode(p.getX(i),p.getY(i),p.getZ(i));p.setXYZ(i,q.x,q.y,q.z);}g.computeVertexNormals();pieces.push(g);centers.push(center.toArray());
  }
  const geometry=mergeGeometries(pieces);geometry.userData.surfacePieces=pieces.map(g=>({positions:new Float32Array(g.attributes.position.array),indices:new Uint32Array(g.index.array)}));pieces.forEach(g=>g.dispose());geometry.userData.retention={rings:centers,holes:centers.map(p=>[[p[0],p[1]]]),fillInner:false};geometry.userData.retentionFrame={mode:'per-ring-surface'};return geometry;
}

/** Single surface torus uses its saved 3D anchor. Null keeps the existing
 * top-sheet/flat builder exactly, including its discontinuity checks. */
export function torusSurfaceGeometry(c,support,legacyProjectZ){
  if(c.type!=='torus'||c.layout==='flat'||c.points?.length!==1)return null;
  const tree=support?.geometry?.boundsTree;
  if(!tree)throw new Error('Prepara Trabajo para apoyar el torus.');
  support.updateWorldMatrix(true,false);
  const point=v(c.points[0]),inverse=support.matrixWorld.clone().invert();
  const hit=tree.closestPointToPoint(point.clone().applyMatrix4(inverse),{});
  if(!hit||point.distanceTo(hit.point.clone().applyMatrix4(support.matrixWorld))>=.05)return null;
  if(legacyProjectZ){try{if(Math.abs(legacyProjectZ(point.x,point.y)-point.z)<.05)return null;}catch{}}
  return retentionRingsOnSurface(c,support);
}

/** Pick the surface sheet indicated by the saved 3D controls, rather than
 * the topmost roof. Existing single-sheet designs keep their original builder. */
export function retentionSurfaceGeometry(c,support,legacyProjectZ){
  if(c.retentionVersion!==3||c.closed||c.fillInner||(c.pattern??'aros')!=='aros'||(c.borderWidth??0)>0)return retentionCurveGeometry(c,legacyProjectZ);
  const tree=support?.geometry?.boundsTree;
  if(!tree||!c.points?.length)throw new Error('Prepara Trabajo para apoyar la retención.');
  if(legacyProjectZ){let sameSheet=false;try{sameSheet=c.points.every(p=>Math.abs(legacyProjectZ(p[0],p[1])-p[2])<.05);}catch{}if(sameSheet)return retentionCurveGeometry(c,legacyProjectZ);}
  support.updateWorldMatrix(true,false);
  if(legacyProjectZ){const inverse=support.matrixWorld.clone().invert();const anchored=c.points.every(p=>{const point=v(p),hit=tree.closestPointToPoint(point.clone().applyMatrix4(inverse),{});return hit&&point.distanceTo(hit.point.clone().applyMatrix4(support.matrixWorld))<.05;});if(!anchored)return retentionCurveGeometry(c,legacyProjectZ);}
  if(!c.closed&&!c.fillInner&&(c.pattern??'aros')==='aros')return retentionRingsOnSurface(c,support);
  return retentionCurveGeometry(c,legacyProjectZ??(()=>0));
}

export function retentionCurveGeometry(c,projectZ=()=>0){
  // Straight square arrays are built in their own planar frame. Otherwise
  // rotation roundoff turns exactly collinear square sides into tiny ears;
  // subdividing those zero-area ears creates duplicate edges after Float32.
  let frame=null,layout=c;
  if(c.type==='retencion_inferior'&&c.retentionVersion===3&&c.pattern==='cuadrados'&&!c.closed&&c.points.length===2){
    const[a,b]=c.points,dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
    if(length>1e-7){frame={x:a[0],y:a[1],co:dx/length,si:dy/length};layout={...c,points:[[0,0,0],[length,0,0]]};}
  }
  const plan=retentionCurvePlan(layout);if(!plan)return null;
  const thickness=c.thickness??.8,elevation=c.elevation??.8;
  if(!plan.continuous&&!plan.closed&&!plan.fillInner){
    // Tangent rings remain individually closed: welding their contact points
    // would create a non-manifold edge. Borde supplies a real joining surface.
    const pieces=plan.rings.map(([cx,cy],i)=>{const points=[],triangles=[],angles=plan.angles[i],around=angles.length,radial=Math.max(3,Math.ceil((plan.outerRadius-plan.innerRadius)/.35));
      for(let row=0;row<=radial;row++)for(const angle of angles){const radius=plan.innerRadius+(plan.outerRadius-plan.innerRadius)*row/radial;points.push([cx+radius*Math.cos(angle),cy+radius*Math.sin(angle)]);}
      for(let row=0;row<radial;row++)for(let j=0;j<around;j++){const next=(j+1)%around,a=row*around+j,b=(row+1)*around+j,d=row*around+next,e=(row+1)*around+next;triangles.push([a,b,e],[a,e,d]);}
      return extrudedPlanarGeometry(points,triangles,projectZ,thickness,elevation);
    });
    const geometry=mergeGeometries(pieces);pieces.forEach(piece=>piece.dispose());geometry.userData.retention=plan;return geometry;
  }
  const contour=plan.contour.map(p=>new THREE.Vector2(...p)),holes=plan.holes.map(hole=>hole.map(p=>new THREE.Vector2(...p)));
  let points=[...plan.contour.map(p=>p.slice()),...plan.holes.flat().map(p=>p.slice())],triangles=THREE.ShapeUtils.triangulateShape(contour,holes);
  if(!plan.closed){({points,triangles}=weldPlanarTriangles(points,triangles));triangles=improveTriangles(points,triangles);}
  triangles=refinePlanar(points,triangles,c.interactive?1.5:.75,c.type==='retencion_inferior'&&c.retentionVersion===3);
  if(!plan.closed)({points,triangles}=weldPlanarTriangles(points,triangles));
  if(frame){
    const world=p=>[frame.x+p[0]*frame.co-p[1]*frame.si,frame.y+p[0]*frame.si+p[1]*frame.co];
    points=points.map(world);plan.contour=plan.contour.map(world);plan.holes=plan.holes.map(h=>h.map(world));plan.rings=plan.rings.map(p=>[...world(p),0]);
    if(plan.borderContactEdges)plan.borderContactEdges=plan.borderContactEdges.map(edge=>edge.map(world));
  }
  const geometry=extrudedPlanarGeometry(points,triangles,projectZ,thickness,elevation,retentionBorderClearance(plan,elevation));geometry.userData.retention=plan;return geometry;
}

export function waxGeometry(c,projectZ){return palatalGeometry({...c,type:'cera',adaptSurface:false,thickness:c.thickness??1,reinforcement:0,elevation:0,edgeRamp:c.edgeRamp??.5},projectZ);}
