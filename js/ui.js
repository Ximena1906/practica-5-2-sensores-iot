/**
 * Interfaz: indicadores, estado, teléfono 3D y brújula relativa, lecturas en vivo,
 * cadena gesto → solicitud → evento, tabla de movimientos y consola.
 * Todo texto que viene de la red se inserta con textContent (nunca innerHTML).
 */
import { CONFIG, GESTOS, BOTONES, TIPO_COMANDO, UMBRALES } from './config.js';

const $ = (id) => document.getElementById(id);
const hora = () => {
  const d = new Date();
  return `${d.toLocaleTimeString('es-MX', { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};
const fmt = (v, dec = 1, unidad = '') => (typeof v === 'number' && Number.isFinite(v) ? `${v >= 0 ? ' ' : ''}${v.toFixed(dec)}${unidad}` : '—');

// ------------------------------------------------------------------ indicadores
const TEXTOS = {
  sensores: { inactivo: ['inactivo', 'Apagados'], pidiendo: ['espera', 'Pidiendo permiso'], activo: ['ok', 'Activos'], sin_datos: ['mal', 'Sin datos'],
    denegado: ['mal', 'Permiso denegado'], ausente: ['mal', 'No disponibles'], inseguro: ['mal', 'Requiere HTTPS'], simulador: ['sim', 'SIMULADOR'] },
  wss: { inactivo: ['inactivo', 'Sin sesión'], conectando: ['espera', 'Conectando'], en_linea: ['ok', 'En línea'], reconectando: ['espera', 'Reconectando'],
    desconectado: ['mal', 'Desconectado'], rechazado: ['mal', 'Rechazado'] },
  api: { sin_verificar: ['sin_verificar', 'Sin verificar'], comprobando: ['espera', 'Comprobando'], ok: ['ok', 'Disponible'], mal: ['mal', 'No disponible'] },
  rds: { sin_verificar: ['sin_verificar', 'Sin verificar'], comprobando: ['espera', 'Comprobando'], ok: ['ok', 'Disponible'], mal: ['mal', 'No disponible'] },
};

export function indicador(nombre, clave, extra = '') {
  const el = $(`ind-${nombre}`);
  const [estado, texto] = TEXTOS[nombre][clave] || ['inactivo', clave];
  el.dataset.estado = estado;
  el.querySelector('.ind-valor').textContent = extra ? `${texto} · ${extra}` : texto;
  el.title = extra || texto;
}

// ------------------------------------------------------------------ estado de control
const MOTIVOS = {
  LOCAL: 'Modo local: se interpreta y se simula, sin enviar.',
  DESARMADO: 'Envío a AWS listo. Coloca el teléfono en neutral y mantén presionado para mover.',
  ARMADO: 'Habilitación mantenida: los movimientos estables se envían a la API.',
  ENVIANDO: 'Solicitud en curso…',
  ERROR: 'Se desarmó por un fallo. Revisa la consola y vuelve a habilitar el envío.',
};
export function estadoControl(estado, motivo) {
  const el = $('estado-control');
  el.textContent = estado;
  el.dataset.estado = estado;
  $('estado-motivo').textContent = motivo && estado !== 'ENVIANDO' ? `${MOTIVOS[estado] || ''} (${motivo})` : MOTIVOS[estado] || '';
}

// ------------------------------------------------------------------ cadena
export function cadena(campo, texto, estado = '') {
  const el = $(`cad-${campo}`);
  el.textContent = texto;
  el.title = texto;
  if (estado) el.dataset.estado = estado; else delete el.dataset.estado;
}

// ------------------------------------------------------------------ escena y lecturas
export function prepararBrujula() {
  const g = $('marcas');
  const ns = 'http://www.w3.org/2000/svg';
  for (let a = 0; a < 360; a += 30) {
    const l = document.createElementNS(ns, 'line');
    const r = (a * Math.PI) / 180;
    l.setAttribute('x1', String(Math.sin(r) * 92)); l.setAttribute('y1', String(-Math.cos(r) * 92));
    l.setAttribute('x2', String(Math.sin(r) * 100)); l.setAttribute('y2', String(-Math.cos(r) * 100));
    l.setAttribute('class', 'brujula-marca');
    g.append(l);
  }
  // Zona muerta de la cabina (±15°) dibujada alrededor de la marca neutral
  const z = UMBRALES.zonaMuertaCabina * (Math.PI / 180);
  const p = (ang, rad) => `${Math.sin(ang) * rad} ${-Math.cos(ang) * rad}`;
  $('zona-cabina').setAttribute('d', `M ${p(-z, 100)} A 100 100 0 0 1 ${p(z, 100)} L ${p(z, 80)} A 80 80 0 0 0 ${p(-z, 80)} Z`);
}

/** rel = { adelante, lateral, rotacion } respecto a la neutral (o null si no hay calibración). */
export function escena(rel) {
  const tel = $('telefono');
  const burbuja = $('burbuja');
  if (!rel) { tel.style.transform = ''; $('aguja').setAttribute('transform', ''); burbuja.style.transform = 'translate(-50%, -50%)'; return; }
  const lim = (v, m) => Math.max(-m, Math.min(m, v));
  tel.style.transform = `rotateX(${lim(rel.adelante, 60)}deg) rotateY(${lim(rel.lateral, 60)}deg)`;   // rotateX(+) aleja la parte superior (medido)
  $('aguja').setAttribute('transform', `rotate(${lim(rel.rotacion, 180)})`);
  const z = UMBRALES.zonaMuertaOrugas;
  burbuja.style.transform = `translate(calc(-50% + ${lim(rel.lateral, 40) * 2.2}%), calc(-50% + ${lim(-rel.adelante, 40) * 2.2}%))`;
  burbuja.dataset.fuera = String(Math.abs(rel.adelante) > z || Math.abs(rel.lateral) > z || Math.abs(rel.rotacion) > UMBRALES.zonaMuertaCabina);
}

export function gestoActual(texto, tipo = '') {
  const el = $('gesto-actual');
  el.textContent = texto;
  if (tipo) el.dataset.tipo = tipo; else delete el.dataset.tipo;
}

export function avisoPantalla(visible) { $('aviso-pantalla').hidden = !visible; }

export function lecturas({ o, m, rel, vertical, metodo, hz }) {
  $('v-alpha').textContent = fmt(typeof o?.alpha === 'number' ? (o.alpha + 360) % 360 : null, 1, '°');
  $('v-beta').textContent = fmt(o?.beta, 1, '°');
  $('v-gamma').textContent = fmt(o?.gamma, 1, '°');
  const a = m?.acceleration || m?.accelerationIncludingGravity;
  $('v-ax').textContent = fmt(a?.x, 2);
  $('v-ay').textContent = fmt(a?.y, 2);
  $('v-az').textContent = fmt(a?.z, 2);
  $('v-rel').textContent = rel ? `${Math.round(rel.adelante)} / ${Math.round(rel.lateral)} / ${Math.round(rel.rotacion)}°` : 'sin calibrar';
  $('v-vert').textContent = fmt(vertical, 2);
  const rr = m?.rotationRate;
  $('v-rot').textContent = rr ? `${Math.round(Math.hypot(rr.alpha, rr.beta, rr.gamma))}` : '—';
  $('v-metodo').textContent = m
    ? `Aceleración en m/s² ${m.acceleration ? '(sin gravedad: acceleration)' : '(incluye gravedad: accelerationIncludingGravity)'} · sacudidas por ${metodo || '—'}`
    : 'Aceleración: —';
  $('frecuencia').textContent = hz ? `${Math.round(hz)} Hz` : '— Hz';
}

/** Medidor del pico vertical (escala 0–12 m/s²) con la línea del umbral. */
export function pico(valor, umbral) {
  const escala = 12;
  $('v-pico').textContent = typeof valor === 'number' ? `${valor.toFixed(1)} m/s²` : '—';
  $('v-pico-barra').style.width = `${Math.min(100, ((valor || 0) / escala) * 100)}%`;
  $('v-pico-umbral').style.left = `${Math.min(100, (umbral / escala) * 100)}%`;
}

/** Aviso grande del último gesto del brazo reconocido. */
export function ultimoBrazo(evento, comando) {
  const el = $('ultimo-brazo');
  el.textContent = `Brazo: ${evento === 'SACUDIR_ARRIBA' ? '↑' : '↓'} ${comando} (${hora()})`;
  el.classList.remove('activo'); void el.offsetWidth; el.classList.add('activo');
}

// ------------------------------------------------------------------ tabla de movimientos
export function leyenda(catalogo) {
  const porNombre = new Map((catalogo || []).map((c) => [c.nombre, c]));
  const filas = [];
  const fila = (descripcion, comando) => {
    const c = porNombre.get(comando);
    const tr = document.createElement('tr');
    tr.dataset.disponible = String(!catalogo || Boolean(c && c.activo !== false));
    const celdas = [descripcion, comando, c ? String(c.codigo) : catalogo ? 'inactivo' : '—', TIPO_COMANDO[comando] || ''];
    celdas.forEach((texto, i) => {
      const td = document.createElement('td');
      if (i === 1) { const code = document.createElement('code'); code.textContent = texto; td.append(code); } else td.textContent = texto;
      tr.append(td);
    });
    filas.push(tr);
  };
  for (const info of Object.values(GESTOS)) fila(info.descripcion, info.comando);
  for (const b of BOTONES) fila(`Botón táctil «${b.charAt(0) + b.slice(1).toLowerCase()}»`, b);
  $('leyenda-cuerpo').replaceChildren(...filas);
}

// ------------------------------------------------------------------ consola acotada
export function log(texto, tipo = '') {
  const ol = $('consola');
  const li = document.createElement('li');
  const t = document.createElement('time');
  t.textContent = hora();
  li.append(t, document.createTextNode(texto));
  if (tipo) li.dataset.tipo = tipo;
  ol.append(li);
  while (ol.children.length > CONFIG.LINEAS_CONSOLA) ol.firstElementChild.remove();
  ol.scrollTop = ol.scrollHeight;
}
export function limpiarConsola() { $('consola').replaceChildren(); }
