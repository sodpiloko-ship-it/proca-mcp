# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
from c3 import *
def vistas(fs,out,e=46):
    fr=[];K=[(np.load(W+f'o{f}.npz')) for f in fs];oro=(150,215,250);c0=[17 if len(fs)>1 else DIE[fs[0]]['c'][0],DIE[fs[0]]['c'][1] if len(fs)==1 else -.5,-4]
    cr=[(k['V'],k['F'],oro) for k in K];ctx=(VL,FL,CL);sup=(VU,FU,U['C'])
    for nm,R,ms in (('oclusal',VIS['oc'],[ctx,*cr]),('oclusal sola',VIS['oc'],cr),('vestibular',[[0,1,0],[0,0,1],[1,0,0]],[ctx,*cr]),('vestibular con antagonista',[[0,1,0],[0,0,1],[1,0,0]],[ctx,sup,*cr]),('lingual',[[0,-1,0],[0,0,1],[-1,0,0]],[ctx,*cr]),('3/4',[[.8,.6,0],[-.36,.48,.8],[.48,-.64,.6]],cr)):
        im,_=ver(ms,[u(x) for x in R],700,c0,e);fr.append(txt(im,nm))
    cv2.imwrite(W+out,np.vstack([np.hstack(fr[:3]),np.hstack(fr[3:])]))
if __name__=='__main__': fs=[int(x) for x in sys.argv[1].split(',')];vistas(fs,'v1.png',float(sys.argv[2]) if len(sys.argv)>2 else 46)
