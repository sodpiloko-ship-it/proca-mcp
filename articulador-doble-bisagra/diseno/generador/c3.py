# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
from c1 import *
Z=np.arange(-7.5,7.6,.05)   # alturas locales de la tabla de vecinos
def angd(t,a): return np.angle(np.exp(1j*(t-np.radians(a))))
def tabla_vecinos(c,mallas):
    """radio maximo permitido por (theta,z) para que la corona entre por su eje sin cortar al vecino"""
    r=np.full((NT,len(Z)),99.)
    d=np.stack([np.cos(TH),np.sin(TH),0*TH],1)@c.B;o=c.C+Z[:,None]*c.B[2]
    for V,F in mallas:
        t=ray(sc(V,F),np.broadcast_to(o[None],(NT,len(Z),3)),np.broadcast_to(d[:,None],(NT,len(Z),3)));r=np.minimum(r,np.where(np.isfinite(t),t,99))
    return np.minimum.accumulate(r[:,::-1],1)[:,::-1]
def perfil_donante(c,**k):
    ph,Rd,enc=c.donante(**k);r=Rd*np.sin(ph);z=Rd*np.cos(ph);ok=np.isfinite(Rd)&(r<7.2)&(np.abs(z)<9);N=len(ph);RC=np.full(NT,np.nan);ZC=np.full(NT,np.nan);ic=np.zeros(NT,int);zw=c.C[2]+z
    for i in range(NT):
        b=np.where(~ok[i]|(np.r_[0,np.abs(np.diff(np.where(ok[i],Rd[i],0)))]>.35))[0];n=b[0] if len(b) else N;j=np.where((enc[i,:n]>15)&(ph[:n]>1.0))[0];n=min(n,j[0]) if len(j) else n
        j=np.where(zw[i,:n]<c.d.get('zeq',-5.2))[0];n=min(n,j[0]) if len(j) else n
        if n<4: continue
        a=int(np.argmax(r[i,:n]));ic[i]=a
        if a<n-3 or r[i,a]>r[i,max(0,n-12):n].max()-1e-9: RC[i]=r[i,a];ZC[i]=z[i,a]
    ok_=np.isfinite(RC)&(ZC<3.6);K=5;Bf=np.c_[np.ones(NT),*[g(q*TH) for q in range(1,K+1) for g in (np.cos,np.sin)]]
    for it in range(12):
        q=np.linalg.lstsq(np.vstack([Bf[ok_],.02*np.sqrt(ok_.sum())*np.diag(np.r_[0,np.repeat(np.arange(1,K+1),2)/K])]),np.r_[RC[ok_],np.zeros(2*K+1)],rcond=None)[0];e=RC-Bf@q;ok_=np.isfinite(e)&(np.abs(np.nan_to_num(e,nan=9))<max(.12,2.5*np.nanmedian(np.abs(e[ok_]))))
    RF=Bf@q
    if getattr(c,'clean',False):
        g_=np.isfinite(RC);ii=np.arange(NT);Rr=np.interp(ii,np.r_[ii[g_]-NT,ii[g_],ii[g_]+NT],np.tile(RC[g_],3));RF=ndi.gaussian_filter1d(ndi.median_filter(Rr,5,mode='wrap'),1.5,mode='wrap');ok_=g_
    Bz=Bf[:,:5];qz=np.linalg.lstsq(Bz[ok_],ZC[ok_],rcond=None)[0];c.okd=ok_;return ph,r,z,ic,RF,np.clip(Bz@qz,-.5,3.2)
def exterior(c,mallas,contactos,dz=0.,tilt=(0,0),esc=None,dx=0.,dy=0.,libre=.28,info=False,plano=None,beta=9.,recorte=True,ajuste=None):
    ph,r,z,ic,RC,ZC=perfil_donante(c,dz=dz,tilt=tilt,esc=esc,dx=dx,dy=dy)
    lim=tabla_vecinos(c,mallas)
    if plano is not None:
        p,n=plano;n=c.B@np.array(n);p=c.loc(np.array(p));den=np.cos(TH)*n[0]+np.sin(TH)*n[1]
        for j,zz in enumerate(Z): num=p@n-zz*n[2];t=np.where(den>.15,num/np.maximum(den,.15),99);lim[:,j]=np.minimum(lim[:,j],np.where(t>0,t,99))
    LM=lambda t_i,zz:np.array([np.interp(zz[i],Z,lim[i]) for i in range(NT)])
    RC0=ndi.median_filter(RC,31,mode='wrap');ZC0=sm(ndi.median_filter(ZC,31,mode='wrap'),14);RC0=sm(RC0,9)
    # no mas alla de la mitad de la altura: el resto lo forma el perfil de emergencia
    tgt=RC0.copy()
    for a,zc in contactos:      # direccion (grados locales) y altura local del contacto
        w=np.exp(-(angd(TH,a)/np.radians(26))**4);lz=np.array([np.interp(zc,Z,lim[i]) for i in range(NT)]);ZC0=ZC0*(1-w)+zc*w;tgt=tgt*(1-w)+np.minimum(lz+.03,RC0+.35)*w
    lz=LM(None,ZC0);tgt=np.minimum(tgt,lz+.03);
    if ajuste is not None: tgt=tgt+ajuste
    tgt=np.maximum(tgt,c.rm+.15);tgt=sm(tgt,7);k=tgt/RC0
    R=np.zeros((NT,NS));be=np.radians(beta)
    for i in range(NT):
        n=ic[i];ro,zo=r[i,:n+1],z[i,:n+1].copy();rr=ro/RC0[i];q=rr<=1.0;ro,zo,rr=ro[q],zo[q],rr[q];ro=ro*(1+(k[i]-1)*rr**2);ro=np.maximum.accumulate(ro)
        # deja la oclusal hasta ~86 % del radio y redondea hacia el ecuador
        m=rr<.86;ro,zo=ro[m],zo[m];P0=np.array([ro[-1],zo[-1]]);j=max(0,len(ro)-14);t0=P0-[ro[j],zo[j]];t0/=np.hypot(*t0)+1e-9
        E=np.array([tgt[i],min(ZC0[i],P0[1]-.5)]);d=np.hypot(*(E-P0));s_=np.linspace(0,1,40)[1:,None];B1=(1-s_)**3*P0+3*(1-s_)**2*s_*(P0+t0*d*.4)+3*(1-s_)*s_**2*(E+[0,d*.42])+s_**3*E
        Mg=np.array([c.rm[i],c.zm[i]]);h=np.hypot(*(E-Mg));s_=np.linspace(0,1,80)[1:,None];B2=(1-s_)**3*E+3*(1-s_)**2*s_*(E-[0,h*.36])+3*(1-s_)*s_**2*(Mg+h*.34*np.array([np.sin(be),np.cos(be)]))+s_**3*Mg
        P=np.vstack([np.c_[ro,zo],B1,B2]);a=np.arctan2(P[:,0],P[:,1]);a=np.maximum.accumulate(a+np.arange(len(a))*1e-9);R[i]=np.interp(c.ph[i],a,np.hypot(*P.T))
    R=gs(R,2.0,1.2);R[:,-1]=c.Rm;Rlibre=R.copy()
    c.lim=lim;c.ru=ray(SU,c.C,c.dw);Q=c.dw
    tope=np.where(np.isfinite(c.ru)&(c.ph<1.35),c.ru,99)
    c.exceso=np.where(tope<90,R-tope,-9)
    if not recorte: return R
    # antagonista: separacion medida perpendicular
    R=limita(c,R);return R
def limita(c,R,n=14,vec=True):
    to=PAR['esp_oclusal'];ta=PAR['esp_axial'];Pi=c.w(c.Ri);II=sc(*red(c,c.Ri))
    esp=np.interp(c.dm,[0,.25,.6,1.1,2.2],[.0,.18,.38,ta,ta]);sup=np.clip((c.dl[...,2]-.45)/.3,0,1);esp=np.where(c.dm>1.1,esp*(1-sup)+to*sup,esp);c.esp=esp
    for it in range(n):
        Q=c.w(R);q,_,_=cerca(II,Q);d=np.linalg.norm(Q-q,axis=-1);ins=R<c.Ri;d=np.where(ins,-d,d);f=np.clip(esp-d,0,.5);f[:,-1]=0;R=R+gs(f,1.5,1.5)*.6+f*.5;
        R[:,-1]=c.Rm
        if vec: # vecinos por el eje
            r_=R*np.sin(c.ph);z_=R*np.cos(c.ph);l=ndi.map_coordinates(c.lim,[np.repeat(np.arange(NT)[:,None],NS,1),(z_-Z[0])/.05],order=1,mode='nearest');R=np.where(r_>l,R*l/np.maximum(r_,1e-6),R);R[:,-1]=c.Rm
        R=np.minimum(R,np.where(np.isfinite(c.ru)&(c.ph<1.5),c.ru-PAR['oclusal'],99.));R[:,-1]=c.Rm
    return R
def red(c,R):
    P=c.w(R);V=np.vstack([P[:,0].mean(0)[None],P[:,1:].reshape(-1,3)]);n=NS-1;id_=1+np.arange(NT*n).reshape(NT,n);i=np.arange(NT);j=(i+1)%NT;F=[np.c_[np.zeros(NT,int),id_[i,0],id_[j,0]]]
    for k in range(n-1): F+=[np.c_[id_[i,k],id_[i,k+1],id_[j,k+1]],np.c_[id_[i,k],id_[j,k+1],id_[j,k]]]
    return V,np.vstack(F)
from matplotlib.path import Path as _P
def vecino(p,rad,zmin=-6.2):
    ce=VL[FL].mean(1);k=(np.hypot(*(ce[:,:2]-p).T)<rad)&(ce[:,2]>zmin)&(lab[FL,1].mean(1)<15)
    for q in MAR.files:
        M=MAR[q][:,:2];c=M.mean(0);k&=~_P(c+(M-c)*(1+.45/np.hypot(*(M-c).T))[:,None]).contains_points(ce[:,:2])
    # solo la pieza mayor conexa
    F=FL[k];from scipy.sparse import coo_matrix;from scipy.sparse.csgraph import connected_components as cc
    E=np.vstack([F[:,[0,1]],F[:,[1,2]]]);_,l=cc(coo_matrix((np.ones(len(E)),(E[:,0],E[:,1])),(len(VL),)*2),False);h=np.bincount(l[F[:,0]]);return VL,F[l[F[:,0]]==h.argmax()]
