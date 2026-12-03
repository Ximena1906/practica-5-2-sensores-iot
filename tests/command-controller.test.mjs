import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearControlador, ESTADOS, MODOS } from '../js/command-controller.js';

const CATALOGO = [
  ['AVANZAR', 1], ['RETROCEDER', 2], ['GIRAR_IZQUIERDA', 3], ['GIRAR_DERECHA', 4], ['SUBIR_BRAZO', 5], ['BAJAR_BRAZO', 6],
  ['MOVER_IZQUIERDA', 7], ['MOVER_DERECHA', 8], ['DETENER', 9], ['LUCES', 10], ['BOCINA', 11], ['VELOCIDAD', 12],
].map(([nombre, codigo]) => ({ nombre, codigo, activo: true }));
const vaciar = () => new Promise((r) => setImmediate(r));
const L = (gesto, extra = {}) => ({ orientacion: { gesto, valido: gesto !== 'INVALIDO', motivo: extra.motivo }, sacudida: extra.sacudida ?? null, vigente: extra.vigente ?? true });

function montar({ responder = () => ({ ok: true, status: 200, datos: {} }), catalogo = CATALOGO } = {}) {
  const enviadas = [];
  const eventos = [];
  const adaptador = { enviar: async (s) => { enviadas.push(s); return responder(s); } };
  const c = crearControlador({ adaptador, alEvento: (e) => eventos.push(e) });
  c.configurarCatalogo(catalogo);
  const correr = async (gesto, desde, hasta, paso = 50, extra = {}) => {
    for (let t = desde; t <= hasta; t += paso) { c.actualizar(L(gesto, extra), t); await vaciar(); }   // las respuestas llegan entre lecturas
  };
  return { c, enviadas, eventos, correr, codigos: () => enviadas.map((s) => s.codigo) };
}

async function armadoEnNeutral(m) {
  m.c.iniciar({ modo: MODOS.AWS });
  await m.correr('NEUTRAL', 0, 300);
  assert.equal(m.c.presionar(), true);
}

test('inicia en LOCAL y nunca envía en modo local', async () => {
  const m = montar();
  assert.equal(m.c.estado, ESTADOS.LOCAL);
  await m.correr('NEUTRAL', 0, 300);
  m.c.presionar();
  await m.correr('INCLINAR_ADELANTE', 350, 1500);
  assert.equal(m.enviadas.length, 0);
  assert.ok(m.eventos.some((e) => e.tipo === 'accion' && e.simulado && e.comando === 'AVANZAR'));
});

test('AWS empieza DESARMADO; armar exige neutral estable', async () => {
  const m = montar();
  m.c.iniciar({ modo: MODOS.AWS });
  assert.equal(m.c.estado, ESTADOS.DESARMADO);
  await m.correr('INCLINAR_ADELANTE', 0, 400);
  assert.equal(m.c.presionar(), false, 'inclinado no arma');
  await m.correr('NEUTRAL', 450, 800);
  assert.equal(m.c.presionar(), true);
  assert.equal(m.c.estado, ESTADOS.ARMADO);
});

test('sin sostener la habilitación no hay movimiento', async () => {
  const m = montar();
  m.c.iniciar({ modo: MODOS.AWS });
  await m.correr('INCLINAR_ADELANTE', 0, 2000);
  assert.equal(m.enviadas.length, 0);
});

test('estabilidad 250 ms, envío por transición y renovación cada 1 s (sin ráfagas)', async () => {
  const m = montar();
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ADELANTE', 400, 600);              // 200 ms: aún no
  assert.equal(m.enviadas.length, 0);
  await m.correr('INCLINAR_ADELANTE', 650, 3400);             // ~55 lecturas en 2.75 s
  assert.deepEqual(m.codigos(), [1, 1, 1]);
  assert.equal(m.enviadas[0].duracion_ms, 1500);
});

test('volver a neutral → DETENER; cambio de dirección → DETENER y luego la nueva', async () => {
  const m = montar();
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ADELANTE', 400, 800);
  await m.correr('INCLINAR_DERECHA', 850, 1400);
  await m.correr('NEUTRAL', 1450, 1900);
  assert.deepEqual(m.codigos(), [1, 9, 4, 9]);
});

test('rotación de cabina usa MOVER_* (códigos 7/8)', async () => {
  const m = montar();
  await armadoEnNeutral(m);
  await m.correr('ROTAR_IZQUIERDA', 400, 800);
  await m.correr('NEUTRAL', 850, 1200);
  await m.correr('ROTAR_DERECHA', 1250, 1600);
  assert.deepEqual(m.codigos(), [7, 9, 8]);
});

test('conflicto entre ejes → DETENER', async () => {
  const m = montar();
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ADELANTE', 400, 800);
  await m.correr('CONFLICTO', 850, 1300);
  assert.deepEqual(m.codigos(), [1, 9]);
});

test('soltar la habilitación → DETENER y DESARMADO; volver a presionar exige neutral', async () => {
  const m = montar();
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ATRAS', 400, 800);
  m.c.soltar();
  await vaciar();
  assert.deepEqual(m.codigos(), [2, 9]);
  assert.equal(m.c.estado, ESTADOS.DESARMADO);
  await m.correr('INCLINAR_ATRAS', 850, 1500);
  assert.equal(m.c.presionar(), false);
  assert.deepEqual(m.codigos(), [2, 9], 'sin reanudación automática');
});

test('datos inválidos u obsoletos → DETENER inmediato y desarme', async () => {
  const m = montar();
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ADELANTE', 400, 800);
  m.c.actualizar(L('INCLINAR_ADELANTE', { vigente: false }), 850);
  await vaciar();
  assert.deepEqual(m.codigos(), [1, 9]);
  assert.equal(m.c.estado, ESTADOS.DESARMADO);
});

test('sacudida: suspende la orientación, pulso de 500 ms y DETENER; luego exige neutral', async () => {
  const m = montar();
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ADELANTE', 400, 800);                                     // AVANZAR
  m.c.actualizar(L('INCLINAR_ADELANTE', { sacudida: { enCurso: true } }), 850);      // fase 1 → DETENER
  m.c.actualizar(L('INCLINAR_ADELANTE', { sacudida: { enCurso: true, evento: 'SACUDIR_ARRIBA' } }), 950);
  await vaciar();
  const sub = m.enviadas.find((s) => s.codigo === 5);
  assert.equal(sub.duracion_ms, 500);
  await m.correr('INCLINAR_ADELANTE', 1000, 1500);                                   // DETENER a los 500 ms; sin reanudar
  assert.deepEqual(m.codigos(), [1, 9, 5, 9]);
  await m.correr('NEUTRAL', 1550, 1900);
  await m.correr('INCLINAR_ADELANTE', 1950, 2300);
  assert.deepEqual(m.codigos(), [1, 9, 5, 9, 1], 'tras neutral vuelve a moverse');
});

test('sacudida hacia abajo → BAJAR_BRAZO (6) seguido de DETENER', async () => {
  const m = montar();
  await armadoEnNeutral(m);
  m.c.actualizar(L('NEUTRAL', { sacudida: { enCurso: true, evento: 'SACUDIR_ABAJO' } }), 400);
  await m.correr('NEUTRAL', 450, 1000);
  assert.deepEqual(m.codigos(), [6, 9]);
});

test('botones táctiles: un pulso por toque con espera mínima', async () => {
  const m = montar();
  m.c.iniciar({ modo: MODOS.AWS });
  m.c.boton('LUCES', 0);
  m.c.boton('LUCES', 500);
  m.c.boton('BOCINA', 600);
  m.c.boton('AVANZAR', 700);                                  // no es un mecanismo táctil
  await vaciar();
  assert.deepEqual(m.codigos(), [10, 11]);
});

test('comando inactivo en el catálogo no se envía', async () => {
  const m = montar({ catalogo: CATALOGO.map((c) => (c.nombre === 'RETROCEDER' ? { ...c, activo: false } : c)) });
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ATRAS', 400, 900);
  assert.equal(m.enviadas.length, 0);
  assert.ok(m.eventos.some((e) => e.tipo === 'aviso' && /RETROCEDER/.test(e.mensaje)));
});

test('error HTTP → ERROR, intenta DETENER y exige rearme manual', async () => {
  const m = montar({ responder: (s) => (s.codigo === 1 ? { ok: false, status: 500, error: 'fallo' } : { ok: true, status: 200 }) });
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ADELANTE', 400, 800);
  await vaciar();
  assert.equal(m.c.estado, ESTADOS.ERROR);
  assert.deepEqual(m.codigos(), [1, 9]);
  await m.correr('NEUTRAL', 850, 1300);
  assert.equal(m.c.presionar(), false);
  m.c.iniciar({ modo: MODOS.AWS });
  assert.equal(m.c.estado, ESTADOS.DESARMADO);
});

test('pérdida de red → ERROR sin prometer DETENER remoto', async () => {
  const m = montar({ responder: () => ({ ok: false, status: 0, error: 'Failed to fetch' }) });
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ADELANTE', 400, 800);
  await vaciar();
  assert.equal(m.c.estado, ESTADOS.ERROR);
  assert.deepEqual(m.codigos(), [1]);
});

test('respuesta tardía tras DETENER se ignora y no reanuda', async () => {
  let liberar;
  const m = montar({ responder: (s) => (s.codigo === 1 ? new Promise((r) => { liberar = () => r({ ok: true, status: 200 }); }) : { ok: true, status: 200 }) });
  await armadoEnNeutral(m);
  await m.correr('INCLINAR_ADELANTE', 400, 700);
  m.c.detener('botón DETENER');
  await vaciar();
  liberar();
  await vaciar();
  assert.ok(m.eventos.some((e) => e.tipo === 'respuesta' && e.comando === 'AVANZAR' && e.tardia));
  assert.equal(m.c.activo, null);
  assert.equal(m.c.estado, ESTADOS.DESARMADO);
});

test('detener con error (WSS caído) deja ERROR; sin canal no envía', async () => {
  const m = montar();
  await armadoEnNeutral(m);
  m.c.detener('WSS desconectado', { error: true });
  await vaciar();
  assert.equal(m.c.estado, ESTADOS.ERROR);
  const n = m.enviadas.length;
  m.c.detener('sin red', { enviar: false });
  await vaciar();
  assert.equal(m.enviadas.length, n);
});

test('modo AWS exige DETENER en el catálogo', () => {
  const m = montar({ catalogo: CATALOGO.filter((c) => c.nombre !== 'DETENER') });
  assert.throws(() => m.c.iniciar({ modo: MODOS.AWS }), /DETENER/);
});
