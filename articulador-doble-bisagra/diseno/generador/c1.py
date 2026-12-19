# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
from com import *
import open3d as o3d, sys, json
from scipy.interpolate import RegularGridInterpolator as RGI
L=np.load(W+'lower_r.npz');U=np.load(W+'upper.npz');X=np.load(W+'X.npy');Xi=np.linalg.inv(X);A=lambda M,P:P@M[:3,:3].T+M[:3,3]
VL,FL,CL=L['V'],L['F'],L['C'];VU=A(Xi,U['V']);FU=U['F'];MAR=np.load(W+'mar2.npz')
def sc(V,F): s=o3d.t.geometry.RaycastingScene();s.add_triangles(o3d.core.Tensor(V.astype(np.float32)),o3d.core.Tensor(F.astype(np.uint32)));return s
def ray(s,P,d): sh=d.shape[:-1];P=np.broadcast_to(P,d.shape);return s.cast_rays(o3d.core.Tensor(np.concatenate([P,d],-1).reshape(-1,6).astype(np.float32)))['t_hit'].numpy().reshape(sh).astype(float)
def cerca(s,P): r=s.compute_closest_points(o3d.core.Tensor(P.reshape(-1,3).astype(np.float32)));return r['points'].numpy().reshape(P.shape),r['primitive_normals'].numpy().reshape(P.shape),r['primitive_ids'].numpy().reshape(P.shape[:-1]).astype(np.int64)
SL,SU=sc(VL,FL),sc(VU,FU)
lab=cv2.cvtColor(CL[None],cv2.COLOR_BGR2LAB)[0].astype(float)-128
PAR=dict(cemento=.06,cemento_margen=.015,rampa=1.0,esp_oclusal=1.0,esp_axial=.6,oclusal=.02,contacto=.0)
PAR['oclusal']=float(os.environ.get('HOLG','.02'))
CFG=json.load(open(ENT+os.environ.get('PROCA_CONFIG','diseno_caso.json'),encoding='utf8'))
DIE={int(k):dict(v,inc=tuple(v['inc']),esc=tuple(v.get('esc',(1,1,1)))) for k,v in CFG['dientes'].items()}
CORTES={}  # solo los usaba el donante de la propia arcada (hoy se usa el kit de anatomias)
NT,NS=720,260;TH=np.arange(NT)*2*np.pi/NT
sm=lambda v,s:ndi.gaussian_filter1d(v,s,axis=0,mode='wrap')
def gs(Z,a,b):  # suaviza un campo (NT,NS): circular en theta, reflejo por el polo, fijo en el margen
    k=12;pol=np.roll(Z[:,1:k+1],NT//2,0)[:,::-1];Y=np.concatenate([pol,Z,2*Z[:,-1:]-Z[:,-2:-k-2:-1]],1);return ndi.gaussian_filter(Y,(a,b),mode=('wrap','nearest'))[:,k:-k]
smin=lambda a,b,k:(lambda h:a*(1-h)+b*h-k*h*(1-h))(np.clip(.5+.5*(a-b)/k,0,1));smax=lambda a,b,k:-smin(-a,-b,k)
class Corona:
    def __init__(s,f):
        s.f=f;d=DIE[f];s.d=d;s.C=np.array(d['c'],float);z=u([np.tan(np.radians(d['inc'][0])),np.tan(np.radians(d['inc'][1])),1]);y=u(np.array([0,1.,0])-z*z[1]);x=np.cross(y,z);s.B=np.array([x,y,z])
        M=(MAR[str(f)]-s.C)@s.B.T;t=np.arctan2(M[:,1],M[:,0])%(2*np.pi);o=np.argsort(t);t,M=t[o],M[o];I=lambda v:np.interp(TH,np.r_[t-2*np.pi,t,t+2*np.pi],np.tile(v,3));s.rm=sm(I(np.hypot(M[:,0],M[:,1])),1.5);s.zm=sm(I(M[:,2]),1.5)
        s.phm=np.arctan2(s.rm,s.zm);s.Rm=np.hypot(s.rm,s.zm);s.S=(np.arange(NS)/(NS-1));ph=s.S[None]*s.phm[:,None];s.ph=ph
        s.dl=np.stack([np.sin(ph)*np.cos(TH)[:,None],np.sin(ph)*np.sin(TH)[:,None],np.cos(ph)],-1);s.dw=s.dl@s.B
    def w(s,R): return s.C+s.dw*R[...,None]
    def loc(s,P): return (P-s.C)@s.B.T
    def dmar(s,P): return cKDTree(s.w(s.Rm[:,None]*np.ones((1,NS)))[:,-1]).query(P)[0]
    def solo_prep(s):
        if hasattr(s,'SLp'): return
        ce=(VL[FL].mean(1)-s.C)@s.B.T;rr=np.hypot(ce[:,0],ce[:,1]);th=np.arctan2(ce[:,1],ce[:,0])%(2*np.pi);rmi=np.interp(th,np.r_[TH,2*np.pi],np.r_[s.rm,s.rm[0]]);zmi=np.interp(th,np.r_[TH,2*np.pi],np.r_[s.zm,s.zm[0]])
        k=(rr<rmi+.12)&(ce[:,2]>zmi-.35);s.SLp=sc(VL,FL[k]);s.nSLp=int(k.sum());s.kp=np.where(k)[0]
    def interior(s):
        s.solo_prep()
        Rp=ray(s.SLp,s.C,s.dw);Rp[:,-1]=s.Rm;bad=~np.isfinite(Rp)|(np.abs(Rp-ndi.median_filter(Rp,(5,5),mode='nearest'))>.6);Rp=np.where(bad,ndi.median_filter(np.where(np.isfinite(Rp),Rp,5),(9,9)),Rp);Rp[:,-1]=s.Rm
        s.Rp=Rp;P=s.w(Rp);dm=s.dmar(P.reshape(-1,3)).reshape(P.shape[:2]);g=PAR['cemento_margen']+(PAR['cemento']-PAR['cemento_margen'])*np.clip(dm/PAR['rampa'],0,1);s.dm=dm
        R=Rp.copy()
        for k in range(6):  # separacion real medida contra el muñon
            Q=s.w(R);q,n,_=cerca(s.SLp,Q);sd=np.linalg.norm(Q-q,axis=-1)*np.where(np.einsum('...i,...i',Q-q,n)>=-1e-4,1,-1);R=R+np.clip(g-sd,0,.1)*1.05
        # rellena hendiduras finas (fresado) sin acercarse al muñon
        Z=R.copy()
        for k in range(60): Z=np.maximum(R,gs(Z,2.2,2.2))
        w=np.clip((dm-.3)/.5,0,1);R=R*(1-w)+Z*w
        # sin socavados: el radio no disminuye al bajar por el eje de insercion
        r=R*np.sin(s.ph);zc=R*np.cos(s.ph);r2=np.maximum.accumulate(r,1);r2[:,-1]=s.rm;lim=np.maximum(s.rm,r2[:,-2]);s.bloq=(r2-r)[:,:-1].max();
        # volver a campo radial
        for i in range(NT):
            a=np.arctan2(r2[i],zc[i]);a=np.maximum.accumulate(a+np.arange(NS)*1e-9);R[i]=np.interp(s.ph[i],a,np.hypot(r2[i],zc[i]))
        R[:,-1]=s.Rm;s.Ri=R;return R
    def donante(s,dz=0.,esc=None,dx=0.,dy=0.,tilt=(0,0)):
        d=s.d;e=np.array(esc or d['esc'],float);c=np.array(d['dc']);k=np.linalg.norm(VL-c,axis=1)<11
        for (p,q,lado) in CORTES[d['don']]: p,q=np.array(p),np.array(q);n2=np.array([-(q-p)[1],(q-p)[0]]);n2=n2*np.sign(n2[1])*lado;k&=((VL[:,:2]-p)@n2<0)
        F=FL[k[FL].all(1)];V=(VL-c)*[-1,1,1];F=F[:,::-1];a=np.radians(d['rot']);Rz=np.array([[np.cos(a),-np.sin(a),0],[np.sin(a),np.cos(a),0],[0,0,1]]);T=cv2.Rodrigues(np.radians([tilt[0],tilt[1],0.]))[0]
        V=(V@Rz.T*e)@T.T+np.array([d['c'][0]+dx,d['c'][1]+dy,c[2]+dz]);Sd=sc(V,F);o=s.C
        ph=np.linspace(0,np.radians(150),420);dl=np.stack([np.sin(ph)[None]*np.cos(TH)[:,None],np.sin(ph)[None]*np.sin(TH)[:,None],np.broadcast_to(np.cos(ph),(NT,420))],-1)@s.B
        t=Sd.cast_rays(o3d.core.Tensor(np.concatenate([np.broadcast_to(o,dl.shape),dl],-1).reshape(-1,6).astype(np.float32)));R=t['t_hit'].numpy().reshape(NT,420).astype(float);id_=t['primitive_ids'].numpy().reshape(NT,420).astype(np.int64);aa=lab[F,1].mean(1);enc=np.where(id_<len(F),aa[np.minimum(id_,len(F)-1)],99)
        s.Vd,s.Fd=V,F;return ph,R,enc
