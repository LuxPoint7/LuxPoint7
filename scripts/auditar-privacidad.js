#!/usr/bin/env node
/**
 * Auditoria de privacidad: revisa que ningun archivo publico mencione a tus proveedores.
 *  node scripts/auditar-privacidad.js [carpeta ...]      (por defecto: la raiz del repositorio)
 * Los dominios se sacan de los Secrets (URL_PERF_11, URL_PERF_ORIG, URL_IPHONE, URL_INNOVACION) via variables de entorno;
 * nunca se escriben aqui ni se imprimen: el informe solo muestra RUTAS de archivo y cantidades.
 * Ademas, data/products.json no puede contener ninguna URL externa (todas las fotos deben ser locales).
 * Sale con codigo 1 si encuentra algo (el workflow no publica en ese caso).
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const dirs = process.argv.slice(2).length ? process.argv.slice(2).map((d) => path.resolve(d)) : [ROOT];
const TEXTO = /\.(html?|js|mjs|json|ya?ml|md|css|txt|xml|svg)$/i;
const SALTAR = new Set(['.git', 'node_modules', 'img']);

const hosts = new Set();
for (const n of ['URL_PERF_11', 'URL_PERF_ORIG', 'URL_IPHONE', 'URL_INNOVACION']) {
  const v = String(process.env[n] || '').trim();
  if (!v) continue;
  try { const h = new URL(v).hostname.toLowerCase(); hosts.add(h); hosts.add(h.replace(/^www\./, '')); } catch { /* secret invalido */ }
}

// Palabras bloqueadas (DESC_BLOQUEAR): mismo criterio que el robot (sin mayusculas ni tildes, letras repetidas y espacios flexibles).
// Nunca se imprimen: el informe solo dice en que campo / archivo aparecen.
const plano = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const ACENTOS = { a: 'aáàäâ', e: 'eéèëê', i: 'iíìïî', o: 'oóòöô', u: 'uúùüû', n: 'nñ', c: 'cç' };
const bloqueadas = [];
for (const w of String(process.env.DESC_BLOQUEAR || '').split(/[,;\n]/)) {
  const base = plano(w).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (base.replace(/ /g, '').length < 4) continue;
  bloqueadas.push(new RegExp([...base.replace(/(.)\1+/g, '$1')].map((ch) => (ch === ' ' ? '[\\s\\-_.·|]*' : `[${ACENTOS[ch] || ch}]+`)).join(''), 'i'));
}
const hayBloqueada = (t) => bloqueadas.some((r) => r.test(String(t)));
function* textos(v, ruta) { // todos los textos de un valor JSON, con su nombre de campo
  if (typeof v === 'string') yield [ruta, v];
  else if (Array.isArray(v)) for (const x of v) yield* textos(x, ruta);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) yield* textos(x, k);
}

function* archivos(dir) {
  let items = [];
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const it of items) {
    if (SALTAR.has(it.name)) continue;
    const f = path.join(dir, it.name);
    if (it.isDirectory()) yield* archivos(f);
    else if (TEXTO.test(it.name)) yield f;
  }
}

const problemas = [];
let revisados = 0;
for (const dir of dirs) {
  for (const f of archivos(dir)) {
    let t;
    try { if (fs.statSync(f).size > 30 * 1024 * 1024) continue; t = fs.readFileSync(f, 'utf8').toLowerCase(); } catch { continue; }
    revisados++;
    const rel = path.relative(process.cwd(), f) || f;
    for (const h of hosts) if (h && t.includes(h)) { problemas.push(`${rel}: menciona un dominio de proveedor`); break; }
    if (bloqueadas.length && /(^|[\\/])data[\\/]products\.json$/.test(f)) { // catalogo: se revisa campo por campo (marca, titulo, descripcion, id...)
      const porCampo = {};
      try { for (const [campo, txt] of textos(JSON.parse(t))) if (hayBloqueada(txt)) porCampo[campo] = (porCampo[campo] || 0) + 1; } catch { problemas.push(`${rel}: no es un JSON valido`); }
      for (const [campo, n] of Object.entries(porCampo)) problemas.push(`${rel}: ${n} producto(s) con una palabra bloqueada en el campo "${campo}"`);
    } else if (bloqueadas.length && hayBloqueada(plano(t))) { // se indican las LINEAS (nunca la palabra) para poder limpiarlas
      const lineas = [];
      t.split('\n').forEach((ln, i) => { if (hayBloqueada(plano(ln))) lineas.push(i + 1); });
      problemas.push(`${rel}: menciona una palabra bloqueada (DESC_BLOQUEAR)` + (lineas.length ? ` en la(s) linea(s) ${lineas.slice(0, 15).join(', ')}${lineas.length > 15 ? ' ...' : ''}` : ' (repartida entre lineas)'));
    }
    if (/(^|[\\/])data[\\/]products\.json$/.test(f)) {
      const n = (t.match(/https?:\/\//g) || []).length;
      if (n) problemas.push(`${rel}: contiene ${n} URL(s) externas (todas las fotos deben ser locales)`);
    }
  }
}
if (!bloqueadas.length) console.log('(aviso) DESC_BLOQUEAR no esta en el entorno de la auditoria: no se revisan marca, titulo ni descripcion. Agregala en el paso de auditoria del workflow.');
if (!hosts.size) console.log('(aviso) No hay Secrets de URL en el entorno: solo se revisa que products.json no tenga URLs externas.');
console.log(`Auditoria de privacidad: ${revisados} archivos revisados.`);
if (problemas.length) { console.error('PROBLEMAS:\n - ' + problemas.join('\n - ')); process.exit(1); }
console.log('OK: ningun archivo publico menciona a tus proveedores.');
