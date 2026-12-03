/** Generadores de muestras sintéticas de sensores para las pruebas (sin teléfono). */

export const NEUTRAL = Object.freeze({ alpha: 120, beta: 35, gamma: 0 });

/** Muestra de orientación relativa a NEUTRAL: adelante (beta baja), lateral (gamma), rotación a la derecha (alpha baja). */
export function orientacion({ adelante = 0, lateral = 0, derecha = 0, base = NEUTRAL } = {}) {
  return { alpha: ((base.alpha - derecha) % 360 + 360) % 360, beta: base.beta - adelante, gamma: base.gamma + lateral };
}

/** Ruido determinista (pseudoaleatorio) de amplitud `a`. */
export function ruido(i, a) {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return (x - Math.floor(x) - 0.5) * 2 * a;
}

/**
 * Perfil de aceleración vertical de una sacudida: primera fase de duración d1 y amplitud A
 * en la dirección `dir` (+1 arriba, −1 abajo) y frenado contrario de duración d2.
 * Devuelve [{ t, v }] muestreado cada `paso` ms, empezando en t0.
 */
export function sacudida({ dir = 1, A = 9, d1 = 120, d2 = 140, paso = 16, t0 = 0, cola = 400 } = {}) {
  const out = [];
  for (let t = 0; t <= d1 + d2 + cola; t += paso) {
    let v = 0;
    if (t <= d1) v = dir * A * Math.sin(Math.PI * t / d1);
    else if (t <= d1 + d2) v = -dir * A * Math.sin(Math.PI * (t - d1) / d2);
    else v = -dir * 0.25 * A * Math.sin(Math.PI * (t - d1 - d2) / 120) * Math.exp(-(t - d1 - d2) / 150);  // rebote amortiguado
    out.push({ t: t0 + t, v });
  }
  return out;
}

/** Convierte una aceleración vertical del mundo en muestra de DeviceMotionEvent para un teléfono plano (beta=gamma=0). */
export function movimientoPlano(v) {
  return { acceleration: { x: 0, y: 0, z: v }, accelerationIncludingGravity: { x: 0, y: 0, z: v + 9.80665 } };
}
