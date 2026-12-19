# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Instalador de PROCA Connect para el usuario actual de Windows. No pide permisos de administrador ni copia nada:
registra la carpeta donde está y deja accesos que apuntan a ella.

    python instalar.py                instala o actualiza: accesos, arranque con Windows, configuración MCP y abre el panel
    python instalar.py --sin-inicio   igual, sin arrancar con Windows
    python instalar.py --check        revisa el equipo y escribe la configuración MCP; no crea accesos ni enciende nada
    python instalar.py --remove       retira los accesos que apuntan a esta carpeta; no borra casos ni módulos
    (añade --sin-abrir para no abrir el navegador)

Qué deja: «PROCA Connect» en el menú Inicio y en Inicio de Windows, estado/proca-connect.mcp.json y estado/instalacion.json.
"""
import json, os, re, subprocess, sys, time
from pathlib import Path
import connect as c

for flujo in (sys.stdout, sys.stderr):
    flujo.reconfigure(encoding='utf-8', errors='replace')
ACCESO = 'PROCA Connect.lnk'


def revisar():
    """Imprime cada módulo con lo que le falta. Devuelve los que se pueden abrir."""
    listos = []
    print(f'\nMódulos (carpeta de módulos: {c.RAIZ})')
    for m in c.MAPA['modulos']:
        if m['estado'] == 'retirado':
            continue
        if m['estado'] not in c.USABLES:
            print(f'  · {m["nombre"]:<28} en preparación')
            continue
        falta = c.faltantes(m)
        if not falta:
            listos.append(m['id'])
        print(f'  {"✓" if not falta else "✗"} {m["nombre"]:<28} ' + ('listo' + (' (en prueba)' if m['estado'] == 'experimental' else '') if not falta else 'falta ' + ', '.join(falta)))
    return listos


def compilar_bandeja():
    """El icono de la bandeja se compila de tray.cs con el compilador que trae Windows. Sin él, Connect funciona igual."""
    exe, fuente = c.AQUI / 'ConnectTray.exe', c.AQUI / 'tray.cs'
    if exe.is_file() and exe.stat().st_mtime >= fuente.stat().st_mtime:
        return True
    marcos = Path(os.environ.get('WINDIR', r'C:\Windows')) / 'Microsoft.NET'
    for csc in (marcos / 'Framework64' / 'v4.0.30319' / 'csc.exe', marcos / 'Framework' / 'v4.0.30319' / 'csc.exe'):
        if csc.is_file():
            r = subprocess.run([str(csc), '/nologo', '/codepage:65001', '/target:winexe', '/out:' + str(exe), '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', str(fuente)],
                               capture_output=True, text=True, creationflags=c.SIN_VENTANA)
            if r.returncode == 0:
                return True
            print('  No se pudo compilar el icono de la bandeja:', (r.stdout or r.stderr).strip()[:300])
            return False
    print('  Este equipo no trae el compilador de .NET Framework: Connect queda sin icono en la bandeja (el panel tiene «Detener Connect»).')
    return False


def configuracion_mcp(listos):
    """Entradas listas para pegar en el cliente MCP (Claude, Codex u otro con transporte stdio)."""
    servidores, n = {}, c.node()[0]
    if n and (c.RAIZ / c.MAPA.get('hub', '')).is_file():
        servidores['proca-mcp'] = dict(command=n, args=[str(c.AQUI / 'connect.mjs')], env=dict(CONNECT_PYTHON=c.python(), PROCA_RAIZ=str(c.RAIZ)))
    for m in c.MAPA['modulos']:
        if m['id'] in listos and m.get('mcp', {}).get('comando'):
            servidores[m['mcp']['servidor']] = dict(command=c.python(), args=[str(c.AQUI / 'connect.py'), 'mcp', m['id']])
    return dict(mcpServers=servidores)


MARCA, FIN = '# >>> PROCA Connect', '# <<< PROCA Connect'


def toml_codex(servidores):
    """Las mismas entradas en el formato de Codex (config.toml). Las cadenas de JSON son cadenas TOML válidas."""
    s = lambda v: json.dumps(v, ensure_ascii=False)
    lineas = [MARCA]
    for nombre, e in servidores.items():
        lineas += [f'[mcp_servers.{s(nombre)}]', f'command = {s(e["command"])}', f'args = [{", ".join(map(s, e["args"]))}]']
        if e.get('env'):
            lineas += [f'[mcp_servers.{s(nombre)}.env]'] + [f'{k} = {s(v)}' for k, v in e['env'].items()]
    return '\n'.join(lineas + [FIN]) + '\n'


def _respaldar(ruta):
    if ruta.is_file():
        copia = ruta.with_name(ruta.name + time.strftime('.antes-de-connect-%Y%m%d-%H%M%S'))
        copia.write_bytes(ruta.read_bytes())
        return f' (copia anterior: {copia.name})'
    return ''


def registrar(servidores):
    """Escribe la conexión en Codex y en Claude Desktop, sin pisar lo que ya hubiera. Sólo con --registrar."""
    hechos = []
    codex = Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex') / 'config.toml'
    if codex.parent.is_dir():
        antes = codex.read_text('utf8') if codex.is_file() else ''
        if MARCA in antes and FIN in antes:
            resto = antes[:antes.index(MARCA)] + antes[antes.index(FIN) + len(FIN):].lstrip('\n')
        else:
            resto = antes
        ajenos = [n for n in servidores if re.search(r'^\s*\[mcp_servers\.["\']?' + re.escape(n) + r'["\']?\]', resto, re.M)]
        nuevos = {n: e for n, e in servidores.items() if n not in ajenos}
        if nuevos:
            copia = _respaldar(codex)
            codex.write_text((resto.rstrip() + '\n\n' if resto.strip() else '') + toml_codex(nuevos), 'utf8')
            hechos.append(f'Codex: {", ".join(nuevos)} en {codex}{copia}')
        if ajenos:
            hechos.append(f'Codex: ya existían y no se tocaron: {", ".join(ajenos)}')
    else:
        hechos.append('Codex: no está en este equipo (no existe su carpeta de configuración).')
    claude = Path(os.environ.get('APPDATA') or Path.home()) / 'Claude' / 'claude_desktop_config.json'
    if claude.parent.is_dir():
        try:
            J = json.loads(claude.read_text('utf-8-sig')) if claude.is_file() else {}
        except ValueError:
            hechos.append(f'Claude Desktop: {claude} no se pudo leer como JSON y no se tocó.')
        else:
            actuales = J.setdefault('mcpServers', {})
            ajenos = [n for n, e in servidores.items() if n in actuales and str(c.AQUI) not in json.dumps(actuales[n], ensure_ascii=False).replace('\\\\', '\\')]
            nuevos = {n: e for n, e in servidores.items() if n not in ajenos}
            if nuevos:
                copia = _respaldar(claude)
                actuales.update(nuevos)
                claude.write_text(json.dumps(J, indent=2, ensure_ascii=False), 'utf8')
                hechos.append(f'Claude Desktop: {", ".join(nuevos)} en {claude}{copia}')
            if ajenos:
                hechos.append(f'Claude Desktop: ya existían y no se tocaron: {", ".join(ajenos)}')
    else:
        hechos.append('Claude Desktop: no está en este equipo.')
    return hechos


PS = r"""
$ErrorActionPreference='Stop'
$w=New-Object -ComObject WScript.Shell
foreach($carpeta in $env:PC_CARPETAS.Split(',')){
 $ruta=Join-Path ($w.SpecialFolders.Item($carpeta)) $env:PC_NOMBRE
 $existia=Test-Path -LiteralPath $ruta
 $s=$w.CreateShortcut($ruta)
 $antes=if($existia){$s.WorkingDirectory}else{''}
 if($env:PC_ACCION -eq 'quitar'){
  if($existia -and $antes -eq $env:PC_DIR){Remove-Item -LiteralPath $ruta; Write-Output "QUITADO`t$ruta`t"}
  elseif($existia){Write-Output "AJENO`t$ruta`t$antes"}
 }else{
  $s.TargetPath=$env:PC_PY
  $modo=if($carpeta -eq 'Startup'){'--serve'}else{'--open'}
  $s.Arguments=([string][char]34)+$env:PC_DIR+'\connect.py'+([char]34)+' '+$modo
  $s.WorkingDirectory=$env:PC_DIR
  $s.Description='PROCA Connect: panel local de diseño dental'
  $s.Save()
  Write-Output "HECHO`t$ruta`t$antes"
 }
}
"""


def accesos(accion, carpetas):
    r = subprocess.run(['powershell.exe', '-NoProfile', '-Command', PS], capture_output=True, text=True, check=True, creationflags=c.SIN_VENTANA,
                       env={**os.environ, 'PC_ACCION': accion, 'PC_CARPETAS': ','.join(carpetas), 'PC_NOMBRE': ACCESO, 'PC_DIR': str(c.AQUI), 'PC_PY': c.python(False)})
    return [linea.split('\t') for linea in r.stdout.splitlines() if '\t' in linea]


def principal(a):
    registro = c.ESTADO / 'instalacion.json'
    if '--remove' in a:
        for hecho, ruta, antes in accesos('quitar', ['Startup', 'Programs']):
            print('  Retirado ' + ruta if hecho == 'QUITADO' else f'  Se deja {ruta}: apunta a otra carpeta ({antes})')
        registro.unlink(missing_ok=True)
        print('Accesos retirados. Si Connect sigue abierto, ciérralo desde la bandeja o con «Detener Connect». Tus casos y módulos se conservan.')
        return 0
    print(f'PROCA Connect {c.MAPA["version"]} · {c.AQUI}')
    if sys.version_info < (3, 10):
        sys.exit('Se necesita Python 3.10 o posterior.')
    errores = c.validar(c.MAPA)
    if errores:
        sys.exit('modulos.json tiene errores:\n  ' + '\n  '.join(errores))
    listos = revisar()
    if not listos:
        print('\nNingún módulo se puede abrir todavía en este equipo: instala lo que falta y vuelve a ejecutar.')
    c.ESTADO.mkdir(parents=True, exist_ok=True)
    con_bandeja = compilar_bandeja()
    config = c.ESTADO / 'proca-connect.mcp.json'
    entradas = configuracion_mcp(listos)
    config.write_text(json.dumps(entradas, indent=2, ensure_ascii=False), 'utf8')
    codex = c.ESTADO / 'proca-connect.codex.toml'
    codex.write_text(toml_codex(entradas['mcpServers']), 'utf8')
    print(f'\nConexión para el asistente:\n  Claude: {config}\n  Codex:  {codex}')
    if '--registrar' in a:
        for linea in registrar(entradas['mcpServers']):
            print('  ' + linea)
    else:
        print('  Para que se conecten solos: vuelve a ejecutar con --registrar (guarda copia de lo que haya).')
    print('  Claude Code: claude mcp add-json <nombre> \'<entrada>\' -s user, con cada entrada del archivo de Claude.')
    print(f'  Procesos de diseño: {c.AQUI / "conocimiento"} (abre ahí Claude Code o Codex, o usa connect_procesos).')
    if '--check' in a:
        print('\nRevisión terminada. No se crearon accesos ni se encendió Connect.')
        return 0
    carpetas = ['Programs'] + ([] if '--sin-inicio' in a else ['Startup'])
    hechos = accesos('poner', carpetas)
    for _, ruta, antes in hechos:
        print(f'  Acceso: {ruta}' + (f'  (sustituye al que apuntaba a {antes})' if antes and antes != str(c.AQUI) else ''))
    if '--sin-inicio' in a:  # si antes se instaló con arranque, se retira
        accesos('quitar', ['Startup'])
    registro.write_text(json.dumps(dict(version=c.MAPA['version'], fecha=time.strftime('%Y-%m-%dT%H:%M:%S'), carpeta=str(c.AQUI), raiz=str(c.RAIZ),
                                        accesos=[h[1] for h in hechos], bandeja=con_bandeja, modulos=listos), indent=2, ensure_ascii=False), 'utf8')
    c.asegurar()
    print(f'\nPROCA Connect está abierto en {c.URL}/')
    if '--sin-abrir' not in a:
        os.startfile(c.URL + '/')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(principal(sys.argv[1:]))
    except RuntimeError as e:
        sys.exit('\n' + str(e))
