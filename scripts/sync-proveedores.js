#!/usr/bin/env node
'use strict';
/**
 * LuxPoint7 - Sincronizacion de inventario con los 4 proveedores.
 *
 *   node scripts/sync-proveedores.js            -> sincroniza todo y escribe data/products.json
 *   node scripts/sync-proveedores.js --dry      -> muestra el resumen sin escribir nada
 *   node scripts/sync-proveedores.js --only=orig  (p11 | orig | iphone | tech)
 *   node scripts/sync-proveedores.js --debug    -> guarda el HTML crudo en /tmp para revisar selectores
 *   node scripts/sync-proveedores.js --no-browser -> iPhone sin Playwright (solo HTML estatico)
 *
 * SEGURIDAD
 *  - No hay claves, tokens ni correos en este archivo. No se necesita ninguna para leer catalogos publicos.
 *  - Configuracion SOLO por variables de entorno (GitHub Secrets):
 *      SYNC_USER_AGENT        texto con el que te identificas ante los proveedores
 *  - Las URLs de los 4 proveedores NO estan en el codigo; son OBLIGATORIAS y llegan solo por variables de entorno (GitHub Secrets):
 *      URL_PERF_11, URL_PERF_ORIG, URL_IPHONE, URL_INNOVACION   (cada una empieza con https://)
 *    Si falta una, ese proveedor se salta y se conservan sus productos anteriores. Logs y errores nunca muestran direcciones.
 *  - El COSTO del proveedor nunca se guarda en data/products.json (solo el precio final de LuxPoint7).
 *  - Si un proveedor falla o devuelve muy pocos productos, se CONSERVA el inventario anterior de ese proveedor.
 *  - Todo texto externo se limpia (sin HTML) y la web lo pinta con textContent.
 */
const fs = require('node:fs');
const path = require('node:path');
const { precioP11, precioOriginal, precioIphone, precioTech, rules } = require('./pricing');

// Garantia (meses): 12 en todos los iPhone (nuevos y seminuevos)
const GARANTIA_MESES = { Nuevo: 12, Seminuevo: 12 };
// "Nuevo" (condicion fisica) SOLO si el proveedor dice expresamente que es sellado de fabrica
const SELLADO_RE = /sellad[oa]|sin\s+activar|0\s*ciclos|ciclos?\s*[:=]?\s*0(?!\d)/i;
// Salud de bateria: "Bat. 95%", "Bateria 95 %", "Salud de bateria: 95%", "95% de bateria"
const BATERIA_RE = /\b(?:bat(?:er[ií]a)?\.?|salud(?:\s+de\s+bater[ií]a)?)\s*:?\s*(\d{2,3})\s?%|(\d{2,3})\s?%\s*(?:de\s+)?bater[ií]a/i;

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'data', 'products.json');
const REF_FILE = path.join(__dirname, 'precios-referencia.json');
const UA = process.env.SYNC_USER_AGENT || 'LuxPoint7-Sync/1.0 (+catalogo-sincronizacion)';
// Las direcciones de los proveedores NO estan en el codigo: llegan por variables de entorno (GitHub Secrets).
const envUrl = (nombre) => {
  const v = String(process.env[nombre] || '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s]+$/i.test(v) ? v : '';
};
const URLS = {
  p11: envUrl('URL_PERF_11'),
  orig: envUrl('URL_PERF_ORIG'),
  iphone: envUrl('URL_IPHONE'),
  tech: envUrl('URL_INNOVACION'),
};
const VAR_DE = { p11: 'URL_PERF_11', orig: 'URL_PERF_ORIG', iphone: 'URL_IPHONE', tech: 'URL_INNOVACION' };
const baseDe = (key) => { if (!URLS[key]) throw new Error(`Falta la variable de entorno ${VAR_DE[key]} (o no empieza con https://)`); return URLS[key]; };
/** Quita de cualquier texto (logs, errores guardados en el JSON publico) toda URL o direccion de proveedor. */
const oculto = (txt) => {
  let t = String(txt).replace(/https?:\/\/[^\s"')]+/gi, '[proveedor]');
  for (const u of Object.values(URLS)) { if (!u) continue; try { t = t.split(new URL(u).hostname).join('[proveedor]'); } catch { /* url invalida */ } }
  return t;
};

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const DEBUG = argv.includes('--debug');
const NO_BROWSER = argv.includes('--no-browser') || !!process.env.SYNC_NO_BROWSER;
const ONLY = (argv.find((a) => a.startsWith('--only=')) || '').split('=')[1];

/* ------------------------------ utilidades ------------------------------ */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function decode(s) {
  return String(s)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#8217;/g, "'").replace(/&nbsp;/g, ' ').replace(/&#8211;|&ndash;/g, '-')
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)));
}
function stripTags(html) {
  return decode(
    html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}
const clean = (s, max = 140) => stripTags(String(s || '')).slice(0, max);
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const copToInt = (s) => parseInt(String(s).trim().replace(/,\d{1,2}$/, '').replace(/[^\d]/g, ''), 10);
// Privacidad: productos y fotos que muestran la marca/web del proveedor
const plano = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ');
const ES_TARJETA_REGALO = (t) => /tarjeta(s)? de regalo|gift ?cards?/.test(plano(t));                // se descartan por completo
const TITULOS_SIN_FOTO = ['silicon arcoiris sellado', 'silicon unicolor sellado'];                    // se publican sin foto (icono)
const SIN_FOTO = (t) => { const x = plano(t); return TITULOS_SIN_FOTO.some((k) => x.includes(k)); };
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s'&(-])([a-záéíóúñ])/g, (m, a, b) => a + b.toUpperCase());
const okUrl = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : null);

async function http(url, { json = false } = {}) {
  let lastErr;
  for (let i = 0; i < 3; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const r = await fetch(url, {
        headers: { 'user-agent': UA, 'accept-language': 'es-CO,es;q=0.9', accept: json ? 'application/json' : 'text/html,*/*' },
        signal: ctrl.signal,
        redirect: 'follow',
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return { text: await r.text(), headers: r.headers };
    } catch (e) {
      lastErr = e;
      await sleep(1500 * (i + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}
function dump(name, text) {
  if (!DEBUG) return;
  const f = path.join(require('node:os').tmpdir(), `luxpoint7-${name}.html`);
  fs.writeFileSync(f, text);
  console.log(`   [debug] HTML crudo guardado en ${f}`);
}

const BRANDS_ALL = [...rules.marcasConocidas, ...rules.marcasArabes, ...rules.marcasNicho]
  .map((b) => b.toUpperCase()).sort((a, b) => b.length - a.length);
const ARABES = new Set(rules.marcasArabes.map((b) => b.toUpperCase()));
const NICHO = new Set(rules.marcasNicho.map((b) => b.toUpperCase()));
const lineaDeMarca = (brand) => (ARABES.has(brand.toUpperCase()) ? 'arabe' : NICHO.has(brand.toUpperCase()) ? 'nicho' : 'disenador');

function splitBrand(text) {
  const up = text.toUpperCase();
  for (const b of BRANDS_ALL) {
    if (up === b || up.startsWith(b + ' ')) return { brand: titleCase(b), name: text.slice(b.length).trim() || text };
  }
  const tokens = text.split(/\s+/);
  let n = 0;
  while (n < tokens.length - 1 && tokens[n] === tokens[n].toUpperCase() && /[A-ZÁÉÍÓÚÑ]/.test(tokens[n]) && !/\d/.test(tokens[n])) n++;
  if (n === 0) n = 1;
  return { brand: titleCase(tokens.slice(0, n).join(' ')), name: tokens.slice(n).join(' ') || text };
}

/* ------------------------- descripciones de producto ------------------------- */
/**
 * Descripcion / caracteristicas (campo "desc" de products.json). Se toma del mismo JSON que ya se descarga
 * (WooCommerce: short_description + description; Shopify: body_html), sin pedir paginas extra.
 * Se convierte el HTML en texto con saltos de linea y viñetas ("• ") y se QUITA todo rastro del proveedor:
 * enlaces, correos, telefonos, dominios, @usuarios y lineas de contacto / redes / "visitanos".
 * Opcional: DESC_BLOQUEAR (Secret o variable, palabras separadas por coma) = nombres del proveedor que quieres borrar
 * (la linea que los contenga se descarta). Nunca se escribe ningun nombre en el codigo.
 */
const DESC_MAX = { tech: 1200, orig: 700 };
const DESC_MIN = 15;
const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', laquo: '"', raquo: '"', bull: '•', middot: '·', deg: '°', times: 'x', iexcl: '¡', iquest: '¿',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', reg: '', trade: '', copy: '' };
const decodeDesc = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 31 && n < 0x10ffff ? String.fromCodePoint(n) : ' '; }
  return Object.prototype.hasOwnProperty.call(ENTIDADES, e) ? ENTIDADES[e] : (ENTIDADES[e.toLowerCase()] ?? ' ');
});
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/* ------------------------- ofertas reales (data/ofertas.json) ------------------------- */
/**
 * Promociones que TU decides, con descuento real:
 *   data/ofertas.json -> { "ofertas": [ { "producto": "id o nombre", "descuento": 15, "hasta": "2027-01-31", "linea": "p11" } ] }
 *  - "producto": id (p11-..., iphone-..., tech-...) o nombre ("Lattafa Khamrah", "iPhone 15 Pro", "Cargador 67W"). Sin tildes ni mayusculas.
 *  - "descuento": 1 a 50 (%) sobre el precio normal (el que ya sale con tu margen).
 *  - "hasta": opcional, AAAA-MM-DD (vale todo ese dia, hora de Bogota). Pasada la fecha el precio vuelve solo al normal.
 *  - "linea": opcional (p11 | orig | iphone | tech) para limitar la coincidencia.
 * El precio normal queda en priceBefore ("Antes") y el rebajado, redondeado a miles, en price ("Ahora").
 * Carrito, WhatsApp y Google Sheets leen price, asi que cobran exactamente el precio rebajado.
 * offerPct es el porcentaje REAL entre Antes y Ahora (despues de redondear), nunca el nominal.
 */
const OFERTAS_FILE = path.join(ROOT, 'data', 'ofertas.json');
const OFERTA_MAX = 50;
const aMiles = (n) => Math.round(n / 1000) * 1000;
function leerOfertas() {
  try {
    const raw = JSON.parse(fs.readFileSync(OFERTAS_FILE, 'utf8'));
    const lista = Array.isArray(raw) ? raw : raw && Array.isArray(raw.ofertas) ? raw.ofertas : [];
    return { lista: lista.filter((o) => o && typeof o === 'object'), invalido: false };
  } catch (e) { return { lista: [], invalido: fs.existsSync(OFERTAS_FILE) }; }
}
const clavesOferta = (x) => {
  const k = new Set([slug(x.id), slug(x.name || ''), slug(`${x.brand || ''} ${x.name || ''}`), slug(x.model || '')]);
  const base = String(x.name || '').replace(/\s+-\s+[^-]*$/, ''); // "Nombre - 100 ml" -> "Nombre"
  k.add(slug(base)); k.add(slug(`${x.brand || ''} ${base}`));
  k.delete('');
  return k;
};
/** Aplica las ofertas vigentes sobre los precios normales. Restaura antes los precios de corridas anteriores (nunca se rebaja dos veces). */
function aplicarOfertas(items, lista, nowMs = Date.now()) {
  const st = { entradas: lista.length, productos: 0, vencidas: 0, invalidas: 0, sinCoincidencia: [], ajustadas: 0 };
  const restaurar = (o) => { if (o.priceBefore) o.price = o.priceBefore; delete o.priceBefore; delete o.offerPct; delete o.offerUntil; };
  for (const x of items) { restaurar(x); for (const v of x.variants || []) restaurar(v); }
  const claves = new Map(items.map((x) => [x, clavesOferta(x)]));
  const conOferta = new Set();
  for (const o of lista) {
    const nombre = String(o.producto == null ? '' : o.producto).trim();
    const d = Number(o.descuento);
    if (!nombre || nombre.startsWith('_') || !(d >= 1 && d <= OFERTA_MAX)) { if (nombre && !nombre.startsWith('_')) st.invalidas++; continue; }
    let fin = null;
    if (o.hasta != null && o.hasta !== '') {
      fin = /^\d{4}-\d{2}-\d{2}$/.test(String(o.hasta)) ? Date.parse(`${o.hasta}T23:59:59-05:00`) : NaN;
      if (Number.isNaN(fin)) { st.invalidas++; continue; }
      if (nowMs > fin) { st.vencidas++; continue; }
    }
    const k = slug(nombre), linea = String(o.linea || '').trim().toLowerCase();
    const hallados = items.filter((x) => (!linea || x.cat === linea) && claves.get(x).has(k));
    if (!hallados.length) { st.sinCoincidencia.push(nombre); continue; }
    const poner = (t) => {
      if (t.priceBefore) return false;
      const antes = t.price, ahora = aMiles(antes * (1 - d / 100));
      const pct = Math.round((1 - ahora / antes) * 100);
      if (!(ahora >= 1000) || ahora >= antes || pct < 1) return false;
      t.priceBefore = antes; t.price = ahora; t.offerPct = pct;
      if (o.hasta) t.offerUntil = String(o.hasta);
      if (Math.abs(pct - d) > 2) st.ajustadas++;
      return true;
    };
    for (const x of hallados) {
      if (conOferta.has(x)) continue; // si un producto sale dos veces, vale la primera
      let ok = false;
      if (x.variants && x.variants.length) { for (const v of x.variants) ok = poner(v) || ok; } else ok = poner(x);
      if (ok) { conOferta.add(x); st.productos++; }
    }
  }
  for (const x of items) { // iPhone: el precio del modelo es el de su unidad mas barata (con su oferta, si la tiene)
    if (!x.variants || !x.variants.length) continue;
    x.variants.sort((a, b) => a.price - b.price);
    const v = x.variants[0];
    x.price = v.price;
    if (v.priceBefore) { x.priceBefore = v.priceBefore; x.offerPct = v.offerPct; if (v.offerUntil) x.offerUntil = v.offerUntil; }
  }
  return st;
}

/* -------- palabras bloqueadas (DESC_BLOQUEAR): sirven para descripcion, MARCA y TITULO -------- */
/**
 * Cada palabra se vuelve una expresion tolerante: sin importar mayusculas ni tildes, con letras repetidas de mas
 * ("Casaa" = "Casa") y con espacios flexibles ("Mi Tienda" = "MI  TIENDA"). Los ejemplos de aqui son inventados.
 * Minimo 4 letras por palabra (para no dañar nombres normales). Los nombres NUNCA estan en el codigo ni en el log.
 */
const ACENTOS = { a: 'aáàäâ', e: 'eéèëê', i: 'iíìïî', o: 'oóòöô', u: 'uúùüû', n: 'nñ', c: 'cç' };
let _bloq;
function bloqueadas() {
  if (_bloq) return _bloq;
  _bloq = [];
  for (const w of String(process.env.DESC_BLOQUEAR || '').split(/[,;\n]/)) {
    const base = plano(w).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (base.replace(/ /g, '').length < 4) continue;
    const pat = [...base.replace(/(.)\1+/g, '$1')].map((ch) => (ch === ' ' ? '[\\s\\-_.·|]*' : `[${ACENTOS[ch] || ch}]+`)).join('');
    _bloq.push(new RegExp(pat, 'i'));
  }
  return _bloq;
}
const tieneBloqueada = (t) => { const x = String(t || ''); return bloqueadas().some((r) => r.test(x)); };
/** Quita del texto toda palabra bloqueada y deja los bordes limpios (sin "-", "|" ni espacios sueltos). */
function sinBloqueadas(t) {
  let x = String(t || '');
  for (const r of bloqueadas()) x = x.replace(new RegExp(r.source, 'gi'), ' ');
  return x.replace(/\s{2,}/g, ' ').replace(/^[\s\-–—|·:,.]+|[\s\-–—|·:,.]+$/g, '').replace(/\(\s*\)/g, '').trim();
}
const letrasDe = (t) => String(t || '').replace(/[^a-záéíóúñü]/gi, '').length;
/** Marca obvia (de la lista de marcas conocidas) que aparece al inicio del titulo; si no hay, vacio. */
function marcaDeTitulo(titulo) {
  const up = ` ${plano(titulo)} `;
  for (const b of BRANDS_ALL) { const k = plano(b); if (k.length >= 3 && up.startsWith(` ${k} `)) return titleCase(b); }
  return '';
}
/** Limpia marca y titulo de TODOS los productos (incluye los conservados de corridas anteriores). Devuelve contadores. */
function limpiarMarcasTitulos(items) {
  const st = { marcas: 0, titulos: 0, descartados: 0 };
  if (!bloqueadas().length) return st;
  for (let k = items.length - 1; k >= 0; k--) {
    const x = items[k];
    if (tieneBloqueada(x.brand)) {
      const b = sinBloqueadas(x.brand);
      x.brand = letrasDe(b) >= 3 ? b : '';
      if (!x.brand) x.brand = marcaDeTitulo(sinBloqueadas(x.name));
      st.marcas++;
    }
    for (const campo of ['name', 'model']) {
      if (x[campo] && tieneBloqueada(x[campo])) {
        const t = sinBloqueadas(x[campo]);
        if (campo === 'name' && letrasDe(t) < 3) { items.splice(k, 1); st.descartados++; break; }
        x[campo] = t; if (campo === 'name') st.titulos++;
      }
    }
  }
  return st;
}

let _descRx;
function descRegex() { // palabras del proveedor (dominios y nombres de DESC_BLOQUEAR) calculadas una vez
  if (_descRx) return _descRx;
  const palabras = new Set();
  for (const u of Object.values(URLS)) {
    if (!u) continue;
    try { const h = new URL(u).hostname.toLowerCase().replace(/^www\./, ''); palabras.add(h); const l = h.split('.')[0]; if (l.length >= 5) palabras.add(l); } catch { /* url invalida */ }
  }
  const bl = bloqueadas();
  _descRx = {
    host: palabras.size ? new RegExp([...palabras].map(escRe).join('|'), 'i') : null,
    extra: bl.length ? new RegExp(bl.map((r) => r.source).join('|'), 'i') : null,
  };
  return _descRx;
}
const DESC_URL = /(?:https?:\/\/|www\.)\S*|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|co|net|org|shop|store|tienda|info|biz|io|me)(?:\.[a-z]{2})?\b(?:\/\S*)?/gi;
const DESC_MAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const DESC_TEL = /(?:\+?\s?57[\s.-]?)?\(?\b3\d{2}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b|\+\d[\d\s().-]{8,}\d|\b\d{10,}\b/g;
const DESC_USER = /(?:^|\s)@[\w.]{3,}/g;
const DESC_CONTACTO = /whats\s?app|\bwa\.me\b|instagram|facebook|tiktok|telegram|s[ií]guenos|s[ií]guenos|vis[ií]tanos|cont[aá]ctanos|escr[ií]benos|ll[aá]manos|l[ií]nea de atenci[oó]n|servicio al cliente|nuestra tienda|nuestros asesores|haz tu pedido|cotiza|suscr[ií]bete|\bproveedor\b|\[proveedor\]/i;
const DESC_ENVIO = /\benv[ií]os?\b|devoluci|pol[ií]tica|contra\s?entrega|medios? de pago|tiempos? de entrega|despachamos|\bpedidos?\b/i; // solo perfumeria: notas olfativas, no logistica

function cortarDesc(t, max) {
  if (t.length <= max) return t;
  const c = t.slice(0, max);
  const nl = c.lastIndexOf('\n'), sp = c.lastIndexOf(' ');
  const at = nl > max * 0.5 ? nl : sp > max * 0.5 ? sp : max;
  return c.slice(0, at).replace(/[\s,;:.\-•]+$/, '') + '…';
}

function limpiarDesc(html, max = 1200, { logistica = false } = {}) {
  if (!html || typeof html !== 'string') return '';
  const rx = descRegex();
  let t = html
    .replace(/<(script|style|noscript|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1')          // el enlace se va; el texto queda (y se limpia abajo)
    .replace(/<img\b[^>]*>/gi, ' ')
    .replace(/<\/?(?:strong|b|em|i|u|span|font|small|mark|sup|sub|abbr)\b[^>]*>/gi, '')   // texto en linea: no parte la frase
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/t[dh]>\s*<t[dh]\b[^>]*>/gi, ': ')         // tablas de ficha tecnica: "Marca: X"
    .replace(/<br\s*\/?>|<\/(p|div|ul|ol|h[1-6]|tr|table|section|article|blockquote|dd|dt)>/gi, '\n')
    .replace(/<(p|div|h[1-6]|ul|ol|table|section|article|blockquote|dl)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  t = decodeDesc(t).replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\u00a0/g, ' ');
  const out = [];
  for (let raw of t.split(/\n/)) {
    let l = raw.replace(/[ \t\r\f\v]+/g, ' ').trim();
    if (!l) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    l = l.replace(/^[•·▪●■◦*–—-]+\s*/, '• ');
    if (!/[a-z0-9áéíóúñ]/i.test(l)) continue;                // solo adornos (-----, ****)
    if (DESC_CONTACTO.test(l) || (rx.extra && rx.extra.test(l))) continue;
    if (logistica && DESC_ENVIO.test(l)) continue;
    const toca = (x) => { const r = DESC_URL.test(x) || DESC_MAIL.test(x) || DESC_TEL.test(x) || DESC_USER.test(x) || !!(rx.host && rx.host.test(x)); DESC_URL.lastIndex = DESC_MAIL.lastIndex = DESC_TEL.lastIndex = DESC_USER.lastIndex = 0; return r; };
    if (toca(l)) { // se descarta la FRASE que trae enlace / correo / telefono / dominio; el resto de la linea se conserva
      const viñeta = l.startsWith('• ');
      l = l.replace(/^• /, '').split(/(?<=[.!?])\s+/).filter((x) => !toca(x)).join(' ').trim();
      if (l.replace(/[^a-záéíóúñ]/gi, '').length < 12) continue;
      if (viñeta) l = '• ' + l;
    }
    l = l.replace(/^• $/, '');
    if (!l || l === '•') continue;
    if (out.length && out[out.length - 1] === l) continue;   // sin lineas repetidas seguidas
    out.push(l);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  const txt = cortarDesc(out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), max);
  return txt.replace(/[^a-záéíóúñ]/gi, '').length >= DESC_MIN ? txt : '';
}
/** WooCommerce: descripcion corta + larga, sin repetir lo mismo dos veces. */
function descTech(p) {
  const r = descTech1(p);
  const i = r.indexOf('\n');
  return i > 0 && plano(r.slice(0, i)).trim() === plano(clean(p.name)).trim() && r.slice(i).trim().length >= DESC_MIN ? r.slice(i).trim() : r; // quita el titulo repetido
}
function descTech1(p) {
  const max = DESC_MAX.tech;
  const a = limpiarDesc(p.short_description, max), b = limpiarDesc(p.description, max);
  const na = plano(a).replace(/\W+/g, ''), nb = plano(b).replace(/\W+/g, '');
  if (a && b) {
    if (nb.includes(na)) return b;
    if (na.includes(nb)) return a;
    return cortarDesc(`${a}\n\n${b}`, max);
  }
  return a || b;
}
const logDesc = (nombre, n, total) => console.log(`   > ${nombre}: descripciones leidas: ${n} de ${total} productos (${total - n} sin descripcion)`);

/* ----------------------- 1) Perfumeria 1.1 (100 ml) ---------------------- */
/**
 * Proveedor 1.1: sitio propio (no Shopify). Se lee el texto de la pagina.
 * Solo se publican frascos de 100 ml de la Linea 1.1. Se descartan los bloques "Single"
 * (30/50/100 ml a $9.000-$20.000) y cualquier presentacion distinta de 100 ml.
 */
function parseP11(html) {
  const t = stripTags(html);
  const SEP = 'PM • MATERIAL PROTEGIDO';
  const markers = [...t.matchAll(/PERFUMER[ÍI]A PARA (HOMBRE|MUJER)|PERFUMER[ÍI]A [ÁA]RABE/gi)].map((m) => ({
    i: m.index, g: /HOMBRE/i.test(m[0]) ? 'hombre' : /MUJER/i.test(m[0]) ? 'mujer' : 'unisex',
  }));
  const map = new Map();
  const parts = t.split(SEP);
  let pos = parts[0].length;
  for (let k = 1; k < parts.length; k++) {
    const at = pos;
    pos += parts[k].length + SEP.length;
    let c = parts[k].trim();
    const agotado = /^AGOTADO\b/.test(c);
    c = c.replace(/^AGOTADO\s+/, '');
    const tot = c.indexOf('Total: $0');
    if (tot < 0) continue;
    const head = c.slice(0, tot);
    const rest = c.slice(tot + 9);
    const headName = head.replace(/\s*(Desde\s*)?\$[\s\S]*$/, '').replace(/\s*\b1\.1\b/g, '').trim();
    const pm = head.match(/\$\s?([\d.,]+)/);
    if (!headName || !pm) continue;
    const gender = ([...markers].reverse().find((m) => m.i <= at) || { g: 'unisex' }).g;
    const { brand, name } = splitBrand(headName);

    const opciones = []; // { etiqueta, costo }
    if (/Desde/i.test(head)) {
      const labels = [...rest.matchAll(/([^$×−+]*?)\$\s?([\d.]+(?:,\d{2})?)\s*×\s?1/g)]
        .map((m) => ({ etiqueta: m[1].replace(/[−+]/g, '').trim(), costo: copToInt(m[2]) }))
        .filter((x) => x.etiqueta && x.costo);
      if (!labels.length) continue;
      if (labels.every((x) => /^\d+\s?ml$/i.test(x.etiqueta))) continue; // bloque "Single": 30/50/100 ml -> fuera
      for (const l of labels) if (/100\s*ML/i.test(l.etiqueta)) opciones.push(l); // solo 100 ml
    } else {
      opciones.push({ etiqueta: '', costo: copToInt(pm[1]) }); // Linea 1.1 sencilla = 100 ml
    }
    for (const o of opciones) {
      if (!o.costo || o.costo < 20000) continue; // descarta precios de "Single"
      const tier = (o.etiqueta.match(/ESTUCHE|CAJA|LUJO|SENCILLA|CILINDRO|LATA|COFRE/i) || [''])[0];
      const full = tier && !new RegExp(tier, 'i').test(name) ? `${name} (${titleCase(tier)})` : name;
      const id = 'p11-' + slug(`${brand} ${full}`);
      const prev = map.get(id);
      const prod = prev || {
        id, cat: 'p11', provider: 'p11', name: clean(full), brand: clean(brand, 60), size: '100 ml',
        linea: lineaDeMarca(brand), price: precioP11(o.costo), inStock: !agotado, _g: new Set(),
      };
      prod._g.add(gender);
      map.set(id, prod);
    }
  }
  return [...map.values()].map((p) => {
    const g = [...p._g].filter((x) => x !== 'unisex');
    p.gender = g.length === 1 ? g[0] : 'unisex';
    delete p._g;
    return p;
  });
}
async function syncP11() {
  const { text } = await http(baseDe('p11'));
  dump('p11', text);
  return parseP11(text);
}

/* -------- Fotos de Perfumeria 1.1: tus archivos img/perfumes/perfumeN.jpg + scripts/mapa-fotos.json -------- */
/**
 * El proveedor solo trae iconos genericos y NO se busca ninguna foto en otras tiendas.
 * Las fotos son las tuyas, subidas a img/perfumes/ (perfume1.jpg ... perfume276.jpg), y el mapa dice cual es de cual:
 *   scripts/mapa-fotos.json  ->  { "fotos": { "p11-paco-rabanne-1-million": "perfume262.jpg" } }
 * La clave puede ser el id del perfume o su nombre exacto ("Paco Rabanne 1 Million"). El valor, el archivo (o solo su numero).
 * Perfume sin entrada en el mapa, o cuyo archivo aun no existe en img/perfumes/ -> queda sin foto (icono por defecto).
 */
const MAPA_FOTOS = path.join(__dirname, 'mapa-fotos.json');
const IMG_DIR = path.join(ROOT, 'img', 'perfumes');
const IMG_REL = 'img/perfumes';
const MIN_BYTES = 1024; // menos de 1 KB = archivo roto

function asignarFotosP11(products) {
  const stats = { asignadas: 0, sinMapa: 0, archivoFaltante: 0, claveDesconocida: [], mapaInvalido: false };
  let mapa = {};
  try {
    const raw = JSON.parse(fs.readFileSync(MAPA_FOTOS, 'utf8'));
    mapa = raw && typeof raw.fotos === 'object' && raw.fotos ? raw.fotos : raw;
  } catch (e) { if (fs.existsSync(MAPA_FOTOS)) stats.mapaInvalido = true; }
  const archivos = new Map(); // nombre exacto -> tamano
  try { for (const f of fs.readdirSync(IMG_DIR)) { try { archivos.set(f, fs.statSync(path.join(IMG_DIR, f)).size); } catch { /* ignora */ } } } catch { /* sin carpeta */ }

  const p11 = products.filter((p) => p.cat === 'p11');
  const porId = new Map(p11.map((p) => [p.id, p]));
  const porNombre = new Map(); // slug de "marca nombre" o de "nombre"; solo si no es ambiguo
  const indexar = (k, p) => porNombre.set(k, porNombre.has(k) && porNombre.get(k) !== p ? null : p);
  for (const p of p11) { indexar(slug(`${p.brand} ${p.name}`), p); indexar(slug(p.name), p); }
  const resolver = (clave) => {
    const k = String(clave).trim();
    if (porId.has(k)) return porId.get(k);
    if (porId.has('p11-' + slug(k))) return porId.get('p11-' + slug(k));
    return porNombre.get(slug(k)) || null;
  };
  const normArchivo = (v) => {
    let f = String(v == null ? '' : v).trim();
    if (/^\d{1,4}$/.test(f)) f = `perfume${f}.jpg`;
    f = f.replace(/^\/?img\/perfumes\//i, '');
    return /^[A-Za-z0-9._-]+\.(jpe?g|png|webp)$/i.test(f) ? f : null;
  };

  for (const p of p11) delete p.image;
  for (const [clave, valor] of Object.entries(mapa)) {
    if (clave.startsWith('_') || typeof valor === 'object') continue; // _ayuda, _ejemplo...
    const p = resolver(clave);
    if (!p) { stats.claveDesconocida.push(clave); continue; }
    const f = normArchivo(valor);
    const opt = f && f.replace(/\.(jpe?g|png)$/i, '.webp'); // version optimizada, si ya existe
    const usar = opt && archivos.get(opt) > MIN_BYTES ? opt : f;
    if (!usar || !(archivos.get(usar) > MIN_BYTES)) { stats.archivoFaltante++; continue; }
    p.image = `${IMG_REL}/${usar}`;
  }
  stats.asignadas = p11.filter((p) => p.image).length;
  stats.sinMapa = p11.length - stats.asignadas;
  return stats;
}

/* ------- Optimizacion a WebP y fotos locales (iPhone e Innovacion) ------- */
/**
 * - Optimiza tus fotos de img/perfumes/ (jpg/png) creando una version .webp de max. 900 px al lado de cada original.
 *   Los originales NO se tocan; la tienda usa el .webp y el despliegue deja de publicar el original.
 * - Descarga las fotos de los productos de Perfumeria Original, iPhone e Innovacion a img/p/<id>.webp, para que la tienda las sirva desde
 *   tu propio sitio (no depende de los proveedores y no expone sus direcciones). Si el archivo ya existe, no se vuelve a pedir.
 * Usa la libreria "sharp" si esta instalada (el workflow la instala). Sin ella, las fotos descargadas se guardan tal cual
 * y no se optimiza nada.
 */
const IMG_P_DIR = path.join(ROOT, 'img', 'p');
const IMG_P_REL = 'img/p';
const MAX_PX = 900;
let _sharp;
const getSharp = () => { if (_sharp === undefined) { try { _sharp = require('sharp'); } catch { _sharp = null; } } return _sharp; };
async function aWebp(buf) {
  const sh = getSharp();
  if (!sh) return null;
  try { return await sh(buf).rotate().resize({ width: MAX_PX, height: MAX_PX, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(); } catch { return null; }
}
const EXT_TIPO = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif' };
async function bajarImagen(url) {
  if (!okUrl(url)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'image/*' }, signal: ctrl.signal, redirect: 'follow' });
    if (!r.ok) return null;
    const tipo = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!EXT_TIPO[tipo]) return null; // no es una imagen (HTML, SVG...)
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length < MIN_BYTES || buf.length > 8 * 1024 * 1024 ? null : { buf, ext: EXT_TIPO[tipo] };
  } catch { return null; } finally { clearTimeout(timer); }
}
const escribir = (dir, name, buf) => { fs.mkdirSync(dir, { recursive: true }); const t = path.join(dir, `.${name}.tmp`); fs.writeFileSync(t, buf); fs.renameSync(t, path.join(dir, name)); };

async function optimizarFotosP11() {
  const st = { creadas: 0, fallidas: 0, sinSharp: false };
  if (!getSharp()) { st.sinSharp = true; return st; }
  let files = [];
  try { files = fs.readdirSync(IMG_DIR); } catch { return st; }
  const set = new Set(files);
  for (const f of files) {
    const m = f.match(/^([A-Za-z0-9._-]+)\.(jpe?g|png)$/i);
    if (!m || set.has(`${m[1]}.webp`)) continue;
    try {
      const w = await aWebp(fs.readFileSync(path.join(IMG_DIR, f)));
      if (w && w.length > MIN_BYTES) { escribir(IMG_DIR, `${m[1]}.webp`, w); st.creadas++; } else st.fallidas++;
    } catch { st.fallidas++; }
  }
  return st;
}

function fotoPLocal(base) {
  for (const ext of ['webp', 'jpg', 'png', 'avif', 'gif']) {
    try { if (fs.statSync(path.join(IMG_P_DIR, `${base}.${ext}`)).size > MIN_BYTES) return `${IMG_P_REL}/${base}.${ext}`; } catch { /* no existe */ }
  }
  return null;
}

async function localizarFotos(products) {
  const st = { descargadas: 0, cache: 0, fallidas: 0, huerfanas: 0 };
  const porUrl = new Map(); // url -> ruta local (misma foto en varias unidades = un solo archivo)
  const tareas = [];
  const resolver = (obj, id) => {
    const url = obj.image;
    if (!url) return;
    if (url.startsWith(IMG_P_REL + '/')) { // ya es local: se conserva si el archivo existe
      if (!(fs.existsSync(path.join(ROOT, url)))) delete obj.image;
      return;
    }
    const base = slug(id);
    tareas.push(async () => {
      const local = fotoPLocal(base);
      if (local) { obj.image = local; st.cache++; return; }
      if (!porUrl.has(url)) { // la misma foto en varias unidades se descarga una sola vez
        porUrl.set(url, (async () => {
          const d = await bajarImagen(url);
          if (!d) return null;
          const w = await aWebp(d.buf);
          const ext = w ? 'webp' : d.ext;
          escribir(IMG_P_DIR, `${base}.${ext}`, w || d.buf);
          st.descargadas++;
          await sleep(150);
          return `${IMG_P_REL}/${base}.${ext}`;
        })());
      }
      const rel = await porUrl.get(url);
      if (rel) obj.image = rel; else { delete obj.image; st.fallidas++; } // sin foto (icono) hasta el proximo intento
    });
  };
  for (const p of products) {
    if (p.cat !== 'iphone' && p.cat !== 'tech' && p.cat !== 'orig') continue;
    if (p.cat === 'tech' && SIN_FOTO(p.name)) { delete p.image; continue; }
    resolver(p, p.id);
    for (const v of p.variants || []) resolver(v, v.id);
  }
  // 4 descargas a la vez
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < tareas.length) { const t = tareas[i++]; try { await t(); } catch { st.fallidas++; } } }));
  // limpieza: archivos de img/p que ya no usa ningun producto
  const usados = new Set();
  for (const p of products) { if (p.image) usados.add(p.image); for (const v of p.variants || []) if (v.image) usados.add(v.image); }
  try {
    for (const f of fs.readdirSync(IMG_P_DIR)) {
      if (f.startsWith('.')) continue;
      if (!usados.has(`${IMG_P_REL}/${f}`)) { fs.unlinkSync(path.join(IMG_P_DIR, f)); st.huerfanas++; }
    }
  } catch { /* sin carpeta */ }
  return st;
}

/* ---------------------- 2) Perfumeria Original (Shopify) ------------------ */
// Perfumeria Original: combos / duos ARMABLES se descartan; perfumes individuales (cualquier ml) y estuches oficiales se conservan
const ESTUCHE_OFICIAL = /\b(estuche|cofre|gift\s*set|set\s+de\s+regalo|set)\b/;
const COMBO_ARMABLE = /\bcombos?\b|\barma\s+(tu|el|tus)\b|\barmar\b|\barmable|\b2\s?x\s?1\b|\bx\s?2\b|\bdos\s+perfumes\b|\b2\s+perfumes\b/;
const DUO_PAQUETE = /(^|\s)d[uú]os?\s+(de|\+|:|-)|^d[uú]os?\b|\bd[uú]os\b/;          // "Duo de ...", "Duo + ...", "DUO ..." al inicio, "duos"
function esComboArmable(p) {
  const t = plano(p.title);
  const tags = (p.tags || []).map(plano);
  const tipo = plano(p.product_type);
  const aux = [...tags, tipo, plano(p.handle || '')].join(' ');
  if (COMBO_ARMABLE.test(t) || /\bcombos?\b|arma[-\s]?tu|armable/.test(aux)) return true;
  // selector de dos fragancias (Shopify: opciones tipo "Fragancia 1" / "Fragancia 2")
  const ops = (p.options || []).map((o) => plano(o && o.name));
  if (ops.filter((n) => /fragancia|perfume|aroma/.test(n)).length >= 2 || ops.some((n) => /(fragancia|perfume|aroma)\s*[12]\b|primer|segund/.test(n))) return true;
  // "duo" solo cuenta como paquete si no es un estuche oficial y la palabra funciona como paquete (no como parte del nombre del frasco)
  if (!ESTUCHE_OFICIAL.test(t) && (DUO_PAQUETE.test(t) || tags.concat(tipo).some((x) => /^d[uú]os?$/.test(x.trim())))) return true;
  return false;
}

// Perfumeria Original: solo perfumes completos de 75 ml o mas y estuches oficiales
const ML_MIN_ORIG = 75;
const BLOQUEO_MUESTRA = /muestra|decant|decans|sample|\bvial(es)?\b/i;       // se descarta SIEMPRE (producto o variante)
const BLOQUEO_MINI = /\bmini(s|atura|aturas)?\b|bolsillo/i;                  // se descarta salvo en estuches oficiales
const mlDe = (t) => { const m = String(t || '').match(/(\d+(?:[.,]\d+)?)\s?ml/i); return m ? parseFloat(m[1].replace(',', '.')) : null; };

function parseOrig(products) {
  const out = [];
  parseOrig.combosDescartados = 0;
  parseOrig.pequenosDescartados = 0; // muestras, decants, minis y presentaciones de menos de 75 ml (por opcion de compra)
  parseOrig.sinTamano = 0;           // opciones sin ml legible (se publican; revisa el log)
  parseOrig.conDesc = 0; parseOrig.leidos = 0; // productos con descripcion / productos con al menos una opcion publicable
  for (const p of products) {
    const blob = `${p.title} ${p.product_type} ${(p.tags || []).join(' ')}`;
    const estuche = /\b(estuche|cofre|gift\s*set)\b/.test(plano(p.title)); // estuche oficial: sin regla de ml ni de "mini"
    if (BLOQUEO_MUESTRA.test(blob)) { parseOrig.pequenosDescartados += (p.variants || []).length || 1; continue; } // fuera muestras / decants / samples / viales
    if (!estuche && BLOQUEO_MINI.test(blob)) { parseOrig.pequenosDescartados += (p.variants || []).length || 1; continue; }  // fuera minis / bolsillo
    if (ES_TARJETA_REGALO(blob)) continue;      // fuera tarjetas de regalo / gift cards (traen logo y web del proveedor)
    if (esComboArmable(p)) { parseOrig.combosDescartados++; continue; } // fuera combos y duos armables
    const brand = titleCase(clean(p.vendor || '', 60));
    // Por opcion de compra: la muestra puede venir solo en la variante ("10 ml (Muestra)"). Estuches oficiales: sin regla de ml.
    const mlTitulo = mlDe(p.title);
    const variants = (p.variants || []).filter((v) => {
      const vt = `${v.title || ''} ${v.option1 || ''} ${v.option2 || ''}`;
      if (BLOQUEO_MUESTRA.test(vt) || (!estuche && BLOQUEO_MINI.test(vt))) { parseOrig.pequenosDescartados++; return false; }
      if (estuche) return true;
      const ml = mlDe(vt) ?? mlTitulo;
      if (ml == null) { parseOrig.sinTamano++; return true; }
      if (ml < ML_MIN_ORIG) { parseOrig.pequenosDescartados++; return false; }
      return true;
    });
    const tags = (p.tags || []).join(' ').toLowerCase() + ' ' + String(p.title).toLowerCase();
    const gender = /mujer|dama|women|femen|pour femme|\bher\b/.test(tags) ? 'mujer' : /hombre|\bmen\b|masculin|homme|\bhim\b/.test(tags) ? 'hombre' : 'unisex';
    const combo = /estuche|\bset\b|\bkit\b|cofre|\bpack\b/i.test(p.title); // estuche oficial (producto cerrado, precio unico)
    const img = okUrl((p.images && p.images[0] && p.images[0].src) || '');
    const desc = limpiarDesc(p.body_html, DESC_MAX.orig, { logistica: true });
    if (desc) parseOrig.conDesc++;
    parseOrig.leidos++;
    for (const v of variants) {
      const costo = Math.round(parseFloat(v.price));
      if (!costo || costo < 30000) continue;
      const sizeM = `${v.title} ${v.option1 || ''}`.match(/(\d+)\s?ml/i);
      const size = sizeM ? `${sizeM[1]} ml` : '';
      const multi = variants.length > 1 && v.title && v.title !== 'Default Title';
      out.push({
        id: `orig-${p.id}-${v.id}`, cat: 'orig', provider: 'orig',
        name: clean(p.title.replace(/^(PERFUME|ESTUCHE)\s+/i, '')) + (multi ? ` - ${clean(v.title, 30)}` : ''),
        brand, size, tipo: ARABES.has(brand.toUpperCase()) ? 'arabe' : NICHO.has(brand.toUpperCase()) ? 'nicho' : 'disenador',
        gender, combo, image: img, price: precioOriginal(costo), inStock: !!v.available,
        ...(desc ? { desc } : {}),
      });
    }
  }
  return out;
}
async function syncOrig() {
  const all = [];
  for (let page = 1; page <= 12; page++) {
    const { text } = await http(`${baseDe('orig')}/products.json?limit=250&page=${page}`, { json: true });
    const list = JSON.parse(text).products || [];
    if (page === 1) dump('orig', text.slice(0, 200000));
    if (!list.length) break;
    all.push(...list);
    await sleep(600);
  }
  const res = parseOrig(all);
  console.log(`\n   > Perfumeria Original: ${parseOrig.combosDescartados} combos/duos armables descartados, ${parseOrig.pequenosDescartados} muestras/minis/menos de ${ML_MIN_ORIG} ml descartados, ${parseOrig.sinTamano} sin ml legible (${all.length} productos leidos, ${res.length} opciones publicadas)`);
  logDesc('Perfumeria Original', parseOrig.conDesc, parseOrig.leidos);
  return res;
}

/* ------------------------- 3) iPhone ------------------------- */
/**
 * La pagina de inventario del proveedor carga el inventario y las fotos con JavaScript. Por eso:
 *   1) Se abre con un navegador real (Playwright, instalado en el workflow), se hace scroll hasta cargar
 *      todas las unidades y se leen las tarjetas del DOM (texto + fotos src/data-src/srcset).
 *   2) Si Playwright no esta disponible, se usa el HTML estatico como plan B (menos completo).
 * Cada unidad (estado, GB, color, bateria, precio, foto) es una "variante" seleccionable en la web.
 */
const UNIT_HREF = /\/iphone\/([a-z0-9-]+)\/([a-z0-9-]+)\/?(?:[?#].*)?$/i;

function pickImg(cands, base) {
  const urls = [];
  for (const c of cands || []) {
    if (!c) continue;
    for (const part of String(c).split(/,\s+(?=\S)/)) {
      const u = part.trim().split(/\s+/)[0];
      if (!u || /^data:/i.test(u)) continue;
      try { urls.push(new URL(decode(u), base).href); } catch { /* url rota */ }
    }
  }
  const good = urls.filter((u) => /^https:\/\//i.test(u) && !/\.svg(\?|$)/i.test(u) && !/logo|icon|sprite|placeholder|img-pl/i.test(u));
  const best = good.find((u) => /\/api\/public\/img\//.test(u)) || good[0];
  return best ? best.replace(/([?&])w=\d+/, '$1w=640') : null;
}

// iPhone: seguridad de precios
const MIN_COSTO_IPHONE = 500000;   // un iPhone con costo menor se descarta (lectura sospechosa)
const IPHONE_RECHAZOS = [];        // unidades descartadas en esta corrida (solo ids, nunca URLs)
/** "10.490.000" -> 10490000. Devuelve null si el formato es raro (ej. un digito cortado: "10.490.00"). */
function precioCOP(raw) {
  const t = String(raw || '').trim().replace(/[.,]$/, '').replace(/,\d{1,2}$/, '');
  if (/^\d{1,3}(\.\d{3})+$/.test(t) || /^\d{4,}$/.test(t)) return parseInt(t.replace(/\./g, ''), 10);
  return null;
}

/* ---------------- lectura de la ficha del iPhone (estado, bateria, SIM, incluye) ---------------- */
const lineas = (t) => String(t || '').replace(/ /g, ' ').split(/\n+/).map((l) => l.trim()).filter(Boolean);
const sinUrls = (v) => oculto(String(v || '').replace(/https?:\/\/\S+/gi, '')).replace(/\s+/g, ' ').trim();
const ETIQUETA_ESTADO = /^(semi\s?-?\s?nuevo|nuevo|usado)$/i;

/** Etiqueta de estado del proveedor: SEMINUEVO / NUEVO (linea suelta, "Estado: Nuevo" o en mayusculas). */
function etiquetaEstado(text) {
  const ls = lineas(text);
  for (const l of ls) {
    const m = l.replace(/^estado\s*:?\s*/i, '').match(ETIQUETA_ESTADO);
    if (m) return /^nuevo$/i.test(m[1]) ? 'Nuevo' : 'Seminuevo';
  }
  const flat = ls.join(' ');
  if (/\bsemi\s?-?\s?nuevo\b|\busado\b/i.test(flat)) return 'Seminuevo';
  if (/\bNUEVO\b/.test(flat)) return 'Nuevo'; // etiqueta en mayusculas
  return null;
}
/** La etiqueta del proveedor manda; sin etiqueta, "Nuevo" solo si dice sellado / sin activar / 0 ciclos. */
const decidirEstado = (u) => u.lbl || (u.sealed ? 'Nuevo' : 'Seminuevo');

function leerBateria(text) {
  const flat = lineas(text).join(' ');
  const m = flat.match(BATERIA_RE);
  const n = m ? Number(m[1] || m[2]) : NaN;
  return n >= 50 && n <= 100 ? n : null;
}
function normSim(v) {
  const t = String(v || '').replace(/e-?sim/gi, 'eSIM').replace(/sim\s*f[ií]sica/gi, 'SIM física').replace(/\bsim\b/gi, 'SIM').replace(/\s*\+\s*/g, ' + ').replace(/\s+/g, ' ').trim();
  return t.length >= 3 && t.length <= 40 && !/[$\d]{4,}/.test(t) ? t : null;
}
function leerSim(text) {
  const ls = lineas(text);
  for (let k = 0; k < ls.length; k++) {
    const m = ls[k].match(/^SIM\s*:?\s*(.*)$/i);
    if (m) { const v = normSim(m[1] || ls[k + 1]); if (v) return v; }
  }
  const flat = ls.join(' ');
  const m = flat.match(/(e-?sim\s*\+\s*sim\s*f[ií]sica|sim\s*f[ií]sica\s*\+\s*e-?sim|dual\s*sim|e-?sim|sim\s*f[ií]sica|nano\s*sim)/i);
  return m ? normSim(m[1]) : null;
}
function leerIncluye(text) {
  const ls = lineas(text);
  for (let k = 0; k < ls.length; k++) {
    const m = ls[k].match(/^Incluye\s*:?\s*(.*)$/i);
    if (!m) continue;
    const partes = m[1] ? [m[1]] : [];
    for (let n = k + 1; partes.length < 4 && n < ls.length && n <= k + 4; n++) { // lista en varias lineas
      if (/\$|^(agregar|comprar|bater|sim\b|garant|estado|desde|tarjeta|unidades|otras|disponible|selecciona|mismo)/i.test(ls[n]) || ls[n].length > 60) break;
      partes.push(ls[n]);
    }
    const v = sinUrls(partes.join(', ').replace(/\s*[•·]\s*/g, ', ').replace(/,\s*,/g, ',')).slice(0, 160);
    if (v.length >= 3 && !/\$/.test(v)) return v;
  }
  return null;
}

/** Titulo: "iPhone 14" en una linea y "128 GB · Azul" en otra; o todo junto ("iPhone 14 128 GB Azul"). */
function tituloIphone(ls, flat) {
  const SEP = String.raw`(?:[·•|]|\s[-–—]\s)`;
  const mi = ls.findIndex((l) => /^iPhone\b/i.test(l) && l.length <= 40 && !/\d\s?(?:GB|TB)\b/i.test(l) && !/\$/.test(l));
  const ci = ls.findIndex((l) => new RegExp(`^\\d+\\s?(?:GB|TB)\\s*${SEP}\\s*\\S`, 'i').test(l));
  if (mi >= 0 && ci >= 0) {
    const parts = ls[ci].split(new RegExp(`\\s*${SEP}\\s*`));
    return { model: clean(ls[mi], 40).replace(/\s+/g, ' '), gb: parts[0], color: parts[1] };
  }
  const TITLE = /iPhone\s+(.+?)\s+(\d+\s?(?:GB|TB))\s+([^$()]+?)(?=\s+(?:Nuevo|Semi\s?-?Nuevo|Usado|Bat\.?|e-?Sim|Sim\b|Desde|\$|Tarjeta)|\s*$)/i;
  let t = null;
  for (const l of ls) if (/^iPhone\s+.+\d\s?(GB|TB)\s+\S/i.test(l)) { t = l.match(TITLE); if (t) break; }
  if (!t) t = flat.match(TITLE);
  return t ? { model: 'iPhone ' + clean(t[1], 40), gb: t[2], color: t[3] } : null;
}

/** records: [{ href, text, imgs[] }] -> unidades (cada iPhone disponible, con su bateria, estado, SIM e incluye) */
function unidadesIphone(records, base) {
  const units = [];
  const seen = new Set();
  for (const r of records) {
    const hm = String(r.href || '').match(UNIT_HREF);
    if (!hm) continue;
    const modelSlug = hm[1].toLowerCase();
    const unitId = hm[2].toLowerCase();
    if (/^\d+(gb|tb)$/.test(unitId) || seen.has(modelSlug + '/' + unitId)) continue; // enlaces de filtro por capacidad
    const ls = lineas(r.text);
    const flat = ls.join(' ').replace(/(Tarjeta\s*\$?\s?[\d.,]+).*$/i, '$1'); // corta lo que venga despues del precio (unidad vecina)
    const t = tituloIphone(ls, flat);
    if (!t) continue;
    const color = titleCase(clean(t.color, 30));
    if (!color || color.split(' ').length > 3) continue;
    const principal = flat.split(/Tarjeta/i)[0];
    const pm = principal.match(/\$\s*(\d[\d.,]*)/); // toma el numero COMPLETO (sirve para 10 millones o mas)
    if (!pm) continue;
    const costo = precioCOP(pm[1]);
    const tm = flat.match(/Tarjeta\s*\$?\s*(\d[\d.,]*)/i);
    const tarjeta = tm ? precioCOP(tm[1]) : null;
    const rechazo = costo == null ? 'formato de precio raro'
      : costo < MIN_COSTO_IPHONE ? 'costo menor al minimo'
      : (tarjeta && costo * 5 < tarjeta) ? 'precio incoherente con el de tarjeta (posible digito cortado)' : null;
    if (rechazo) { IPHONE_RECHAZOS.push(`${modelSlug}/${unitId}: ${rechazo}`); continue; }
    seen.add(modelSlug + '/' + unitId);
    units.push({
      modelSlug, unitId, href: r.href, model: t.model,
      gb: t.gb.toUpperCase().replace(/\s?(GB|TB)/, ' $1'), color,
      lbl: etiquetaEstado(flat), sealed: SELLADO_RE.test(flat),
      battery: leerBateria(flat), sim: leerSim(principal), incluye: leerIncluye(r.text),
      costo, image: okUrl(pickImg(r.imgs, base)), leido: false,
    });
  }
  return units;
}

/** unidades -> productos agrupados por modelo (el href de la unidad NUNCA se guarda) */
function agruparIphone(units) {
  const byModel = new Map();
  for (const u of units) {
    const id = 'iphone-' + u.modelSlug;
    if (!byModel.has(id)) byModel.set(id, { id, cat: 'iphone', provider: 'iphone', name: u.model, brand: 'Apple', model: u.model, image: null, variants: [], price: 0, inStock: true });
    const p = byModel.get(id);
    if (!p.image && u.image) p.image = u.image;
    const estado = decidirEstado(u);
    const v = { id: `${id}-${u.unitId}`, gb: u.gb, color: u.color, estado, battery: u.battery, garantia: GARANTIA_MESES[estado] || GARANTIA_MESES.Seminuevo, price: precioIphone(u.costo), image: u.image, inStock: true };
    if (u.sim) v.sim = u.sim;
    if (u.incluye) v.incluye = u.incluye;
    if (u.leido) v.leido = true;
    p.variants.push(v);
  }
  return [...byModel.values()].map((p) => {
    p.variants.sort((a, b) => a.price - b.price);
    p.price = p.variants[0].price;
    for (const v of p.variants) if (!v.image || v.image === p.image) delete v.image; // solo se guarda si difiere de la del modelo
    return p;
  });
}
function parseIphoneCards(records, base) { return agruparIphone(unidadesIphone(records, base)); }

// Datos ya leidos en corridas anteriores (bateria, SIM, incluye no cambian por unidad): evita reabrir cada ficha
let CACHE_IPHONE = new Map();
const setCacheIphone = (products) => { CACHE_IPHONE = new Map(products.filter((p) => p.cat === 'iphone').flatMap((p) => (p.variants || []).map((v) => [v.id, v]))); };
const MAX_FICHAS = 250; // tope de fichas nuevas por corrida

/** Aplica el texto de la ficha de una unidad (solo rellena lo que falta). */
function aplicarFicha(u, texto) {
  const todas = lineas(texto);
  const mi = todas.findIndex((l) => /^iPhone\b/i.test(l) && l.length <= 40 && !/\$/.test(l));
  const win = (mi >= 0 ? todas.slice(Math.max(0, mi - 4), mi + 40) : todas.slice(0, 60)).join('\n'); // solo la cabecera de ESTA unidad
  const cut = win.split(/unidades\s+disponibles|otras\s+unidades|mismo\s+modelo/i)[0];
  u.lbl = u.lbl || etiquetaEstado(cut);
  if (u.battery == null) u.battery = leerBateria(cut);
  if (!u.sim) u.sim = leerSim(cut) || leerSim(win);
  if (!u.incluye) u.incluye = leerIncluye(cut) || leerIncluye(win);
  u.sealed = u.sealed || SELLADO_RE.test(cut);
  u.leido = true;
}
const htmlATexto = (h) => decode(String(h).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|span|label)>/gi, '\n').replace(/<[^>]+>/g, '\n'));

async function enriquecerIphone(units, base, ctx) {
  const st = { cache: 0, leidas: 0, fallidas: 0, pendientes: 0 };
  const pendientes = [];
  for (const u of units) {
    const c = CACHE_IPHONE.get(`iphone-${u.modelSlug}-${u.unitId}`);
    if (c && c.leido) {
      if (u.battery == null && c.battery) u.battery = c.battery;
      if (!u.sim && c.sim) u.sim = c.sim;
      if (!u.incluye && c.incluye) u.incluye = c.incluye;
      if (!u.lbl && c.estado) u.lbl = c.estado;
      u.leido = true; st.cache++; continue;
    }
    const completa = u.lbl && u.sim && u.incluye && (u.battery != null || u.lbl === 'Nuevo');
    if (completa) { u.leido = true; continue; }
    pendientes.push(u);
  }
  const lote = pendientes.slice(0, MAX_FICHAS);
  st.pendientes = pendientes.length - lote.length;
  let k = 0;
  const trabajador = async () => {
    const page = ctx ? await ctx.newPage() : null;
    try {
      while (k < lote.length) {
        const u = lote[k++];
        try {
          const url = new URL(u.href, base).href;
          let texto;
          if (page) {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
            await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
            await page.waitForTimeout(400);
            texto = await page.evaluate(() => (document.querySelector('main') || document.body).innerText);
          } else {
            texto = htmlATexto((await http(url)).text);
            await sleep(150);
          }
          aplicarFicha(u, texto); st.leidas++;
        } catch { st.fallidas++; }
      }
    } finally { if (page) await page.close(); }
  };
  await Promise.all(Array.from({ length: 4 }, trabajador));
  return st;
}

/** Plan B sin navegador: saca tarjetas del HTML estatico (si el sitio las trae renderizadas). */
function iphoneRecordsFromHtml(html) {
  const recs = [];
  const re = /<a\b[^>]*?href=["']([^"']*\/iphone\/[a-z0-9-]+\/[a-z0-9-]+\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const imgAttrs = (frag) => [...frag.matchAll(/<img\b[^>]*>/gi)].flatMap((m) =>
    ['src', 'data-src', 'data-lazy-src', 'srcset', 'data-srcset'].map((a) => (m[0].match(new RegExp(`\\s${a}=["']([^"']+)["']`, 'i')) || [])[1]).filter(Boolean));
  let m;
  while ((m = re.exec(html))) {
    let block = m[2];
    let imgs = imgAttrs(block);
    if (!/\$\s?\d/.test(stripTags(block))) { // el enlace solo envuelve el titulo: se mira alrededor
      const tail = html.slice(m.index + m[0].length, m.index + m[0].length + 1500);
      const cut = tail.search(/<a\b[^>]*href=["'][^"']*\/iphone\/[a-z0-9-]+\/[a-z0-9-]+/i);
      block += ' ' + (cut > 0 ? tail.slice(0, cut) : tail);
      imgs = imgs.concat(imgAttrs(html.slice(Math.max(0, m.index - 900), m.index)).slice(-3));
    }
    recs.push({ href: m[1], text: decode(block.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, '\n')), imgs });
  }
  return recs;
}
const parseIphone = (html, base) => parseIphoneCards(iphoneRecordsFromHtml(html), base);

/** Abre Chromium (Playwright) y ejecuta fn(ctx). Errores claros: modulo ausente vs. navegador que no arranca. */
async function conNavegador(fn) {
  let chromium;
  try { ({ chromium } = require('playwright')); }
  catch (e) { throw new Error(`no se pudo cargar el modulo playwright (${e.code || 'error'}); revisa que se instale en el mismo paso que sharp`); }
  let browser;
  try { browser = await chromium.launch({ args: ['--no-sandbox'] }); }
  catch (e) { throw new Error('Chromium no arranca (falta "npx playwright install chromium"): ' + String(e.message).split('\n')[0]); }
  try {
    const ctx = await browser.newContext({ userAgent: UA, locale: 'es-CO', viewport: { width: 1280, height: 900 } });
    return await fn(ctx);
  } finally { await browser.close(); }
}

async function renderIphone(url, ctx) {
  {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
    const countLinks = () => page.evaluate(() => document.querySelectorAll('a[href*="/iphone/"]').length);
    let last = -1, stable = 0;
    for (let i = 0; i < 40 && stable < 3; i++) {
      const more = page.getByRole('button', { name: /ver m[aá]s|cargar m[aá]s|mostrar m[aá]s/i }).first();
      if (await more.count()) { try { await more.click({ timeout: 2000 }); } catch { /* sin boton */ } }
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(900);
      const n = await countLinks();
      stable = n === last ? stable + 1 : 0;
      last = n;
    }
    await page.evaluate(async () => { // recorrido lento para que carguen las fotos diferidas
      for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 70)); }
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(1500);
    if (DEBUG) dump('iphone-render', await page.content());
    return await page.evaluate(() => {
      const re = /\/iphone\/[a-z0-9-]+\/[a-z0-9-]+\/?$/i;
      const path = (a) => new URL(a.href, location.href).pathname.replace(/\/$/, '');
      const isUnit = (a) => re.test(new URL(a.href, location.href).pathname);
      const out = [];
      for (const a of document.querySelectorAll('a[href]')) {
        if (!isUnit(a)) continue;
        let card = a;
        while (card.parentElement && card.parentElement !== document.body) { // sube hasta la tarjeta (1 sola unidad)
          const keys = new Set([...card.parentElement.querySelectorAll('a[href]')].filter(isUnit).map(path));
          if (keys.size > 1) break;
          card = card.parentElement;
        }
        const imgs = [...card.querySelectorAll('img')].flatMap((i) => [i.currentSrc, i.src, i.getAttribute('data-src'), i.getAttribute('srcset'), i.getAttribute('data-srcset')]);
        for (const e of card.querySelectorAll('[style*="url("]')) { const m = (e.getAttribute('style') || '').match(/url\(["']?([^"')]+)/); if (m) imgs.push(m[1]); }
        out.push({ href: a.href, text: card.innerText, imgs: imgs.filter(Boolean) });
      }
      return out;
    });
  }
}

const countUnits = (ps) => ps.reduce((n, p) => n + p.variants.length, 0);
async function syncIphone() {
  const base = new URL(baseDe('iphone')).origin;
  const url = `${base}/iphone/inventario`;
  const min = rules.minimosParaPublicar.iphone;
  let units = [];
  let via = 'html estatico';
  if (!NO_BROWSER) {
    try {
      await conNavegador(async (ctx) => {
        const u = unidadesIphone(await renderIphone(url, ctx), base);
        console.log(`\n   navegador: ${u.length} unidades`);
        if (u.length >= min) { units = u; via = 'navegador'; const e = await enriquecerIphone(units, base, ctx); logFichas(e); }
      });
    } catch (e) { console.log(`\n   (sin navegador: ${oculto(String(e.message).split('\n')[0])})`); }
  }
  if (units.length < min) { // plan B: HTML estatico
    const { text } = await http(url);
    dump('iphone', text);
    const alt = unidadesIphone(iphoneRecordsFromHtml(text), base);
    console.log(`   html estatico: ${alt.length} unidades`);
    if (alt.length > units.length) { units = alt; via = 'html estatico'; logFichas(await enriquecerIphone(units, base, null)); }
  }
  const best = agruparIphone(units);
  const vs = best.flatMap((p) => p.variants);
  const semis = vs.filter((v) => v.estado === 'Seminuevo');
  console.log(`   > iPhone (${via}): ${vs.length} unidades en ${best.length} modelos (${vs.length - semis.length} nuevos, ${semis.length} seminuevos); bateria leida en ${vs.filter((v) => v.battery).length}, SIM en ${vs.filter((v) => v.sim).length}, "incluye" en ${vs.filter((v) => v.incluye).length}`);
  if (IPHONE_RECHAZOS.length) console.log(`   > ${IPHONE_RECHAZOS.length} iPhone descartados por precio sospechoso: ${IPHONE_RECHAZOS.slice(0, 5).join(' | ')}${IPHONE_RECHAZOS.length > 5 ? ' ...' : ''}`);
  return best;
}
const logFichas = (e) => console.log(`   > fichas: ${e.leidas} leidas, ${e.cache} desde la memoria, ${e.fallidas} fallidas${e.pendientes ? `, ${e.pendientes} pendientes para la proxima corrida` : ''}`);

/* ---------------------- 4) Innovacion (WooCommerce) ---------------------- */
const SUBCATS = [
  ['carga', /cargador|carga|cable|power ?bank|marrana|adaptador|iniciador/i, 'Carga rápida'],
  ['audifonos', /aud[ií]fon|diadema|airpod|earbud|manos libres/i, 'Audífonos'],
  ['smartwatch', /smart ?watch|reloj|watch|manilla/i, 'Smart Watch'],
  ['gamer', /gamer|gaming|joystick|control|mouse|teclado|consola/i, 'Gamer'],
  ['hogar', /hogar|cocina|licuadora|freidora|l[aá]mpara|termo|aspiradora|ventilador|linea blanca/i, 'Hogar'],
];
function subcategoria(name, cats) {
  const blob = `${cats.map((c) => c.slug + ' ' + c.name).join(' ')} ${name}`;
  for (const [key, rx, label] of SUBCATS) if (rx.test(blob)) return { key, label };
  return { key: 'otros', label: 'Otros' };
}
function parseTech(products, refs) {
  const out = [];
  for (const p of products) {
    const cats = p.categories || [];
    if (cats.some((c) => rules.tech.categoriasExcluidas.includes(c.slug))) continue;
    const pr = p.prices || {};
    const minor = Number(pr.currency_minor_unit || 0);
    const costo = Math.round(Number(pr.price) / 10 ** minor);
    if (!costo || costo < 1000) continue;
    const ref = Number(refs[String(p.id)] || 0) || null;
    const price = precioTech(costo, ref);
    const sub = subcategoria(clean(p.name), cats);
    const desc = descTech(p);
    out.push({
      id: 'tech-' + p.id, cat: 'tech', provider: 'tech', name: clean(p.name), brand: '',
      subcat: sub.key, subcatLabel: sub.label, image: okUrl(p.images && p.images[0] && p.images[0].src),
      price, refPrice: ref && ref > price ? ref : null, inStock: p.is_in_stock !== false,
      ...(desc ? { desc } : {}),
    });
  }
  return out;
}
async function syncTech() {
  const refs = JSON.parse(fs.readFileSync(REF_FILE, 'utf8')).porId || {};
  const all = [];
  for (let page = 1; page <= 30; page++) {
    const { text, headers } = await http(`${baseDe('tech')}/wp-json/wc/store/v1/products?per_page=100&page=${page}`, { json: true });
    const list = JSON.parse(text);
    if (page === 1) dump('tech', text.slice(0, 200000));
    if (!Array.isArray(list) || !list.length) break;
    all.push(...list);
    if (page >= Number(headers.get('x-wp-totalpages') || 1)) break;
    await sleep(600);
  }
  const res = parseTech(all, refs);
  logDesc('Innovacion', res.filter((x) => x.desc).length, res.length);
  return res;
}

/* -------------------------------- principal ------------------------------ */
const PROVIDERS = { p11: syncP11, orig: syncOrig, iphone: syncIphone, tech: syncTech };

async function main() {
  let previous = { products: [], meta: { providers: {} } };
  try { previous = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { /* primera vez */ }
  const result = [];
  const meta = { providers: {} };
  const now = new Date().toISOString();

  for (const key of Object.keys(PROVIDERS)) {
    if (ONLY && ONLY !== key) {
      result.push(...previous.products.filter((p) => p.cat === key));
      meta.providers[key] = (previous.meta && previous.meta.providers && previous.meta.providers[key]) || { ok: true, count: 0 };
      continue;
    }
    process.stdout.write(`> ${key}: sincronizando... `);
    try {
      if (key === 'iphone') setCacheIphone(previous.products);
      const items = await PROVIDERS[key]();
      if (key === 'iphone') { // si el precio de una unidad se desploma (>60 %) frente a la corrida anterior, se conserva el anterior y se avisa
        const antes = new Map();
        for (const pp of previous.products) for (const vv of pp.variants || []) antes.set(vv.id, vv.price);
        let frenados = 0;
        for (const pp of items) {
          for (const vv of pp.variants) { const o = antes.get(vv.id); if (o && vv.price < o * 0.4) { vv.price = o; frenados++; } }
          pp.variants.sort((a, b) => a.price - b.price);
          pp.price = pp.variants[0].price;
        }
        if (frenados) console.log(`\n   > aviso: ${frenados} iPhone con bajada brusca de precio (>60 %): se conserva el precio anterior; revisa el proveedor`);
      }
      const min = rules.minimosParaPublicar[key];
      if (items.length < min) throw new Error(`solo ${items.length} productos (minimo ${min}); posible cambio en el sitio. Prueba --debug`);
      if (key === 'p11') { // perfume que ya no aparece en el proveedor: se conserva como Agotado (con su foto) hasta 60 dias
        const vivos = new Set(items.map((p) => p.id));
        for (const viejo of previous.products.filter((p) => p.cat === 'p11' && !vivos.has(p.id))) {
          const desde = viejo.agotadoDesde || now;
          if (Date.parse(now) - Date.parse(desde) < 60 * 864e5) items.push({ ...viejo, inStock: false, agotadoDesde: desde });
        }
      }
      result.push(...items);
      meta.providers[key] = { ok: true, count: items.length, at: now };
      console.log(`${items.length} productos`);
    } catch (e) {
      const kept = previous.products.filter((p) => p.cat === key);
      result.push(...kept);
      meta.providers[key] = { ok: false, count: kept.length, at: (previous.meta?.providers?.[key]?.at) || null, error: oculto(e.message || e).slice(0, 200) };
      console.log(`FALLO (${meta.providers[key].error}). Se conservan ${kept.length} productos anteriores.`);
    }
  }

  // Filtro de privacidad final (tambien limpia lo que se conservo de corridas anteriores)
  {
    const antes = result.length;
    for (let k = result.length - 1; k >= 0; k--) if (ES_TARJETA_REGALO(`${result[k].name} ${result[k].model || ''}`)) result.splice(k, 1);
    let sinFoto = 0;
    for (const x of result) {
      if (x.cat === 'tech' && x.image && SIN_FOTO(x.name)) { delete x.image; sinFoto++; }
    }
    if (antes !== result.length || sinFoto) console.log(`> privacidad: ${antes - result.length} tarjetas de regalo descartadas, ${sinFoto} productos sin foto con marca (su archivo en img/p se borra en la limpieza)`);
  }

  { // Marca y titulo sin nombres del proveedor (DESC_BLOQUEAR), tambien en lo conservado de corridas anteriores
    const m = limpiarMarcasTitulos(result);
    if (m.marcas || m.titulos || m.descartados) console.log(`> privacidad: ${m.marcas} marcas y ${m.titulos} titulos limpiados de nombres bloqueados${m.descartados ? `, ${m.descartados} productos descartados (el titulo era solo el nombre bloqueado)` : ''}`);
  }

  { // Ofertas reales (data/ofertas.json): Antes = precio normal con tu margen, Ahora = precio con descuento
    const of = leerOfertas();
    if (of.invalido) console.log('> OJO: data/ofertas.json no es un JSON valido; no se aplica ninguna oferta');
    const r = aplicarOfertas(result, of.lista);
    console.log(`> ofertas: ${r.productos} productos con oferta (${r.entradas} lineas en data/ofertas.json)` +
      (r.vencidas ? `, ${r.vencidas} vencidas (precio normal)` : '') + (r.invalidas ? `, ${r.invalidas} con datos invalidos (descuento 1-${OFERTA_MAX} y fecha AAAA-MM-DD)` : '') +
      (r.ajustadas ? `; en ${r.ajustadas} el % real difiere del pedido por el redondeo a miles` : '') +
      (r.sinCoincidencia.length ? `; sin coincidencia: ${r.sinCoincidencia.slice(0, 8).map((x) => `"${x}"`).join(', ')}${r.sinCoincidencia.length > 8 ? ' ...' : ''}` : ''));
  }

  if (!DRY) {
    const o = await optimizarFotosP11();
    console.log(o.sinSharp ? '> optimizacion de fotos: omitida (sharp no esta instalado)' : `> fotos 1.1 optimizadas a WebP: ${o.creadas} nuevas${o.fallidas ? `, ${o.fallidas} fallidas` : ''}`);
  }
  const f = asignarFotosP11(result);
  console.log(`> fotos Perfumeria 1.1: ${f.asignadas} con foto, ${f.sinMapa} sin foto (icono)` +
    (f.archivoFaltante ? `; ${f.archivoFaltante} del mapa apuntan a un archivo que no existe en img/perfumes` : '') +
    (f.claveDesconocida.length ? `; ${f.claveDesconocida.length} claves del mapa no coinciden con ningun perfume (${f.claveDesconocida.slice(0, 3).join(', ')}...)` : '') +
    (f.mapaInvalido ? '; OJO: scripts/mapa-fotos.json no es un JSON valido' : ''));

  if (!DRY) {
    const l = await localizarFotos(result);
    console.log(`> fotos de proveedores guardadas en tu sitio (img/p): ${l.descargadas} descargadas, ${l.cache} ya estaban, ${l.fallidas} sin foto (fallaron), ${l.huerfanas} archivos viejos borrados`);
  }
  // Novedades: fecha en que el robot vio por primera vez cada producto (la tienda muestra la etiqueta "Nuevo" unos dias)
  const prevMap = new Map(previous.products.map((x) => [x.id, x]));
  for (const x of result) {
    const prev = prevMap.get(x.id);
    if (prev) { if (prev.addedAt) x.addedAt = prev.addedAt; else delete x.addedAt; } // ya existia: conserva su fecha (o ninguna)
    else if (previous.products.length) x.addedAt = now;                               // producto nuevo
    else delete x.addedAt;                                                            // primera sincronizacion: nada es "nuevo"
  }
  // Red de seguridad de privacidad: ninguna URL externa de foto llega al JSON publico
  let externas = 0;
  const quitar = (o) => { if (o.image && /^https?:/i.test(o.image)) { delete o.image; externas++; } };
  for (const x of result) { quitar(x); for (const v of x.variants || []) quitar(v); }
  if (externas) console.log(`> aviso: ${externas} fotos con enlace externo se quitaron del JSON publico (sin foto hasta la proxima descarga)`);
  // Red de seguridad de descripciones: se vuelven a limpiar (tambien las conservadas de corridas anteriores)
  {
    let con = 0, quitadas = 0;
    for (const x of result) {
      if (x.desc === undefined) continue;
      const d = typeof x.desc === 'string' && !/https?:\/\//i.test(x.desc) ? oculto(x.desc).split('\n').filter((l) => !tieneBloqueada(l)).join('\n').trim() : '';
      if (d && !/\[proveedor\]/.test(d)) { x.desc = d; con++; } else { delete x.desc; quitadas++; }
    }
    const cats = ['tech', 'orig'].map((c) => `${c === 'tech' ? 'Innovacion' : 'Perf. Original'} ${result.filter((x) => x.cat === c && x.desc).length}/${result.filter((x) => x.cat === c).length}`).join(', ');
    console.log(`> descripciones en el catalogo: ${con} productos con descripcion (${cats})${quitadas ? `; ${quitadas} se quitaron por traer rastro del proveedor` : ''}`);
  }
  result.sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name, 'es'));
  const payload = { updatedAt: now, demo: false, meta, products: result };
  const anyOk = Object.values(meta.providers).some((x) => x.ok);
  if (DRY) { console.log('(--dry) no se escribio nada. Total:', result.length); return; }
  if (!anyOk) { console.error('Ningun proveedor respondio bien; no se modifica data/products.json'); process.exitCode = 1; return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload));
  console.log(`OK: ${result.length} productos escritos en data/products.json`);
}

module.exports = { unidadesIphone, agruparIphone, aplicarFicha, etiquetaEstado, leerBateria, leerSim, leerIncluye, parseP11, parseOrig, parseIphone, parseIphoneCards, asignarFotosP11, optimizarFotosP11, localizarFotos, syncIphone, parseTech, splitBrand, limpiarDesc, descTech, limpiarMarcasTitulos, sinBloqueadas, tieneBloqueada, aplicarOfertas };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
