"""Pruebas funcionales A–E del control sensorial (Playwright + cliente WSS independiente).

Usan la app REAL; solo los sensores son sintéticos: tests/funcionales/alimentador-sensores.js emite
eventos deviceorientation/devicemotion reales cada 16 ms. Nunca contra el vehículo físico.

    pip install playwright httpx websockets && playwright install chromium
    APP_URL=http://localhost:5700/ API_URL=http://localhost:8000 USUARIO=... CLAVE=... python tests/funcionales/pruebas_funcionales.py
"""
import asyncio
import json
import os
import time
from pathlib import Path

import httpx
import websockets
from playwright.async_api import async_playwright

APP = os.environ.get("APP_URL", "http://localhost:5700/")
API = os.environ.get("API_URL", "http://localhost:8000")
WS = API.replace("http", "ws", 1)
USUARIO = os.environ.get("USUARIO", "administrador")
CLAVE = os.environ["CLAVE"]
SALIDA = Path(os.environ.get("SALIDA", "/tmp/s52"))
SALIDA.mkdir(parents=True, exist_ok=True)
RAIZ = Path(__file__).resolve().parents[2]
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CDN_LOCAL = json.loads(os.environ.get("CDN_LOCAL", "{}"))
ALIMENTADOR = (RAIZ / "tests/funcionales/alimentador-sensores.js").read_text(encoding="utf-8")
RESULTADOS = []


def registrar(prueba, caso, esperado, observado, ok):
    RESULTADOS.append({"prueba": prueba, "caso": caso, "esperado": esperado, "observado": observado, "resultado": "Aprobado" if ok else "Fallido"})
    print(f"{'APROBADO' if ok else 'FALLIDO '} [{prueba}] {caso}: {observado}")


async def ruta_cdn(route):
    url = route.request.url
    for pref, local in CDN_LOCAL.items():
        if url.startswith(pref):
            ruta = local + url[len(pref):].split("?")[0]
            if os.path.exists(ruta):
                tipo = {".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff"}.get(os.path.splitext(ruta)[1], "application/octet-stream")
                return await route.fulfill(path=ruta, headers={"Content-Type": tipo, "Access-Control-Allow-Origin": "*"})
    await route.abort()


class ClienteWsExterno:
    """Cliente WSS independiente (equivalente a Postman → New → WebSocket)."""
    def __init__(self, token):
        self.token, self.eventos, self.tarea = token, [], None

    async def correr(self):
        async with websockets.connect(f"{WS}/ws/vehiculos/1?token={self.token}") as ws:
            async for texto in ws:
                ev = json.loads(texto)
                ev["_recibido"] = time.time()
                self.eventos.append(ev)

    def iniciar(self):
        self.tarea = asyncio.create_task(self.correr())

    def movimientos_desde(self, t):
        return [e for e in self.eventos if e.get("tipo") == "movimiento" and e["_recibido"] >= t]


async def contexto(nav, **extra):
    # bypass_csp: Playwright evalúa funciones de espera como texto; la CSP real de la página no lo permite (bien).
    ctx = await nav.new_context(permissions=["accelerometer", "gyroscope", "magnetometer"], locale="es-MX", bypass_csp=True, **extra)
    await ctx.route("https://cdn.jsdelivr.net/**", ruta_cdn)
    await ctx.add_init_script(ALIMENTADOR)
    return ctx


async def poner(pg, ms=0, **valores):
    await pg.evaluate("v => Object.assign(window.__sensor, v)", valores)
    if ms:
        await pg.wait_for_timeout(ms)


async def main():
    token = httpx.post(f"{API}/auth/login", data={"username": USUARIO, "password": CLAVE}).json()["access_token"]
    externo = ClienteWsExterno(token)
    externo.iniciar()
    await asyncio.sleep(1)
    solicitudes = []

    async with async_playwright() as p:
        nav = await p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        ctx = await contexto(nav, viewport={"width": 1440, "height": 900})
        pg = await ctx.new_page()
        errores = []
        pg.on("pageerror", lambda e: errores.append(str(e)))
        pg.on("console", lambda m: errores.append(m.text) if m.type == "error" and "ERR_" not in m.text and "status of 500" not in m.text else None)

        def al_pedir(req):
            if req.method == "POST" and req.url.endswith("/movimientos"):
                solicitudes.append({"t": time.time(), "cuerpo": json.loads(req.post_data or "{}"), "req": req})
        pg.on("request", al_pedir)
        cods = lambda desde: [s["cuerpo"]["codigo"] for s in solicitudes[desde:]]
        estado = lambda: pg.inner_text("#estado-control")

        await pg.goto(APP)
        await pg.wait_for_timeout(1200)

        # ------------------------------------------------------------- A: modo local, lecturas y calibración
        await poner(pg, activo=True)
        await pg.click("#btn-sensores")
        await pg.wait_for_function("document.getElementById('ind-sensores').dataset.estado === 'ok'", timeout=8000)
        await pg.wait_for_timeout(1700)
        lect = {k: await pg.inner_text(f"#v-{k}") for k in ["alpha", "beta", "gamma", "ax", "ay", "az"]}
        registrar("A", "Seis lecturas en vivo (alpha, beta, gamma, acel. X/Y/Z)", "6 valores numéricos", " · ".join(f"{k}={v.strip()}" for k, v in lect.items()), all(v.strip() != "—" for v in lect.values()))
        hz = await pg.inner_text("#frecuencia")
        registrar("A", "Frecuencia de muestreo", "≈ 60 Hz", hz, hz != "— Hz")
        await pg.click("#btn-calibrar")
        await pg.wait_for_timeout(2400)
        consola = await pg.inner_text("#consola")
        registrar("A", "Calibración neutral", "posición neutral guardada (beta 40°)", "guardada" if "Posición neutral guardada" in consola else consola[-200:], "Posición neutral guardada" in consola and "beta 40.0°" in consola)
        registrar("A", "Modo local predeterminado", "LOCAL y sin POST", f"{await estado()}, {len(solicitudes)} POST", (await estado()) == "LOCAL" and not solicitudes)
        async def sostener():
            """Mantiene presionado el botón (su posición cambia al iniciar sesión, por eso se mide cada vez)."""
            await pg.locator("#btn-mantener").scroll_into_view_if_needed()
            caja = await pg.locator("#btn-mantener").bounding_box()
            await pg.mouse.move(caja["x"] + caja["width"] / 2, caja["y"] + caja["height"] / 2)
            await pg.mouse.down()

        await sostener()
        await poner(pg, 700, adelante=20)
        consola = await pg.inner_text("#consola")
        registrar("A", "Gesto simulado en LOCAL", "LOCAL AVANZAR sin POST", "LOCAL AVANZAR" if "LOCAL AVANZAR" in consola else consola[-150:], "LOCAL AVANZAR" in consola and not solicitudes)
        await pg.screenshot(path=str(SALIDA / "A_local.png"))
        await pg.mouse.up()
        await poner(pg, 500, adelante=0)

        # ------------------------------------------------------------- sesión y envío
        await pg.click("#btn-sesion")
        await pg.fill("#sesion-usuario", USUARIO)
        await pg.fill("#sesion-clave", CLAVE)
        await pg.click("#btn-sesion-entrar")
        await pg.wait_for_function("document.getElementById('ind-wss').dataset.estado === 'ok'", timeout=10000)
        await pg.wait_for_timeout(600)
        await pg.click("#sw-envio")
        await pg.wait_for_timeout(300)
        registrar("B", "Envío a AWS habilitado", "DESARMADO (espera la habilitación mantenida)", await estado(), (await estado()) == "DESARMADO")
        n0 = len(solicitudes)
        await poner(pg, 800, adelante=20)
        registrar("B", "Sin sostener no hay movimiento", "0 POST", f"{len(solicitudes) - n0} POST", len(solicitudes) == n0)
        await sostener()
        await pg.wait_for_timeout(300)
        registrar("B", "Armar inclinado", "rechazado: exige neutral", await estado(), (await estado()) == "DESARMADO")
        await pg.mouse.up()
        await poner(pg, 600, adelante=0)

        async def verificar_cadena(nombre, comando, inicio_t, desde):
            resp = None
            for s in solicitudes[desde:]:
                if s["cuerpo"].get("codigo") is None:
                    continue
                r = await s["req"].response()
                if r and (await r.json()).get("comando") == comando:
                    resp = (r.status, await r.json(), s["cuerpo"])
                    break
            await asyncio.sleep(0.4)
            evs = [e for e in externo.movimientos_desde(inicio_t) if e.get("comando") == comando]
            mismo = bool(resp and any(e.get("id_evento") == resp[1].get("id_evento") for e in evs))
            origen = evs[0].get("origen") if evs else None
            ok = bool(resp and resp[0] == 200 and mismo and origen == "SENSORES")
            obs = f"POST código {resp[1]['codigo']} → HTTP {resp[0]} · WSS externo {comando} origen {origen} · id_evento {'igual' if mismo else 'NO coincide'}" if resp else "sin solicitud"
            registrar("B", f"{nombre} → {comando}", "HTTP 200 + evento WSS externo con el mismo id_evento y origen SENSORES", obs, ok)

        await sostener()
        await pg.wait_for_timeout(300)
        registrar("B", "Mantener presionado en neutral", "ARMADO", await estado(), (await estado()) in ("ARMADO", "ENVIANDO"))
        movimientos = [("Inclinar adelante", {"adelante": 22}, "AVANZAR"), ("Inclinar atrás", {"adelante": -22}, "RETROCEDER"),
                       ("Bajar lado izquierdo", {"lateral": -22}, "GIRAR_IZQUIERDA"), ("Bajar lado derecho", {"lateral": 22}, "GIRAR_DERECHA"),
                       ("Girar plano a la izquierda", {"derecha": -30}, "MOVER_IZQUIERDA"), ("Girar plano a la derecha", {"derecha": 30}, "MOVER_DERECHA")]
        for nombre, valores, comando in movimientos:
            t0, d0 = time.time(), len(solicitudes)
            await poner(pg, 800, **valores)
            if nombre == "Inclinar adelante":
                await pg.screenshot(path=str(SALIDA / "B_avanzar.png"))
            await verificar_cadena(nombre, comando, t0, d0)
            d1 = len(solicitudes)
            await poner(pg, 700, adelante=0, lateral=0, derecha=0)
            seq = cods(d1)                                   # puede incluir la renovación de 1 s antes de volver a neutral
            registrar("B", f"Volver a neutral tras {comando}", "termina en DETENER (9)", f"códigos {seq}", bool(seq) and seq[-1] == 9 and set(seq) <= {9, seq[0]})
        for dir_, comando, nombre in [(1, "SUBIR_BRAZO", "Sacudida hacia arriba"), (-1, "BAJAR_BRAZO", "Sacudida hacia abajo")]:
            t0, d0 = time.time(), len(solicitudes)
            await pg.evaluate("d => window.__sacudir(d)", dir_)
            await pg.wait_for_timeout(1300)
            await verificar_cadena(nombre, comando, t0, d0)
            seq = cods(d0)
            registrar("B", f"{nombre}: pulso 500 ms y DETENER posterior", f"[{5 if dir_ == 1 else 6}, 9], duración 500", f"códigos {seq}, duración {solicitudes[d0]['cuerpo'].get('duracion_ms') if seq else '—'}", seq == [5 if dir_ == 1 else 6, 9] and solicitudes[d0]["cuerpo"].get("duracion_ms") == 500)
            await pg.wait_for_timeout(500)
        await pg.mouse.up()
        await pg.wait_for_timeout(300)
        for comando in ["LUCES", "BOCINA", "VELOCIDAD"]:
            t0, d0 = time.time(), len(solicitudes)
            await pg.click(f".mecanismos [data-comando={comando}]")
            await pg.wait_for_timeout(500)
            await verificar_cadena(f"Botón táctil {comando}", comando, t0, d0)
        (SALIDA / "eventos_wss_externo.json").write_text(json.dumps([{k: v for k, v in e.items() if k != "_recibido"} for e in externo.eventos[-40:]], ensure_ascii=False, indent=2))

        # ------------------------------------------------------------- C: robustez
        await sostener()
        await pg.wait_for_timeout(300)
        d0 = len(solicitudes)
        await poner(pg, 3300, adelante=22)
        avanzar = [c for c in cods(d0) if c == 1]
        registrar("C", "Sin ráfagas: inclinación sostenida 3.3 s (~200 muestras)", "≤ 4 solicitudes (transición + renovación por segundo)", f"{len(avanzar)} solicitudes", 1 <= len(avanzar) <= 4)
        d0 = len(solicitudes)
        await poner(pg, 900, adelante=0, lateral=22)
        registrar("C", "Cambio de dirección AVANZAR → GIRAR_DERECHA", "DETENER (9) y luego 4", f"códigos {cods(d0)}", cods(d0)[:2] == [9, 4])
        await poner(pg, 600, lateral=0)
        d0 = len(solicitudes)
        await poner(pg, 900, adelante=22, lateral=20)
        registrar("C", "Conflicto: dos ejes a la vez", "DETENER y ningún movimiento", f"códigos {cods(d0)}", all(c == 9 for c in cods(d0)))
        await poner(pg, 600, adelante=0, lateral=0)
        await pg.mouse.up()
        await poner(pg, 400, alphaBase=350)
        await pg.click("#btn-calibrar")
        await pg.wait_for_timeout(2400)
        await sostener()
        await pg.wait_for_timeout(300)
        d0 = len(solicitudes)
        await poner(pg, 900, derecha=-25)                       # 350° → 15°: cruza 359°/0°
        registrar("C", "Cruce 359°/0° (350° → 15°)", "MOVER_IZQUIERDA (7), sin saltos de 335°", f"códigos {cods(d0)}", cods(d0)[:1] == [7])
        await poner(pg, 700, derecha=0)
        d0 = len(solicitudes)
        await pg.evaluate("() => window.__sacudir(1)")
        await poner(pg, 1500, adelante=22)                     # el teléfono queda inclinado después de sacudir
        seq = cods(d0)
        registrar("C", "Sacudida arriba: una sola orden, frenado no cuenta como BAJAR", "[5, 9] y nada más", f"códigos {seq}", seq == [5, 9])
        registrar("C", "Tras la sacudida, inclinado, no se mueve", "sin AVANZAR hasta volver a neutral", f"códigos {seq}", 1 not in seq)
        d0 = len(solicitudes)
        await poner(pg, 600, adelante=0)
        await poner(pg, 900, adelante=22)
        registrar("C", "Neutral recuperada → vuelve a mover", "AVANZAR (1)", f"códigos {cods(d0)}", 1 in cods(d0))
        d0 = len(solicitudes)
        await pg.mouse.up()
        await pg.wait_for_timeout(500)
        registrar("C", "Soltar la habilitación en movimiento", "DETENER y DESARMADO", f"códigos {cods(d0)}, {await estado()}", cods(d0) == [9] and (await estado()) == "DESARMADO")
        await poner(pg, 600, adelante=0)
        d0 = len(solicitudes)
        await sostener()
        await poner(pg, 3000, ruido=4)
        registrar("C", "Movimientos cotidianos (±4° y ±1.5 m/s² de ruido, 3 s)", "0 órdenes falsas", f"códigos {cods(d0)}", not cods(d0))
        await poner(pg, 300, ruido=0)
        await poner(pg, 700, adelante=22)
        d0 = len(solicitudes)
        await poner(pg, 600, activo=False)                      # se dejan de recibir muestras
        registrar("C", "Pérdida de sensores en movimiento", "DETENER y DESARMADO", f"códigos {cods(d0)}, {await estado()}", cods(d0)[:1] == [9] and (await estado()) == "DESARMADO")
        await pg.mouse.up()
        await poner(pg, 500, activo=True, adelante=0)
        await sostener()
        await poner(pg, 700, adelante=22)
        d0 = len(solicitudes)
        await poner(pg, 500, angulo=90)
        registrar("C", "Pantalla girada en movimiento", "DETENER y DESARMADO", f"códigos {cods(d0)}, {await estado()}", cods(d0)[:1] == [9] and (await estado()) == "DESARMADO")
        await pg.mouse.up()
        await poner(pg, 500, angulo=0, adelante=0)

        # ------------------------------------------------------------- D: fallos
        async def armar_y_avanzar():
            if not await pg.is_checked("#sw-envio"):
                await pg.wait_for_function("document.getElementById('ind-wss').dataset.estado === 'ok'", timeout=20000)
                await pg.click("#sw-envio")
                await pg.wait_for_timeout(300)
            await sostener()
            await poner(pg, 700, adelante=22)

        await armar_y_avanzar()
        d0 = len(solicitudes)
        await pg.click("#btn-caida-wss")                         # mueve el puntero: suelta la habilitación (DETENER) antes de la caída
        await pg.wait_for_timeout(700)
        await pg.screenshot(path=str(SALIDA / "D_wss.png"))
        registrar("D", "Desconexión WSS", "ERROR, envío deshabilitado, DETENER enviado", f"{await estado()}, códigos {cods(d0)}, envío {'sí' if await pg.is_checked('#sw-envio') else 'no'}",
                  (await estado()) == "ERROR" and 9 in cods(d0) and not await pg.is_checked("#sw-envio"))
        await pg.mouse.up()
        await poner(pg, 300, adelante=0)
        await pg.wait_for_function("document.getElementById('ind-wss').dataset.estado === 'ok'", timeout=20000)
        n1 = len(solicitudes)
        await pg.wait_for_timeout(1500)
        registrar("D", "WSS reconectado sin rearme automático", "sigue en ERROR sin enviar", f"{await estado()}, {len(solicitudes) - n1} POST", (await estado()) == "ERROR" and len(solicitudes) == n1)

        async def falla_avanzar(route):
            if json.loads(route.request.post_data or "{}").get("codigo") == 1:
                return await route.fulfill(status=500, content_type="application/json", body=json.dumps({"detail": "Error simulado"}))
            await route.continue_()
        await pg.route("**/vehiculos/1/movimientos", falla_avanzar)
        d0 = len(solicitudes)
        await armar_y_avanzar()
        await pg.wait_for_timeout(800)
        registrar("D", "Error HTTP 500 en AVANZAR", "ERROR e intento de DETENER, sin reenvío", f"{await estado()}, códigos {cods(d0)}", (await estado()) == "ERROR" and cods(d0) == [1, 9])
        await pg.mouse.up()
        await pg.unroute("**/vehiculos/1/movimientos")
        await poner(pg, 300, adelante=0)

        await armar_y_avanzar()
        d0 = len(solicitudes)
        await ctx.set_offline(True)
        await pg.wait_for_timeout(1200)
        registrar("D", "Pérdida de red", "ERROR sin prometer DETENER remoto", f"{await estado()}, solicitudes nuevas {cods(d0)}", (await estado()) == "ERROR" and 9 not in cods(d0))
        await pg.mouse.up()
        await ctx.set_offline(False)
        await poner(pg, 3500, adelante=0)
        registrar("D", "Red recuperada sin rearme automático", "envío deshabilitado", f"{await estado()}, envío {'sí' if await pg.is_checked('#sw-envio') else 'no'}", not await pg.is_checked("#sw-envio"))
        await pg.wait_for_function("document.getElementById('ind-wss').dataset.estado === 'ok'", timeout=20000)
        await pg.click("#sw-envio")
        await sostener()
        await pg.wait_for_timeout(400)
        registrar("D", "Rearme manual", "ARMADO", await estado(), (await estado()) in ("ARMADO", "ENVIANDO"))
        await pg.mouse.up()

        # ------------------------------------------------------------- E: interfaz y limitaciones
        d0 = len(solicitudes)
        await pg.focus("#btn-detener")
        await pg.keyboard.press("Escape")
        await pg.wait_for_timeout(400)
        foco = await pg.evaluate("() => { document.getElementById('btn-detener').focus(); return getComputedStyle(document.activeElement).outlineStyle; }")
        registrar("E", "DETENER con teclado (Esc) y foco visible", "DETENER enviado, contorno visible", f"códigos {cods(d0)}, foco {foco}", 9 in cods(d0) and foco != "none")
        desborde = await pg.evaluate("document.documentElement.scrollWidth - innerWidth")
        registrar("E", "Escritorio 1440×900", "sin desborde horizontal", f"{desborde}px", desborde <= 0)
        await pg.screenshot(path=str(SALIDA / "E_escritorio.png"), full_page=True)

        movil = await contexto(nav, viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pm = await movil.new_page()
        await pm.goto(APP)
        await pm.evaluate("() => Object.assign(window.__sensor, { activo: true, adelante: 0 })")
        await pm.click("#btn-sensores")
        await pm.wait_for_timeout(900)
        await pm.click("#btn-calibrar")
        await pm.wait_for_timeout(2400)
        await pm.evaluate("() => Object.assign(window.__sensor, { lateral: -20 })")
        await pm.wait_for_timeout(600)
        desborde = await pm.evaluate("document.documentElement.scrollWidth - innerWidth")
        await pm.screenshot(path=str(SALIDA / "E_movil.png"))
        await pm.screenshot(path=str(SALIDA / "E_movil_completo.png"), full_page=True)
        registrar("E", "Teléfono 390×844", "sin desborde, gesto visible", f"desborde {desborde}px · {await pm.inner_text('#gesto-actual')}", desborde <= 0)

        negado = await contexto(nav, viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        await negado.add_init_script("DeviceOrientationEvent.requestPermission = async () => 'denied'; DeviceMotionEvent.requestPermission = async () => 'denied';")
        pn = await negado.new_page()
        await pn.goto(APP)
        await pn.click("#btn-sensores")
        await pn.wait_for_timeout(500)
        txt = await pn.inner_text("#ind-sensores")
        registrar("E", "Permiso denegado", "indicador «Permiso denegado» y botón de mover deshabilitado", txt.replace(chr(10), " "), "denegado" in txt and await pn.is_disabled("#btn-mantener"))

        sin = await nav.new_context(viewport={"width": 390, "height": 844}, bypass_csp=True)
        await sin.route("https://cdn.jsdelivr.net/**", ruta_cdn)
        await sin.add_init_script("delete window.DeviceOrientationEvent; delete window.DeviceMotionEvent;")
        ps = await sin.new_page()
        await ps.goto(APP)
        await ps.click("#btn-sensores")
        await ps.wait_for_timeout(500)
        txt = await ps.inner_text("#ind-sensores")
        registrar("E", "Sensores no disponibles", "indicador «No disponibles»", txt.replace(chr(10), " "), "No disponibles" in txt)

        quieto = await contexto(nav, viewport={"width": 1280, "height": 800})
        pq = await quieto.new_page()
        await pq.goto(APP)
        await pq.click("#btn-sensores")                         # API presente pero sin eventos (escritorio)
        await pq.wait_for_timeout(2300)
        txt = await pq.inner_text("#ind-sensores")
        registrar("E", "Escritorio sin giroscopio (sin eventos)", "indicador «Sin datos»", txt.replace(chr(10), " "), "Sin datos" in txt)

        registrar("E", "Consola del navegador sin errores (excepto el 500 provocado)", "0 errores", f"{len(errores)} {errores[:2]}", not errores)
        await nav.close()
    externo.tarea.cancel()
    (SALIDA / "resultados.json").write_text(json.dumps(RESULTADOS, ensure_ascii=False, indent=2))
    print(f"\n{sum(r['resultado'] == 'Aprobado' for r in RESULTADOS)}/{len(RESULTADOS)} aprobadas")


if __name__ == "__main__":
    asyncio.run(main())
