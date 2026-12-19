# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
from com import *
import sys
L=np.load(W+'lower.npz');V,F,C=L['V'],L['F'],L['C'];lab=cv2.cvtColor(C[None].astype(np.uint8),cv2.COLOR_BGR2LAB)[0].astype(float)-128
PREP={35:dict(c=[15.7,-4.9],r=8),36:dict(c=[18.2,3.9],r=9)}
def perfiles(c,NT=360,z=(0,0,1),Rmax=8.,ds=.04):
    """corte de la malla por semiplanos que contienen el eje; perfil desde la cima hacia fuera, por longitud de arco"""
    ctr=np.array([*c,0.]);k=(np.hypot(*(V[F].mean(1)[:,:2]-c).T)<Rmax+.5);Fs=F[k]
    P=V-ctr;out=[]
    for t in np.arange(NT)*2*np.pi/NT:
        d=np.array([np.cos(t),np.sin(t)]);n=np.array([-d[1],d[0]]);h=P[:,:2]@n;r=P[:,:2]@d
        s=h[Fs]>0;cr=s.any(1)&~s.all(1)&(r[Fs].max(1)>0);T=Fs[cr];S=s[cr]
        odd=np.where(S.sum(1)==1,S.argmax(1),(~S).argmax(1));i=np.arange(len(T));a=T[i,odd];b1=T[i,(odd+1)%3];b2=T[i,(odd+2)%3]
        def pt(a,b): w=h[a]/(h[a]-h[b]);return np.c_[r[a]+w*(r[b]-r[a]),V[a,2]+w*(V[b,2]-V[a,2])],lab[a]+w[:,None]*(lab[b]-lab[a]),[tuple(x) for x in np.sort(np.c_[a,b],1).tolist()]
        p1,l1,e1=pt(a,b1);p2,l2,e2=pt(a,b2)
        X={};adj={}
        for j in range(len(T)):
            X[e1[j]]=(p1[j],l1[j]);X[e2[j]]=(p2[j],l2[j]);adj.setdefault(e1[j],[]).append(e2[j]);adj.setdefault(e2[j],[]).append(e1[j])
        # arranca en r~0 arriba y camina hacia fuera
        ks=list(X);rr=np.array([X[q][0][0] for q in ks]);zz=np.array([X[q][0][1] for q in ks]);st=ks[int(np.argmin(np.abs(rr)-.001*zz))]
        best=None
        for pri in adj[st]:
            q=[st,pri];seen={st,pri}
            while True:
                nx=[y for y in adj[q[-1]] if y not in seen]
                if not nx: break
                q.append(nx[0]);seen.add(nx[0])
            if best is None or X[q[-1]][0][0]>X[best[-1]][0][0]: best=q
        pl=np.array([X[q][0] for q in best]);lb=np.array([X[q][1] for q in best]);g=pl[:,0]>=0;pl,lb=pl[g],lb[g]
        s_=np.r_[0,np.cumsum(np.hypot(*np.diff(pl,axis=0).T))];u_=np.r_[True,np.diff(s_)>1e-6];s_,pl,lb=s_[u_],pl[u_],lb[u_];q=np.arange(0,s_[-1],ds);out.append(np.c_[[np.interp(q,s_,x) for x in (*pl.T,*lb.T)]].T)
    return out
def margen(f,NT=360,ds=.04,smin=3.5,smax=18,ancla=None,wcol=1.,wcon=1.):
    pr=perfiles(PREP[f]['c'],NT);N=max(map(len,pr));Cst=np.full((NT,N),50.);X=np.full((NT,N,2),np.nan)
    for i,p in enumerate(pr):
        g=lambda v,s:ndi.gaussian_filter1d(v,s);r,z,Li,a,b=p.T;w=int(.45/ds);n=len(p)
        tx,tz=np.gradient(g(r,3)),np.gradient(g(z,3));an=np.unwrap(np.arctan2(tz,tx));j=np.arange(n);an2=ndi.uniform_filter1d(an,5);giro=np.degrees(an2[np.minimum(j+6,n-1)]-an2[np.maximum(j-6,0)])  # + = concavo
        aa=g(a,2);A1=ndi.uniform_filter1d(aa,w)[np.minimum(j+w//2+2,n-1)];A0=ndi.uniform_filter1d(aa,w)[np.maximum(j-w//2-2,0)];dc=A1-A0
        X[i,:n]=np.c_[r,z];Cst[i,:n]=-wcon*np.clip(giro/60,-1,1.2)-wcol*np.clip(dc/14,-1,1.2)-.4*np.clip((A1-14)/10,-1,1)+.4*np.clip((A0-16)/10,-1,1)
        s=j*ds;Cst[i,:n][(s<smin)|(s>smax)]=20
        if ancla is not None and not np.isnan(ancla[i]).any(): Cst[i,:n]+=3*np.hypot(r-ancla[i][0],z-ancla[i][1])
    # programacion dinamica circular; costo de salto en 3D
    best=None;kk=14
    def dp(s0=None):
        D=np.full((NT+1,N),1e9);B=np.zeros((NT+1,N),int)
        D[0]=Cst[0] if s0 is None else np.where(np.arange(N)==s0,Cst[0],1e9)
        for i in range(1,NT+1):
            c=Cst[i%NT];p0,p1=X[i-1],X[i%NT];m=np.full(N,1e9);bb=np.zeros(N,int)
            for d in range(-kk,kk+1):
                o=np.arange(N)+d;ok=(o>=0)&(o<N);oo=np.clip(o,0,N-1);j=np.nansum((p1-p0[oo])**2,1);v=np.where(ok,D[i-1][oo]+22*j,1e9);w=v<m;m=np.where(w,v,m);bb=np.where(w,oo,bb)
            D[i]=m+c;B[i]=bb
        e=int(np.argmin(D[NT])) if s0 is None else s0;q=[e]
        for i in range(NT,0,-1): q.append(B[i][q[-1]])
        return np.array(q[::-1]),D[NT][e]
    q,_=dp();q2,_=dp(int(q[NT//2*0+NT]));
    t=np.arange(NT)*2*np.pi/NT;i=np.arange(NT);rz=X[i,q2[:NT]];c=PREP[f]['c'];M=np.c_[c[0]+rz[:,0]*np.cos(t),c[1]+rz[:,0]*np.sin(t),rz[:,1]];return M,Cst[i,q2[:NT]],pr
if __name__=='__main__':
    R={};
    for f in (35,36):
        M,cs,_=margen(f);R[str(f)]=M;print(f,'perimetro %.1f'%np.linalg.norm(M-np.roll(M,1,0),axis=1).sum(),'z',M[:,2].min().round(1),M[:,2].max().round(1),'angulos dudosos',np.where(cs>-.6)[0].tolist()[::6])
    np.savez(W+'mar.npz',**R)
