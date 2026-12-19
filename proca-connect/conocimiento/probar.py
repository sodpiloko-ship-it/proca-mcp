# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Comprueba la base de procesos y que los verificadores miden igual que antes.   python probar.py

Córrelo después de cambiar un proceso, un mínimo o un verificador, y al estrenar un modelo nuevo en el equipo.
"""
import copy, json, sys, tempfile
from pathlib import Path

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI / 'verificadores'))
import implantes  # noqa: E402

SECCIONES = ['## Objetivo', '## Entradas', '## La persona confirma', '## Contrato', '## Verificación', '## Errores conocidos', '## Falta']
fallos = []


def pide(ok, que):
    print(('  pasa   ' if ok else '  FALLA  ') + que)
    if not ok:
        fallos.append(que)


sys.stdout.reconfigure(encoding='utf-8')
print('Base de procesos')
indice = json.loads((AQUI / 'indice.json').read_text(encoding='utf-8'))
for p in indice['procesos']:
    f = AQUI / p['archivo']
    texto = f.read_text(encoding='utf-8') if f.is_file() else ''
    faltan = [s for s in SECCIONES if s not in texto]
    pide(f.is_file() and not faltan, f"{p['id']}: archivo y secciones" + (f' (faltan {faltan})' if faltan else ''))
lineas = [json.loads(x) for x in (AQUI / 'aprendizajes' / 'registro.jsonl').read_text(encoding='utf-8').splitlines() if x.strip()]
ids = {p['id'] for p in indice['procesos']}
pide(all(x.get('proceso') in ids and x.get('leccion') and x.get('estado') in ('propuesto', 'incorporado', 'descartado') for x in lineas), f'{len(lineas)} aprendizajes bien formados')
json.loads((AQUI / 'minimos.json').read_text(encoding='utf-8'))

print('Verificador de implantes, caso de referencia 469')
caso = AQUI / 'referencia' / 'caso-469' / 'caso.json'
esperado = json.loads((caso.parent / 'esperado.json').read_text(encoding='utf-8'))
J = json.loads(caso.read_text(encoding='utf-8'))
if not (caso.parent / J['volumen']).is_file():
    print('  sin comprobar: falta el CBCT público (' + esperado['fuente'] + ')')
    fallos.append('falta el volumen de referencia')
else:
    r = implantes.verificar(caso)
    tol = esperado['tolerancia_mm']
    for i in r['implantes']:
        e = esperado['implantes'][str(i['fdi'])]
        bien = abs(i['pared_hueso_mm'] - e['pared_hueso_mm']) <= tol and (e['conducto_mm'] is None or abs(i['conducto_mm'] - e['conducto_mm']) <= tol)
        pide(bien and i['veredicto'] == 'cumple', f"{i['fdi']}: pared {i['pared_hueso_mm']} (esperada {e['pared_hueso_mm']}), conducto {i['conducto_mm']}, separación {i['entre_implantes_mm']}, {i['veredicto']}")
    print('Prueba negativa: un implante corrido 3 mm debe rechazarse')
    malo = copy.deepcopy(J)
    q = malo['arcadas']['superior']['implantes'][0]
    q['p0'][1] += 3.0
    with tempfile.NamedTemporaryFile('w', suffix='.json', dir=caso.parent, delete=False, encoding='utf-8') as t:
        json.dump({**malo, 'arcadas': {'superior': malo['arcadas']['superior']}}, t)
    try:
        m = implantes.verificar(t.name)
        uno = next(i for i in m['implantes'] if i['fdi'] == q['fdi'])
        pide(uno['veredicto'] == 'no cumple', f"{uno['fdi']} corrido: pared {uno['pared_hueso_mm']} mm, {uno['veredicto']}")
    finally:
        Path(t.name).unlink()

print(f'\n{"TODO PASA" if not fallos else "NO PASA: " + str(len(fallos))}')
sys.exit(1 if fallos else 0)
