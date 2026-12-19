# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
from c5 import *
import json
G=os.environ.get('PROCA_KIT',os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','anatomias-hd')).replace('\\','/').rstrip('/')+'/'  # kit PROCA Anatomias HD
KJ=json.load(open(G+'anatomias.json',encoding='utf8'))['piezas']
OD={}
for f in DIE:
    m=trimesh.load(G+f'STL/OD_{f}.stl',process=False);Mx=np.array(KJ[str(f)]['filas4x4']).reshape(4,4);Vl=(m.vertices-Mx[:3,3])@np.linalg.inv(Mx[:3,:3]).T
    zs=np.arange(.3,Vl[:,2].max(),.1);w=[]
    for z in zs: p=Vl[np.abs(Vl[:,2]-z)<.1][:,:2];w.append(np.ptp(p[:,0])*np.ptp(p[:,1]) if len(p)>20 else 0)
    zeq=zs[int(np.argmax(ndi.gaussian_filter1d(w,3)))];OD[f]=dict(V=Vl,F=m.faces,zeq=zeq,top=Vl[:,2].max(),dim=np.ptp(Vl,0))
    print(f,'OD local dim',np.ptp(Vl,0).round(2),'ecuador a z',round(zeq,2),'cima',round(Vl[:,2].max(),2))
EJE={}
def ejes(f):
    c=np.array(DIE[f]['c'][:2]);n={35:np.array([13.9,-12.4]),36:np.array([15.7,-4.9])}[f]-c;M=n/np.linalg.norm(n);V=np.array([M[1]*-1,M[0]]);V=V*np.sign(V[0]) # vestibular = +x
    return M,V
def donante_od(s,dz=0.,esc=None,dx=0.,dy=0.,tilt=(0,0)):
    f=s.f;o=OD[f];sx,sy,sz=esc or s.d['esc'];M,Vv=ejes(f);C=np.array(s.d['c'][:2])
    P=np.zeros_like(o['V']);P[:,:2]=C+dx*M+dy*Vv+(o['V'][:,0]*sx)[:,None]*M+(o['V'][:,1]*sy)[:,None]*Vv
    zb=s.C[2]+s.d['zcon']-sz*o['zeq'];P[:,2]=zb+dz+o['V'][:,2]*sz
    T=cv2.Rodrigues(np.radians([tilt[0],tilt[1],0.]))[0];c0=np.r_[C,s.C[2]+s.d['zcon']];P=(P-c0)@T.T+c0
    Sd=sc(P,o['F']);ph=np.linspace(0,np.radians(150),420);dl=np.stack([np.sin(ph)[None]*np.cos(TH)[:,None],np.sin(ph)[None]*np.sin(TH)[:,None],np.broadcast_to(np.cos(ph),(NT,420))],-1)@s.B
    R=Sd.cast_rays(o3d.core.Tensor(np.concatenate([np.broadcast_to(s.C,dl.shape),dl],-1).reshape(-1,6).astype(np.float32)))['t_hit'].numpy().reshape(NT,420).astype(float)
    s.Vd,s.Fd=P,o['F'];return ph,R,np.zeros((NT,420))
Corona.donante=donante_od
