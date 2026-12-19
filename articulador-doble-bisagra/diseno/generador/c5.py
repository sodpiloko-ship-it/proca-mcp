# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
from c3 import *
import itertools
def ang(c,p): q=c.loc(np.array(p,float));return np.degrees(np.arctan2(q[1],q[0]))%360,q[2]
def altura(c,mal,con,plano,meta=.18,tilts=((0,0),),**k):
    mejor=None
    for tl in tilts:
        lo,hi=-2.5,2.5
        for _ in range(9):
            m=(lo+hi)/2;exterior(c,mal,con,dz=m,tilt=tl,recorte=False,plano=plano,**k);e=gs(np.where(c.exceso>-5,c.exceso,-2),1.5,1.5);mx=np.quantile(e[c.ph<1.2],.997)
            if mx>meta: hi=m
            else: lo=m
        ar=((e>-.05)&(c.ph<1.2));a=(np.sin(c.ph)*c.phm[:,None]/NS*2*np.pi/NT*c.ru**2)[ar].sum();n=len(set((TH[np.where(ar)[0]]//(np.pi/4)).astype(int)));s=a+1.0*n
        print('   inclinacion',tl,'dz %.2f'%lo,'area con solape %.1f octantes %d'%(a,n))
        if mejor is None or s>mejor[0]: mejor=(s,tl,lo)
    return mejor[1],mejor[2]
def informe(c,R,mal,nom=''):
    P=c.w(R);q,n,_=cerca(SU,P);v=P-q;d=np.linalg.norm(v,axis=-1)*np.sign(np.einsum('...i,...i',v,n)+1e-9);V,F=red(c,R);a=mesh(V,F).area_faces;dv=np.r_[9,d[:,1:].ravel()];t=(dv[F]<.06).all(1);print(nom,'antagonista min %.3f, area <0.06: %.1f mm2'%(d.min(),a[t].sum()))
    for nm,(Vn,Fn) in mal.items():
        q,n,_=cerca(sc(Vn,Fn),P);v=P-q;d=np.linalg.norm(v,axis=-1)*np.sign(np.einsum('...i,...i',v,n)+1e-9);i=np.unravel_index(np.argmin(d),d.shape);dv=np.r_[9,d[:,1:].ravel()];print('   vecino',nm,'sep min %.3f en'%d.min(),P[i].round(1),'area <0.05: %.1f'%a[(dv[F]<.05).all(1)].sum())
    I=sc(*red(c,c.Ri));q,_,_=cerca(I,P);e=np.linalg.norm(P-q,axis=-1);up=c.ph<.8
    print('   espesor: oclusal min %.2f p5 %.2f | pared a >1 mm del margen min %.2f | 0.5-1 mm: %.2f | alto total %.1f BL %.1f MD %.1f'%(e[up].min(),np.quantile(e[up],.05),e[(c.dm>1)].min(),e[(c.dm>.5)&(c.dm<1)].min(),*np.ptp(P.reshape(-1,3),0)[[2,0,1]]))
