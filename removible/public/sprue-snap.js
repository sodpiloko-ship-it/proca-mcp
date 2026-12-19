// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Stored controls predate the lowered hub junction. Keep their persisted form,
// but edit and magnetize in the same coordinates used to construct the tubes.
const copy = p => [...p];
const distance = (a,b) => Math.hypot(...a.map((v,i)=>v-b[i]));
const interior = (branch,index) => index>0&&index<branch.points.length-1;
const key = (id,index) => `${id}:${index}`;
function shift(config,branch,index) {
  return index===1&&branch.points.length>3 ? -.65*((config.hubHeight??6)+(config.stemLength??3)) : 0;
}
export function sprueHandlePoint(config,branch,index) {
  const p=copy(branch.points[index]);p[2]+=shift(config,branch,index);return p;
}
export function sprueStoredPoint(config,branch,index,point) {
  const p=copy(point);p[2]-=shift(config,branch,index);return p;
}
// Three independent controls along the neck-to-gas-trap span. Persist the
// existing hub-relative convention; gas trap and contact remain the last two.
export function createSprueControls(config,gasTrap,contact) {
  const hub=copy(config.feeder),neck=copy(hub);
  neck[2]-=(config.hubHeight??6)+(config.stemLength??3);
  const points=[hub,...[.25,.5,.75].map(t=>neck.map((value,axis)=>value+(gasTrap[axis]-value)*t)),copy(gasTrap),copy(contact)];
  const branch={points};
  return points.map((point,index)=>sprueStoredPoint(config,branch,index,point));
}
export function sprueTrapRadius(config,branch,index) {
  return branch.points.length>=3&&index===branch.points.length-2?Math.max(0,Number(branch.trapRadius??config.trapRadius??2)||0):0;
}
export function sprueTrapGroups(config) {
  const groups=new Map();
  for(const branch of config.definitions){const index=branch.points.length-2,radius=sprueTrapRadius(config,branch,index);if(!radius)continue;
    const point=sprueHandlePoint(config,branch,index),key=point.map(n=>Math.round(n*1e6)).join(','),group=groups.get(key)||{point,radius:0,members:[]};
    group.radius=Math.max(group.radius,radius);group.members.push({id:branch.id,index});groups.set(key,group);
  }
  return [...groups.values()];
}
export function captureSpruePointGroup(config,id,index,{enabled=true}={}) {
  const branch=config.definitions.find(b=>b.id===id),members=[{id,index}];
  if(!branch||!interior(branch,index)||!enabled)return members;
  const origin=sprueHandlePoint(config,branch,index);
  for(const other of config.definitions)if(other.id!==id)for(let i=1;i<other.points.length-1;i++) {
    if(distance(origin,sprueHandlePoint(config,other,i))<1e-6)members.push({id:other.id,index:i});
  }
  return members;
}
export function moveSprueControl(config,id,index,point,{enabled=true,tolerance=.8,members=null,axisMask=null}={}) {
  const branch=config.definitions.find(b=>b.id===id);
  if(!branch||!interior(branch,index))return {moved:false,target:null};
  const group=enabled?(members??captureSpruePointGroup(config,id,index)):[{id,index}],excluded=new Set(group.map(m=>key(m.id,m.index)));
  const valid=position=>group.every(member=>{
    const line=config.definitions.find(b=>b.id===member.id);
    return [member.index-1,member.index+1].every(i=>distance(sprueHandlePoint(config,line,i),position)>.05);
  });
  if(!valid(point))return {moved:false,target:null};
  const movingRadius=sprueTrapRadius(config,branch,index);
  let position=copy(point),nearest=Infinity,target=null;
  if(enabled)for(const other of config.definitions)if(other.id!==id)for(let i=1;i<other.points.length-1;i++) {
    if(excluded.has(key(other.id,i)))continue;
    const candidate=sprueHandlePoint(config,other,i),d=distance(candidate,point);
    const targetRadius=sprueTrapRadius(config,other,i);
    // The editable point is hidden inside its gas-trap sphere. Capture when
    // the visible volumes touch, then share their exact centre/routing point.
    if(d>tolerance+movingRadius+targetRadius||d>nearest||axisMask?.some((free,axis)=>!free&&Math.abs(candidate[axis]-point[axis])>1e-6)||!valid(candidate))continue;
    nearest=d;position=candidate;target={id:other.id,index:i,kind:targetRadius?'trap':'control'};
  }
  if(!valid(position))return {moved:false,target:null};
  for(const member of group){const line=config.definitions.find(b=>b.id===member.id);line.points[member.index]=sprueStoredPoint(config,line,member.index,position);}
  return {moved:true,target,members:group,point:position};
}

// Identical controls alone do not produce identical Catmull-Rom spans when
// their neighbours differ. Reuse one complete span on every shared route.
export function sharedSprueSpans(lines) {
  const result=lines.map(()=>({})),edges=new Map(),pointKey=p=>p.map(n=>Math.round(n*1e6)).join(',');
  lines.forEach((line,branch)=>{for(let index=0;index<line.points.length-1;index++){
    const a=pointKey(line.points[index]),b=pointKey(line.points[index+1]);if(a===b)continue;
    const edge=a<b?`${a}|${b}`:`${b}|${a}`,entries=edges.get(edge)||[];entries.push({branch,index,direction:a<b});edges.set(edge,entries);
  }});
  for(const entries of edges.values()){
    if(new Set(entries.map(e=>e.branch)).size<2)continue;
    const master=entries[0],points=lines[master.branch].points,b=points[master.index],c=points[master.index+1];
    const a=points[master.index-1]??b.map((n,i)=>2*n-c[i]),d=points[master.index+2]??c.map((n,i)=>2*n-b[i]);
    for(const entry of entries)result[entry.branch][entry.index]=(entry.direction===master.direction?[a,b,c,d]:[d,c,b,a]).map(copy);
  }
  return result;
}
