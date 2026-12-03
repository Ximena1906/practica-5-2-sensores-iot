/**
 * Configuración pública del control sensorial (práctica 5.2).
 * NO contiene secretos: la contraseña se escribe en el formulario y el token solo vive en
 * sessionStorage mientras la pestaña está abierta.
 *
 * Contratos reales de la API (https://carrito-ximena.duckdns.org/docs), sin cambios en el backend:
 *   POST /auth/login                       form username/password → { access_token, rol, expira_en_segundos }
 *   POST /invitados/sesiones               { id_vehiculo } → { access_token, id_vehiculo, expira_en_segundos, duracion_max_ms }
 *   GET  /vehiculos/{id}/comandos          (Bearer) → [{ id_comando, nombre, codigo, activo }]
 *   POST /vehiculos/{id}/movimientos       (Bearer) { codigo, duracion_ms, origen } → { id_evento, comando, codigo, timestamp, clientes_notificados }
 *   GET  /health · GET /health/db          → disponibilidad de la API y de Amazon RDS
 *   WSS  /ws/vehiculos/{id}?token=<JWT>    → estado_inicial, movimiento (mismo id_evento), error, acceso_revocado, sesion_invitado, pong
 */
export const CONFIG = Object.freeze({
  API_BASE_URL: 'https://carrito-ximena.duckdns.org',
  WS_BASE_URL: 'wss://carrito-ximena.duckdns.org',
  VEHICULO_ID: 1,                // UNI-0001, unidad de exhibición: el vehículo físico NO se conecta en esta práctica
  ORIGEN: 'SENSORES',            // así aparecen estos comandos en MONITOREO y en el historial
  DESARROLLADORA: 'Ximena Nava Escamilla',

  TIEMPO_ESPERA_MS: 8000,        // timeout de cada solicitud REST
  SALUD_CADA_MS: 15000,          // consulta de /health y /health/db
  WS_PING_MS: 20000,
  WS_REINTENTOS_MAX: 6,
  WS_ESPERA_MIN_MS: 1000,
  WS_ESPERA_MAX_MS: 15000,
  LINEAS_CONSOLA: 60,
});

/**
 * Umbrales iniciales (ajustables con pruebas en el teléfono real).
 * Orientación en grados respecto a la posición neutral calibrada; aceleración en m/s².
 */
export const UMBRALES = Object.freeze({
  // --- Orientación (orientation-engine.js)
  zonaMuertaOrugas: 10,          // beta/gamma: dentro de ±10° no hay movimiento
  zonaMuertaCabina: 15,          // alpha: dentro de ±15° no hay giro de cabina
  histeresis: 4,                 // un eje activo se conserva hasta bajar de (zona muerta − histeresis)
  dominancia: 0.7,               // si el 2.º eje supera el 70 % del 1.º (ambos fuera de zona) → conflicto → DETENER
  suavizado: 0.35,               // filtro exponencial de orientación (0 = sin cambio, 1 = sin filtro)
  maxInclinacion: 60,            // más allá de ±60° la lectura se considera fuera de rango (DETENER)
  // --- Datos válidos (sensor-manager.js / controlador)
  muestraVieja: 300,             // ms sin muestras → datos obsoletos → DETENER
  // --- Sacudidas (shake-engine.js)
  umbralSacudida: 3.5,           // m/s² en el eje vertical del mundo (ajustable en la interfaz: 2–8)
  ventanaMin: 50,                // ms entre el inicio del gesto y el frenado contrario
  ventanaMax: 400,
  bloqueoSacudida: 800,          // ms en que no se reconoce otra sacudida (no se cuenta el frenado)
  pulsoSacudida: 500,            // duración simulada del pulso; después se envía DETENER
  gravedadTolerancia: 1.2,       // |g| estimada en 9.81 ± 1.2 m/s² en reposo para volverse fiable (deja de serlo > ±3.6)
  gravedadFiltro: 0.95,          // filtro paso bajo para estimar la gravedad cuando acceleration es null
  // --- Controlador (command-controller.js)
  estableMs: 250,                // un candidato debe mantenerse este tiempo para usarse
  duracionMovimientoMs: 1500,    // duración enviada por cada orden de movimiento
  renovarCadaMs: 1000,           // mientras se mantiene, se renueva (no por muestra del sensor)
  pulsoEsperaMs: 1200,           // separación mínima entre dos pulsos táctiles iguales
});

/**
 * Gesto → comando del catálogo real (los códigos se toman de GET /vehiculos/1/comandos).
 * «Cabina» de la excavadora = MOVER_IZQUIERDA / MOVER_DERECHA en el carrito (botones A / D del control).
 */
export const GESTOS = Object.freeze({
  INCLINAR_ADELANTE: { comando: 'AVANZAR', descripcion: 'Inclina la parte superior del teléfono hacia delante (beta)' },
  INCLINAR_ATRAS: { comando: 'RETROCEDER', descripcion: 'Inclina la parte superior hacia ti (beta)' },
  INCLINAR_IZQUIERDA: { comando: 'GIRAR_IZQUIERDA', descripcion: 'Baja el lado izquierdo del teléfono (gamma): giro de orugas' },
  INCLINAR_DERECHA: { comando: 'GIRAR_DERECHA', descripcion: 'Baja el lado derecho del teléfono (gamma): giro de orugas' },
  ROTAR_IZQUIERDA: { comando: 'MOVER_IZQUIERDA', descripcion: 'Gira el teléfono plano a la izquierda (alpha): giro de cabina' },
  ROTAR_DERECHA: { comando: 'MOVER_DERECHA', descripcion: 'Gira el teléfono plano a la derecha (alpha): giro de cabina' },
  SACUDIR_ARRIBA: { comando: 'SUBIR_BRAZO', descripcion: 'Sacudida corta hacia arriba: subir pala (pulso 500 ms + DETENER)' },
  SACUDIR_ABAJO: { comando: 'BAJAR_BRAZO', descripcion: 'Sacudida corta hacia abajo: bajar pala (pulso 500 ms + DETENER)' },
  NEUTRAL: { comando: 'DETENER', descripcion: 'Posición neutral calibrada: sin movimiento' },
});

/** Mecanismos restantes del catálogo: botones táctiles. DEMO_CONTROL no se ofrece aquí. */
export const BOTONES = Object.freeze(['LUCES', 'BOCINA', 'VELOCIDAD']);

export const TIPO_COMANDO = Object.freeze({
  AVANZAR: 'sostenido', RETROCEDER: 'sostenido', GIRAR_IZQUIERDA: 'sostenido', GIRAR_DERECHA: 'sostenido',
  MOVER_IZQUIERDA: 'sostenido', MOVER_DERECHA: 'sostenido',
  SUBIR_BRAZO: 'sacudida', BAJAR_BRAZO: 'sacudida',
  LUCES: 'pulso', BOCINA: 'pulso', VELOCIDAD: 'pulso',
  DETENER: 'detener',
});
