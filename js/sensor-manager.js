/**
 * Gestor de sensores inerciales: permisos, listeners, marcas de tiempo monotónicas y validez.
 * Solo lee y reenvía muestras; NO interpreta gestos ni envía nada a la red.
 *
 *  - deviceorientation → { alpha, beta, gamma } en grados, absolute
 *  - devicemotion      → acceleration (m/s², sin gravedad), accelerationIncludingGravity (m/s²),
 *                        rotationRate (°/s), interval (ms)
 *  - requestPermission() se llama SOLO desde un gesto del usuario (iOS 13+ lo exige).
 *  - Requiere contexto seguro (HTTPS o localhost).
 */
const finito = (v) => typeof v === 'number' && Number.isFinite(v);
const vector = (v) => (v && finito(v.x) && finito(v.y) && finito(v.z) ? { x: v.x, y: v.y, z: v.z } : null);

export class ErrorSensores extends Error {
  constructor(codigo, mensaje) { super(mensaje); this.codigo = codigo; }
}

/** Qué ofrece este navegador, sin pedir permisos. */
export function disponibilidad(win = globalThis) {
  const orientacion = typeof win.DeviceOrientationEvent !== 'undefined';
  const movimiento = typeof win.DeviceMotionEvent !== 'undefined';
  return {
    seguro: Boolean(win.isSecureContext),
    orientacion,
    movimiento,
    pidePermiso: Boolean(
      (orientacion && typeof win.DeviceOrientationEvent.requestPermission === 'function')
      || (movimiento && typeof win.DeviceMotionEvent.requestPermission === 'function'),
    ),
  };
}

/** Ángulo de la pantalla (0 = vertical normal). */
export function anguloPantalla(win = globalThis) {
  const so = win.screen?.orientation;
  if (so && finito(so.angle)) return so.angle;
  if (finito(win.orientation)) return win.orientation;   // Safari antiguo
  return 0;
}

export function crearGestorSensores({ win = globalThis, alOrientacion = () => {}, alMovimiento = () => {}, alEstado = () => {}, sinDatosMs = 1500 } = {}) {
  let activo = false;
  let ultimaOrientacion = null;   // { alpha, beta, gamma, absolute, t }
  let ultimoMovimiento = null;    // { acceleration, accelerationIncludingGravity, rotationRate, interval, t }
  let vigilante = null;
  const ahora = () => win.performance.now();

  function enOrientacion(e) {
    const t = finito(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : ahora();
    ultimaOrientacion = {
      alpha: finito(e.alpha) ? e.alpha : null,
      beta: finito(e.beta) ? e.beta : null,
      gamma: finito(e.gamma) ? e.gamma : null,
      absolute: Boolean(e.absolute),
      t,
    };
    alOrientacion(ultimaOrientacion);
  }

  function enMovimiento(e) {
    const t = finito(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : ahora();
    const rr = e.rotationRate;
    ultimoMovimiento = {
      acceleration: vector(e.acceleration),
      accelerationIncludingGravity: vector(e.accelerationIncludingGravity),
      rotationRate: rr && finito(rr.alpha) && finito(rr.beta) && finito(rr.gamma) ? { alpha: rr.alpha, beta: rr.beta, gamma: rr.gamma } : null,
      interval: finito(e.interval) ? e.interval : null,
      t,
    };
    alMovimiento(ultimoMovimiento);
  }

  async function pedir(Clase) {
    if (!Clase || typeof Clase.requestPermission !== 'function') return 'granted';
    try { return await Clase.requestPermission(); } catch (e) { return `error: ${e?.message || e}`; }
  }

  return {
    get activo() { return activo; },
    get ultimaOrientacion() { return ultimaOrientacion; },
    get ultimoMovimiento() { return ultimoMovimiento; },

    /** Debe llamarse desde un clic/toque. Lanza ErrorSensores con un mensaje para la interfaz. */
    async activar() {
      const d = disponibilidad(win);
      if (!d.seguro) throw new ErrorSensores('inseguro', 'Los sensores solo funcionan en HTTPS (o localhost).');
      if (!d.orientacion && !d.movimiento) throw new ErrorSensores('ausente', 'Este navegador no ofrece DeviceOrientationEvent ni DeviceMotionEvent.');
      const permisoO = d.orientacion ? await pedir(win.DeviceOrientationEvent) : 'no disponible';
      const permisoM = d.movimiento ? await pedir(win.DeviceMotionEvent) : 'no disponible';
      if (permisoO !== 'granted' && permisoM !== 'granted') {
        throw new ErrorSensores('denegado', `Permiso denegado (orientación: ${permisoO}, movimiento: ${permisoM}). En iOS: Ajustes → Safari → Movimiento y orientación.`);
      }
      ultimaOrientacion = null; ultimoMovimiento = null;
      if (permisoO === 'granted') win.addEventListener('deviceorientation', enOrientacion);
      if (permisoM === 'granted') win.addEventListener('devicemotion', enMovimiento);
      activo = true;
      const inicio = ahora();
      clearInterval(vigilante);
      vigilante = setInterval(() => {                   // ¿llegan datos? (en escritorio la API existe pero no emite)
        if (!activo) return;
        const sinO = !ultimaOrientacion || ultimaOrientacion.alpha === null;
        if (sinO && ahora() - inicio > sinDatosMs) alEstado({ tipo: 'sin-datos', mensaje: 'No llegan lecturas de orientación: el dispositivo no tiene giroscopio o el navegador no las entrega.' });
      }, 500);
      alEstado({ tipo: 'activo', permisos: { orientacion: permisoO, movimiento: permisoM } });
      return { orientacion: permisoO, movimiento: permisoM };
    },

    /** Retira los listeners: ninguna muestra posterior puede producir comandos. */
    desactivar() {
      win.removeEventListener('deviceorientation', enOrientacion);
      win.removeEventListener('devicemotion', enMovimiento);
      clearInterval(vigilante);
      vigilante = null;
      activo = false;
      ultimaOrientacion = null;
      ultimoMovimiento = null;
      alEstado({ tipo: 'inactivo' });
    },

    /** ¿La última orientación es reciente y completa? */
    orientacionVigente(maxEdadMs, t = ahora()) {
      const o = ultimaOrientacion;
      return Boolean(activo && o && o.alpha !== null && o.beta !== null && o.gamma !== null && t - o.t <= maxEdadMs);
    },
  };
}
