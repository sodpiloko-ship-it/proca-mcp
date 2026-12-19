# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
from comp import *
import manifold3d as m3
def solido(f):
    K=np.load(SAL+f'o{f}.npz');c=Corona(f);R,Ri=K['R'],K['Ri'];Po=c.w(R);Pi=c.w(Ri);n=NS-1
    # polos
    vo=np.vstack([Po[:,0].mean(0)[None],Po[:,1:].reshape(-1,3)]);vi=np.vstack([Pi[:,0].mean(0)[None],Pi[:,1:n].reshape(-1,3)])  # el anillo del margen es el de la superficie externa
    V=np.vstack([vo,vi]);io=1+np.arange(NT*n).reshape(NT,n);no=len(vo);ni=1+np.arange(NT*(n-1)).reshape(NT,n-1)+no;i=np.arange(NT);j=(i+1)%NT
    Fo=[np.c_[np.zeros(NT,int),io[i,0],io[j,0]]]
    for k in range(n-1): Fo+=[np.c_[io[i,k],io[i,k+1],io[j,k+1]],np.c_[io[i,k],io[j,k+1],io[j,k]]]
    # intrados: del polo interior al anillo (s=n-1 -> ring io[:,n-1]); orientacion invertida
    idx=lambda k:(ni[:,k-1] if k>=1 else None)
    Fi=[np.c_[np.full(NT,no),ni[j,0],ni[i,0]]]
    for k in range(1,n-1): Fi+=[np.c_[ni[i,k-1],ni[j,k-1],ni[j,k]],np.c_[ni[i,k-1],ni[j,k],ni[i,k]]]
    Fi+=[np.c_[ni[i,n-2],ni[j,n-2],io[j,n-1]],np.c_[ni[i,n-2],io[j,n-1],io[i,n-1]]]
    F=np.vstack([*Fo,*Fi]);m=trimesh.Trimesh(V,F,process=False);m.merge_vertices();
    if m.volume<0: m.invert()
    return m,c
