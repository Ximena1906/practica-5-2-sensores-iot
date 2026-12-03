/**
 * Controlador de comandos del control sensorial: filtro temporal, arbitraje y estados de seguridad.
 * SIN DOM y SIN red: el envío lo hace un ADAPTADOR inyectado ({ enviar(solicitud) → {ok,status,datos,error} }),
 * que aquí es api-client.js y en CONTROL será su propio cliente REST. Deterministas: el tiempo entra como `t`.
 *
 * Modos y estados
 *   modo LOCAL (predeterminado): interpreta y SIMULA; nunca envía. Estado LOCAL.
 *   modo AWS: DESARMADO → (mantener presionado con el teléfono en neutral) ARMADO ⇄ ENVIANDO
 *             → al soltar: DETENER y DESARMADO.  Fallo HTTP/red/WSS → ERROR (rearme manual).
 *
 * Reglas
 *   - Habilitación mantenida: solo hay movimiento mientras se sostiene el botón; armar exige NEUTRAL.
 *   - Un candidato de orientación se usa si se mantiene `estableMs` (250 ms).
 *   - Un solo movimiento activo; NEUTRAL o CONFLICTO → DETENER. Cambio de dirección → DETENER y luego la nueva.
 *   - Datos inválidos u obsoletos (null, pantalla girada, sin muestras) → DETENER y desarme.
 *   - Sacudida en curso → se suspende la orientación (y se detiene el movimiento activo).
 *     Sacudida reconocida → pulso de 500 ms (SUBIR/BAJAR_BRAZO) y DETENER al terminar; después se exige NEUTRAL.
 *   - Envío por transición; mientras se sostiene se renueva cada `renovarCadaMs` (nunca por muestra).
 *   - Una sola solicitud en vuelo; tras DETENER se ignoran respuestas tardías y no se reanuda solo.
 */
import { UMBRALES, TIPO_COMANDO, GESTOS } from './config.js';
import { NEUTRAL, CONFLICTO, INVALIDO } from './orientation-engine.js';

export const ESTADOS = Object.freeze({ DESARMADO: 'DESARMADO', LOCAL: 'LOCAL', ARMADO: 'ARMADO', ENVIANDO: 'ENVIANDO', ERROR: 'ERROR' });
export const MODOS = Object.freeze({ LOCAL: 'LOCAL', AWS: 'AWS' });

export function crearControlador({ umbrales = UMBRALES, adaptador = null, alEvento = () => {} } = {}) {
  let modo = MODOS.LOCAL;
  let estado = ESTADOS.LOCAL;
  let sosteniendo = false;           // habilitación mantenida (botón presionado)
  let catalogo = new Map();          // nombre → { codigo, activo }
  let activo = null;                 // movimiento vigente
  let ultimaRenovacion = -Infinity;
  let epoca = 0;                     // cambia en cada DETENER: invalida respuestas tardías
  let enVuelo = null;
  let pendiente = null;
  let esperaNeutral = false;         // tras una sacudida o un conflicto hay que volver a neutral
  let detenerPulsoEn = null;         // fin del pulso de la sacudida (DETENER posterior)
  const filtro = { candidato: NEUTRAL, desde: 0, estable: NEUTRAL };
  const ultimoPulso = new Map();

  const emitir = (ev) => { try { alEvento(ev); } catch { /* la UI nunca rompe el control */ } };
  const cambiarEstado = (nuevo, motivo) => {
    if (estado === nuevo) return;
    const anterior = estado;
    estado = nuevo;
    emitir({ tipo: 'estado', estado, anterior, motivo });
  };
  const enAws = () => modo === MODOS.AWS;
  const armado = () => sosteniendo && (estado === ESTADOS.ARMADO || estado === ESTADOS.ENVIANDO || estado === ESTADOS.LOCAL);
  const disponible = (nombre) => {
    const c = catalogo.get(nombre);
    return c && c.activo !== false && Number.isInteger(c.codigo) ? c : null;
  };
  const real = () => enAws() && adaptador && (estado === ESTADOS.ARMADO || estado === ESTADOS.ENVIANDO || estado === ESTADOS.DESARMADO);

  // ---------------------------------------------------------------- envío
  async function enviar(orden) {
    const c = disponible(orden.comando);
    const solicitud = { comando: orden.comando, codigo: c ? c.codigo : null, duracion_ms: orden.duracion_ms };
    if (!real()) {                                          // LOCAL: solo se muestra
      emitir({ ...orden, ...solicitud, tipo: 'accion', tipo_orden: orden.tipo, simulado: true });
      return;
    }
    if (!c) { emitir({ tipo: 'aviso', mensaje: `${orden.comando} no está activo en el catálogo; no se envía.` }); return; }
    if (orden.tipo !== 'DETENER' && enVuelo) {              // una solicitud en vuelo: se guarda solo la última
      if (enVuelo.comando !== orden.comando || orden.tipo !== 'MOVER') pendiente = orden;
      return;
    }
    const miEpoca = epoca;
    enVuelo = { comando: orden.comando, epoca: miEpoca };
    if (estado === ESTADOS.ARMADO) cambiarEstado(ESTADOS.ENVIANDO);
    emitir({ ...orden, ...solicitud, tipo: 'accion', tipo_orden: orden.tipo, simulado: false });
    let r;
    try { r = await adaptador.enviar(solicitud); } catch (e) { r = { ok: false, status: 0, error: e?.message || 'Error de red' }; }
    if (enVuelo && enVuelo.epoca === miEpoca && enVuelo.comando === orden.comando) enVuelo = null;
    const tardia = miEpoca !== epoca && orden.tipo !== 'DETENER';
    emitir({ tipo: 'respuesta', comando: orden.comando, ok: r.ok, status: r.status, datos: r.datos, error: r.error, tardia });
    if (tardia) return;
    if (!r.ok) {
      if (orden.tipo === 'DETENER') { fallo(`DETENER no fue aceptado (${r.status || 'sin red'})`, false); return; }
      fallo(`${orden.comando} rechazado (${r.status || 'sin red'}): ${r.error || ''}`.trim(), r.status > 0);
      return;
    }
    if (estado === ESTADOS.ENVIANDO) cambiarEstado(sosteniendo ? ESTADOS.ARMADO : ESTADOS.DESARMADO);
    if (pendiente && real()) { const p = pendiente; pendiente = null; enviar(p); }
  }

  /** Fallo: se desarma, se invalidan pendientes y, si la API respondió, se intenta DETENER. */
  function fallo(motivo, apiAccesible) {
    epoca += 1; pendiente = null; enVuelo = null; activo = null; sosteniendo = false; detenerPulsoEn = null;
    cambiarEstado(ESTADOS.ERROR, motivo);
    emitir({ tipo: 'error', mensaje: motivo });
    if (apiAccesible) detenerDirecto('seguridad tras error');
  }

  function detenerDirecto(motivo) {
    const c = disponible('DETENER');
    if (!c || !adaptador) return;
    emitir({ tipo: 'accion', tipo_orden: 'DETENER', comando: 'DETENER', codigo: c.codigo, duracion_ms: 500, motivo, simulado: false });
    Promise.resolve()
      .then(() => adaptador.enviar({ comando: 'DETENER', codigo: c.codigo, duracion_ms: 500 }))
      .then((r) => emitir({ tipo: 'respuesta', comando: 'DETENER', ok: r?.ok, status: r?.status, datos: r?.datos, error: r?.error, tardia: false }))
      .catch(() => emitir({ tipo: 'respuesta', comando: 'DETENER', ok: false, status: 0, error: 'sin red', tardia: false }));
  }

  function ordenDetener(motivo) {
    epoca += 1; pendiente = null; activo = null; ultimaRenovacion = -Infinity; detenerPulsoEn = null;
    enviar({ tipo: 'DETENER', comando: 'DETENER', duracion_ms: 500, motivo });
  }

  function desarmarInterno(motivo) {
    sosteniendo = false;
    if (enAws() && estado !== ESTADOS.ERROR) cambiarEstado(ESTADOS.DESARMADO, motivo);
  }

  // ---------------------------------------------------------------- API pública
  return {
    get modo() { return modo; },
    get estado() { return estado; },
    get activo() { return activo; },
    get sosteniendo() { return sosteniendo; },
    get esperaNeutral() { return esperaNeutral; },
    get estable() { return filtro.estable; },

    configurarCatalogo(lista) {
      catalogo = new Map((lista || []).filter((c) => c && typeof c.nombre === 'string').map((c) => [c.nombre, { codigo: Number(c.codigo), activo: c.activo !== false }]));
    },
    tieneComando: (nombre) => Boolean(disponible(nombre)),

    /** Cambia de modo. AWS exige adaptador y DETENER en el catálogo; siempre empieza DESARMADO. */
    iniciar({ modo: nuevo = MODOS.LOCAL } = {}) {
      if (nuevo === MODOS.AWS && !adaptador) throw new Error('No hay adaptador de envío');
      if (nuevo === MODOS.AWS && !disponible('DETENER')) throw new Error('El catálogo no tiene DETENER');
      epoca += 1; activo = null; pendiente = null; enVuelo = null; sosteniendo = false; detenerPulsoEn = null; esperaNeutral = false;
      modo = nuevo;
      cambiarEstado(nuevo === MODOS.AWS ? ESTADOS.DESARMADO : ESTADOS.LOCAL, 'inicio manual');
    },

    /** Habilitación mantenida: presionar. Solo arma con el teléfono en NEUTRAL estable. */
    presionar() {
      if (estado === ESTADOS.ERROR) { emitir({ tipo: 'aviso', mensaje: 'Estado ERROR: vuelve a habilitar el envío para rearmar.' }); return false; }
      if (filtro.estable !== NEUTRAL) { emitir({ tipo: 'aviso', mensaje: 'Para armar, coloca el teléfono en la posición neutral.' }); return false; }
      sosteniendo = true;
      esperaNeutral = false;
      if (enAws()) cambiarEstado(ESTADOS.ARMADO, 'habilitación mantenida');
      else emitir({ tipo: 'aviso', mensaje: 'LOCAL: habilitación mantenida (simulación).' });
      return true;
    },

    /** Habilitación mantenida: soltar → DETENER y desarme. */
    soltar(motivo = 'se soltó la habilitación') {
      if (!sosteniendo) return;
      ordenDetener(motivo);
      desarmarInterno(motivo);
    },

    /** Mecanismos restantes (LUCES, BOCINA, VELOCIDAD): un pulso por toque, con espera mínima. */
    boton(comando, t) {
      if (TIPO_COMANDO[comando] !== 'pulso') return false;
      if (estado === ESTADOS.ERROR) { emitir({ tipo: 'aviso', mensaje: 'Estado ERROR: no se envían mecanismos.' }); return false; }
      const ultimo = ultimoPulso.get(comando) ?? -Infinity;
      if (t - ultimo < umbrales.pulsoEsperaMs) { emitir({ tipo: 'aviso', mensaje: `${comando}: espera un momento entre toques.` }); return false; }
      ultimoPulso.set(comando, t);
      enviar({ tipo: 'PULSO', comando, duracion_ms: 500, motivo: 'botón táctil' });
      return true;
    },

    /**
     * DETENER prioritario (botón, Esc, página oculta, sensores apagados, cambio de modo, WSS caído).
     *   enviar=false si no hay canal (sin red: no se promete un STOP remoto);
     *   error=true deja el estado en ERROR; si no, desarma.
     */
    detener(motivo = 'DETENER manual', { enviar: mandar = true, error = false } = {}) {
      if (mandar) ordenDetener(motivo);
      else { epoca += 1; pendiente = null; activo = null; enVuelo = null; detenerPulsoEn = null; emitir({ tipo: 'aviso', mensaje: `${motivo}: sin canal para enviar DETENER` }); }
      sosteniendo = false;
      if (error && enAws()) { cambiarEstado(ESTADOS.ERROR, motivo); emitir({ tipo: 'error', mensaje: motivo }); }
      else desarmarInterno(motivo);
    },

    /**
     * Procesa una lectura ya interpretada (llamar en cada muestra o en un temporizador).
     * @param {{orientacion: {gesto, valido, motivo}, sacudida: {evento, enCurso, fiable}|null, vigente: boolean}} lectura
     * @param {number} t tiempo monotónico (ms)
     */
    actualizar({ orientacion, sacudida = null, vigente = true }, t) {
      // 0) Filtro temporal del candidato de orientación (también sin armar: así se sabe si está en neutral).
      const g = vigente && orientacion?.valido ? orientacion.gesto : INVALIDO;
      if (g !== filtro.candidato) { filtro.candidato = g; filtro.desde = t; }
      const cambio = filtro.estable !== filtro.candidato && (g === INVALIDO || t - filtro.desde >= umbrales.estableMs);
      if (cambio) filtro.estable = filtro.candidato;

      // Fin del pulso de una sacudida: DETENER posterior (también si se soltó la habilitación).
      if (detenerPulsoEn !== null && t >= detenerPulsoEn) { detenerPulsoEn = null; ordenDetener('fin del pulso de 500 ms'); }
      if (!armado()) return;

      // 1) Datos inválidos u obsoletos → DETENER y desarme.
      if (g === INVALIDO) {
        ordenDetener(`datos no válidos: ${!vigente ? 'sin muestras recientes' : orientacion?.motivo || 'lectura inválida'}`);
        desarmarInterno('datos de sensores no válidos');
        return;
      }

      // 2) Sacudida reconocida → pulso SUBIR/BAJAR_BRAZO y DETENER al terminar; luego se exige neutral.
      if (sacudida?.evento) {
        const comando = GESTOS[sacudida.evento]?.comando;
        if (activo) ordenDetener('sacudida: se detiene el movimiento');
        if (comando) {
          enviar({ tipo: 'PULSO', comando, duracion_ms: umbrales.pulsoSacudida, motivo: sacudida.evento });
          detenerPulsoEn = t + umbrales.pulsoSacudida;
        }
        esperaNeutral = true;
        return;
      }
      // 3) Sacudida en curso → orientación suspendida.
      if (sacudida?.enCurso) {
        if (activo) ordenDetener('sacudida en curso: orientación suspendida');
        return;
      }
      if (detenerPulsoEn !== null) return;                   // pulso en curso

      // 4) Tras una sacudida hay que volver a neutral antes de mover.
      if (esperaNeutral) {
        if (filtro.estable === NEUTRAL) { esperaNeutral = false; emitir({ tipo: 'aviso', mensaje: 'Neutral recuperada: orientación habilitada.' }); }
        return;
      }

      // 5) Un solo movimiento: el del gesto estable.
      const estable = filtro.estable;
      const deseado = GESTOS[estable] && TIPO_COMANDO[GESTOS[estable].comando] === 'sostenido' ? GESTOS[estable].comando : null;
      if (activo && deseado !== activo) {
        ordenDetener(estable === CONFLICTO ? 'conflicto entre ejes' : estable === NEUTRAL ? 'posición neutral' : 'cambio de dirección');
        return;
      }
      if (deseado && !activo) {
        activo = deseado;
        ultimaRenovacion = t;
        enviar({ tipo: 'MOVER', comando: deseado, duracion_ms: umbrales.duracionMovimientoMs, motivo: `gesto ${estable}` });
      } else if (deseado && filtro.candidato === estable && t - ultimaRenovacion >= umbrales.renovarCadaMs) {
        ultimaRenovacion = t;
        enviar({ tipo: 'MOVER', comando: deseado, duracion_ms: umbrales.duracionMovimientoMs, motivo: 'renovación' });
      }
    },
  };
}
