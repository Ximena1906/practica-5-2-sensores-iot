/**
 * Motor de orientación: inclinaciones (beta, gamma) y rotación (alpha) → candidato de comando.
 * Funciones PURAS: sin DOM, sin red y sin estado global. Reciben la muestra, la calibración
 * y la configuración y devuelven el candidato; el filtro temporal lo hace command-controller.js.
 *
 * Ejes de DeviceOrientationEvent (W3C, teléfono en vertical, pantalla hacia ti):
 *   alpha (Z) 0…360  · aumenta al girar el teléfono en sentido antihorario visto desde arriba
 *   beta  (X) −180…180 · inclinación adelante/atrás (0 = plano, 90 = vertical)
 *   gamma (Y) −90…90 · inclinación lateral (positivo = lado derecho hacia abajo)
 * Los signos se verifican con el teléfono real y se pueden invertir en la calibración.
 */
import { UMBRALES } from './config.js';

export const NEUTRAL = 'NEUTRAL';
export const CONFLICTO = 'CONFLICTO';
export const INVALIDO = 'INVALIDO';

/** Lleva cualquier ángulo al intervalo (−180, 180]. */
export function normalizarAngulo(a) {
  let x = ((a % 360) + 360) % 360;
  if (x > 180) x -= 360;
  return x;
}

/** Diferencia circular a − b en (−180, 180]: 359° − 1° = −2°, no 358°. */
export const diferenciaCircular = (a, b) => normalizarAngulo(a - b);

const finito = (v) => typeof v === 'number' && Number.isFinite(v);

/** Una muestra de orientación es utilizable si los tres ángulos son números finitos. */
export function muestraValida(m) {
  return Boolean(m) && finito(m.alpha) && finito(m.beta) && finito(m.gamma);
}

/** Uso fijado en vertical: solo «portrait-primary» (ángulo de pantalla 0). */
export function pantallaVertical(angulo) {
  return angulo === undefined || angulo === null || normalizarAngulo(angulo) === 0;
}

/** Filtro exponencial; alpha se suaviza por el camino corto del círculo. */
export function suavizar(previo, nuevo, k = UMBRALES.suavizado) {
  if (!muestraValida(previo)) return { alpha: nuevo.alpha, beta: nuevo.beta, gamma: nuevo.gamma };
  return {
    alpha: normalizarAngulo(previo.alpha + k * diferenciaCircular(nuevo.alpha, previo.alpha)),
    beta: previo.beta + k * (nuevo.beta - previo.beta),
    gamma: previo.gamma + k * (nuevo.gamma - previo.gamma),
  };
}

const mediana = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Media circular de ángulos en grados. */
export function mediaCircular(angulos) {
  const r = Math.PI / 180;
  const s = angulos.reduce((acc, a) => acc + Math.sin(a * r), 0);
  const c = angulos.reduce((acc, a) => acc + Math.cos(a * r), 0);
  return normalizarAngulo(Math.atan2(s, c) / r);
}

/**
 * Captura la posición neutral a partir de muestras con el teléfono quieto.
 * Exige ≥ 10 muestras válidas y que no se haya movido más de `toleranciaGrados`.
 */
export function calibrar(muestras, { toleranciaGrados = 4 } = {}) {
  const validas = (muestras || []).filter(muestraValida);
  if (validas.length < 10) return { ok: false, mensaje: 'Pocas lecturas válidas: activa los sensores y deja el teléfono quieto.' };
  const alpha = mediaCircular(validas.map((m) => m.alpha));
  const beta = mediana(validas.map((m) => m.beta));
  const gamma = mediana(validas.map((m) => m.gamma));
  const dispersion = Math.max(
    ...validas.map((m) => Math.abs(diferenciaCircular(m.alpha, alpha))),
    ...validas.map((m) => Math.abs(m.beta - beta)),
    ...validas.map((m) => Math.abs(m.gamma - gamma)),
  );
  if (dispersion > toleranciaGrados) return { ok: false, mensaje: `El teléfono se movió ${dispersion.toFixed(1)}° durante la calibración; sostenlo quieto y repite.` };
  if (Math.abs(beta) > 80) return { ok: false, mensaje: 'Inclinación neutral demasiado vertical (|beta| > 80°): usa una postura más cómoda.' };
  return { ok: true, mensaje: 'Posición neutral guardada.', neutral: { alpha, beta, gamma }, muestras: validas.length };
}

/**
 * Diferencias respecto a la neutral, con signo de «intención»:
 *   adelante > 0 → la parte superior se inclina alejándose (beta disminuye)
 *   lateral  > 0 → el lado derecho baja (gamma aumenta)
 *   rotacion > 0 → giro a la DERECHA visto desde arriba (alpha disminuye)
 */
export function relativo(m, neutral, invertir = {}) {
  const s = (eje) => (invertir[eje] ? -1 : 1);
  return {
    adelante: s('beta') * -(m.beta - neutral.beta),
    lateral: s('gamma') * (m.gamma - neutral.gamma),
    rotacion: s('alpha') * -diferenciaCircular(m.alpha, neutral.alpha),
  };
}

const EJES = [
  { eje: 'adelante', zona: 'zonaMuertaOrugas', pos: 'INCLINAR_ADELANTE', neg: 'INCLINAR_ATRAS' },
  { eje: 'lateral', zona: 'zonaMuertaOrugas', pos: 'INCLINAR_DERECHA', neg: 'INCLINAR_IZQUIERDA' },
  { eje: 'rotacion', zona: 'zonaMuertaCabina', pos: 'ROTAR_DERECHA', neg: 'ROTAR_IZQUIERDA' },
];
const EJE_DE_GESTO = Object.fromEntries(EJES.flatMap((e) => [[e.pos, e.eje], [e.neg, e.eje]]));

/**
 * Interpreta una muestra de orientación.
 * @param {{alpha:number,beta:number,gamma:number}} muestra   ya suavizada
 * @param {object} opciones
 *   neutral       calibración { alpha, beta, gamma } (obligatoria)
 *   anguloPantalla screen.orientation.angle (debe ser 0: uso vertical)
 *   previo        gesto anterior (histéresis)
 *   invertir      { alpha, beta, gamma } para corregir signos del teléfono real
 * @returns {{gesto, valido, motivo, rel, conflicto}}
 */
export function interpretar(muestra, { neutral, anguloPantalla = 0, previo = NEUTRAL, invertir = {}, umbrales = UMBRALES } = {}) {
  if (!muestraValida(muestra)) return { gesto: INVALIDO, valido: false, motivo: 'lectura nula o no numérica' };
  if (!muestraValida(neutral)) return { gesto: INVALIDO, valido: false, motivo: 'sin calibración neutral' };
  if (!pantallaVertical(anguloPantalla)) return { gesto: INVALIDO, valido: false, motivo: 'pantalla girada: usa el teléfono en vertical' };
  const rel = relativo(muestra, neutral, invertir);
  if (Math.abs(rel.adelante) > umbrales.maxInclinacion || Math.abs(rel.lateral) > umbrales.maxInclinacion) {
    return { gesto: INVALIDO, valido: false, motivo: 'inclinación fuera de rango', rel };
  }
  const ejePrevio = EJE_DE_GESTO[previo];
  const candidatos = EJES.map((e) => {
    const v = rel[e.eje];
    const umbral = umbrales[e.zona] - (e.eje === ejePrevio ? umbrales.histeresis : 0);
    return { ...e, v, razon: Math.abs(v) / umbrales[e.zona], activo: Math.abs(v) > umbral };
  }).filter((c) => c.activo).sort((a, b) => b.razon - a.razon);

  if (candidatos.length === 0) return { gesto: NEUTRAL, valido: true, rel, conflicto: false };
  const [primero, segundo] = candidatos;
  if (segundo && segundo.razon >= umbrales.dominancia * primero.razon) {
    return { gesto: CONFLICTO, valido: true, rel, conflicto: true, motivo: `${primero.eje} y ${segundo.eje} a la vez` };
  }
  return { gesto: primero.v > 0 ? primero.pos : primero.neg, valido: true, rel, conflicto: false };
}
