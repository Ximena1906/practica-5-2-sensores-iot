/**
 * Alimentador de sensores para pruebas funcionales (se inyecta con add_init_script).
 * Emite eventos REALES deviceorientation y devicemotion cada 16 ms con valores sintéticos,
 * de modo que toda la cadena de la app (sensor-manager → motores → controlador → REST/WSS) se ejerce.
 * Nunca forma parte de la aplicación publicada.
 */
(() => {
  const S = { activo: false, alphaBase: 200, betaBase: 40, gammaBase: 0, adelante: 0, lateral: 0, derecha: 0, ruido: 0, perfil: [], angulo: 0, i: 0 };
  window.__sensor = S;
  try { Object.defineProperty(screen.orientation, 'angle', { configurable: true, get: () => S.angulo }); } catch { /* sin screen.orientation */ }
  const ruido = (i, a) => { const x = Math.sin(i * 12.9898) * 43758.5453; return (x - Math.floor(x) - 0.5) * 2 * a; };
  window.__sacudir = (dir) => {
    const out = [];
    for (let t = 0; t <= 520; t += 16) {
      let v = 0;
      if (t <= 120) v = dir * 9 * Math.sin((Math.PI * t) / 120);
      else if (t <= 260) v = -dir * 9 * Math.sin((Math.PI * (t - 120)) / 140);
      out.push(v);
    }
    S.perfil = out;
  };
  setInterval(() => {
    if (!S.activo) return;
    S.i += 1;
    const n = S.ruido;
    const alpha = (((S.alphaBase - S.derecha + ruido(S.i, n)) % 360) + 360) % 360;
    const beta = S.betaBase - S.adelante + ruido(S.i + 7, n);
    const gamma = S.gammaBase + S.lateral + ruido(S.i + 13, n);
    window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha, beta, gamma, absolute: false }));
    const v = S.perfil.length ? S.perfil.shift() : ruido(S.i + 21, n ? 1.5 : 0);
    const b = (beta * Math.PI) / 180;
    const acc = { x: ruido(S.i + 31, n ? 0.5 : 0), y: v * Math.sin(b), z: v * Math.cos(b) };
    window.dispatchEvent(new DeviceMotionEvent('devicemotion', {
      acceleration: acc,
      accelerationIncludingGravity: { x: acc.x, y: acc.y + 9.80665 * Math.sin(b), z: acc.z + 9.80665 * Math.cos(b) },
      rotationRate: { alpha: 0, beta: 0, gamma: 0 },
      interval: 16,
    }));
  }, 16);
})();
