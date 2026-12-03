/**
 * Orquestación del control sensorial: une sensores, motores de orientación y sacudidas,
 * controlador, REST, WSS e interfaz. Las reglas viven en orientation-engine.js, shake-engine.js
 * y command-controller.js; aquí solo se conectan y se aplican las salvaguardas de la página.
 */
import { CONFIG, UMBRALES, GESTOS } from './config.js';
import { crearGestorSensores, anguloPantalla, disponibilidad } from './sensor-manager.js';
import { interpretar, calibrar, suavizar, muestraValida, relativo, NEUTRAL, CONFLICTO, INVALIDO } from './orientation-engine.js';
import { crearDetectorSacudidas } from './shake-engine.js';
import { crearControlador, ESTADOS, MODOS } from './command-controller.js';
import { crearClienteApi } from './api-client.js';
import { crearClienteWs } from './ws-client.js';
import * as ui from './ui.js';

const $ = (id) => document.getElementById(id);
const swEnvio = $('sw-envio');
const btnMantener = $('btn-mantener');
const CLAVE_SESION = 'se52_sesion';
const CLAVE_CALIBRACION = 'se52_calibracion';
const TICK_MS = 40;

const S = {
  sesion: null,              // { tipo, usuario, token, expira, idVehiculo }
  catalogo: null,
  apiOk: false,
  fuente: null,              // null | 'sensores' | 'simulador'
  ajustes: leerAjustes(),    // { neutral, invertir }
  filtrada: null,            // orientación suavizada { alpha, beta, gamma }
  tOrientacion: -Infinity,
  movimiento: null,
  vertical: null,
  metodo: '',
  sacudidaEvento: null,
  sacudidaEnCurso: false,
  previo: NEUTRAL,
  estableAnterior: null,
  calibrando: null,
  ultimoHttp: null,
  muestras: { n: 0, desde: performance.now(), hz: 0 },
  tick: 0,
};

// ------------------------------------------------------------------ servicios
const api = crearClienteApi({
  token: () => (S.sesion && S.sesion.expira > Date.now() ? S.sesion.token : null),
  alNoAutorizado: () => cerrarSesion('La sesión expiró o ya no es válida.', { remoto: false }),
});
const controlador = crearControlador({
  adaptador: { enviar: (sol) => (S.sesion ? api.adaptadorComandos(S.sesion.idVehiculo).enviar(sol) : Promise.resolve({ ok: false, status: 401, error: 'Sin sesión' })) },
  alEvento: eventoControl,
});
const ws = crearClienteWs({ alEvento: eventoWs, alEstado: estadoWs });
const CLAVE_SACUDIDA = 'se52_umbral_sacudida';
const ajustesSacudida = { ...UMBRALES, umbralSacudida: leerUmbralSacudida() };   // copia mutable: el control deslizante cambia el umbral
const detector = crearDetectorSacudidas({ umbrales: ajustesSacudida });
const picos = [];                                                                // [{t, v}] de los últimos 2 s
const sensores = crearGestorSensores({
  alOrientacion: (o) => { if (S.fuente === 'sensores') procesarOrientacion(o); },
  alMovimiento: (m) => { if (S.fuente === 'sensores') procesarMovimiento(m); },
  alEstado: (e) => {
    if (e.tipo === 'sin-datos' && S.fuente === 'sensores') { ui.indicador('sensores', 'sin_datos'); ui.gestoActual('Sin lecturas del giroscopio', 'alto'); }
  },
});
const enAws = () => controlador.modo === MODOS.AWS && controlador.estado !== ESTADOS.ERROR;

// ------------------------------------------------------------------ muestras de sensores
function procesarOrientacion(o) {
  S.muestras.n += 1;
  if (!muestraValida(o)) return;                          // null: no se usa (el tick lo verá como dato obsoleto)
  S.filtrada = suavizar(S.filtrada, o, UMBRALES.suavizado);
  S.tOrientacion = o.t;
  if (S.calibrando) S.calibrando.muestras.push({ ...S.filtrada });
}

function procesarMovimiento(m) {
  S.movimiento = m;
  const r = detector.procesar(m, S.filtrada, m.t);
  S.vertical = r.vertical;
  S.metodo = r.fiable ? r.metodo : `${r.metodo} (no fiable: sacudidas deshabilitadas)`;
  S.sacudidaEnCurso = r.enCurso;
  if (typeof r.vertical === 'number' && r.fiable) {
    picos.push({ t: m.t, v: Math.abs(r.vertical) });
    while (picos.length && m.t - picos[0].t > 2000) picos.shift();
  }
  if (r.evento) {
    S.sacudidaEvento = r.evento;
    ui.ultimoBrazo(r.evento, GESTOS[r.evento].comando);
    ui.log(`Sacudida reconocida: ${r.evento} → ${GESTOS[r.evento].comando} (${r.metodo})`, controlador.sosteniendo ? '' : 'local');
  }
}

// ------------------------------------------------------------------ ciclo de control (no por muestra)
function tic() {
  const t = performance.now();
  const angulo = anguloPantalla();
  const vigente = S.fuente !== null && t - S.tOrientacion <= UMBRALES.muestraVieja;
  const interp = interpretar(S.filtrada, { neutral: S.ajustes.neutral, anguloPantalla: angulo, previo: S.previo, invertir: S.ajustes.invertir });
  if (interp.valido) S.previo = interp.gesto;
  const sacudida = { evento: S.sacudidaEvento, enCurso: S.sacudidaEnCurso };
  S.sacudidaEvento = null;
  if (S.fuente) controlador.actualizar({ orientacion: interp, sacudida, vigente }, t);

  // Interfaz (cada tick, sin tocar el DOM con datos de la red)
  const rel = S.filtrada && muestraValida(S.ajustes.neutral) ? relativo(S.filtrada, S.ajustes.neutral, S.ajustes.invertir) : null;
  ui.escena(rel);
  ui.avisoPantalla(S.fuente !== null && angulo !== 0);
  if (S.fuente) {
    const estable = controlador.estable;
    let texto; let tipo = '';
    if (sacudida.enCurso) { texto = 'Sacudida en curso · orientación suspendida'; tipo = 'sacudida'; }
    else if (!vigente) { texto = 'Sin lecturas recientes'; tipo = 'alto'; }
    else if (!interp.valido) { texto = interp.motivo; tipo = 'alto'; }
    else if (controlador.esperaNeutral) { texto = 'Vuelve a la posición neutral'; tipo = 'alto'; }
    else if (interp.gesto === CONFLICTO) { texto = `CONFLICTO (${interp.motivo}) → DETENER`; tipo = 'alto'; }
    else if (interp.gesto === NEUTRAL) texto = 'NEUTRAL · DETENER';
    else { texto = `${interp.gesto} → ${GESTOS[interp.gesto].comando}${estable === interp.gesto ? '' : ' (estabilizando)'}`; tipo = 'mover'; }
    ui.gestoActual(texto, tipo);
    ui.cadena('gesto', `${texto}${interp.rel ? ` · ${Math.round(interp.rel.adelante)}/${Math.round(interp.rel.lateral)}/${Math.round(interp.rel.rotacion)}°` : ''}`);
    if (estable !== S.estableAnterior) {
      if (S.estableAnterior !== null) ui.log(`Gesto estable: ${estable}`);
      S.estableAnterior = estable;
    }
  }
  if (S.calibrando && t >= S.calibrando.hasta) terminarCalibracion();
  if (++S.tick % 6 === 0) {                                // ~4 veces por segundo
    const ahora = performance.now();
    if (ahora - S.muestras.desde >= 1000) { S.muestras.hz = (S.muestras.n * 1000) / (ahora - S.muestras.desde); S.muestras.n = 0; S.muestras.desde = ahora; }
    ui.pico(picos.length ? Math.max(...picos.map((p) => p.v)) : null, ajustesSacudida.umbralSacudida);
    ui.lecturas({ o: S.fuente === 'sensores' ? sensores.ultimaOrientacion : S.filtrada, m: S.movimiento, rel, vertical: S.vertical, metodo: S.metodo, hz: S.fuente ? S.muestras.hz : 0 });
    actualizarControles();
  }
}

// ------------------------------------------------------------------ eventos del controlador
function eventoControl(ev) {
  switch (ev.tipo) {
    case 'estado':
      ui.estadoControl(ev.estado, ev.motivo);
      if (ev.estado === ESTADOS.ERROR || ev.estado === ESTADOS.LOCAL) swEnvio.checked = false;
      ui.log(`Estado: ${ev.anterior} → ${ev.estado}${ev.motivo ? ` (${ev.motivo})` : ''}`, ev.estado === ESTADOS.ERROR ? 'error' : '');
      actualizarControles();
      break;
    case 'accion': {
      const texto = `${ev.comando} · código ${ev.codigo ?? '(sin sesión)'} · ${ev.duracion_ms} ms`;
      ui.cadena('solicitud', `${texto} · ${ev.motivo || ''}${ev.simulado ? ' · SIMULADO (modo local)' : ''}`);
      ui.log(`${ev.simulado ? 'LOCAL' : 'POST'} ${texto} (${ev.motivo || ev.tipo_orden})`, ev.simulado ? 'local' : '');
      if (!ev.simulado) { ui.cadena('http', 'Esperando respuesta…'); ui.cadena('correlacion', '—'); }
      break;
    }
    case 'respuesta':
      if (ev.tardia) { ui.log(`Respuesta tardía de ${ev.comando} ignorada (llegó después de DETENER)`, 'aviso'); break; }
      if (ev.ok) {
        S.ultimoHttp = { id_evento: ev.datos?.id_evento, comando: ev.datos?.comando, codigo: ev.datos?.codigo };
        ui.cadena('http', `HTTP ${ev.status} · ${ev.comando} · evento ${String(ev.datos?.id_evento || '').slice(0, 8)} · ${ev.datos?.clientes_notificados ?? '?'} suscriptores`, 'ok');
        ui.log(`HTTP ${ev.status} aceptado: ${ev.comando} (id_evento ${String(ev.datos?.id_evento || '').slice(0, 8)})`, 'ok');
      } else {
        ui.cadena('http', `${ev.status ? `HTTP ${ev.status}` : 'Sin red'} · ${ev.error || 'rechazado'}`, 'mal');
        ui.log(`${ev.comando} no aceptado: ${ev.status ? `HTTP ${ev.status}` : 'sin red'} ${ev.error || ''}`, 'error');
      }
      break;
    case 'error': ui.log(ev.mensaje, 'error'); break;
    case 'aviso': ui.log(ev.mensaje, 'aviso'); break;
    default: break;
  }
}

// ------------------------------------------------------------------ WSS
function eventoWs(ev) {
  const partes = [ev.tipo, ev.comando, ev.codigo !== undefined ? `código ${ev.codigo}` : '', ev.origen ? `origen ${ev.origen}` : '',
    ev.timestamp ? new Date(ev.timestamp).toLocaleTimeString('es-MX', { hour12: false }) : ''].filter(Boolean);
  ui.cadena('wss', partes.join(' · '));
  ui.log(`WSS ← ${partes.join(' · ')}${ev.id_evento ? ` (evento ${String(ev.id_evento).slice(0, 8)})` : ''}`, 'wss');
  if (ev.tipo === 'movimiento' && S.ultimoHttp) {
    const mismo = ev.id_evento && ev.id_evento === S.ultimoHttp.id_evento;
    const codigo = Number(ev.codigo) === Number(S.ultimoHttp.codigo);
    ui.cadena('correlacion', mismo
      ? `✓ Mismo id_evento (${String(ev.id_evento).slice(0, 8)}), comando ${ev.comando} y código ${ev.codigo}`
      : `Evento de otra solicitud (${ev.origen || '¿?'}: ${ev.comando}); ${codigo ? 'mismo código' : 'código distinto'}`, mismo ? 'ok' : '');
  }
  if (ev.tipo === 'acceso_revocado' || (ev.tipo === 'sesion_invitado' && ev.estado === 'finalizada')) {
    cerrarSesion(ev.tipo === 'acceso_revocado' ? 'El servidor revocó el acceso a la unidad.' : `La prueba de Invitado terminó (${ev.motivo || 'fin'}).`, { remoto: false });
  }
}

function estadoWs(estado, detalle) {
  ui.indicador('wss', estado, estado === 'en_linea' ? '' : detalle);
  if (estado === 'en_linea') ui.log('WSS conectado (sesión real del navegador)', 'wss');
  else if (estado !== 'conectando' && estado !== 'inactivo') ui.log(`WSS ${estado}${detalle ? `: ${detalle}` : ''}`, 'aviso');
  if (enAws() && estado !== 'en_linea' && estado !== 'conectando') {
    controlador.detener(`WSS ${estado}`, { enviar: S.apiOk && navigator.onLine, error: true });
  }
  if (estado === 'rechazado') cerrarSesion('El servidor rechazó la conexión WSS (sesión o permiso).', { remoto: false });
  actualizarControles();
}

// ------------------------------------------------------------------ salud de la API y de RDS
async function verificarSalud() {
  try {
    const r = await api.salud();
    S.apiOk = true;
    ui.indicador('api', 'ok', `${r.ms} ms`);
  } catch (e) {
    S.apiOk = false;
    ui.indicador('api', 'mal', e.message);
    if (enAws()) controlador.detener('API no disponible', { enviar: false, error: true });
  }
  if (!S.apiOk) { ui.indicador('rds', 'sin_verificar'); actualizarControles(); return; }
  try {
    const r = await api.saludBD();
    ui.indicador('rds', 'ok', r.datos?.latencia_ms !== undefined ? `${r.datos.latencia_ms} ms` : '');
  } catch (e) {
    ui.indicador('rds', e.status ? 'mal' : 'sin_verificar', e.message);
  }
  actualizarControles();
}

// ------------------------------------------------------------------ sesión
function leerSesion() {
  try {
    const s = JSON.parse(sessionStorage.getItem(CLAVE_SESION) || 'null');
    return s && typeof s.token === 'string' && Number.isInteger(s.idVehiculo) && s.expira > Date.now() ? s : null;
  } catch { return null; }
}

async function iniciarSesion(sesion) {
  S.sesion = sesion;
  try { sessionStorage.setItem(CLAVE_SESION, JSON.stringify(sesion)); } catch { /* sin almacenamiento */ }
  $('sesion-chip').hidden = false;
  $('sesion-texto').textContent = `${sesion.tipo === 'invitado' ? 'Invitado' : sesion.usuario} · unidad ${sesion.idVehiculo}`;
  $('btn-sesion').querySelector('span').textContent = sesion.tipo === 'invitado' ? 'Terminar prueba' : 'Salir';
  ui.log(`Sesión iniciada como ${sesion.tipo} (unidad ${sesion.idVehiculo})`, 'ok');
  await cargarCatalogo();
  ws.conectar(sesion.idVehiculo, sesion.token);
  actualizarControles();
}

async function cargarCatalogo() {
  try {
    const lista = await api.catalogo(S.sesion.idVehiculo);
    S.catalogo = lista;
    controlador.configurarCatalogo(lista);
    ui.leyenda(lista);
    ui.log(`Catálogo real: ${lista.filter((c) => c.activo !== false).map((c) => `${c.nombre}=${c.codigo}`).join(', ')}`, 'ok');
  } catch (e) {
    S.catalogo = null;
    ui.leyenda(null);
    ui.log(`No se pudo leer el catálogo: ${e.message}`, 'error');
  }
}

async function cerrarSesion(motivo, { remoto = true } = {}) {
  if (controlador.modo === MODOS.AWS) { controlador.detener('cierre de sesión', { enviar: Boolean(S.sesion) && S.apiOk }); controlador.iniciar({ modo: MODOS.LOCAL }); }
  const anterior = S.sesion;
  ws.cerrar();
  if (remoto && anterior) {
    try { anterior.tipo === 'invitado' ? await api.terminarInvitado() : await api.logout(); } catch { /* el token vence solo */ }
  }
  S.sesion = null; S.catalogo = null; S.ultimoHttp = null;
  try { sessionStorage.removeItem(CLAVE_SESION); } catch { /* sin almacenamiento */ }
  controlador.configurarCatalogo([]);
  ui.leyenda(null);
  $('sesion-chip').hidden = true;
  $('btn-sesion').querySelector('span').textContent = 'Iniciar sesión';
  if (motivo) ui.log(motivo, 'aviso');
  actualizarControles();
}

function prepararDialogo() {
  const dialogo = $('dialogo-sesion');
  const form = $('form-sesion');
  const error = $('sesion-error');
  const abrir = () => { error.textContent = ''; form.password.value = ''; dialogo.showModal(); form.username.focus(); };
  const cerrar = () => dialogo.close();
  $('btn-sesion').addEventListener('click', () => (S.sesion ? cerrarSesion('Sesión cerrada.') : abrir()));
  $('btn-sesion-cancelar').addEventListener('click', cerrar);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const usuario = form.username.value.trim();
    const clave = form.password.value;
    if (!usuario || !clave) { error.textContent = 'Escribe usuario y contraseña.'; return; }
    $('btn-sesion-entrar').disabled = true;
    try {
      const r = await api.login(usuario, clave);
      cerrar();
      await iniciarSesion({ tipo: r.rol, usuario: r.usuario || usuario, token: r.access_token,
        expira: Date.now() + (Number(r.expira_en_segundos) || 3600) * 1000 - 30000, idVehiculo: CONFIG.VEHICULO_ID });
    } catch (err) {
      error.textContent = err.status === 401 ? 'Usuario o contraseña incorrectos.' : err.message;
    } finally {
      form.password.value = '';
      $('btn-sesion-entrar').disabled = false;
    }
  });
  $('btn-invitado').addEventListener('click', async () => {
    try {
      const r = await api.iniciarInvitado(CONFIG.VEHICULO_ID);
      cerrar();
      await iniciarSesion({ tipo: 'invitado', usuario: 'invitado', token: r.access_token,
        expira: Date.now() + Number(r.expira_en_segundos) * 1000, idVehiculo: r.id_vehiculo });
      ui.log(`Prueba de Invitado: ${Math.round(r.expira_en_segundos)} s, máximo ${r.duracion_max_ms} ms por movimiento`, 'aviso');
    } catch (err) {
      error.textContent = err.status === 409 ? 'La unidad está ocupada por otra prueba. Intenta en unos minutos.' : err.message;
    }
  });
}

// ------------------------------------------------------------------ sensores reales
async function activarSensores() {
  const boton = $('btn-sensores');
  boton.disabled = true;
  ui.indicador('sensores', 'pidiendo');
  try {
    if (S.fuente === 'simulador') apagarSimulador();
    const permisos = await sensores.activar();               // dentro del gesto del usuario
    S.fuente = 'sensores';
    reiniciarLecturas();
    ui.indicador('sensores', 'activo');
    ui.log(`Sensores activos (orientación: ${permisos.orientacion}, movimiento: ${permisos.movimiento}) · ${navigator.userAgent.match(/\(([^)]+)\)/)?.[1] || ''}`, 'ok');
    boton.querySelector('span').textContent = 'Desactivar sensores';
    if (!muestraValida(S.ajustes.neutral)) ui.log('Calibra: sostén el teléfono en una postura cómoda y pulsa «Calibrar».', 'aviso');
  } catch (e) {
    ui.indicador('sensores', e.codigo || 'ausente');
    ui.gestoActual(e.message, 'alto');
    ui.log(e.message, 'error');
  } finally {
    boton.disabled = false;
    actualizarControles();
  }
}

function desactivarSensores(motivo = 'sensores desactivados') {
  if (S.fuente !== 'sensores') return;
  controlador.detener(motivo, { enviar: enAws() && S.apiOk });
  sensores.desactivar();
  S.fuente = null;
  reiniciarLecturas();
  ui.indicador('sensores', 'inactivo');
  ui.gestoActual('Sensores apagados');
  $('btn-sensores').querySelector('span').textContent = 'Activar sensores';
  ui.log(`Sensores desactivados: listeners retirados (${motivo})`, 'aviso');
  actualizarControles();
}

function reiniciarLecturas() {
  S.filtrada = null; S.tOrientacion = -Infinity; S.movimiento = null; S.vertical = null; S.previo = NEUTRAL; S.estableAnterior = null;
  S.sacudidaEvento = null; S.sacudidaEnCurso = false; S.calibrando = null;
  detector.reiniciar();
}

// ------------------------------------------------------------------ simulador de escritorio (solo local)
const SIM = { intervalo: 0, perfil: [], base: { alpha: 200, beta: 40, gamma: 0 } };

function encenderSimulador() {
  if (S.fuente === 'sensores') desactivarSensores('cambio al simulador');
  if (controlador.modo === MODOS.AWS) { controlador.detener('simulador: solo modo local', { enviar: S.apiOk }); controlador.iniciar({ modo: MODOS.LOCAL }); }
  S.fuente = 'simulador';
  reiniciarLecturas();
  ui.indicador('sensores', 'simulador');
  ui.log('SIMULADOR de escritorio activo: lecturas sintéticas, solo modo local', 'aviso');
  SIM.intervalo = setInterval(pasoSimulador, 16);
  for (const id of ['sim-adelante', 'sim-lateral', 'sim-rotacion', 'sim-arriba', 'sim-abajo', 'sim-centro']) $(id).disabled = false;
  actualizarControles();
}

function apagarSimulador() {
  if (S.fuente !== 'simulador') return;
  controlador.detener('simulador apagado', { enviar: false });
  clearInterval(SIM.intervalo);
  S.fuente = null;
  reiniciarLecturas();
  $('sw-simulador').checked = false;
  ui.indicador('sensores', 'inactivo');
  ui.gestoActual('Activa los sensores');
  for (const id of ['sim-adelante', 'sim-lateral', 'sim-rotacion', 'sim-arriba', 'sim-abajo', 'sim-centro']) $(id).disabled = true;
  actualizarControles();
}

function pasoSimulador() {
  const t = performance.now();
  const adelante = Number($('sim-adelante').value);
  const lateral = Number($('sim-lateral').value);
  const derecha = Number($('sim-rotacion').value);
  const b = SIM.base;
  procesarOrientacion({ alpha: ((b.alpha - derecha) % 360 + 360) % 360, beta: b.beta - adelante, gamma: b.gamma + lateral, t });
  const v = SIM.perfil.length ? SIM.perfil.shift() : 0;                      // aceleración vertical del mundo
  const rb = ((b.beta - adelante) * Math.PI) / 180;
  procesarMovimiento({ acceleration: { x: 0, y: v * Math.sin(rb), z: v * Math.cos(rb) }, accelerationIncludingGravity: null, rotationRate: null, interval: 16, t });
}

function perfilSacudida(dir) {                                              // aceleración y frenado, 16 ms por muestra
  const out = [];
  for (let t = 0; t <= 520; t += 16) {
    let v = 0;
    if (t <= 120) v = dir * 9 * Math.sin((Math.PI * t) / 120);
    else if (t <= 260) v = -dir * 9 * Math.sin((Math.PI * (t - 120)) / 140);
    out.push(v);
  }
  return out;
}

// ------------------------------------------------------------------ umbral de sacudida (ajustable)
function leerUmbralSacudida() {
  try {
    const v = Number(localStorage.getItem(CLAVE_SACUDIDA));
    if (Number.isFinite(v) && v >= 2 && v <= 8) return v;
  } catch { /* sin almacenamiento */ }
  return UMBRALES.umbralSacudida;
}

// ------------------------------------------------------------------ calibración
function leerAjustes() {
  try {
    const c = JSON.parse(localStorage.getItem(CLAVE_CALIBRACION) || 'null');
    if (c && typeof c === 'object') return { neutral: muestraValida(c.neutral) ? c.neutral : null, invertir: { alpha: Boolean(c.invertir?.alpha), beta: Boolean(c.invertir?.beta), gamma: Boolean(c.invertir?.gamma) } };
  } catch { /* sin almacenamiento */ }
  return { neutral: null, invertir: { alpha: false, beta: false, gamma: false } };
}
function guardarAjustes() {
  try { localStorage.setItem(CLAVE_CALIBRACION, JSON.stringify(S.ajustes)); } catch { /* sin almacenamiento */ }
}

function iniciarCalibracion() {
  if (!S.fuente) return;
  if (controlador.sosteniendo) controlador.soltar('calibración');
  S.calibrando = { muestras: [], hasta: performance.now() + 2000 };
  ui.log('Calibración: sostén el teléfono quieto en tu postura cómoda durante 2 s…', 'aviso');
  actualizarControles();
}

function terminarCalibracion() {
  const r = calibrar(S.calibrando.muestras);
  S.calibrando = null;
  if (r.ok) {
    S.ajustes.neutral = r.neutral;
    guardarAjustes();
    S.previo = NEUTRAL;
    ui.log(`${r.mensaje} alpha ${((r.neutral.alpha + 360) % 360).toFixed(1)}°, beta ${r.neutral.beta.toFixed(1)}°, gamma ${r.neutral.gamma.toFixed(1)}° (${r.muestras} muestras)`, 'ok');
  } else {
    ui.log(`Calibración no válida: ${r.mensaje}`, 'aviso');
  }
  actualizarControles();
}

// ------------------------------------------------------------------ modo AWS y controles
function habilitarEnvio() {
  const faltan = [];
  if (S.fuente !== 'sensores') faltan.push(S.fuente === 'simulador' ? 'sensores reales (el simulador es solo local)' : 'sensores activos');
  if (!muestraValida(S.ajustes.neutral)) faltan.push('calibración');
  if (!S.sesion) faltan.push('sesión');
  if (!S.catalogo) faltan.push('catálogo');
  if (!S.apiOk) faltan.push('API AWS disponible');
  if (ws.estado !== 'en_linea') faltan.push('WSS en línea');
  if (faltan.length) {
    swEnvio.checked = false;
    ui.log(`No se puede habilitar el envío; falta: ${faltan.join(', ')}`, 'aviso');
    if (controlador.estado === ESTADOS.ERROR) controlador.iniciar({ modo: MODOS.LOCAL });
    return;
  }
  try {
    controlador.iniciar({ modo: MODOS.AWS });
    ui.log('Envío a AWS listo: mantén presionado con el teléfono en neutral para mover', 'ok');
  } catch (e) {
    swEnvio.checked = false;
    ui.log(e.message, 'error');
  }
}

function deshabilitarEnvio(motivo = 'cambio a modo local') {
  if (controlador.modo === MODOS.AWS) controlador.detener(motivo, { enviar: S.apiOk && controlador.estado !== ESTADOS.ERROR });
  controlador.iniciar({ modo: MODOS.LOCAL });
}

function actualizarControles() {
  const calibrado = muestraValida(S.ajustes.neutral);
  swEnvio.disabled = !(S.fuente === 'sensores' && S.sesion && S.catalogo);
  swEnvio.checked = controlador.modo === MODOS.AWS && controlador.estado !== ESTADOS.ERROR;
  $('sw-envio-ayuda').textContent = swEnvio.checked ? 'Encendido: los movimientos sostenidos se envían a AWS' : 'Apagado = modo local (simulación)';
  $('btn-calibrar').disabled = !S.fuente || Boolean(S.calibrando);
  btnMantener.disabled = !S.fuente || !calibrado || controlador.estado === ESTADOS.ERROR;
  btnMantener.dataset.activo = String(controlador.sosteniendo);
  $('mantener-texto').textContent = controlador.sosteniendo ? (enAws() ? 'ARMADO · suelta para detener' : 'Simulando · suelta para detener') : 'Mantén presionado para mover';
  $('btn-caida-wss').disabled = ws.estado !== 'en_linea';
  for (const b of document.querySelectorAll('.mecanismos .btn')) b.disabled = !S.fuente || controlador.estado === ESTADOS.ERROR;
}

function detenerManual(motivo) {
  controlador.detener(motivo, { enviar: true });
  ui.log(`DETENER prioritario (${motivo})`, 'aviso');
  actualizarControles();
}

// Habilitación mantenida: puntero (dedo/ratón) y teclado (Espacio/Enter). Al salir del botón también se suelta.
function prepararMantener() {
  const presionar = (e) => {
    e?.preventDefault?.();
    if (btnMantener.disabled || controlador.sosteniendo) return;
    controlador.presionar();
    actualizarControles();
  };
  const soltar = () => { if (controlador.sosteniendo) { controlador.soltar(); actualizarControles(); } };
  btnMantener.addEventListener('pointerdown', (e) => { if (e.button === 0) presionar(e); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btnMantener.addEventListener(ev, soltar);
  btnMantener.addEventListener('contextmenu', (e) => e.preventDefault());
  btnMantener.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) presionar(e); });
  btnMantener.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') soltar(); });
  btnMantener.addEventListener('blur', soltar);
  window.addEventListener('blur', soltar);
}

// ------------------------------------------------------------------ arranque
prepararDialogo();
prepararMantener();
ui.prepararBrujula();
ui.leyenda(null);
ui.estadoControl(controlador.estado);
for (const eje of ['alpha', 'beta', 'gamma']) {
  const caja = $(`inv-${eje}`);
  caja.checked = S.ajustes.invertir[eje];
  caja.addEventListener('change', () => {
    if (controlador.sosteniendo) controlador.soltar('cambio de signo de un eje');
    S.ajustes.invertir[eje] = caja.checked;
    guardarAjustes();
    ui.log(`Eje ${eje} ${caja.checked ? 'invertido' : 'normal'}`, 'aviso');
  });
}
$('btn-sensores').addEventListener('click', () => (S.fuente === 'sensores' ? desactivarSensores() : activarSensores()));
$('btn-calibrar').addEventListener('click', iniciarCalibracion);
$('btn-detener').addEventListener('click', () => detenerManual('botón DETENER'));
$('btn-limpiar').addEventListener('click', ui.limpiarConsola);
$('btn-caida-wss').addEventListener('click', () => { ui.log('Prueba D: se cierra el WSS a propósito', 'aviso'); ws.simularCaida(); });
for (const b of document.querySelectorAll('.mecanismos .btn')) b.addEventListener('click', () => { controlador.boton(b.dataset.comando, performance.now()); });
const deslizador = $('sens-sacudida');
deslizador.value = String(ajustesSacudida.umbralSacudida);
$('sens-valor').textContent = ajustesSacudida.umbralSacudida.toFixed(1);
deslizador.addEventListener('input', () => {
  const v = Number(deslizador.value);
  if (!Number.isFinite(v)) return;
  ajustesSacudida.umbralSacudida = v;
  $('sens-valor').textContent = v.toFixed(1);
  try { localStorage.setItem(CLAVE_SACUDIDA, String(v)); } catch { /* sin almacenamiento */ }
});
deslizador.addEventListener('change', () => ui.log(`Umbral de sacudida: ${ajustesSacudida.umbralSacudida.toFixed(1)} m/s²`));
swEnvio.addEventListener('change', () => (swEnvio.checked ? habilitarEnvio() : deshabilitarEnvio()));
$('sw-simulador').addEventListener('change', (e) => (e.target.checked ? encenderSimulador() : apagarSimulador()));
for (const id of ['sim-adelante', 'sim-lateral', 'sim-rotacion']) {
  $(id).addEventListener('input', () => { $(`o-${id.slice(4)}`).textContent = `${$(id).value}°`; });
}
$('sim-arriba').addEventListener('click', () => { SIM.perfil = perfilSacudida(1); });
$('sim-abajo').addEventListener('click', () => { SIM.perfil = perfilSacudida(-1); });
$('sim-centro').addEventListener('click', () => {
  for (const id of ['sim-adelante', 'sim-lateral', 'sim-rotacion']) { $(id).value = '0'; $(`o-${id.slice(4)}`).textContent = '0°'; }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('dialogo-sesion').open) { e.preventDefault(); detenerManual('tecla Esc'); }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (controlador.sosteniendo || controlador.modo === MODOS.AWS)) {
    controlador.detener('página oculta', { enviar: enAws() && S.apiOk });
  }
});
window.addEventListener('pagehide', () => desactivarSensores('página cerrada'));
window.addEventListener('offline', () => {
  ui.indicador('api', 'mal', 'sin red');
  if (enAws()) controlador.detener('sin red', { enviar: false, error: true });
});
window.addEventListener('online', () => { ui.log('Red recuperada: el envío sigue desarmado hasta que lo habilites', 'aviso'); verificarSalud(); ws.reintentar(); });
window.screen?.orientation?.addEventListener?.('change', () => ui.log(`Pantalla girada (${anguloPantalla()}°): solo se usa en vertical`, anguloPantalla() === 0 ? '' : 'aviso'));

const d = disponibilidad();
ui.log(`Control sensorial listo · API ${CONFIG.API_BASE_URL} · unidad ${CONFIG.VEHICULO_ID} · modo local predeterminado`);
ui.log(`Navegador: HTTPS ${d.seguro ? 'sí' : 'NO'} · DeviceOrientation ${d.orientacion ? 'sí' : 'no'} · DeviceMotion ${d.movimiento ? 'sí' : 'no'} · permiso explícito ${d.pidePermiso ? 'sí' : 'no'}`);
if (muestraValida(S.ajustes.neutral)) ui.log(`Calibración guardada: beta ${S.ajustes.neutral.beta.toFixed(1)}°, gamma ${S.ajustes.neutral.gamma.toFixed(1)}°`);
verificarSalud();
setInterval(verificarSalud, CONFIG.SALUD_CADA_MS);
setInterval(tic, TICK_MS);
const guardada = leerSesion();
if (guardada) iniciarSesion(guardada);
actualizarControles();
