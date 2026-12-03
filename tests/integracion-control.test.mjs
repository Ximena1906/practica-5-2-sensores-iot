/**
 * Prueba local de la integración futura con CONTROL (punto 9).
 * CONTROL no se modifica: se simulan su joystick, el módulo de visión (5.1) y su cliente REST,
 * y se comprueba la selección EXCLUSIVA de fuente con DETENER al cambiar (docs/INTEGRACION_CONTROL.md).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearControlador, ESTADOS, MODOS } from '../js/command-controller.js';
import { interpretar } from '../js/orientation-engine.js';
import { NEUTRAL, orientacion } from './muestras-sinteticas.mjs';

const CATALOGO = [['AVANZAR', 1], ['GIRAR_DERECHA', 4], ['DETENER', 9]].map(([nombre, codigo]) => ({ nombre, codigo, activo: true }));
const vaciar = () => new Promise((r) => setImmediate(r));
const FUENTES = ['JOYSTICK', 'VISION', 'SENSORES'];

/** Selector propuesto: una sola fuente; DETENER al cambiar; la fuente sensorial vuelve siempre desarmada. */
function crearSelectorFuente({ rest, sensores }) {
  let fuente = 'JOYSTICK';
  return {
    get fuente() { return fuente; },
    async cambiar(nueva) {
      if (!FUENTES.includes(nueva) || nueva === fuente) return;
      if (fuente === 'SENSORES') sensores.detener('cambio de fuente', { enviar: false });
      await rest.enviar({ comando: 'DETENER', codigo: 9, duracion_ms: 100 });
      fuente = nueva;
      if (nueva === 'SENSORES') sensores.iniciar({ modo: MODOS.AWS });   // DESARMADO: exige neutral + habilitación mantenida
    },
    async desde(origen, comando, codigo) {
      if (origen !== fuente) return false;
      await rest.enviar({ comando, codigo, duracion_ms: 1000 });
      return true;
    },
  };
}

function escenario() {
  const llamadas = [];
  const rest = { enviar: async (s) => { llamadas.push(s); return { ok: true, status: 200, datos: {} }; } };
  const sensores = crearControlador({ adaptador: rest });
  sensores.configurarCatalogo(CATALOGO);
  const selector = crearSelectorFuente({ rest, sensores });
  const leer = (rel, t) => sensores.actualizar({ orientacion: interpretar(orientacion(rel), { neutral: NEUTRAL }), vigente: true }, t);
  const correr = async (rel, desde, hasta) => { for (let t = desde; t <= hasta; t += 40) { leer(rel, t); await vaciar(); } };
  return { llamadas, sensores, selector, correr };
}

test('con JOYSTICK activo, los sensores y la visión no envían nada', async () => {
  const { llamadas, sensores, selector, correr } = escenario();
  assert.equal(await selector.desde('JOYSTICK', 'AVANZAR', 1), true);
  assert.equal(await selector.desde('VISION', 'GIRAR_DERECHA', 4), false);
  await correr({ adelante: 25 }, 0, 800);
  assert.deepEqual(llamadas.map((l) => l.codigo), [1]);
  assert.equal(sensores.estado, ESTADOS.LOCAL);
});

test('cambiar a SENSORES envía DETENER y exige neutral + habilitación mantenida', async () => {
  const { llamadas, sensores, selector, correr } = escenario();
  await selector.cambiar('SENSORES');
  assert.deepEqual(llamadas.map((l) => l.codigo), [9]);
  assert.equal(sensores.estado, ESTADOS.DESARMADO);
  await correr({ adelante: 25 }, 0, 600);
  assert.equal(sensores.presionar(), false, 'inclinado no arma');
  await correr({}, 650, 1000);
  assert.equal(sensores.presionar(), true);
  await correr({ adelante: 25 }, 1050, 1500);
  assert.deepEqual(llamadas.map((l) => l.codigo), [9, 1]);
  assert.equal(await selector.desde('JOYSTICK', 'AVANZAR', 1), false, 'el joystick queda bloqueado');
});

test('cambiar de SENSORES a VISIÓN detiene y desarma la fuente sensorial', async () => {
  const { llamadas, sensores, selector, correr } = escenario();
  await selector.cambiar('SENSORES');
  await correr({}, 0, 400);
  sensores.presionar();
  await correr({ adelante: 25 }, 450, 900);
  const antes = llamadas.length;
  await selector.cambiar('VISION');
  await correr({ adelante: 25 }, 950, 2000);
  assert.deepEqual(llamadas.slice(antes).map((l) => l.codigo), [9]);
  assert.equal(sensores.sosteniendo, false);
  assert.equal(await selector.desde('VISION', 'GIRAR_DERECHA', 4), true);
});
