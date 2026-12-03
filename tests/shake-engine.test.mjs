import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearDetectorSacudidas, verticalMundo, crearEstimadorGravedad, G } from '../js/shake-engine.js';
import { sacudida, movimientoPlano, ruido } from './muestras-sinteticas.mjs';

const PLANO = { beta: 0, gamma: 0 };
function correr(perfil, { det = crearDetectorSacudidas(), orient = PLANO, muestra = movimientoPlano } = {}) {
  const eventos = [];
  for (const { t, v } of perfil) {
    const r = det.procesar(muestra(v), orient, t);
    if (r.evento) eventos.push({ t, evento: r.evento, metodo: r.metodo });
  }
  return eventos;
}

test('proyección vertical con la orientación (plano, vertical y ladeado)', () => {
  assert.ok(Math.abs(verticalMundo({ x: 0, y: 0, z: 3 }, { beta: 0, gamma: 0 }) - 3) < 1e-9);
  assert.ok(Math.abs(verticalMundo({ x: 0, y: 3, z: 0 }, { beta: 90, gamma: 0 }) - 3) < 1e-9);
  // teléfono a 40° de inclinación: un movimiento vertical de 6 m/s² se reparte en y, z del teléfono
  const b = 40 * Math.PI / 180;
  assert.ok(Math.abs(verticalMundo({ x: 0, y: 6 * Math.sin(b), z: 6 * Math.cos(b) }, { beta: 40, gamma: 0 }) - 6) < 1e-9);
});

test('sacudida ARRIBA → un solo SACUDIR_ARRIBA (el frenado no cuenta como BAJAR)', () => {
  const ev = correr(sacudida({ dir: 1 }));
  assert.deepEqual(ev.map((e) => e.evento), ['SACUDIR_ARRIBA']);
});

test('sacudida ABAJO → un solo SACUDIR_ABAJO', () => {
  assert.deepEqual(correr(sacudida({ dir: -1 })).map((e) => e.evento), ['SACUDIR_ABAJO']);
});

test('dos sacudidas separadas cuentan dos veces; dentro del bloqueo de 800 ms solo una', () => {
  const det = crearDetectorSacudidas();
  const separadas = [...sacudida({ dir: 1, cola: 300 }), ...sacudida({ dir: -1, t0: 1200 })];
  assert.deepEqual(correr(separadas, { det }).map((e) => e.evento), ['SACUDIR_ARRIBA', 'SACUDIR_ABAJO']);
  const det2 = crearDetectorSacudidas();
  const juntas = [...sacudida({ dir: 1, cola: 0 }), ...sacudida({ dir: 1, t0: 300, cola: 0 })];
  assert.equal(correr(juntas, { det: det2 }).length, 1);
});

test('aceleración sin frenado (más de 300 ms) no es sacudida', () => {
  const empuje = Array.from({ length: 40 }, (_, i) => ({ t: i * 16, v: i * 16 < 500 ? 7 : 0 }));
  assert.equal(correr(empuje).length, 0);
});

test('vibración muy rápida (frenado antes de 100 ms) no es sacudida', () => {
  assert.equal(correr(sacudida({ d1: 32, d2: 32, A: 9 })).length, 0);
});

test('movimientos cotidianos (≤ 3 m/s² con ruido) no disparan nada', () => {
  const vida = Array.from({ length: 600 }, (_, i) => ({ t: i * 16, v: 2.5 * Math.sin(i / 7) + ruido(i, 0.5) }));
  assert.equal(correr(vida).length, 0);
});

test('sacudida débil (bajo el umbral de 3.5 m/s²) no cuenta', () => {
  assert.equal(correr(sacudida({ A: 3.0 })).length, 0);
});

test('sin acceleration: gravedad estimada, primero no fiable y luego detecta', () => {
  const soloG = (v) => ({ acceleration: null, accelerationIncludingGravity: { x: 0, y: 0, z: v + G } });
  const det = crearDetectorSacudidas();
  const reposo = Array.from({ length: 30 }, (_, i) => ({ t: i * 16, v: 0 }));
  const ev = correr([...reposo, ...sacudida({ dir: 1, t0: 30 * 16, A: 11 })], { det, muestra: soloG });
  assert.deepEqual(ev.map((e) => e.evento), ['SACUDIR_ARRIBA']);
  assert.equal(ev[0].metodo, 'gravedad estimada');
});

test('estimador de gravedad: invariante al signo del fabricante y rechaza |g| incoherente', () => {
  const est = crearEstimadorGravedad();
  let r;
  for (let i = 0; i < 20; i += 1) r = est.actualizar({ x: 0, y: 0, z: -G });       // signo invertido
  assert.ok(r.fiable);
  r = est.actualizar({ x: 0, y: 0, z: -G - 6 });                                   // empujón hacia arriba en ese marco
  assert.ok(r.vertical > 0, 'la proyección sobre la gravedad estimada no depende del signo');
  const malo = crearEstimadorGravedad();
  for (let i = 0; i < 20; i += 1) r = malo.actualizar({ x: 0, y: 0, z: 3 });
  assert.equal(r.fiable, false);
});

test('sin datos de movimiento: no fiable y sin eventos', () => {
  const det = crearDetectorSacudidas();
  const r = det.procesar({ acceleration: null, accelerationIncludingGravity: null }, PLANO, 0);
  assert.equal(r.fiable, false);
  assert.equal(r.evento, null);
});
