# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
from g2 import *
CT={int(k):dict(pm=tuple(v['pm']),pd=tuple(v['pd']),zc=v['zc'],sy=v['sy']) for k,v in CFG['dientes'].items()}
PMPD={f:(np.array(KJ[str(f)]['puntos'][[q['id'] for q in KJ[str(f)]['puntos']].index('PM')]['local']),np.array(KJ[str(f)]['puntos'][[q['id'] for q in KJ[str(f)]['puntos']].index('PD')]['local'])) for f in DIE}
def donante_ct(s,dz=0.,esc=None,dx=0.,dy=0.,tilt=(0,0)):
    f=s.f;o=OD[f];ct=CT[f];pm,pd=map(np.array,(ct['pm'],ct['pd']));PMl,PDl=PMPD[f];d=pm-pd;L=np.linalg.norm(d);Mv=d/L;Vv=np.array([-Mv[1],Mv[0]]);Vv=Vv*np.sign(Vv[0])
    sx=L/np.linalg.norm((PMl-PDl)[:2]);sy=(esc or (0,ct['sy'],.75))[1];sz=(esc or (0,0,.75))[2];mid=(pm+pd)/2;ml=(PMl+PDl)/2
    P=np.zeros_like(o['V']);P[:,:2]=mid+dx*Mv+dy*Vv+((o['V'][:,0]-ml[0])*sx)[:,None]*Mv+((o['V'][:,1]-ml[1])*sy)[:,None]*Vv
    zl=(PMl[2]+PDl[2])/2;P[:,2]=ct['zc']+dz+(o['V'][:,2]-zl)*sz
    T=cv2.Rodrigues(np.radians([tilt[0],tilt[1],0.]))[0];c0=np.r_[mid,ct['zc']];P=(P-c0)@T.T+c0
    Sd=sc(P,o['F']);ph=np.linspace(0,np.radians(150),420);dl=np.stack([np.sin(ph)[None]*np.cos(TH)[:,None],np.sin(ph)[None]*np.sin(TH)[:,None],np.broadcast_to(np.cos(ph),(NT,420))],-1)@s.B
    R=Sd.cast_rays(o3d.core.Tensor(np.concatenate([np.broadcast_to(s.C,dl.shape),dl],-1).reshape(-1,6).astype(np.float32)))['t_hit'].numpy().reshape(NT,420).astype(float)
    s.Vd,s.Fd=P,o['F'];s.sx=sx;return ph,R,np.zeros((NT,420))
Corona.donante=donante_ct
