# Sensores IoT · Práctica 5.2 — Electrónica sensorial para IoT

Aplicación web **independiente** que interpreta inclinaciones, rotaciones y sacudidas del teléfono
(giroscopio y acelerómetro) para controlar **virtualmente** el Carrito IoT/excavadora. Usa
`DeviceOrientationEvent` y `DeviceMotionEvent`, JavaScript modular, Fetch y WebSocket, y reutiliza la API
FastAPI en AWS EC2 con MySQL en RDS. La validación termina en el **evento WSS**: no se conecta el vehículo
ni se modifica CONTROL, la API o RDS.

- Alumna: **Ximena Nava Escamilla** · Ingeniería en Sistemas Computacionales · TecNM Campus Pachuca
- Asignatura: Implementación de soluciones IoT · Docente: M.C. Víctor Manuel Pinedo Fernández
- API: `https://carrito-ximena.duckdns.org` (Swagger en `/docs`) · WSS `wss://carrito-ximena.duckdns.org/ws/vehiculos/1`

## Arquitectura y flujo

```
Teléfono: giroscopio + acelerómetro (HTTPS, permiso desde un toque)
  └─► sensor-manager.js    listeners deviceorientation / devicemotion, marcas monotónicas, datos nulos/obsoletos
        ├─► orientation-engine.js  (puro) calibración neutral, beta/gamma/alpha relativos, zonas muertas, histéresis,
        │                           dominancia/conflicto, uso vertical → candidato de comando
        └─► shake-engine.js        (puro) aceleración al eje vertical del mundo, 1.ª fase + frenado, bloqueo
              └─► command-controller.js  (sin DOM ni red) estabilidad 250 ms, habilitación mantenida, un movimiento,
                    │                     DETENER prioritario, pulsos, ERROR y rearme manual
                    └─► adaptador → api-client.js  POST /vehiculos/1/movimientos {codigo, duracion_ms, origen:"SENSORES"}
                                                         │ la API registra en RDS y publica
                    ws-client.js  ◄── WSS /ws/vehiculos/1 ── evento "movimiento" con el mismo id_evento
ui.js · app.js: teléfono 3D, brújula relativa, lecturas, indicadores Sensores/WSS/API/RDS, cadena, consola
```

Las lecturas crudas **no salen del teléfono**: solo viajan códigos de comando. Los textos de la red se
insertan con `textContent`.

## Árbol de archivos

```
practica-5-2-sensores-iot/
├── index.html                 interfaz móvil (Bootstrap 5.3.3 con SRI, CSP en <meta>)
├── css/styles.css
├── js/
│   ├── config.js              URL, umbrales, tabla gesto → comando, botones táctiles
│   ├── sensor-manager.js      permisos, listeners, validez de muestras
│   ├── orientation-engine.js  motor puro de inclinación y rotación
│   ├── shake-engine.js        motor puro de sacudidas
│   ├── command-controller.js  estados y arbitraje (sin DOM ni red)
│   ├── api-client.js          REST con timeout y adaptador de comandos
│   ├── ws-client.js           WSS con reconexión exponencial limitada
│   ├── ui.js                  dibujo, lecturas, consola
│   └── app.js                 orquestación
├── assets/favicon.svg
├── tests/                     pruebas unitarias (node --test) y funcionales (Playwright)
└── docs/INTEGRACION_CONTROL.md
```

## Movimientos, comandos y umbrales

Ángulos **relativos a la posición neutral calibrada**; alpha con diferencia circular en (−180°, 180°].

| Movimiento del teléfono | Eje | Umbral inicial | Comando | Código | Tipo |
|---|---|---|---|---|---|
| Inclinar la parte superior hacia delante | beta ↓ | > 10° | AVANZAR | 1 | sostenido |
| Inclinar la parte superior hacia ti | beta ↑ | > 10° | RETROCEDER | 2 | sostenido |
| Bajar el lado izquierdo (orugas) | gamma ↓ | > 10° | GIRAR_IZQUIERDA | 3 | sostenido |
| Bajar el lado derecho (orugas) | gamma ↑ | > 10° | GIRAR_DERECHA | 4 | sostenido |
| Girar el teléfono plano a la izquierda (cabina) | alpha ↑ | > 15° | MOVER_IZQUIERDA | 7 | sostenido |
| Girar el teléfono plano a la derecha (cabina) | alpha ↓ | > 15° | MOVER_DERECHA | 8 | sostenido |
| Sacudida corta hacia arriba (pala) | vertical mundo | > 3.5 m/s² (ajustable 2–8), frenado en 50–400 ms | SUBIR_BRAZO | 5 | pulso 500 ms + DETENER |
| Sacudida corta hacia abajo (pala) | vertical mundo | > 3.5 m/s² (ajustable 2–8), frenado en 50–400 ms | BAJAR_BRAZO | 6 | pulso 500 ms + DETENER |
| Posición neutral, conflicto o datos inválidos | — | — | DETENER | 9 | inmediato |
| Botones táctiles | — | — | LUCES / BOCINA / VELOCIDAD | 10 / 11 / 12 | pulso |

«Cabina» de la excavadora = `MOVER_IZQUIERDA/DERECHA` del catálogo real (botones A/D del control del carrito).
El ángulo del teléfono **no** representa el ángulo físico de la cabina. `DEMO_CONTROL` no se ofrece.

Otros valores (`js/config.js`): histéresis 4°, dominancia 0.7 (si el segundo eje supera el 70 % del primero →
conflicto), límite ±60°, estabilidad 250 ms, datos obsoletos > 300 ms, bloqueo de sacudida 800 ms,
renovación cada 1000 ms con `duracion_ms` 1500.

**Sacudidas.** Con `acceleration` (sin gravedad) se proyecta al eje vertical del mundo con la matriz de
`DeviceOrientation`: `a_v = −cos β·sin γ·ax + sin β·ay + cos β·cos γ·az`. Si `acceleration` es `null`, la gravedad
se estima con un filtro paso bajo de `accelerationIncludingGravity` y la aceleración lineal se proyecta sobre esa
dirección; solo se habilita si |g| estimada es coherente (9.81 ± 1.2 m/s²). La primera fase define la dirección;
el frenado contrario la confirma y **no** cuenta como otra orden.

## Seguridad del control

- Inicia en **modo local** (simulación). El envío a AWS exige sensores reales, calibración, sesión, catálogo,
  API disponible y WSS en línea; aun así queda **DESARMADO**.
- **Habilitación mantenida**: solo hay movimiento mientras se mantiene presionado el botón; armar exige la
  posición **neutral**. Al soltar → DETENER y desarme.
- Un solo movimiento; neutral, conflicto, cambio de dirección → DETENER. Durante una sacudida se suspende la
  orientación; después se exige volver a neutral.
- Datos nulos u obsoletos, pantalla girada, sensores apagados, página oculta, cambio de modo → DETENER y desarme.
- Error HTTP → ERROR e intento de DETENER. Sin red o WSS caído → ERROR (sin red no se promete un STOP remoto).
  **El rearme siempre es manual** y no se reproducen comandos pendientes.
- El futuro *watchdog* y la temporización de motores deben garantizarse en el dispositivo; el cierre de la
  página no es una garantía de detención física.

## Compatibilidad y uso

| Plataforma | Notas |
|---|---|
| Android · Chrome / Edge / Samsung Internet | Sin diálogo de permiso; requiere HTTPS. Entrega `acceleration` (sin gravedad). |
| iOS / iPadOS 13+ · Safari (y Chrome iOS) | `requestPermission()` desde el botón «Activar sensores»; si se negó: Ajustes → Safari → Movimiento y orientación. |
| Firefox Android | Soporta ambos eventos; algunos equipos entregan `acceleration` nulo → se usa la gravedad estimada. |
| Escritorio | La API existe pero no hay eventos («Sin datos»): usar el **Simulador de escritorio** (solo local). |

Uso en vertical (*portrait*): si la pantalla gira, la orientación se marca inválida y se detiene.
Los signos de beta, gamma y alpha se verifican con el teléfono real y pueden invertirse en «Signos de los ejes».

1. Abrir la URL HTTPS en el teléfono → **Activar sensores** → **Calibrar** (2 s quieto en postura cómoda).
2. Practicar en modo local manteniendo presionado el botón.
3. **Iniciar sesión** → **Enviar a AWS** → mantener presionado en neutral → mover.

## Pruebas

```bash
node --test tests/*.test.mjs        # 43 pruebas: orientación, sacudidas, controlador e integración con CONTROL
```

Funcionales A–E (`tests/funcionales/pruebas_funcionales.py`): la app real recibe eventos `deviceorientation` y
`devicemotion` sintéticos (`alimentador-sensores.js`) y un cliente WSS independiente compara cada `id_evento`.
Solo contra un entorno de pruebas, nunca con el vehículo conectado.

```bash
APP_URL=http://localhost:5700/ API_URL=http://localhost:8000 USUARIO=... CLAVE=... python tests/funcionales/pruebas_funcionales.py
```

## Publicación en GitHub Pages

1. Subir el repositorio `practica-5-2-sensores-iot` a GitHub (rutas relativas, sin build).
2. **Settings → Pages → Deploy from a branch → main / (root) → Save**.
3. Abrir `https://ximena1906.github.io/practica-5-2-sensores-iot/` en el teléfono.
4. El origen `https://ximena1906.github.io` ya está autorizado en `CORS_ORIGENES` (es el mismo de CONTROL).

## Checklist de seguridad

- [x] HTTPS (GitHub Pages) y WSS; sin contenido mixto.
- [x] Sin claves AWS/RDS, contraseñas ni tokens en el repositorio; el token vive solo en `sessionStorage`.
- [x] Sin acceso a MySQL desde el navegador; RDS se diagnostica por `/health/db` o se muestra «Sin verificar».
- [x] Se envían comandos, nunca lecturas crudas de los sensores.
- [x] `textContent` para datos remotos; CSP en `<meta>`; permisos de sensores solo tras un toque.
- [x] Envío desarmado por defecto, habilitación mantenida y rearme manual tras cualquier fallo.
- [x] No se ocultan errores ni se simula éxito; el evento WSS no se presenta como movimiento físico.
