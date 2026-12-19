# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Prueba del validador con geometría de verdad conocida (sin datos de pacientes). Uso: python pruebas/validador_prueba.py"""
import os, sys, numpy as np, trimesh
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'diseno'))
import validador as v

def cascaron(R=5.0, t=0.8):
    a = trimesh.creation.icosphere(subdivisions=5, radius=R)
    b = trimesh.creation.icosphere(subdivisions=5, radius=R - t)
    b.invert()                                    # cavidad: normales hacia dentro del aire
    return trimesh.util.concatenate([a, b])       # dos superficies cerradas = pared de espesor t

def ok(c, msg):
    print(('OK   ' if c else 'FALLA'), msg)
    return bool(c)

def main():
    fallas = 0
    m = cascaron()
    ecuador = np.array([[5 * np.cos(t), 5 * np.sin(t), 0.0] for t in np.linspace(0, 2 * np.pi, 360, endpoint=False)])
    perfil = dict(v.PERFIL, muestras_espesor=8000)
    e = v.espesor(m, [0, 0, 1], perfil, ecuador)
    fallas += not ok(abs(e['oclusal']['minimo_mm'] - 0.8) < 0.03, f"espesor oclusal conocido 0.8 -> {e['oclusal']['minimo_mm']}")
    fallas += not ok(e['cervical'] is not None, 'la banda cervical se separa por distancia al margen')
    fallas += not ok(v.picos(m, ecuador)['picos'] == 0, 'esfera limpia: 0 picos')
    mp = m.copy()
    i = int(np.argmax(mp.vertices[:, 2]))
    mp.vertices[i] += [0, 0, 1.5]                 # un espolón de 1.5 mm
    p = v.picos(mp, ecuador)
    fallas += not ok(p['picos'] >= 1 and abs(p['peor'][0]['salto_mm'] - 1.5) < 0.3, f"detecta un espolón de 1.5 mm -> {p['picos']} picos, salto {p['peor'][0]['salto_mm'] if p['peor'] else None}")
    sol = v.solido(trimesh.creation.icosphere(subdivisions=3))
    fallas += not ok(sol['hermetico'] and sol['componentes'] == 1, 'esfera: sólido cerrado de una pieza')
    abierto = trimesh.creation.icosphere(subdivisions=3); abierto.update_faces(np.arange(len(abierto.faces)) > 5)
    fallas += not ok(not v.solido(abierto)['hermetico'], 'malla con agujero: no es hermética')
    print('\nfallas:', fallas)
    sys.exit(1 if fallas else 0)

if __name__ == '__main__':
    main()
