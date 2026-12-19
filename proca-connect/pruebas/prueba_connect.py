# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Prueba de punta a punta de PROCA Connect en un puerto y una carpeta de estado temporales.
    python pruebas/prueba_connect.py
No crea accesos ni toca la instalación del equipo. Abre de verdad cada módulo disponible."""
import json, os, socket, subprocess, sys, tempfile, time, urllib.error, urllib.request
from pathlib import Path

AQUI = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(AQUI))
with socket.socket() as s:
    s.bind(('127.0.0.1', 0))
    PUERTO = s.getsockname()[1]
TEMP = tempfile.mkdtemp(prefix='proca-connect-prueba-')
os.environ.update(PROCA_CONNECT_PORT=str(PUERTO), PROCA_CONNECT_ESTADO=TEMP, PYTHONIOENCODING='utf-8')
import connect as c
sys.stdout.reconfigure(encoding='utf-8', errors='replace')

BASE, hechas, fallas = f'http://127.0.0.1:{PUERTO}', 0, []


def ok(nombre, condicion, detalle=''):
    global hechas
    hechas += 1
    print(('ok   ' if condicion else 'FALLA') + ' ' + nombre + (' · ' + str(detalle) if detalle and not condicion else ''))
    if not condicion:
        fallas.append(nombre)


def pedir(ruta, cabeceras=None, metodo='GET', base=BASE):
    r = urllib.request.Request(base + ruta, headers=cabeceras or {}, method=metodo)
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r, timeout=60) as x:
            return x.status, x.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def escucha(puerto):
    with socket.socket() as s:
        s.settimeout(.5)
        return s.connect_ex(('127.0.0.1', puerto)) == 0


# 1. El mapa
ok('el mapa no tiene errores', not c.validar(c.MAPA), c.validar(c.MAPA))
malo = json.loads(json.dumps(c.MAPA)); malo['modulos'].append(dict(id='Malo', area='nada', estado='activo'))
ok('un módulo mal escrito se rechaza', len(c.validar(malo)) >= 4)
areas = {a['id'] for a in c.MAPA['areas']}
ok('están las seis áreas', areas >= {'montaje', 'fija', 'ppr', 'guias', 'guardas', 'implantes'}, areas)
for area in ('guias', 'implantes'):
    suyos = [m for m in c.MAPA['modulos'] if m['area'] == area]
    ok(f'{area}: en el mapa como pendiente, con «hoy» y «falta»', suyos and all(m['estado'] == 'pendiente' and m['hoy'] and m['falta'] for m in suyos))
g = c.modulo('guarda')
ok('guardas: la guarda es experimental, abre su página y dice lo que falta', g['estado'] == 'experimental' and g['origen'] == 'proca-mcp/guarda' and g['mcp']['hub'] == 'guarda_*' and g['falta'])

art = c.modulo('articulador')
ok('el articulador es la versión con cóndilos impresos', {'impreso.py', 'impreso_mini.py', 'mcp_articulador.py'} <= set(art['requiere']['archivos']) and art['area'] == 'montaje')
copia = Path(TEMP) / 'copia-sin-impreso'; (copia / 'app').mkdir(parents=True); (copia / 'servidor.py').write_text(''); (copia / 'app' / 'index.html').write_text('')
falta = c.faltantes({**art, 'origen': str(copia)})
ok('una copia sin impreso.py no pasa por el articulador', any('impreso.py' in x for x in falta), falta)

# 2. El panel
servidor = subprocess.Popen([sys.executable, str(AQUI / 'connect.py'), '--serve', '--sin-bandeja'], cwd=AQUI)
try:
    for _ in range(60):
        try:
            if pedir('/estado')[0] == 200: break
        except Exception:
            time.sleep(.15)
    codigo, cuerpo = pedir('/estado')
    e = json.loads(cuerpo)
    ok('/estado responde con el mapa', codigo == 200 and e['app'] == 'PROCA Connect' and e['carpeta'] == str(AQUI))
    ok('los retirados no salen en el panel', all(m['estado'] != 'retirado' for m in e['modulos']))
    ok('el panel se sirve', pedir('/')[0] == 200 and b'PROCA / Connect' in pedir('/')[1])
    ok('otro Host se rechaza', pedir('/estado', {'Host': 'malo.example:80'})[0] == 403)
    ok('otro origen se rechaza', pedir('/estado', {'Origin': 'http://malo.example'})[0] == 403)
    ok('/salir sin origen del panel se rechaza', pedir('/salir', metodo='POST')[0] == 403)
    ok('un módulo inexistente da 404', pedir('/api/no-existe')[0] == 404)
    codigo, cuerpo = pedir('/api/guia')
    ok('un módulo pendiente da 409 y dice por qué', codigo == 409 and 'pendiente' in json.loads(cuerpo)['error'])

    # 3. Cada módulo web disponible se abre de verdad
    puertos = []
    for m in e['modulos']:
        if m['estado'] not in c.USABLES or m.get('tipo') != 'web':
            continue
        if not m['disponible']:
            print(f'--    {m["id"]}: no disponible en este equipo ({", ".join(m["faltan"])})')
            continue
        codigo, cuerpo = pedir('/api/' + m['id'])
        r = json.loads(cuerpo)
        ok(f'{m["id"]}: se abre', codigo == 200 and r.get('url'), r)
        if codigo != 200:
            continue
        puertos.append(int(r['base'].rsplit(':', 1)[1]))
        ok(f'{m["id"]}: su página responde', pedir('', base=r['url'])[0] == 200)
        ok(f'{m["id"]}: no se abre dos veces', json.loads(pedir('/api/' + m['id'])[1])['base'] == r['base'])
        for alias in m.get('alias', []):
            ok(f'{m["id"]}: el alias «{alias}» lleva al mismo', json.loads(pedir('/api/' + alias)[1])['base'] == r['base'])
    abiertos = [m['id'] for m in json.loads(pedir('/estado')[1])['modulos'] if m.get('abierto')]
    ok('/estado marca los abiertos', len(abiertos) == len(puertos), abiertos)
    bandeja = pedir('/bandeja')[1].decode().splitlines()
    ok('/bandeja lista los módulos que se pueden abrir', bandeja and all('\t' in x for x in bandeja), bandeja)

    # 4. MCP: el hub con las herramientas de Connect, y el MCP propio de un módulo
    entorno = {**os.environ, 'CONNECT_PYTHON': sys.executable}
    def mcp(orden, mensajes):
        # El hub termina al cerrarse la entrada: se le escribe y se leen las respuestas antes de cerrarla.
        p = subprocess.Popen(orden, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding='utf-8', env=entorno, cwd=AQUI)
        salida = []
        try:
            for x in mensajes:
                p.stdin.write(json.dumps(x) + chr(10)); p.stdin.flush()
                while True:
                    linea = p.stdout.readline()
                    if not linea:
                        return salida, p.stderr.read()
                    if linea.startswith('{'):
                        salida.append(json.loads(linea))
                        break
            return salida, ''
        finally:
            p.stdin.close()
            try: p.wait(15)
            except subprocess.TimeoutExpired: p.kill()
    if c.node()[0] and (c.RAIZ / c.MAPA['hub']).is_file():
        salida, error = mcp([c.node()[0], 'connect.mjs'], [dict(jsonrpc='2.0', id=1, method='tools/list', params={}),
            dict(jsonrpc='2.0', id=2, method='tools/call', params=dict(name='connect_modulos', arguments={})),
            dict(jsonrpc='2.0', id=3, method='tools/call', params=dict(name='connect_abrir', arguments=dict(modulo='panel')))])
        por_id = {x.get('id'): x for x in salida}
        nombres = [t['name'] for t in por_id.get(1, {}).get('result', {}).get('tools', [])]
        ok('MCP: el hub incluye connect_modulos y connect_abrir', {'connect_modulos', 'connect_abrir'} <= set(nombres), error[:300])
        ok('MCP: siguen las herramientas del hub', 'hub_estado' in nombres and len(nombres) > 10, len(nombres))
        texto = por_id.get(2, {}).get('result', {}).get('content', [{}])[0].get('text', '{}')
        ok('MCP: connect_modulos devuelve el mapa vivo', json.loads(texto).get('app') == 'PROCA Connect', texto[:200])
        texto = por_id.get(3, {}).get('result', {}).get('content', [{}])[0].get('text', '{}')
        ok('MCP: connect_abrir devuelve la dirección del panel', json.loads(texto).get('url') == BASE + '/', texto[:200])
    else:
        print('--    sin Node o sin hub: se omite el MCP del hub')
    propio = next((m for m in e['modulos'] if m['id'] in abiertos and 'comando' in (c.modulo(m['id']).get('mcp') or {})), None)
    if propio:
        salida, error = mcp([sys.executable, 'connect.py', 'mcp', propio['id']], [dict(jsonrpc='2.0', id=1, method='tools/list', params={})])
        ok(f'MCP propio de {propio["id"]}: lista herramientas', salida and len(salida[0].get('result', {}).get('tools', [])) > 3, error[:300])

    # 5. Instalador en seco
    p = subprocess.run([sys.executable, 'instalar.py', '--check'], capture_output=True, text=True, encoding='utf-8', cwd=AQUI)
    config = Path(TEMP) / 'proca-connect.mcp.json'
    ok('instalar --check termina bien y escribe la configuración MCP', p.returncode == 0 and config.is_file(), p.stdout[-400:] + p.stderr[-400:])
    if config.is_file():
        servidores = json.loads(config.read_text('utf8'))['mcpServers']
        ok('la configuración MCP usa rutas de esta carpeta', all(str(AQUI) in ' '.join(v['args']) for v in servidores.values()) and servidores, servidores)
    ok('instalar --check no deja registro de instalación', not (Path(TEMP) / 'instalacion.json').exists())

    # 6. Al matar Connect mueren sus módulos
    servidor.kill(); servidor.wait(10)
    fin = time.time() + 8
    while time.time() < fin and any(escucha(p) for p in puertos):
        time.sleep(.3)
    ok('al matar Connect se cierran sus módulos', puertos and not any(escucha(p) for p in puertos), puertos)
finally:
    if servidor.poll() is None:
        servidor.kill()

print(f'\n{hechas - len(fallas)}/{hechas} comprobaciones' + (' · fallan: ' + ', '.join(fallas) if fallas else ''))
sys.exit(1 if fallas else 0)
