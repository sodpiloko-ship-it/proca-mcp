# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
import numpy as np, cv2, trimesh, os
from scipy import ndimage as ndi
from scipy.spatial import cKDTree
ENT=os.path.abspath(os.environ['PROCA_ENTRADA']).replace('\\','/').rstrip('/')+'/'   # datos del caso (entrada/)
SAL=os.path.abspath(os.environ.get('PROCA_SALIDA',ENT)).replace('\\','/').rstrip('/')+'/'  # resultados
W=ENT
u=lambda v:np.asarray(v,float)/np.linalg.norm(v)
def ply(p):
    b=open(p,'rb').read(); i=b.index(b'end_header')+11; h=b[:i].decode('latin1').split('\n')
    n=[int(l.split()[-1]) for l in h if l.startswith('element')]
    dv=np.dtype([('p','<f4',3),('n','<f4',3),('c','u1',3)]); V=np.frombuffer(b,dv,n[0],i); i+=n[0]*dv.itemsize
    df=np.dtype([('k','u1'),('v','<i4',3),('t','u1'),('uv','<f4',6)]); assert i+n[1]*df.itemsize<=len(b)+1,(i+n[1]*df.itemsize,len(b))
    F=np.frombuffer(b,df,n[1],i); assert (F['k']==3).all() and (F['t']==6).all()
    return V['p'].astype(float),F['v'].astype(int),V['c'].copy(),F['uv'].copy()
def mesh(V,F): return trimesh.Trimesh(V,F,process=False)
def ver(ms,R,S=900,c=None,e=None,seed=0):
    """ms: [(V,F,color(3,) o (n,3))]. R filas: derecha, arriba, hacia el ojo. BGR"""
    R=np.array(R,float); A=np.vstack([m[0][np.unique(m[1])] for m in ms])@R.T; c=(A.max(0)+A.min(0))/2 if c is None else R@np.asarray(c,float); e=S*.92/np.ptp(A[:,:2],axis=0).max() if e is None else e
    z=np.full((S,S),-1e9);im=np.full((S,S,3),24.)
    for V,F,col in ms:
        T=V[F]@R.T-c; k=((T[:,:,0]*e).max(1)>-S/2)&((T[:,:,0]*e).min(1)<S/2)&((T[:,:,1]*e).max(1)>-S/2)&((T[:,:,1]*e).min(1)<S/2); F=F[k];T=T[k]
        if not len(T): continue
        d1,d2=T[:,1]-T[:,0],T[:,2]-T[:,0];N=np.cross(d1,d2);N/=np.linalg.norm(N,axis=1)[:,None]+1e-12;a=np.abs(d1[:,0]*d2[:,1]-d1[:,1]*d2[:,0])/2*e*e
        n=np.clip(np.ceil(a*3),1,2000).astype(int);i=np.repeat(np.arange(len(T)),n);r=np.random.default_rng(seed).random((len(i),2));s=np.sqrt(r[:,:1]);w=np.c_[1-s,s*(1-r[:,1:]),s*r[:,1:]]
        P=np.einsum('ij,ijk->ik',w,T[i]);col=np.asarray(col,float);C=np.einsum('ij,ijk->ik',w,col[F][i]) if col.ndim==2 else np.broadcast_to(col,(len(i),3))
        X=(P[:,0]*e+S/2).astype(int);Y=(S/2-P[:,1]*e).astype(int);ok=(X>=0)&(X<S)&(Y>=0)&(Y<S);X,Y,Z,i,C=X[ok],Y[ok],P[ok,2],i[ok],C[ok]
        o=np.argsort(Z,kind='stable');X,Y,Z,i,C=X[o],Y[o],Z[o],i[o],C[o];g=Z>z[Y,X];X,Y,Z,i,C=X[g],Y[g],Z[g],i[g],C[g]
        l=np.clip(np.abs(N[i,2])*.7+np.clip(N[i]@np.array([-.4,.55,.3]),0,1)*.45,.08,1.1);z[Y,X]=Z;im[Y,X]=C*l[:,None]
    im=np.clip(im,0,255).astype(np.uint8);h=z<-1e8;md=cv2.medianBlur(im,3);im[h]=md[h]
    pr=lambda P:(lambda q:np.c_[q[:,0]*e+S/2,S/2-q[:,1]*e,q[:,2]])(np.atleast_2d(P)@R.T-c);return im,pr
def txt(im,s,y=24): cv2.putText(im,s,(8,y),0,.6,(0,255,255),2);return im
VIS={'oc':[[1,0,0],[0,1,0],[0,0,1]],'ves':[[0,1,0],[-.5,0,.866],[.866,0,.5]],'ling':[[0,-1,0],[.6,0,.8],[-.8,0,.6]],'mes':[[1,0,0],[0,.75,.66],[0,-.66,.75]],'dis':[[-1,0,0],[0,-.6,.8],[0,.8,.6]]}
def pick(V,F,R,S,c,e,px):
    import open3d as o3d
    R=np.array([u(r) for r in R]);c=np.asarray(c,float);s=o3d.t.geometry.RaycastingScene();s.add_triangles(o3d.core.Tensor(V.astype(np.float32)),o3d.core.Tensor(F.astype(np.uint32)))
    px=np.atleast_2d(px).astype(float);o=c+((px[:,0]-S/2)/e)[:,None]*R[0]+((S/2-px[:,1])/e)[:,None]*R[1]+R[2]*30;r=np.c_[o,np.tile(-R[2],(len(o),1))].astype(np.float32);t=s.cast_rays(o3d.core.Tensor(r))['t_hit'].numpy();return o-R[2]*t[:,None]
