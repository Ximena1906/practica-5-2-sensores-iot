import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizarAngulo, diferenciaCircular, mediaCircular, calibrar, relativo, interpretar, suavizar,
  NEUTRAL as G_NEUTRAL, CONFLICTO, INVALIDO,
} from '../js/orientation-engine.js';
import { NEUTRAL, orientacion, ruido } from './muestras-sinteticas.mjs';

const gesto = (m, extra = {}) => interpretar(m, { neutral: NEUTRAL, ...extra }).gesto;

test('normalización circular y cruce 359°/0°', () => {
  assert.equal(normalizarAngulo(359), -1);
  assert.equal(normalizarAngulo(-181), 179);
  assert.equal(normalizarAngulo(540), 180);
  assert.equal(diferenciaCircular(1, 359), 2);
  assert.equal(diferenciaCircular(359, 1), -2);
  assert.ok(Math.abs(mediaCircular([358, 359, 0, 1, 2])) < 1e-9);
});

test('neutral y dentro de las zonas muertas (10° orugas, 15° cabina) → NEUTRAL', () => {
  assert.equal(gesto(orientacion()), G_NEUTRAL);
  assert.equal(gesto(orientacion({ adelante: 9 })), G_NEUTRAL);
  assert.equal(gesto(orientacion({ lateral: -9.5 })), G_NEUTRAL);
  assert.equal(gesto(orientacion({ derecha: 14 })), G_NEUTRAL);
});

test('los seis gestos de orientación', () => {
  const casos = [
    [{ adelante: 20 }, 'INCLINAR_ADELANTE'], [{ adelante: -20 }, 'INCLINAR_ATRAS'],
    [{ lateral: -20 }, 'INCLINAR_IZQUIERDA'], [{ lateral: 20 }, 'INCLINAR_DERECHA'],
    [{ derecha: -30 }, 'ROTAR_IZQUIERDA'], [{ derecha: 30 }, 'ROTAR_DERECHA'],
  ];
  for (const [rel, esperado] of casos) assert.equal(gesto(orientacion(rel)), esperado, JSON.stringify(rel));
});

test('rotación que cruza 0°/360° respecto a la neutral', () => {
  const base = { alpha: 5, beta: 35, gamma: 0 };
  assert.equal(interpretar({ alpha: 340, beta: 35, gamma: 0 }, { neutral: base }).gesto, 'ROTAR_DERECHA');   // 5 → 340 = −25°
  assert.equal(interpretar({ alpha: 30, beta: 35, gamma: 0 }, { neutral: base }).gesto, 'ROTAR_IZQUIERDA');  // +25°
  assert.equal(interpretar({ alpha: 359, beta: 35, gamma: 0 }, { neutral: base }).gesto, G_NEUTRAL);         // −6°
});

test('histéresis: el eje activo se mantiene hasta bajar de 10 − 4 = 6°', () => {
  const m = orientacion({ adelante: 8 });
  assert.equal(gesto(m), G_NEUTRAL);
  assert.equal(gesto(m, { previo: 'INCLINAR_ADELANTE' }), 'INCLINAR_ADELANTE');
  assert.equal(gesto(orientacion({ adelante: 5 }), { previo: 'INCLINAR_ADELANTE' }), G_NEUTRAL);
});

test('dominancia: inclinación principal con desvío pequeño no es conflicto; dos ejes parecidos sí', () => {
  assert.equal(gesto(orientacion({ adelante: 25, lateral: 11 })), 'INCLINAR_ADELANTE');
  assert.equal(gesto(orientacion({ adelante: 20, lateral: 18 })), CONFLICTO);
  assert.equal(gesto(orientacion({ lateral: 20, derecha: 28 })), CONFLICTO);   // 2.0 vs 1.87
});

test('datos inválidos: null, sin calibración, pantalla girada, fuera de rango', () => {
  assert.equal(gesto({ alpha: null, beta: 30, gamma: 0 }), INVALIDO);
  assert.equal(gesto(undefined), INVALIDO);
  assert.equal(interpretar(orientacion(), { neutral: null }).gesto, INVALIDO);
  assert.equal(gesto(orientacion(), { anguloPantalla: 90 }), INVALIDO);
  assert.equal(gesto(orientacion(), { anguloPantalla: 270 }), INVALIDO);
  assert.equal(gesto(orientacion({ adelante: 70 })), INVALIDO);
});

test('inversión de signos para corregir un teléfono real', () => {
  assert.equal(gesto(orientacion({ adelante: 20 }), { invertir: { beta: true } }), 'INCLINAR_ATRAS');
  assert.equal(gesto(orientacion({ derecha: 30 }), { invertir: { alpha: true } }), 'ROTAR_IZQUIERDA');
});

test('calibración: mediana con ruido, rechazo si se mueve o hay pocas muestras', () => {
  const quietas = Array.from({ length: 30 }, (_, i) => ({ alpha: (359 + ruido(i, 1.5) + 360) % 360, beta: 40 + ruido(i + 1, 1.5), gamma: -3 + ruido(i + 2, 1.5) }));
  const c = calibrar(quietas);
  assert.ok(c.ok, c.mensaje);
  assert.ok(Math.abs(diferenciaCircular(c.neutral.alpha, 359)) < 1.5);
  assert.ok(Math.abs(c.neutral.beta - 40) < 1.5);
  assert.equal(calibrar(quietas.slice(0, 5)).ok, false);
  const movidas = quietas.map((m, i) => ({ ...m, beta: m.beta + i }));
  assert.equal(calibrar(movidas).ok, false);
  assert.equal(calibrar([...quietas, { alpha: null, beta: 1, gamma: 2 }]).ok, true, 'ignora lecturas nulas');
});

test('ruido de ±3° alrededor de la neutral nunca sale de NEUTRAL (con filtro)', () => {
  let f = null;
  for (let i = 0; i < 300; i += 1) {
    f = suavizar(f, orientacion({ adelante: ruido(i, 3), lateral: ruido(i + 7, 3), derecha: ruido(i + 13, 3) }));
    assert.equal(gesto(f), G_NEUTRAL, `muestra ${i}`);
  }
});

test('relativo: signos de intención', () => {
  const r = relativo(orientacion({ adelante: 12, lateral: -7, derecha: 20 }), NEUTRAL);
  assert.ok(Math.abs(r.adelante - 12) < 1e-9 && Math.abs(r.lateral + 7) < 1e-9 && Math.abs(r.rotacion - 20) < 1e-9);
});
