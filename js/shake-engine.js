/**
 * Motor de sacudidas verticales → SACUDIR_ARRIBA (subir pala) / SACUDIR_ABAJO (bajar pala).
 * Sin DOM ni red. Recibe muestras de DeviceMotionEvent y la orientación válida, y devuelve
 * a lo sumo un evento por gesto.
 *
 * Una sacudida hacia ARRIBA tiene dos fases en el eje vertical del mundo:
 *   1) aceleración hacia arriba  (a_v > +umbral)   ← define la dirección
 *   2) frenado contrario         (a_v < −umbral)   ← confirma el gesto, NO es otra orden
 * El frenado debe llegar entre `ventanaMin` y `ventanaMax` ms después del inicio.
 * Tras reconocerla hay un bloqueo (`bloqueoSacudida`) en el que no se cuenta nada más.
 */
import { UMBRALES } from './config.js';

export const G = 9.80665;
const r = Math.PI / 180;
const finito = (v) => typeof v === 'number' && Number.isFinite(v);
const vectorValido = (v) => Boolean(v) && finito(v.x) && finito(v.y) && finito(v.z);

/**
 * Proyecta una aceleración del marco del teléfono al eje vertical del mundo (positivo hacia arriba)
 * con la matriz de rotación de DeviceOrientation (W3C). alpha no influye en la componente vertical.
 *   a_v = −cos(beta)·sin(gamma)·ax + sin(beta)·ay + cos(beta)·cos(gamma)·az
 */
export function verticalMundo(a, { beta, gamma }) {
  const cb = Math.cos(beta * r), sb = Math.sin(beta * r);
  const cg = Math.cos(gamma * r), sg = Math.sin(gamma * r);
  return -cb * sg * a.x + sb * a.y + cb * cg * a.z;
}

/**
 * Estimador de gravedad para teléfonos que no entregan `acceleration` (sin gravedad).
 * Filtro paso bajo de accelerationIncludingGravity; la componente vertical lineal es la
 * proyección sobre la dirección de la gravedad estimada (no depende del signo del fabricante).
 */
export function crearEstimadorGravedad({ k = UMBRALES.gravedadFiltro, tolerancia = UMBRALES.gravedadTolerancia } = {}) {
  let g = null;
  let n = 0;
  let fiable = false;       // con histéresis: durante una sacudida |g| estimada se desvía un poco sin dejar de ser fiable
  return {
    actualizar(aig) {
      if (!vectorValido(aig)) return null;
      g = g ? { x: k * g.x + (1 - k) * aig.x, y: k * g.y + (1 - k) * aig.y, z: k * g.z + (1 - k) * aig.z } : { ...aig };
      n += 1;
      const mod = Math.hypot(g.x, g.y, g.z);
      const error = Math.abs(mod - G);
      if (!fiable && n >= 15 && error <= tolerancia) fiable = true;
      else if (fiable && error > 3 * tolerancia) fiable = false;
      const lineal = { x: aig.x - g.x, y: aig.y - g.y, z: aig.z - g.z };
      const vertical = mod > 0 ? (lineal.x * g.x + lineal.y * g.y + lineal.z * g.z) / mod : 0;
      return { vertical, fiable, modulo: mod };
    },
    reiniciar() { g = null; n = 0; fiable = false; },
  };
}

/**
 * Detector de sacudidas con estado propio (una instancia por sesión de sensores).
 * procesar(muestra, orientacion, t) → { evento, enCurso, vertical, metodo, fiable }
 *   muestra:    { acceleration, accelerationIncludingGravity } de DeviceMotionEvent
 *   orientacion: { beta, gamma } válida (necesaria si se usa `acceleration`)
 *   t:          tiempo monotónico en ms
 */
export function crearDetectorSacudidas({ umbrales = UMBRALES } = {}) {
  const gravedad = crearEstimadorGravedad();
  let fase = null;          // { dir: 'ARRIBA'|'ABAJO', t0 }
  let bloqueoHasta = -Infinity;

  function medirVertical(muestra, orientacion) {
    if (vectorValido(muestra?.acceleration) && orientacion && finito(orientacion.beta) && finito(orientacion.gamma)) {
      return { vertical: verticalMundo(muestra.acceleration, orientacion), metodo: 'acceleration + orientación', fiable: true };
    }
    const est = gravedad.actualizar(muestra?.accelerationIncludingGravity);
    if (!est) return { vertical: null, metodo: 'sin datos', fiable: false };
    return { vertical: est.vertical, metodo: 'gravedad estimada', fiable: est.fiable };
  }

  return {
    procesar(muestra, orientacion, t) {
      const m = medirVertical(muestra, orientacion);
      const base = { evento: null, vertical: m.vertical, metodo: m.metodo, fiable: m.fiable };
      if (!m.fiable || m.vertical === null) { fase = null; return { ...base, enCurso: false }; }
      const u = umbrales.umbralSacudida;
      const a = m.vertical;
      if (t < bloqueoHasta) return { ...base, enCurso: true };     // bloqueo: el frenado no cuenta como otra orden
      if (!fase) {
        if (a > u) fase = { dir: 'ARRIBA', t0: t };
        else if (a < -u) fase = { dir: 'ABAJO', t0: t };
        return { ...base, enCurso: Boolean(fase) };
      }
      const dt = t - fase.t0;
      if (dt > umbrales.ventanaMax) {                               // nunca frenó: no era una sacudida
        fase = null;
        return { ...base, enCurso: false };
      }
      const frenado = fase.dir === 'ARRIBA' ? a < -u : a > u;
      if (frenado) {
        const dir = fase.dir;
        fase = null;
        if (dt < umbrales.ventanaMin) {                             // demasiado rápido: vibración/golpe, se ignora
          bloqueoHasta = t + umbrales.ventanaMin;
          return { ...base, enCurso: true };
        }
        bloqueoHasta = t + umbrales.bloqueoSacudida;
        return { ...base, evento: dir === 'ARRIBA' ? 'SACUDIR_ARRIBA' : 'SACUDIR_ABAJO', enCurso: true };
      }
      return { ...base, enCurso: true };
    },
    reiniciar() { fase = null; bloqueoHasta = -Infinity; gravedad.reiniciar(); },
  };
}
