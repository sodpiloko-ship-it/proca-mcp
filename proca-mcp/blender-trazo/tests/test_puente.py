# PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
"""Prueba del puente del add-on (Blender sin interfaz). Uso (PowerShell):
  $env:PRUEBA_DIR = "<carpeta vacía>"
  & "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe" -b --factory-startup --python test_puente.py
El hilo principal bombea la cola (en la GUI lo hace bpy.app.timers) mientras un hilo cliente habla con el socket
igual que el hub. Termina con código 1 si alguna comprobación falla. Modelo: demo sintético (sin PHI)."""
import base64
import importlib.util
import json
import os
import socket
import sys
import threading
import time
from pathlib import Path

AQUI = Path(__file__).resolve().parent
os.environ["PROCA_TRAZO_DIR"] = os.environ["PRUEBA_DIR"]
spec = importlib.util.spec_from_file_location("proca_trazo", str(AQUI.parent / "proca_trazo.py"))
m = importlib.util.module_from_spec(spec)
sys.modules["proca_trazo"] = m
spec.loader.exec_module(m)
m.register()

puerto = m.PUENTE.iniciar()
cfg = json.loads((m.carpeta_compartida() / "puente.json").read_text())
R = {}


def llamar(f, cmd, args=None, token=None):
    f.write((json.dumps({"id": cmd, "token": token or cfg["token"], "cmd": cmd, "args": args or {}}) + "\n").encode())
    f.flush()
    return json.loads(f.readline())


def cliente():
    try:
        f = socket.create_connection(("127.0.0.1", puerto), timeout=60).makefile("rwb")
        R["sin_modelo"] = llamar(f, "crear_trazo", {"tipo": "gancho", "puntos": [[0, 0, 0], [1, 1, 1]]})
        R["cargar"] = llamar(f, "cargar_modelo", {"ruta": str(AQUI.parent / "demo" / "paladar-sintetico.stl")})
        est = R["cargar"]["resultado"]["modelo"]
        c, mx = est["centro"], est["max"]
        R["ruta_mala"] = llamar(f, "cargar_modelo", {"ruta": str(Path(__file__))})
        R["sondeo"] = llamar(f, "sondear", {"rayos": [{"origen": [c[0], c[1], mx[2] + 20], "direccion": [0, 0, -1]}]})
        hit = R["sondeo"]["resultado"]["rayos"][0]["superficie"]
        R["gancho"] = llamar(f, "crear_trazo", {"tipo": "gancho", "id": "trazo-g1", "medidas": {"radius": 0.7},
                                                 "puntos": [[hit[0] - 8, hit[1], hit[2] + 4], hit, [hit[0] + 8, hit[1], hit[2]]]})
        R["placa_pocos"] = llamar(f, "crear_trazo", {"tipo": "placa", "puntos": [[0, 0, 0], [1, 0, 0]]})
        R["medida_mala"] = llamar(f, "crear_trazo", {"tipo": "gancho", "medidas": {"pointWidths": [1, 2, 3]},
                                                      "puntos": [hit, [hit[0] + 5, hit[1], hit[2]]]})
        R["id_malo"] = llamar(f, "crear_trazo", {"tipo": "gancho", "id": "../x", "puntos": [hit, hit]})
        R["documento"] = llamar(f, "documento")
        R["cambio_con_trazos"] = llamar(f, "cargar_modelo", {"ruta": str(AQUI.parent / "demo" / "arco-sintetico.stl")})
        R["tras_cambio"] = llamar(f, "documento")
        for v in ("superior", "frontal", "iso"):
            R["captura_" + v] = llamar(f, "captura", {"vista": v, "ancho": 640, "alto": 480})
        R["borrar"] = llamar(f, "borrar", {"id": "trazo-g1"})
        R["orden_mala"] = llamar(f, "exec", {"code": "print(1)"})
        R["token_malo"] = llamar(f, "estado", token="x" * 32)
    except Exception as e:  # noqa: BLE001
        R["EXC"] = repr(e)
    finally:
        R["fin"] = True


threading.Thread(target=cliente, daemon=True).start()
t0 = time.time()
while not R.get("fin") and time.time() - t0 < 120:
    m.PUENTE.bombear()
    time.sleep(0.02)
m.PUENTE.detener()

fallos = []


def ver(cond, msg):
    if not cond:
        fallos.append(msg)


ver("EXC" not in R, R.get("EXC"))
if "EXC" not in R:
    ver(not R["sin_modelo"]["ok"], "crear sin modelo debe fallar")
    ver(R["cargar"]["ok"] and R["cargar"]["resultado"]["modelo"]["triangulos"] > 1000, "cargar_modelo")
    ver(not R["ruta_mala"]["ok"], "solo .stl")
    ver(R["sondeo"]["ok"] and R["sondeo"]["resultado"]["rayos"][0] is not None, "sondear rayo")
    ver(R["gancho"]["ok"] and R["gancho"]["resultado"]["id"] == "trazo-g1" and "aviso" in R["gancho"]["resultado"],
        "crear gancho + aviso de distancia")
    ver(not R["placa_pocos"]["ok"] and not R["medida_mala"]["ok"] and not R["id_malo"]["ok"], "validaciones")
    ver(R["documento"]["ok"] and R["documento"]["resultado"]["components"][0]["type"] == "gancho", "documento")
    ver(not R["cambio_con_trazos"]["ok"] and
        R["tras_cambio"]["resultado"]["components"] == R["documento"]["resultado"]["components"], "trazos aislados por modelo")
    ver(all(len(base64.b64decode(R["captura_" + v]["resultado"]["png_base64"])) > 1000
            for v in ("superior", "frontal", "iso")), "capturas PNG")
    ver(R["borrar"]["resultado"]["quedan"] == 0, "borrar")
    ver(not R["orden_mala"]["ok"] and "exec" in R["orden_mala"]["error"], "juego cerrado: no hay exec")
    ver(not R["token_malo"]["ok"], "token")
print("PRUEBA_PUENTE", "OK" if not fallos else "FALLOS: " + "; ".join(map(str, fallos)))
sys.exit(1 if fallos else 0)
