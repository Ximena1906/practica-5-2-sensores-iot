# Guía de integración futura con CONTROL

En esta práctica **no se modifica CONTROL**. Este documento describe cómo incorporar después el control
sensorial junto al joystick (4.1) y la visión por computadora (5.1), sin duplicar lógica ni contratos.
La prueba local que respalda el diseño está en `tests/integracion-control.test.mjs`.

## 1. Qué se reutiliza tal cual

| Módulo | Depende de | Se copia a CONTROL como |
|---|---|---|
| `orientation-engine.js` | `config.js` (UMBRALES) | `assets/js/sensores/orientation-engine.js` |
| `shake-engine.js` | `config.js` (UMBRALES) | `assets/js/sensores/shake-engine.js` |
| `command-controller.js` | `config.js`, `orientation-engine.js` | `assets/js/sensores/command-controller.js` |
| `sensor-manager.js` | navegador (eventos de sensores) | `assets/js/sensores/sensor-manager.js` |
| `UMBRALES`, `GESTOS`, `BOTONES`, `TIPO_COMANDO` | — | `assets/js/sensores/sensores-config.js` (sin URLs) |

**No se copian** `api-client.js` ni `ws-client.js`: CONTROL ya tiene su cliente REST, su sesión y su WSS.
Los motores son funciones puras (reciben muestra, calibración y configuración; devuelven un candidato) y el
controlador expone `iniciar`, `detener`, `actualizar`, `presionar`, `soltar` y `boton`, sin DOM ni red.

## 2. El adaptador: único punto de unión

El controlador solo necesita `{ enviar(solicitud) → { ok, status, datos, error } }`. En CONTROL envuelve la
función que ya usa el joystick (`assets/js/api/cliente.js`):

```js
// CONTROL (futuro): api.ejecutarMovimiento(comando, duracionMs, senal) → POST /vehiculos/{id}/movimientos
// Único cambio previsto ahí: un 4.º parámetro opcional `origen = 'WEB'` (la API ya acepta texto libre).
const adaptadorSensores = {
  async enviar({ comando, duracion_ms }) {
    try {
      const datos = await api.ejecutarMovimiento(comando, duracion_ms, undefined, 'SENSORES');
      return { ok: true, status: 200, datos };
    } catch (e) {
      return { ok: false, status: e.status ?? 0, error: e.message };
    }
  },
};
const sensores = crearControlador({ adaptador: adaptadorSensores, alEvento: mostrarEnPanelSensores });
sensores.configurarCatalogo(await api.comandos());   // el mismo catálogo que ya carga CONTROL
```

Token, manejo de 401, `version_token` y autorización por unidad siguen siendo los de CONTROL. El campo
`origen` (`WEB`, `CV`, `SENSORES`) distingue en el historial y en MONITOREO de dónde vino cada orden.

## 3. Selección exclusiva de la fuente de control

Solo **una** fuente mueve el vehículo: `JOYSTICK`, `VISION` o `SENSORES`.

```js
function crearSelectorFuente({ rest, sensores, vision }) {
  let fuente = 'JOYSTICK';
  return {
    async cambiar(nueva) {
      if (nueva === fuente) return;
      if (fuente === 'SENSORES') sensores.detener('cambio de fuente', { enviar: false });
      if (fuente === 'VISION') vision.desarmar('cambio de fuente');
      await rest.enviar({ comando: 'DETENER', codigo: 9, duracion_ms: 100 });   // STOP al cambiar, siempre
      fuente = nueva;
      if (nueva === 'SENSORES') sensores.iniciar({ modo: 'AWS' });   // DESARMADO: neutral + habilitación mantenida
      if (nueva === 'VISION') vision.iniciar({ modo: 'LOCAL' });     // el armado de visión sigue siendo manual
    },
    permite: (origen) => origen === fuente,                          // el joystick y los demás quedan bloqueados
  };
}
```

Reglas:
1. Cambiar de fuente envía **DETENER** antes de entregar el control.
2. La fuente nueva empieza **desarmada**; los sensores exigen calibración, neutral y habilitación mantenida.
3. Las fuentes inactivas no envían; sus botones se deshabilitan visualmente.
4. El botón DETENER de CONTROL funciona con cualquier fuente.

## 4. Prueba local (sin tocar CONTROL)

| Caso | Resultado esperado |
|---|---|
| JOYSTICK activo + inclinación del teléfono + gesto de visión | solo envía el joystick |
| Cambio a SENSORES | DETENER; DESARMADO; inclinado no arma; en neutral sí; luego AVANZAR (1) |
| Cambio de SENSORES a VISIÓN con movimiento activo | DETENER, sensores desarmados, visión habilitada |

```bash
node --test tests/*.test.mjs
```

## 5. Pasos cuando se integre (práctica posterior)

1. Copiar los módulos de la sección 1 a `assets/js/sensores/` sin cambiar su lógica.
2. Agregar en la vista de manejo el selector `Joystick | Gestos | Sensores` y el panel del teléfono.
3. Agregar a `api.ejecutarMovimiento` el parámetro opcional `origen` y crear el adaptador.
4. Conectar el WSS existente a la correlación por `id_evento`.
5. Repetir las pruebas A–E dentro de CONTROL. No cambiar la API ni RDS.
