# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""PROCA Connect: panel local que abre los módulos de diseño de PROCA en este equipo y los conecta con el LLM.

    python connect.py --serve            panel en 127.0.0.1 (lo deja corriendo; con bandeja si existe ConnectTray.exe)
    python connect.py --open             lo enciende si hace falta y abre el panel en el navegador
    python connect.py url <id|panel>     enciende el módulo y escribe su dirección local
    python connect.py mcp <id>           enciende el módulo y corre su servidor MCP (stdio) apuntado a él
    python connect.py estado             el mapa con lo que está disponible y abierto (JSON)
    python connect.py verificar          revisa el mapa y los requisitos de cada módulo

Todo sale de modulos.json: este archivo no nombra ningún módulo. Sólo escucha en 127.0.0.1.
"""
import ctypes, glob, importlib.util, json, logging, os, re, shutil, socket, subprocess, sys, threading, time, urllib.error, urllib.request
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

AQUI = Path(__file__).resolve().parent
RAIZ = Path(os.environ.get('PROCA_RAIZ') or AQUI.parent)          # carpeta que contiene los módulos
ESTADO = Path(os.environ.get('PROCA_CONNECT_ESTADO') or AQUI / 'estado')  # registros y datos de la instalación
APP, HOST = 'PROCA Connect', '127.0.0.1'
ESTADOS = ('activo', 'experimental', 'pendiente', 'retirado')
USABLES = ('activo', 'experimental')
SIN_VENTANA = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


# ── Mapa ──────────────────────────────────────────────────────────────────────
def manifiesto():
    """modulos.json más local.json (ajustes de este equipo, sin versionar: p. ej. otra carpeta de origen)."""
    m = json.loads((AQUI / 'modulos.json').read_text('utf8'))
    local = AQUI / 'local.json'
    if local.is_file():
        ajustes = json.loads(local.read_text('utf8')).get('modulos', {})
        for mod in m['modulos']:
            mod.update(ajustes.get(mod['id'], {}))
    return m


def validar(m):
    """Errores del mapa, en texto. Lista vacía = se puede usar."""
    e, areas, vistos = [], {a['id'] for a in m.get('areas', [])}, set()
    for mod in m.get('modulos', []):
        i = mod.get('id', '?')
        nombres = [i, *mod.get('alias', [])]
        for n in nombres:
            if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,30}', str(n)):
                e.append(f'{i}: el identificador «{n}» sólo admite minúsculas, números y guiones')
            if n in vistos or n in ('estado', 'api', 'abrir', 'salir', 'bandeja', 'panel'):
                e.append(f'{i}: «{n}» está repetido o reservado')
            vistos.add(n)
        for campo in ('area', 'nombre', 'resumen', 'estado'):
            if not mod.get(campo):
                e.append(f'{i}: falta «{campo}»')
        if mod.get('area') not in areas:
            e.append(f'{i}: el área «{mod.get("area")}» no está en «areas»')
        if mod.get('estado') not in ESTADOS:
            e.append(f'{i}: estado desconocido «{mod.get("estado")}»')
        if mod.get('estado') in USABLES:
            if mod.get('tipo') not in ('web', 'programa'):
                e.append(f'{i}: un módulo activo es de tipo «web» o «programa»')
            if not mod.get('origen') or not mod.get('comando'):
                e.append(f'{i}: un módulo activo necesita «origen» y «comando»')
            if mod.get('tipo') == 'web' and '{puerto}' not in ' '.join(mod.get('comando', [])):
                e.append(f'{i}: el comando de un módulo web debe recibir {{puerto}}')
        elif mod.get('estado') == 'pendiente' and not (mod.get('hoy') and mod.get('falta')):
            e.append(f'{i}: un módulo pendiente dice qué hay «hoy» y qué «falta»')
    return e


MAPA = manifiesto()
PUERTO = int(os.environ.get('PROCA_CONNECT_PORT') or MAPA.get('puerto', 48831))
URL = f'http://{HOST}:{PUERTO}'


def modulo(nombre):
    for mod in MAPA['modulos']:
        if nombre == mod['id'] or nombre in mod.get('alias', []):
            return mod
    return None


def origen(mod):
    p = Path(mod['origen'])
    return p if p.is_absolute() else RAIZ / p


# ── Programas del equipo y requisitos ─────────────────────────────────────────
def python(ventana=True):
    p = Path(sys.executable)
    q = p.with_name('python.exe' if ventana else 'pythonw.exe')
    return str(q if q.is_file() else p)


@lru_cache(maxsize=None)
def node():
    n = shutil.which('node')
    if not n:
        return None, 0
    try:
        return n, int(subprocess.check_output([n, '-v'], text=True, creationflags=SIN_VENTANA).strip().lstrip('v').split('.')[0])
    except Exception:
        return n, 0


@lru_cache(maxsize=None)
def blender():
    b = os.environ.get('PROCA_BLENDER') or shutil.which('blender')
    if b and Path(b).is_file():
        return b
    hallados = sorted(glob.glob(r'C:\Program Files\Blender Foundation\Blender *\blender.exe'))
    return hallados[-1] if hallados else None


def faltantes(mod):
    """Qué le falta a este equipo para abrir el módulo. Lista vacía = disponible."""
    o, r = origen(mod), mod.get('requiere', {})
    if not o.is_dir():
        return ['la carpeta ' + str(o)]
    f = ['el archivo ' + a for a in r.get('archivos', []) if not (o / a).is_file()]
    f += ['el paquete de Python ' + p for p in r.get('python', []) if importlib.util.find_spec(p) is None]
    usa_node = 'node' in r or '{node}' in ' '.join(mod.get('comando', []))
    if usa_node and node()[1] < int(r.get('node', 0) or 1):
        f.append(f'Node.js {r.get("node", "")}'.strip() + ' o posterior')
    if (r.get('blender') or '{blender}' in ' '.join(mod.get('comando', []))) and not blender():
        f.append('Blender (o la variable PROCA_BLENDER)')
    return f


def orden(lista, puerto='', url=''):
    cambios = {'{python}': python(), '{node}': node()[0] or 'node', '{blender}': blender() or 'blender', '{puerto}': str(puerto), '{url}': url}
    def pon(x):
        for k, v in cambios.items():
            x = x.replace(k, v)
        return x
    return [pon(x) for x in lista]


# ── Módulos abiertos ──────────────────────────────────────────────────────────
class Trabajo:
    """Objeto de trabajo de Windows: los módulos mueren con Connect, aunque a Connect lo maten desde fuera."""
    def __init__(self):
        self.h = None
        if os.name != 'nt':
            return
        try:
            from ctypes import wintypes as w
            k = ctypes.WinDLL('kernel32', use_last_error=True)

            class Basica(ctypes.Structure):
                _fields_ = [('a', ctypes.c_int64), ('b', ctypes.c_int64), ('limite', w.DWORD), ('c', ctypes.c_size_t), ('d', ctypes.c_size_t),
                            ('e', w.DWORD), ('f', ctypes.c_size_t), ('g', w.DWORD), ('h', w.DWORD)]

            class Extendida(ctypes.Structure):
                _fields_ = [('basica', Basica), ('io', ctypes.c_uint64 * 6), ('memoria', ctypes.c_size_t * 4)]

            k.CreateJobObjectW.restype = w.HANDLE
            k.CreateJobObjectW.argtypes = [ctypes.c_void_p, w.LPCWSTR]
            k.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
            k.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
            h, info = k.CreateJobObjectW(None, None), Extendida()
            info.basica.limite = 0x2000  # KILL_ON_JOB_CLOSE
            if h and k.SetInformationJobObject(h, 9, ctypes.byref(info), ctypes.sizeof(info)):
                self.h, self.k = h, k
        except Exception:
            logging.exception('No se pudo crear el objeto de trabajo')

    def unir(self, proc):
        if self.h and not self.k.AssignProcessToJobObject(self.h, int(proc._handle)):
            logging.warning('El módulo %s quedó fuera del objeto de trabajo', proc.pid)


class NoDisponible(Exception):
    pass


CANDADO, VIVOS, TRABAJO = threading.RLock(), {}, None


def leer(url, espera=3):
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(url, timeout=espera) as r:
        return r.read()


def puerto_libre():
    with socket.socket() as s:
        s.bind((HOST, 0))
        return s.getsockname()[1]


def abrir(nombre):
    """Enciende el módulo si hace falta. Devuelve (base, dirección de entrada); (None, None) si es un programa."""
    mod = modulo(nombre)
    if not mod:
        raise KeyError(nombre)
    if mod['estado'] not in USABLES:
        raise NoDisponible(f'{mod["nombre"]} está {mod["estado"]}: ' + (mod.get('hoy') or 'sin entrada todavía'))
    falta = faltantes(mod)
    if falta:
        raise NoDisponible(f'A {mod["nombre"]} le falta ' + ', '.join(falta))
    entorno = {**os.environ, 'PYTHONIOENCODING': 'utf-8', **mod.get('env', {})}
    with CANDADO:
        v = VIVOS.get(mod['id'])
        if v and v['proc'].poll() is None:
            return v['base'], v['base'] + mod.get('abrir', '/')
        ESTADO.mkdir(parents=True, exist_ok=True)
        if mod['tipo'] == 'programa':
            subprocess.Popen(orden(mod['comando']), cwd=origen(mod), env=entorno, stdin=subprocess.DEVNULL)
            return None, None
        puerto, registro = puerto_libre(), open(ESTADO / (mod['id'] + '.log'), 'ab')
        proc = subprocess.Popen(orden(mod['comando'], puerto), cwd=origen(mod), env=entorno, stdin=subprocess.DEVNULL,
                                stdout=registro, stderr=subprocess.STDOUT, creationflags=SIN_VENTANA)
        if TRABAJO:
            TRABAJO.unir(proc)
        base, fin = f'http://{HOST}:{puerto}', time.time() + float(mod.get('espera', 30))
        while time.time() < fin:
            if proc.poll() is not None:
                raise RuntimeError(f'{mod["nombre"]} se cerró al arrancar. Revisa {ESTADO / (mod["id"] + ".log")}')
            try:
                leer(base + mod.get('salud', '/'), 2)
                break
            except urllib.error.HTTPError:
                break  # ya responde, aunque esa ruta pida otra cosa
            except Exception:
                time.sleep(.2)
        else:
            proc.terminate()
            raise RuntimeError(f'{mod["nombre"]} no respondió a tiempo. Revisa {ESTADO / (mod["id"] + ".log")}')
        VIVOS[mod['id']] = dict(proc=proc, base=base, puerto=puerto)
        logging.info('Abierto %s en %s (pid %s)', mod['id'], base, proc.pid)
        return base, base + mod.get('abrir', '/')


def ficha(mod):
    d = {k: mod[k] for k in ('id', 'area', 'nombre', 'resumen', 'estado', 'tipo', 'alias', 'hoy', 'falta', 'base', 'nota') if k in mod}
    if mod['estado'] in USABLES:
        d['faltan'] = faltantes(mod)
        d['disponible'] = not d['faltan']
        v = VIVOS.get(mod['id'])
        d['abierto'] = bool(v and v['proc'].poll() is None)
        if d['abierto']:
            d['url'] = v['base'] + mod.get('abrir', '/')
    if 'mcp' in mod:
        d['mcp'] = mod['mcp'].get('servidor') or mod['mcp'].get('hub')
    return d


def estado():
    return dict(app=APP, version=MAPA['version'], carpeta=str(AQUI), raiz=str(RAIZ), areas=MAPA['areas'],
                modulos=[ficha(m) for m in MAPA['modulos'] if m['estado'] != 'retirado'])


def apagar():
    for v in list(VIVOS.values()):
        if v['proc'].poll() is None:
            v['proc'].terminate()
    os._exit(0)


# ── Panel ─────────────────────────────────────────────────────────────────────
class Panel(BaseHTTPRequestHandler):
    def log_message(self, formato, *a):
        logging.debug(formato, *a)

    def responder(self, datos, tipo='application/json; charset=utf-8', codigo=200, extra=()):
        b = datos if isinstance(datos, bytes) else json.dumps(datos, ensure_ascii=False).encode()
        self.send_response(codigo)
        for k, v in (('Content-Type', tipo), ('Content-Length', str(len(b))), ('Cache-Control', 'no-store'),
                     ('X-Frame-Options', 'DENY'), ('X-Content-Type-Options', 'nosniff'), *extra):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(b)

    def propia(self):
        """Sólo este equipo y esta página: corta el reenlace de DNS y las peticiones desde otros sitios."""
        return (self.headers.get('Host') in (f'{HOST}:{PUERTO}', f'localhost:{PUERTO}')
                and self.headers.get('Origin', URL) in (URL, f'http://localhost:{PUERTO}')
                and self.headers.get('Sec-Fetch-Site', 'none') != 'cross-site')

    def do_GET(self):
        if not self.propia():
            return self.responder(dict(error='Sólo desde este equipo'), codigo=403)
        ruta = self.path.split('?')[0]
        if ruta == '/':
            return self.responder((AQUI / 'connect.html').read_bytes(), 'text/html; charset=utf-8')
        if ruta == '/estado':
            return self.responder(estado())
        if ruta == '/bandeja':  # una línea por módulo que se puede abrir: id, tabulador, nombre
            lineas = [m['id'] + '\t' + m['nombre'] for m in MAPA['modulos'] if m['estado'] in USABLES and not faltantes(m)]
            return self.responder('\n'.join(lineas).encode(), 'text/plain; charset=utf-8')
        m = re.fullmatch(r'/(api/|abrir/)?([a-z0-9-]+)', ruta)
        if not m or not modulo(m[2]):
            return self.responder(dict(error='No existe'), codigo=404)
        try:
            base, url = abrir(m[2])
        except NoDisponible as e:
            return self.responder(dict(error=str(e)), codigo=409)
        except Exception as e:
            logging.exception('Módulo %s', m[2])
            return self.responder(dict(error=str(e)), codigo=503)
        if m[1] == 'api/':
            return self.responder(dict(url=url, base=base, lanzado=True))
        self.responder(b'', 'text/plain', 302, (('Location', url or '/'),))

    def do_POST(self):
        if not self.propia() or self.headers.get('Origin') not in (URL, f'http://localhost:{PUERTO}'):
            return self.responder(dict(error='Sólo desde el panel'), codigo=403)
        if self.path != '/salir':
            return self.responder(dict(error='No existe'), codigo=404)
        self.responder(dict(ok=True))
        threading.Timer(.3, apagar).start()


# ── Encender y encontrar ──────────────────────────────────────────────────────
def vivo():
    try:
        return json.loads(leer(URL + '/estado'))
    except Exception:
        return None


def asegurar():
    """Deja Connect corriendo. Falla con un mensaje claro si el puerto es de otro programa o de otra copia."""
    e = vivo()
    if e and e.get('app') == APP and e.get('carpeta') == str(AQUI):
        return
    if e and e.get('app') == APP:
        raise RuntimeError(f'Ya hay otro PROCA Connect abierto en el puerto {PUERTO}' + (f' (carpeta {e["carpeta"]})' if e.get('carpeta') else '')
                           + '. Ciérralo desde su icono de la bandeja y vuelve a intentar.')
    try:
        with socket.socket() as s:
            s.bind((HOST, PUERTO))
    except OSError:
        raise RuntimeError(f'El puerto {PUERTO} lo usa otro programa. Define PROCA_CONNECT_PORT con un puerto libre.')
    ESTADO.mkdir(parents=True, exist_ok=True)
    subprocess.Popen([python(False), str(AQUI / 'connect.py'), '--serve'], cwd=AQUI, creationflags=SIN_VENTANA,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(80):
        time.sleep(.15)
        e = vivo()
        if e and e.get('carpeta') == str(AQUI):
            return
    raise RuntimeError(f'No se pudo iniciar PROCA Connect. Revisa {ESTADO / "connect.log"}')


def servir():
    global TRABAJO
    ESTADO.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(filename=ESTADO / 'connect.log', level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s', encoding='utf-8')
    errores = validar(MAPA)
    if errores:
        logging.error('modulos.json: %s', '; '.join(errores))
        sys.exit('modulos.json tiene errores:\n  ' + '\n  '.join(errores))
    if vivo():
        return
    TRABAJO = Trabajo()
    servidor = ThreadingHTTPServer((HOST, PUERTO), Panel)
    bandeja = AQUI / 'ConnectTray.exe'
    if '--sin-bandeja' not in sys.argv and bandeja.is_file():
        subprocess.Popen([str(bandeja), str(os.getpid()), URL], creationflags=SIN_VENTANA)
    logging.info('PROCA Connect %s en %s · módulos en %s', MAPA['version'], URL, RAIZ)
    servidor.serve_forever()


def principal(a):
    if '--serve' in a:
        return servir()
    if a[:1] == ['verificar']:
        errores = validar(MAPA)
        for e in errores:
            print('ERROR', e)
        for m in MAPA['modulos']:
            falta = faltantes(m) if m['estado'] in USABLES else []
            print(f'{m["id"]:<16}{m["area"]:<11}{m["estado"]:<14}' + ('falta ' + ', '.join(falta) if falta else 'listo' if m['estado'] in USABLES else ''))
        return 1 if errores else 0
    if a[:1] == ['estado']:
        print(json.dumps(vivo() or estado(), ensure_ascii=False, indent=2))
        return 0
    asegurar()
    if '--open' in a:
        os.startfile(URL + '/')
        return 0
    if a[:1] == ['mcp'] and len(a) > 1:
        mod = modulo(a[1])
        if not mod or 'comando' not in mod.get('mcp', {}):
            sys.exit(f'{a[1]} no declara un servidor MCP propio en modulos.json')
        base = pedir(mod['id'])['base']
        entorno = {**os.environ, 'PYTHONIOENCODING': 'utf-8', **{k: v.replace('{url}', base) for k, v in mod['mcp'].get('env', {}).items()}}
        return subprocess.call(orden(mod['mcp']['comando'], url=base), cwd=origen(mod), env=entorno)
    clave = a[1] if a[:1] == ['url'] and len(a) > 1 else 'panel'
    if clave == 'panel':
        print(URL + '/')
        return 0
    print(pedir(clave)['url'] or 'Programa lanzado')
    return 0


def pedir(clave):
    try:
        return json.loads(leer(f'{URL}/api/{clave}', 60))
    except urllib.error.HTTPError as e:
        raise RuntimeError(json.loads(e.read()).get('error', 'No se pudo abrir'))


if __name__ == '__main__':
    try:
        sys.exit(principal(sys.argv[1:]))
    except RuntimeError as e:
        sys.exit(str(e))
