# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
from g5 import *
H=.1;XL=np.arange(-8.5,8.51,H);ZL=np.arange(-8.5,9.01,H)
def _rej(c,F2,fill):
    """campo radial (NT,NS) -> valor en cada voxel (en coordenadas locales)"""
    X,Y,Zv=np.meshgrid(XL,XL,ZL,indexing='ij');r=np.sqrt(X*X+Y*Y+Zv*Zv)+1e-9;ph=np.arccos(np.clip(Zv/r,-1,1));th=np.arctan2(Y,X)%(2*np.pi);ti=th/(2*np.pi)*NT
    pm=np.interp(ti,np.arange(NT+1),np.r_[c.phm,c.phm[0]]);s=ph/pm*(NS-1);inn=s<=NS-1;F=np.vstack([F2,F2[:1]]);v=ndi.map_coordinates(F,[ti.ravel(),np.clip(s,0,NS-1).ravel()],order=1,mode='nearest').reshape(r.shape)
    return r,ph,th,v,inn
def _marcha(c,M,modo):
    """M: bool voxel local. modo 'primero_falso' (desde el centro) o 'ultimo_verdadero' (desde fuera). Devuelve (NT,NS)"""
    out=np.zeros((NT,NS));rr=np.arange(0,9.0,.05);dirs=np.stack([np.sin(c.ph)*np.cos(TH)[:,None],np.sin(c.ph)*np.sin(TH)[:,None],np.cos(c.ph)],-1)
    for a in range(0,NT,40):
        P=dirs[a:a+40,:,None,:]*rr[None,None,:,None];idx=np.stack([(P[...,0]-XL[0])/H,(P[...,1]-XL[0])/H,(P[...,2]-ZL[0])/H],0);v=ndi.map_coordinates(M.astype(np.uint8),idx.reshape(3,-1),order=0,mode='nearest').reshape(P.shape[:3])>0
        if modo=='primero_falso': k=np.where((~v).any(-1),np.argmax(~v,-1),len(rr)-1)
        else: k=len(rr)-1-np.argmax(v[...,::-1],-1)
        out[a:a+40]=rr[k]
    return out
TOL=.1
def comp_cav(c,rb,ec=.2):
    """relieve LOCAL del intrados donde la fresa (radio rb) no llega: esferas de fresa centradas cerca de las aristas vivas del munon"""
    r,ph,th,v,inn=_rej(c,c.Ri,0);pm=np.interp(th/(2*np.pi)*NT,np.arange(NT+1),np.r_[c.phm,c.phm[0]]);dentro=ph<pm;T=(~dentro)|(r<v)
    E=ndi.distance_transform_edt(T,sampling=H);ab=ndi.distance_transform_edt(~(E>=rb),sampling=H)<rb+TOL
    U=T&dentro&~ab;vol0=float(U.sum()*H**3)
    if vol0<.05: return c.Ri.copy(),dict(sin_alcanzar_antes_mm3=round(vol0,3),sin_alcanzar_despues_mm3=round(vol0,3),relieve_max=0.0)
    cerca_U=ndi.distance_transform_edt(~U,sampling=H)<rb;Cc=(E>=rb-ec)&cerca_U&dentro;Fz=T|(ndi.distance_transform_edt(~Cc,sampling=H)<rb)
    Rm_=_marcha(c,Fz,'primero_falso');d=np.maximum(Rm_-c.Ri,0);d=np.where(d>.06,d,0.);Rn=c.Ri+np.minimum(gs(d,1.2,1.2)*1.15,ec+.05);Rn[:,-1]=c.Rm;Rn=np.where(c.dm>.05,Rn,c.Ri)
    r2,ph2,th2,v2,_=_rej(c,Rn,0);T2=(~dentro)|(r2<v2);E2=ndi.distance_transform_edt(T2,sampling=H);U2=T2&dentro&~(ndi.distance_transform_edt(~(E2>=rb),sampling=H)<rb+TOL)
    return Rn,dict(sin_alcanzar_antes_mm3=round(vol0,3),sin_alcanzar_despues_mm3=round(float(U2.sum()*H**3),3),relieve_max=round(float((Rn-c.Ri).max()),3),relieve_p99=round(float(np.quantile(Rn-c.Ri,.99)),3),area_con_relieve_pct=round(float((Rn-c.Ri>.03).mean()*100),1))
def comp_ext(c,R,rb):
    r,ph,th,v,inn=_rej(c,R,0);pm=np.interp(th/(2*np.pi)*NT,np.arange(NT+1),np.r_[c.phm,c.phm[0]]);dentro=ph<pm;air=(~dentro)|(r>=v)
    E=ndi.distance_transform_edt(air,sampling=H);er=E>=rb;ab=ndi.distance_transform_edt(~er,sampling=H)<rb
    llena=air&dentro&~ab;Sol=dentro&~(air&ab)
    Rm_=np.maximum(_marcha(c,Sol,'ultimo_verdadero'),R);d=Rm_-R;d=np.where(d>.08,d,0.);Rn=R+gs(d,1.4,1.4)*1.25;Rn[:,-1]=c.Rm;Rn=np.where(c.dm>.05,Rn,R)
    return Rn,dict(relleno_mm3=round(float(llena.sum()*H**3),2),sube_max=round(float((Rn-R).max()),3),sube_p95=round(float(np.quantile(Rn-R,.95)),3))
def espacios(c,R):  # holgura real entre el muñon y el intradós + cuota de cemento
    Q=c.w(c.Ri);q,n,_=cerca(SL,Q);sd=np.linalg.norm(Q-q,axis=-1)*np.where(np.einsum('...i,...i',Q-q,n)>=-1e-4,1,-1);k=c.dm>1;m=(c.dm>.05)&(c.dm<.4);return sd,k,m
def _componentes(F_):
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components as cc_
    E_ = np.vstack([F_[:, [0, 1]], F_[:, [1, 2]]]);_, l_ = cc_(coo_matrix((np.ones(len(E_)), (E_[:, 0], E_[:, 1])), (len(VL),) * 2), False)
    h_ = np.bincount(l_[F_[:, 0]]);return VL, F_[l_[F_[:, 0]] == h_.argmax()]
def vec2(c, p, rad, zmin):
    """vecino por color de diente, sin las caras de la preparacion de esta corona"""
    ce = VL[FL].mean(1);kk = (np.hypot(*(ce[:, :2] - p).T) < rad) & (ce[:, 2] > zmin) & (lab[FL, 1].mean(1) < 17);kk[c.kp] = False
    return _componentes(FL[kk])
def vecinos_de(c, cfg):
    """mallas contra las que la corona no puede pasar: vecinos por color (modo vecino/vec2) o una corona ya generada (modo pieza)"""
    mal = {}
    for v in cfg['vecinos']:
        if v['modo'] == 'pieza':
            K = np.load(SAL + f"o{v['pieza']}.npz");mal[str(v['pieza'])] = (K['V'], K['F'])
        elif v['modo'] == 'vec2':
            mal[v['nombre']] = vec2(c, np.array(v['xy'], float), v['radio'], v.get('zmin', -8.5))
        else:
            mal[v['nombre']] = vecino(np.array(v['xy'], float), v['radio'], v.get('zmin', -6.2))
    return mal
def generar(f, sz=None, dz='auto', rb=None):
    """Genera la corona del diente f con los datos de entrada/diseno_caso.json. Guarda salida/o{f}.npz."""
    cfg = CFG['dientes'][str(f)]
    sz = float(cfg.get('sz', .75) if sz is None else sz);rb = float(CFG.get('fresa_radio_mm', .5) if rb is None else rb)
    c = Corona(f);c.clean = True;c.interior()
    con = [ang(c, p) for p in cfg['contactos']]
    mal = vecinos_de(c, cfg)
    es = (0, CT[f]['sy'], sz);pl = (np.array(cfg['plano']['p'], float), np.array(cfg['plano']['n'], float)) if cfg.get('plano') else None
    sd0, k, m = espacios(c, None);print('INTRADOS antes de fresado: holgura al muñon >1mm del margen p5 %.3f p50 %.3f | en 0-0.4 mm del margen %.3f' % (*np.quantile(sd0[k], [.05, .5]), np.median(sd0[m])), flush=True)
    Rn, inf = comp_cav(c, rb);print('compensacion de intrados (fresa r=%.2f):' % rb, inf, flush=True);Ri0 = c.Ri.copy();c.Ri = Rn
    sd0, k, m = espacios(c, None);print('INTRADOS despues: holgura p5 %.3f p50 %.3f min %.3f | margen %.3f' % (*np.quantile(sd0[k], [.05, .5]), sd0.min(), np.median(sd0[m])), flush=True)
    if dz in (None, 'auto'):
        lo, hi = -3., 1.5
        for _ in range(7):
            mi = (lo + hi) / 2;exterior(c, list(mal.values()), con, dz=mi, esc=es, recorte=False, plano=pl);e = gs(np.where(c.exceso > -5, c.exceso, -2), 1.5, 1.5);mx = np.quantile(e[c.ph < 1.2], .997)
            if mx > .2: hi = mi
            else: lo = mi
        dz = lo;print('altura calibrada dz=%.2f' % dz, flush=True)
    dz = float(dz)
    R = exterior(c, list(mal.values()), con, dz=dz, esc=es, recorte=False, plano=pl);R = limita(c, R)
    for it in range(2):
        Rn, inf = comp_ext(c, R, rb);print('compensacion exterior pasada', it + 1, inf, flush=True);R = limita(c, Rn, n=8)
    m_ = ndi.median_filter(R, (7, 7), mode='nearest');sp = (R - m_ > .10) & (c.dm > .2)[:, :];R = np.where(sp, m_, R);R = np.where(c.ph < 1.35, gs(R, 1.3, 1.3), R);R[:, -1] = c.Rm;R = limita(c, R, n=6);print('espiculas suavizadas:', int(sp.sum()))
    print('escala MD %.3f BL %.2f alto %.2f' % (c.sx, CT[f]['sy'], sz));informe(c, R, mal, str(f))
    V, F = red(c, R);np.savez(SAL + f'o{f}.npz', V=V, F=F, R=R, Ri=c.Ri, Ri0=Ri0, sz=sz, dz=dz, rb=rb)
    print('guardado', flush=True)
    return R
