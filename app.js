/* LuxPoint7 - catalogo, filtros y tarjetas (JavaScript puro, sin librerias).
 * Todo texto que viene de proveedores se pinta con textContent (nunca innerHTML),
 * asi un nombre de producto no puede inyectar codigo en la pagina.
 */
(function () {
  'use strict';

  var CFG = window.LP_CONFIG;
  var el = window.LP_el;
  var fmt = window.LP_fmt;
  var PAGE = 24;

  /* ------------------------------ categorias ------------------------------ */
  var CATS = [
    { id: 'all', nav: 'Todo', title: 'Todo LuxPoint7', desc: 'Perfumes, iPhone y tecnología en un solo carrito. Cada categoría se despacha desde su propia bodega.' },
    { id: 'p11', nav: 'Perfumería 1.1 · 100 ml', title: 'Perfumería 1.1 · Frascos de 100 ml', desc: 'Solo frascos de 100 ml. Envío directo desde bodega con remitente LuxPoint7.' },
    { id: 'orig', nav: 'Perfumería Original', title: 'Perfumería Original', desc: '100 % Original Certificado. Árabes, diseñador y nicho, más combos y dúos.' },
    { id: 'iphone', nav: 'iPhone', title: 'iPhone originales · Nuevos y seminuevos', desc: '12 meses de garantía en todos los iPhone. Despacho controlado: cada equipo pasa por nosotros para revisión antes de llegar a ti.' },
    { id: 'tech', nav: 'Innovación y Accesorios', title: 'Innovación y accesorios de alta calidad', desc: 'Carga rápida, audífonos, smart watch, hogar y gamer a precios competitivos.' }
  ];

  var L = {
    linea: { disenador: 'Diseñador', arabe: 'Árabe', nicho: 'Nicho' },
    gender: { hombre: 'Hombre', mujer: 'Mujer', unisex: 'Unisex' },
    avail: { disp: 'Disponible', agot: 'Agotado' }
  };
  var availDef = { key: 'avail', label: 'Disponibilidad', values: function (p) { return [p.inStock ? 'disp' : 'agot']; }, fmt: function (v) { return L.avail[v]; } };
  function uniq(a) { return a.filter(function (x, i) { return x && a.indexOf(x) === i; }); }
  function sizeNum(s) { var m = /(\d+)\s*(GB|TB)/i.exec(s); return m ? Number(m[1]) * (/TB/i.test(m[2]) ? 1024 : 1) : 0; }

  var FILTERS = {
    all: [availDef],
    p11: [
      { key: 'linea', label: 'Línea', values: function (p) { return [p.linea]; }, fmt: function (v) { return L.linea[v] || v; } },
      { key: 'gender', label: 'Género', values: function (p) { return [p.gender]; }, fmt: function (v) { return L.gender[v] || v; } },
      { key: 'brand', label: 'Marca', scroll: true, values: function (p) { return [p.brand]; } },
      availDef
    ],
    orig: [
      { key: 'tipo', label: 'Tipo', values: function (p) { return [p.tipo]; }, fmt: function (v) { return L.linea[v] || v; } },
      { key: 'gender', label: 'Género', values: function (p) { return [p.gender]; }, fmt: function (v) { return L.gender[v] || v; } },
      { key: 'brand', label: 'Marca', scroll: true, values: function (p) { return [p.brand]; } },
      { key: 'combo', label: 'Combos y dúos', values: function (p) { return [p.combo ? 'si' : 'no']; }, fmt: function (v) { return v === 'si' ? 'Solo combos / estuches / dúos' : 'Perfumes individuales'; } },
      availDef
    ],
    iphone: [
      { key: 'model', label: 'Modelo', scroll: true, numericDesc: true, values: function (p) { return [p.model]; } },
      { key: 'gb', label: 'Capacidad', bySize: true, values: function (p) { return uniq(p.variants.map(function (v) { return v.gb; })); } },
      { key: 'color', label: 'Color', values: function (p) { return uniq(p.variants.map(function (v) { return v.color; })); } },
      { key: 'estado', label: 'Estado', values: function (p) { return uniq(p.variants.map(function (v) { return v.estado; })); } },
      availDef
    ],
    tech: [
      { key: 'subcat', label: 'Subcategoría', values: function (p) { return [p.subcatLabel]; }, order: ['Carga rápida', 'Audífonos', 'Smart Watch', 'Hogar', 'Gamer', 'Otros'] },
      { key: 'oferta', label: 'Ahorro', values: function (p) { return [p.refPrice ? 'si' : 'no']; }, fmt: function (v) { return v === 'si' ? 'Con ahorro vs. precio de referencia' : 'Sin comparación'; } },
      availDef
    ]
  };

  /* -------------------------------- estado -------------------------------- */
  var NEW_DAYS = 7;   // dias que un producto recien agregado lleva la etiqueta "Recién llegado"
  var S = { cat: 'all', q: '', qRaw: '', sort: 'rel', sel: {}, shown: PAGE, min: null, max: null, view: 'all', fuzzy: false };
  var DEST = {};      // ids destacados (data/destacados.json)
  var products = [];
  var ivSel = {}; // seleccion de cada tarjeta iPhone

  function norm(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
  var SINON = { p11: ' perfume perfumes fragancia', orig: ' perfume perfumes fragancia', iphone: ' apple celular telefono', tech: ' accesorio accesorios tecnologia' };
  function hay(p) {
    var g = p.gender === 'mujer' ? ' dama femenino women' : p.gender === 'hombre' ? ' caballero masculino men' : '';
    return norm([p.name, p.brand, p.model, p.subcatLabel, p.gender, p.linea, p.tipo].join(' ') + g + (SINON[p.cat] || '') + (p.variants ? ' ' + p.variants.map(function (v) { return v.color + ' ' + v.gb; }).join(' ') : ''));
  }
  function isNew(p) { return !!p.addedAt && Date.now() - Date.parse(p.addedAt) <= NEW_DAYS * 864e5; }
  function isDest(p) { return !!DEST[p.id]; }
  // (isOffer se define mas abajo, junto a las demas funciones de ofertas)
  function priceOk(p) {
    if (S.min == null && S.max == null) return true;
    var prices = p.variants ? p.variants.map(function (v) { return v.price; }) : [p.price];
    return prices.some(function (x) { return (S.min == null || x >= S.min) && (S.max == null || x <= S.max); });
  }

  function selOf(key) { return S.sel[key] || (S.sel[key] = {}); }
  function activeDefs() { return FILTERS[S.cat] || FILTERS.all; }

  function passes(p, skipKey) {
    if (!priceOk(p)) return false;
    if (S.view === 'dest' && !isDest(p)) return false;
    if (S.view === 'nuevo' && !isNew(p)) return false;
    if (S.view === 'oferta' && !isOffer(p)) return false;
    var defs = activeDefs();
    for (var i = 0; i < defs.length; i++) {
      var d = defs[i];
      if (d.key === skipKey) continue;
      var chosen = Object.keys(selOf(d.key));
      if (!chosen.length) continue;
      var vals = d.values(p);
      if (!vals.some(function (v) { return chosen.indexOf(v) !== -1; })) return false;
    }
    return true;
  }
  function inCat(p) { return S.cat === 'all' || p.cat === S.cat; }
  // Busqueda tolerante: sin tildes, por palabras y, si no hay coincidencia exacta, con pequenos errores de escritura
  function words(p) { return p._w || (p._w = (p._h || (p._h = hay(p))).split(/[^a-z0-9]+/).filter(Boolean)); }
  function lev(a, b, max) { // distancia de edicion (con transposicion), corta si supera "max"
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > max) return max + 1;
    var prev2 = null, prev = [], cur, i, j, best;
    for (j = 0; j <= lb; j++) prev[j] = j;
    for (i = 1; i <= la; i++) {
      cur = [i]; best = i;
      for (j = 1; j <= lb; j++) {
        var c = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        var v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + c);
        if (prev2 && i > 1 && j > 1 && a.charAt(i - 1) === b.charAt(j - 2) && a.charAt(i - 2) === b.charAt(j - 1)) v = Math.min(v, prev2[j - 2] + 1);
        cur[j] = v; if (v < best) best = v;
      }
      if (best > max) return max + 1;
      prev2 = prev; prev = cur;
    }
    return prev[lb];
  }
  function tokenScore(p, t, fuzzy) {
    var ws = words(p), i;
    for (i = 0; i < ws.length; i++) if (ws[i].indexOf(t) === 0) return 3;
    if ((p._h || (p._h = hay(p))).indexOf(t) !== -1) return 2;
    if (fuzzy && t.length >= 4) {
      var max = t.length >= 8 ? 2 : 1;
      for (i = 0; i < ws.length; i++) {
        var w = ws[i];
        if (lev(t, w, max) <= max || (w.length > t.length && lev(t, w.slice(0, t.length), max) <= max)) return 1;
      }
    }
    return 0;
  }
  function search(list) {
    if (!S.q) { S.fuzzy = false; return list; }
    var toks = S.q.split(' ');
    var run = function (fuzzy) {
      var out = [];
      list.forEach(function (p) {
        var sum = 0;
        for (var i = 0; i < toks.length; i++) { var sc = tokenScore(p, toks[i], fuzzy); if (!sc) return; sum += sc; }
        p._s = sum; out.push(p);
      });
      return out;
    };
    var strict = run(false);
    if (strict.length) { S.fuzzy = false; return strict; }
    var loose = run(true);
    S.fuzzy = loose.length > 0;
    return loose;
  }
  function base() { return search(products.filter(inCat)); }

  function sorted(list) {
    var a = list.slice();
    if (S.sort === 'asc') a.sort(function (x, y) { return x.price - y.price; });
    else if (S.sort === 'desc') a.sort(function (x, y) { return y.price - x.price; });
    else if (S.sort === 'az') a.sort(function (x, y) { return x.name.localeCompare(y.name, 'es'); });
    else {
      a.sort(function (x, y) {
        return (y.inStock ? 1 : 0) - (x.inStock ? 1 : 0) || (S.q ? (y._s || 0) - (x._s || 0) : 0) ||
          (isDest(y) ? 1 : 0) - (isDest(x) ? 1 : 0) || (isNew(y) ? 1 : 0) - (isNew(x) ? 1 : 0);
      });
      if (S.cat === 'all') { // intercala categorias para que "Todo" muestre un poco de cada una
        var buckets = CFG.order.map(function (c) { return a.filter(function (p) { return p.cat === c; }); });
        var out = [];
        for (var i = 0; buckets.some(function (b) { return i < b.length; }); i++) buckets.forEach(function (b) { if (i < b.length) out.push(b[i]); });
        return out;
      }
    }
    return a;
  }

  /* ------------------------------- helpers UI ------------------------------ */
  function imgNode(url, emoji, eager) {
    var ph = function () { return el('span', { class: 'ph', text: emoji }); };
    if (!url || !(/^https:\/\//i.test(url) || /^img\/(?:perfumes|p)\/[a-z0-9._-]+$/i.test(url))) return ph();
    var im = el('img', { src: url, alt: '', loading: eager ? 'eager' : 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
    im.addEventListener('error', function () { im.replaceWith(ph()); });
    return im;
  }
  // Si img/logo.png aun no esta subido, se muestra el cuadro "L7" de respaldo
  (function () {
    var lg = document.getElementById('logo-img');
    var fallback = function () { lg.replaceWith(el('span', { class: 'logo-mark', text: 'L7' })); };
    if (lg) { lg.addEventListener('error', fallback); if (lg.complete && lg.naturalWidth === 0) fallback(); }
  })();
  function withBrand(brand, name) { return brand && norm(name).indexOf(norm(brand)) !== 0 ? brand + ' ' + name : name; }
  // Lista que se muestra en cada iPhone. EDÍTALA para que diga exactamente lo que tú revisas.
  var REVISION_IPHONE = [
    'Lo recibimos y lo revisamos nosotros antes de enviártelo',
    'Prueba de pantalla, cámaras, sonido, botones y carga',
    'Verificación de IMEI y de que no tenga bloqueos de cuenta',
    'Salud de batería indicada en cada equipo seminuevo'
  ];
  // Garantía por estado del equipo (meses). Cámbiala aquí si algún día cambian las condiciones.
  var GARANTIA = { 'Nuevo': 12, 'Seminuevo': 12 };
  function mesesDe(v) { return (v && (GARANTIA[v.estado] || Number(v.garantia))) || 0; }
  function garantiaTxt(m) { return m + ' meses de garantía'; }
  // Etiqueta de la tarjeta: si el modelo tiene nuevos y seminuevos a la vez, muestra el rango.
  function garantiaCard(p) {
    var vs = p.variants.filter(function (v) { return v.inStock; });
    if (!vs.length) vs = p.variants;
    var ms = uniq(vs.map(mesesDe).filter(Boolean)).sort(function (x, y) { return x - y; });
    if (!ms.length) return null;
    return ms.length === 1 ? garantiaTxt(ms[0]) : 'Garantía ' + ms[0] + '–' + ms[ms.length - 1] + ' meses';
  }
  // Bateria: insignia por nivel de salud (verde >= 90, ambar 80-89, rojo < 80)
  function bateriaTono(n) { return n >= 90 ? 'ok' : n >= 80 ? 'mid' : 'low'; }
  function bateriaTag(n) { return ['tag-batt tag-batt-' + bateriaTono(n), '🔋 Batería ' + n + '%']; }
  function bateriaCard(p) {
    var vs = p.variants.filter(function (v) { return v.inStock !== false && v.battery; });
    if (!vs.length) vs = p.variants.filter(function (v) { return v.battery; });
    if (!vs.length) return null;
    var n = vs.map(function (v) { return v.battery; }), lo = Math.min.apply(null, n), hi = Math.max.apply(null, n);
    return ['tag-batt tag-batt-' + bateriaTono(lo), '🔋 Batería ' + (lo === hi ? lo + '%' : lo + '–' + hi + '%')];
  }
  // Iconos limpios (SVG de linea, sin librerias)
  var ICONS = {
    bat: 'M3 7h14a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM22 10.5v3M5 10v4M8 10v4M11 10v4',
    sim: 'M8 2h7l5 5v13a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM9.5 12h5v6h-5z',
    shield: 'M12 2.5l7.5 3v5.5c0 5-3.2 8.2-7.5 10-4.3-1.8-7.5-5-7.5-10V5.5zM8.8 11.8l2.3 2.3 4.2-4.4'
  };
  function icon(name) {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    ['viewBox:0 0 24 24', 'width:22', 'height:22', 'fill:none', 'stroke:currentColor', 'stroke-width:1.8', 'stroke-linecap:round', 'stroke-linejoin:round', 'aria-hidden:true', 'focusable:false'].forEach(function (kv) {
      var q = kv.indexOf(':'); svg.setAttribute(kv.slice(0, q), kv.slice(q + 1));
    });
    var path = document.createElementNS(NS, 'path'); path.setAttribute('d', ICONS[name]); svg.appendChild(path);
    return svg;
  }
  function spec(ic, label, value, tone) {
    return el('div', { class: 'spec' + (tone ? ' spec-' + tone : '') }, icon(ic), el('span', { class: 'spec-l', text: label }), el('strong', { class: 'spec-v', text: value }));
  }

  // Ficha del iPhone en la vista rapida: estado, modelo, capacidad y color, precio, 3 datos clave y selector de unidades
  function iphoneHead(info, p, d) {
    var s = d.state, v = s.v;
    var est = v ? v.estado : '';
    info.appendChild(el('div', { class: 'iq-head' },
      el('span', { class: 'iq-state' + (est === 'Nuevo' ? ' is-new' : ''), text: est.toUpperCase() }),
      el('h2', { class: 'qv-title', text: p.model }),
      el('div', { class: 'iq-sub', text: v ? v.gb + ' · ' + v.color : '' })));
    info.appendChild(priceRowNode(d, false));
    var onI = offerNote(d); if (onI) info.appendChild(onI);

    var batTxt = v && v.battery ? v.battery + '%' : (est === 'Nuevo' ? 'Equipo nuevo' : 'Consultar');
    info.appendChild(el('div', { class: 'specs' },
      spec('bat', 'BATERÍA', batTxt, v && v.battery ? bateriaTono(v.battery) : ''),
      spec('sim', 'SIM', (v && v.sim) || 'Consultar'),
      spec('shield', 'GARANTÍA', mesesDe(v) ? mesesDe(v) + ' meses' : 'Consultar')));

    var make = function (label, key, opts, wide) {
      var sel = el('select', { 'aria-label': label });
      opts.forEach(function (o) { var op = el('option', { value: o, text: o }); if (o === s.s[key]) op.selected = true; sel.appendChild(op); });
      sel.addEventListener('change', function () { delete ivSel[p.id].vid; ivSel[p.id][key] = sel.value; renderQuick(); });
      return el('label', { class: wide ? 'wide' : '' }, label, sel);
    };
    var cfg = [];
    if (s.gbs.length > 1) cfg.push(make('Capacidad', 'gb', s.gbs));
    var ests = uniq(p.variants.filter(function (x) { return x.gb === s.s.gb && x.color === s.s.color; }).map(function (x) { return x.estado; }));
    if (ests.length > 1) cfg.push(make('Estado', 'estado', ests));
    if (s.colors.length > 1) cfg.push(make('Color', 'color', s.colors, cfg.length % 2 === 0));
    if (cfg.length) { var cfgBox = el('div', { class: 'selectors' }); cfg.forEach(function (n) { cfgBox.appendChild(n); }); info.appendChild(cfgBox); }

    if (s.units.length > 1) { // varias unidades con distinta bateria / precio: se elige y se actualiza todo al instante
      var list = el('div', { class: 'units', role: 'radiogroup', 'aria-label': 'Unidades disponibles de esta configuración' });
      var difSim = uniq(s.units.map(function (g) { return g.v.sim || ''; })).length > 1;
      s.units.forEach(function (g) {
        var on = g.ids.indexOf(s.s.vid) >= 0;
        var b = el('button', { type: 'button', class: 'unit' + (on ? ' on' : ''), role: 'radio', 'aria-checked': on ? 'true' : 'false' },
          el('span', { class: 'unit-bat unit-' + (g.v.battery ? bateriaTono(g.v.battery) : 'none'), text: g.v.battery ? '🔋 ' + g.v.battery + '%' : 'Batería: consultar' }),
          el('span', { class: 'unit-meta', text: (difSim && g.v.sim ? g.v.sim + (g.n > 1 ? ' · ' : '') : '') + (g.n > 1 ? g.n + ' disponibles' : '') }),
          el('span', { class: 'unit-price' }, ofertaDe(g.v) ? el('s', { class: 'unit-before', text: fmt(g.v.priceBefore) }) : null, fmt(g.v.price)));
        b.addEventListener('click', function () { ivSel[p.id].vid = g.v.id; renderQuick(); });
        list.appendChild(b);
      });
      info.appendChild(el('div', { class: 'units-wrap' }, el('div', { class: 'units-t', text: 'Elige la unidad (batería y precio)' }), list));
    }
    if (v && v.incluye) info.appendChild(el('div', { class: 'iq-inc' }, el('b', { text: 'Incluye: ' }), v.incluye));
  }

  // Lista de "Revisado por LuxPoint7": tus líneas + la garantía real del equipo elegido
  function revisionLines(v) {
    var l = REVISION_IPHONE.filter(function (t) { return !/garant/i.test(t); });
    var m = mesesDe(v);
    if (m) l.push(garantiaTxt(m) + (v.estado ? ' (equipo ' + v.estado.toLowerCase() + ')' : ''));
    return l;
  }
  var EMOJI = { p11: '🧴', orig: '🧴', iphone: '📱', tech: '🔌' };

  /* ------------------------------- iPhone ---------------------------------- */
  function ivMatchesFilters(v) {
    return ['gb', 'color', 'estado'].every(function (k) {
      var ch = Object.keys(selOf(k));
      return !ch.length || ch.indexOf(v[k]) !== -1;
    });
  }
  function ivState(p) {
    var s = ivSel[p.id];
    if (!s) {
      var pool = p.variants.filter(ivMatchesFilters);
      if (!pool.length) pool = p.variants;
      var v = pool.slice().sort(function (a, b) { return a.price - b.price; })[0];
      s = ivSel[p.id] = { gb: v.gb, color: v.color, estado: v.estado };
    }
    var gbs = uniq(p.variants.map(function (v) { return v.gb; })).sort(function (a, b) { return sizeNum(a) - sizeNum(b); });
    if (gbs.indexOf(s.gb) < 0) s.gb = gbs[0];
    var colors = uniq(p.variants.filter(function (v) { return v.gb === s.gb; }).map(function (v) { return v.color; }));
    if (colors.indexOf(s.color) < 0) s.color = colors[0];
    var estados = uniq(p.variants.filter(function (v) { return v.gb === s.gb && v.color === s.color; }).map(function (v) { return v.estado; }));
    if (estados.indexOf(s.estado) < 0) s.estado = estados[0];
    var pool = p.variants.filter(function (x) { return x.gb === s.gb && x.color === s.color && x.estado === s.estado; });
    if (!s.vid || !pool.some(function (x) { return x.id === s.vid; })) { // por defecto, la unidad mas economica
      s.vid = pool.slice().sort(function (x, y) { return x.price - y.price; })[0].id;
    }
    var v = pool.filter(function (x) { return x.id === s.vid; })[0];
    // unidades distintas (mejor bateria primero); las identicas se agrupan
    var groups = [], idx = {};
    pool.slice().sort(function (x, y) { return (y.battery || 0) - (x.battery || 0) || x.price - y.price; }).forEach(function (x) {
      var k = [x.battery || '', x.price, x.sim || '', x.incluye || ''].join('|');
      if (idx[k]) { idx[k].n++; idx[k].ids.push(x.id); return; }
      idx[k] = { v: x, n: 1, ids: [x.id] }; groups.push(idx[k]);
    });
    return { s: s, gbs: gbs, colors: colors, estados: estados, units: groups, v: v };
  }

  function extraTags(p) {
    var t = [];
    if (isDest(p)) t.push(['tag-gold', '⭐ Destacado']);
    if (isNew(p)) t.push(['tag-blue', 'Recién llegado']);
    return t;
  }

  /* ---------------- descripcion / caracteristicas (texto limpio del robot, siempre con textContent) ---------------- */
  var DESC_LARGA = 520; // desde estos caracteres la vista rapida muestra "Ver todo"
  function descLines(txt) { return typeof txt === 'string' ? txt.split('\n').map(function (l) { return l.trim(); }) : []; }
  function descBlock(txt) {
    var body = el('div', { class: 'qv-desc-body' }), ul = null;
    descLines(txt).forEach(function (l) {
      if (!l) { ul = null; return; }
      var m = /^•\s+(.+)$/.exec(l);
      if (m) { if (!ul) { ul = el('ul', { class: 'qv-desc-list' }); body.appendChild(ul); } ul.appendChild(el('li', { text: m[1] })); }
      else { ul = null; body.appendChild(el('p', { text: l })); }
    });
    if (!body.childNodes.length) return null; // sin descripcion: no se muestra nada
    var box = el('section', { class: 'qv-desc', 'aria-label': 'Descripción / Características' }, el('h3', { class: 'qv-desc-t', text: 'Descripción / Características' }), body);
    if (txt.length > DESC_LARGA) {
      body.classList.add('is-clamped');
      var more = el('button', { type: 'button', class: 'btn-link qv-desc-more', 'aria-expanded': 'false', text: 'Ver todo' });
      more.addEventListener('click', function () {
        var open = body.classList.toggle('is-clamped') === false;
        more.textContent = open ? 'Ver menos' : 'Ver todo'; more.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      box.appendChild(more);
    }
    return box;
  }
  // Tarjeta del catalogo: 1-2 lineas discretas (primera frase util; si solo hay viñetas, las dos primeras)
  function descCard(txt) {
    var ls = descLines(txt).filter(Boolean), t = '';
    var prose = ls.filter(function (l) { return l.charAt(0) !== '•' && l.length >= 25; })[0];
    if (prose) t = prose;
    else t = ls.filter(function (l) { return l.charAt(0) === '•'; }).slice(0, 2).map(function (l) { return l.slice(2); }).join(' · ') || ls[0] || '';
    if (t.length > 110) { t = t.slice(0, 110); t = t.slice(0, Math.max(t.lastIndexOf(' '), 60)).replace(/[\s,;:.\-]+$/, '') + '…'; }
    return t;
  }

  /* ------------------------------ ofertas reales ------------------------------ */
  // El robot (data/ofertas.json) guarda el precio normal en priceBefore y el rebajado en price; offerPct es el % real.
  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  function ofertaDe(o) {
    if (!o || !(o.priceBefore > o.price) || !(o.offerPct >= 1)) return null;
    return { before: o.priceBefore, pct: o.offerPct, until: o.offerUntil || '' };
  }
  function hastaTxt(until) { // "2027-01-06" -> "6 ene"; si la fecha ya paso no se muestra
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(until || '');
    if (!m || Date.parse(until + 'T23:59:59-05:00') < Date.now()) return '';
    return Number(m[3]) + ' ' + MESES[Number(m[2]) - 1];
  }
  function offerTag(o) { return ['tag-offer', '-' + o.pct + '% OFF']; }
  function isOffer(p) { return !!ofertaDe(p) || (p.variants || []).some(function (v) { return !!ofertaDe(v); }); }
  // Fila de precio: con oferta, "Antes" tachado y "Ahora" destacado; sin oferta, como siempre
  function priceRowNode(d, from) {
    var o = d.offer;
    if (!o) {
      var pr = el('div', { class: 'price-row' });
      if (from) pr.appendChild(el('span', { class: 'price-from', text: 'Desde' }));
      pr.appendChild(el('span', { class: 'price', text: fmt(d.price) }));
      if (d.old) pr.appendChild(el('span', { class: 'price-old', title: 'Precio de referencia del mercado', text: fmt(d.old) }));
      return pr;
    }
    return el('div', { class: 'price-row price-offer' },
      el('span', { class: 'price-before' }, 'Antes: ', el('s', { text: fmt(o.before) })),
      el('span', { class: 'price-now' }, el('span', { class: 'price-now-l', text: from ? 'Ahora desde' : 'Ahora' }), el('span', { class: 'price', text: fmt(d.price) })));
  }
  function offerNote(d) { // vista rapida: cuanto ahorra y hasta cuando
    if (!d.offer) return null;
    var h = hastaTxt(d.offer.until);
    return el('div', { class: 'offer-note', text: 'Ahorras ' + fmt(d.offer.before - d.price) + ' (-' + d.offer.pct + '%)' + (h ? ' · Oferta hasta el ' + h : '') });
  }

  /* ------------------- datos de presentacion de un producto ------------------- */
  function view(p) {
    var d = { p: p, name: p.name, brand: p.brand || '', price: p.price, old: null, image: p.image, tags: [], chips: [], cartItem: null, state: null, inStock: p.inStock !== false, offer: null };
    if (p.cat === 'p11') {
      d.tags.push(['tag-gold', '100 ml']);
      d.chips.push(L.linea[p.linea] || p.linea, L.gender[p.gender]);
      d.offer = ofertaDe(p);
      d.cartItem = { key: p.id, cat: p.cat, name: withBrand(d.brand, p.name), variant: '100 ml', price: p.price, image: p.image };
    } else if (p.cat === 'orig') {
      d.tags.push(['tag-green', '100% Original Certificado']);
      if (p.combo) d.tags.push(['tag-gold', 'Combo / Dúo']);
      d.chips.push(L.linea[p.tipo] || p.tipo, L.gender[p.gender]);
      if (p.size) d.chips.push(p.size);
      d.offer = ofertaDe(p);
      d.cartItem = { key: p.id, cat: p.cat, name: withBrand(d.brand, p.name), variant: p.size, price: p.price, image: p.image };
    } else if (p.cat === 'iphone') {
      d.state = ivState(p);
      var v = d.state.v;
      if (v && mesesDe(v)) d.tags.push(['tag-green', garantiaTxt(mesesDe(v))]);
      if (v && v.battery) d.tags.push(bateriaTag(v.battery));
      if (v) {
        d.price = v.price; d.image = v.image || p.image; d.offer = ofertaDe(v);
        d.cartItem = { key: v.id, cat: p.cat, name: p.model, variant: v.gb + ' · ' + v.color + ' · ' + v.estado + (v.battery ? ' · Batería ' + v.battery + '%' : '') + (v.sim ? ' · SIM ' + v.sim : '') + (mesesDe(v) ? ' · Garantía ' + mesesDe(v) + ' meses' : ''), price: v.price, image: d.image };
      }
    } else if (p.cat === 'tech') {
      d.chips.push(p.subcatLabel);
      d.offer = ofertaDe(p);
      if (!d.offer && p.refPrice) { d.old = p.refPrice; d.tags.push(['tag-red', '-' + Math.round((1 - p.price / p.refPrice) * 100) + '%']); }
      d.cartItem = { key: p.id, cat: p.cat, name: p.name, variant: '', price: p.price, image: p.image };
    }
    return d;
  }

  /* -------------------------------- tarjeta -------------------------------- */
  // Tarjeta limpia: foto, marca, nombre y precio. Todo lo demas esta en la vista rapida (al hacer clic).
  function card(p) {
    var d = p.cat === 'iphone' ? { name: p.model, brand: p.brand || 'Apple', price: p.price, image: p.image, tags: [garantiaCard(p) ? ['tag-green', garantiaCard(p)] : null, bateriaCard(p)].filter(Boolean), old: null, offer: ofertaDe(p) } : view(p);
    var node = el('article', { class: 'card' + (p.inStock ? '' : ' soldout') + (d.offer ? ' has-offer' : ''), 'data-id': p.id, tabindex: '0', role: 'button', 'aria-label': 'Ver detalle de ' + d.name });
    var tags = el('div', { class: 'card-tags' });
    (d.offer ? [offerTag(d.offer)] : []).concat(extraTags(p), d.tags).forEach(function (t) { tags.appendChild(el('span', { class: 'tag ' + t[0], text: t[1] })); });
    if (!p.inStock) tags.appendChild(el('span', { class: 'tag tag-red', text: 'Agotado' }));
    node.appendChild(el('div', { class: 'card-img' }, imgNode(d.image, EMOJI[p.cat]), tags));
    var pr = priceRowNode(d, p.cat === 'iphone' && p.variants.length > 1);
    var cd = p.cat === 'tech' && p.desc ? descCard(p.desc) : '';
    node.appendChild(el('div', { class: 'card-body' },
      el('div', { class: 'card-brand', text: p.cat === 'tech' ? '' : d.brand }),
      el('h3', { class: 'card-name', text: d.name }),
      cd ? el('p', { class: 'card-desc', text: cd }) : null,
      pr));
    node.addEventListener('click', function () { openQuick(p); });
    node.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openQuick(p); } });
    return node;
  }

  /* ------------------------ vista rapida (ventana) ------------------------ */
  var qv, qvBody, qvProduct = null;
  function shareUrl(id) { return location.origin + location.pathname + '#p=' + encodeURIComponent(id); }
  function restoreHash() {
    try { history.replaceState(null, '', S.cat === 'all' ? location.pathname : '#c=' + S.cat); } catch (e) { /* ignore */ }
  }

  function renderQuick() {
    var p = qvProduct;
    if (!p) return;
    var d = view(p);
    qvBody.textContent = '';
    var tags = el('div', { class: 'card-tags' });
    (d.offer ? [offerTag(d.offer)] : []).concat(extraTags(p), p.cat === 'iphone' ? [] : d.tags).forEach(function (t) { tags.appendChild(el('span', { class: 'tag ' + t[0], text: t[1] })); });
    if (!d.inStock) tags.appendChild(el('span', { class: 'tag tag-red', text: 'Agotado' }));
    var media = el('div', { class: 'qv-media' }, imgNode(d.image, EMOJI[p.cat], true), tags);

    var info = el('div', { class: 'qv-info' });
    if (p.cat === 'iphone' && d.state) iphoneHead(info, p, d);
    else {
      if (d.brand && p.cat !== 'tech') info.appendChild(el('div', { class: 'card-brand', text: d.brand }));
      info.appendChild(el('h2', { class: 'qv-title', text: p.name }));
      var pr = priceRowNode(d, false);
      if (d.old && !d.offer) pr.appendChild(el('span', { class: 'save', text: 'Ahorras ' + fmt(d.old - d.price) }));
      info.appendChild(pr);
      var on = offerNote(d); if (on) info.appendChild(on);
      var chips = el('div', { class: 'badge-row' });
      d.chips.forEach(function (c) { if (c) chips.appendChild(el('span', { class: 'chip', text: c })); });
      if (chips.childNodes.length) info.appendChild(chips);
      var db = descBlock(p.desc); // bajo la categoria / subcategoria y antes de "Disponible"
      if (db) info.appendChild(db);
    }

    // Stock
    var stock;
    if (d.state) {
      var same = p.variants.filter(function (x) { return x.gb === d.state.s.gb && x.color === d.state.s.color && x.estado === d.state.s.estado && x.inStock !== false; }).length;
      stock = same ? '✔ ' + same + (same === 1 ? ' unidad disponible' : ' unidades disponibles') + ' de esta configuración · ' + p.variants.length + ' en total del modelo' : 'Sin unidades de esta configuración';
    } else stock = d.inStock ? '✔ Disponible' : 'Agotado por ahora';
    info.appendChild(el('div', { class: 'qv-stock' + (d.inStock ? '' : ' qv-stock-out'), text: stock }));

    var ship = el('div', { class: 'ship' }, el('span', { text: '🚚 ' + CFG.carrier + ' · ' + CFG.eta }),
      el('span', { text: p.cat === 'iphone' ? 'Despacho controlado: lo revisamos antes de enviártelo' : 'Envío directo desde bodega · remitente LuxPoint7' }));
    if (p.cat === 'orig' && CFG.providers.orig.freeFrom) ship.appendChild(el('span', { text: '🎁 Envío gratis desde ' + fmt(CFG.providers.orig.freeFrom) + ' en Perfumería Original' }));
    info.appendChild(ship);

    if (p.cat === 'iphone') {
      var rev = el('details', { class: 'revision' }, el('summary', { text: '✔ Revisado por LuxPoint7' }));
      var ul = el('ul'); revisionLines(d.state.v).forEach(function (t) { ul.appendChild(el('li', { text: t })); });
      rev.appendChild(ul); info.appendChild(rev);
    }

    var disabled = !d.inStock || !d.cartItem;
    info.appendChild(el('div', { class: 'qv-actions' },
      el('button', { type: 'button', class: 'btn btn-primary', disabled: disabled ? true : null,
        onclick: function () { var it = d.cartItem; qv.close(); window.LPCart.add(it); } }, disabled ? 'Agotado' : '🛒 Agregar al carrito'),
      el('button', { type: 'button', class: 'btn btn-wa', onclick: function () {
        var ci = d.cartItem || { name: p.name, variant: '' };
        window.LPCart.ask('Hola LuxPoint7, quiero información de: ' + ci.name + (ci.variant ? ' (' + ci.variant + ')' : '') + ' — ' + fmt(d.price) + '.');
      } }, '💬 Preguntar por este producto')));

    // Compartir
    var url = shareUrl(p.id);
    var inp = el('input', { type: 'text', readonly: 'readonly', value: url, 'aria-label': 'Enlace para compartir este producto' });
    inp.addEventListener('focus', function () { inp.select(); });
    var shareBtn = el('button', { type: 'button', class: 'btn btn-outline' }, navigator.share ? '🔗 Compartir' : '🔗 Copiar enlace');
    shareBtn.addEventListener('click', function () {
      var done = function () { shareBtn.textContent = '¡Enlace copiado!'; setTimeout(function () { shareBtn.textContent = navigator.share ? '🔗 Compartir' : '🔗 Copiar enlace'; }, 1800); };
      if (navigator.share) { navigator.share({ title: 'LuxPoint7 · ' + d.name, url: url }).catch(function () { /* cancelado */ }); return; }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function () { inp.select(); });
      else { inp.select(); try { document.execCommand('copy'); done(); } catch (e) { /* el usuario copia a mano */ } }
    });
    info.appendChild(el('div', { class: 'qv-share' }, inp, shareBtn));

    qvBody.appendChild(el('div', { class: 'qv-grid' }, media, info));
  }

  function openQuick(p) {
    qvProduct = p;
    renderQuick();
    try { history.replaceState(null, '', '#p=' + encodeURIComponent(p.id)); } catch (e) { /* ignore */ }
    if (!qv.open) qv.showModal();
    qv.scrollTop = 0;
  }
  function openFromHash() {
    var m = /#p=([^&]+)/.exec(location.hash);
    if (!m) return false;
    var id; try { id = decodeURIComponent(m[1]); } catch (e) { return false; }
    var p = products.filter(function (x) { return x.id === id; })[0];
    if (!p) return false;
    if (S.cat !== 'all' && S.cat !== p.cat) setCat(p.cat);
    openQuick(p);
    return true;
  }

  /* ------------------------------ render lista ------------------------------ */
  function renderGrid() {
    var pool = base();
    var list = sorted(pool.filter(function (p) { return passes(p); }));
    var grid = document.getElementById('grid');
    grid.textContent = '';
    var frag = document.createDocumentFragment();
    list.slice(0, S.shown).forEach(function (p) { frag.appendChild(card(p)); });
    grid.appendChild(frag);
    if (!list.length) grid.appendChild(emptyBox());
    document.getElementById('result-count').textContent = list.length + (list.length === 1 ? ' producto' : ' productos') +
      (S.fuzzy && list.length ? ' · resultados parecidos a “' + S.qRaw + '”' : '');
    document.getElementById('more').hidden = list.length <= S.shown;
    renderQuickViews(pool);
    renderActive();
  }

  // Sin resultados: sugerencias + boton para pedirlo por WhatsApp
  function emptyBox() {
    var cat = CATS.filter(function (c) { return c.id === S.cat; })[0];
    var msg = S.qRaw
      ? 'Hola LuxPoint7, busqué “' + S.qRaw + '” en la tienda' + (S.cat !== 'all' ? ' (' + cat.nav + ')' : '') + ' y no lo encontré. ¿Me ayudan a conseguirlo?'
      : 'Hola LuxPoint7, estoy buscando algo en ' + cat.nav + ' con los filtros que usé y no encontré opciones. ¿Me ayudan?';
    return el('div', { class: 'empty' },
      el('h3', { text: 'No encontramos productos con esa búsqueda' }),
      el('p', { class: 'muted', text: 'Revisa la ortografía, quita algún filtro o pídenos lo que buscas: lo conseguimos por ti.' }),
      el('div', { class: 'empty-actions' },
        el('button', { type: 'button', class: 'btn btn-wa', onclick: function () { window.LPCart.ask(msg); } }, '💬 ¿No lo encuentras? Pídelo por WhatsApp'),
        el('button', { type: 'button', class: 'btn btn-outline', onclick: clearAll }, 'Quitar filtros y búsqueda')));
  }

  // Atajos: Todos / Destacados / Novedades (con su cantidad en la categoria actual)
  function renderQuickViews(pool) {
    var box = document.getElementById('quick-views');
    if (!box) {
      box = el('div', { class: 'quick-views', id: 'quick-views', role: 'group', 'aria-label': 'Atajos' });
      var tb = document.querySelector('.toolbar');
      tb.parentNode.insertBefore(box, tb);
    }
    var notView = function (p) { var v = S.view; S.view = 'all'; var ok = passes(p); S.view = v; return ok; };
    var cand = pool.filter(notView);
    var nDest = cand.filter(isDest).length, nNew = cand.filter(isNew).length, nOf = cand.filter(isOffer).length;
    box.textContent = '';
    var mk = function (id, label) {
      var b = el('button', { type: 'button', class: 'qv-chip', text: label, 'aria-pressed': S.view === id ? 'true' : 'false' });
      b.addEventListener('click', function () { S.view = S.view === id && id !== 'all' ? 'all' : id; S.shown = PAGE; renderFilters(); renderGrid(); });
      box.appendChild(b);
    };
    mk('all', 'Todos');
    if (nOf || S.view === 'oferta') mk('oferta', '🔥 Ofertas (' + nOf + ')');
    if (nDest || S.view === 'dest') mk('dest', '⭐ Destacados (' + nDest + ')');
    if (nNew || S.view === 'nuevo') mk('nuevo', '🆕 Recién llegados (' + nNew + ')');
    box.hidden = box.childNodes.length < 2;
  }

  // Etiquetas de filtros activos (clic para quitar cada una)
  function renderActive() {
    var box = document.getElementById('active-chips');
    if (!box) {
      box = el('div', { class: 'active-chips', id: 'active-chips', 'aria-label': 'Filtros activos' });
      var g = document.getElementById('grid');
      g.parentNode.insertBefore(box, g);
    }
    box.textContent = '';
    var chips = [];
    if (S.qRaw) chips.push(['Búsqueda: ' + S.qRaw, function () { document.getElementById('q').value = ''; S.q = ''; S.qRaw = ''; }]);
    if (S.min != null || S.max != null) {
      chips.push(['Precio: ' + (S.min != null ? fmt(S.min) : 'cualquiera') + ' – ' + (S.max != null ? fmt(S.max) : 'cualquiera'), function () { S.min = null; S.max = null; syncPriceUI(); }]);
    }
    if (S.view !== 'all') chips.push([S.view === 'dest' ? '⭐ Destacados' : S.view === 'oferta' ? '🔥 Ofertas' : '🆕 Recién llegados', function () { S.view = 'all'; }]);
    activeDefs().forEach(function (d) {
      Object.keys(selOf(d.key)).forEach(function (v) {
        chips.push([d.label + ': ' + (d.fmt ? d.fmt(v) : v), function () { delete selOf(d.key)[v]; ivSel = {}; }]);
      });
    });
    chips.forEach(function (c) {
      var b = el('button', { type: 'button', class: 'fchip', 'aria-label': 'Quitar ' + c[0] }, el('span', { text: c[0] }), el('span', { class: 'x', 'aria-hidden': 'true', text: '✕' }));
      b.addEventListener('click', function () { c[1](); S.shown = PAGE; renderFilters(); renderGrid(); });
      box.appendChild(b);
    });
    if (chips.length > 1) {
      var all = el('button', { type: 'button', class: 'btn btn-link', text: 'Quitar todos' });
      all.addEventListener('click', clearAll);
      box.appendChild(all);
    }
    box.hidden = !chips.length;
  }

  function clearAll() {
    S.sel = {}; S.min = null; S.max = null; S.view = 'all'; S.q = ''; S.qRaw = ''; S.shown = PAGE; ivSel = {};
    document.getElementById('q').value = '';
    syncPriceUI(); renderFilters(); renderGrid();
  }

  // Filtro de precio (minimo / maximo), fuera de la lista de filtros para no perder el foco al escribir
  function buildPriceUI() {
    if (document.getElementById('pf-min')) return;
    var mk = function (id, ph) { return el('input', { id: id, type: 'number', inputmode: 'numeric', min: '0', step: '1000', placeholder: ph, 'aria-label': ph }); };
    var mn = mk('pf-min', 'Mínimo'), mx = mk('pf-max', 'Máximo'), t;
    var apply = function () {
      clearTimeout(t);
      t = setTimeout(function () {
        var a = mn.value === '' ? null : Math.max(0, Number(mn.value)), b = mx.value === '' ? null : Math.max(0, Number(mx.value));
        if (a != null && b != null && a > b) { var x = a; a = b; b = x; }
        S.min = a; S.max = b; S.shown = PAGE; renderFilters(); renderGrid();
      }, 350);
    };
    mn.addEventListener('input', apply); mx.addEventListener('input', apply);
    var box = el('div', { class: 'fgroup price-filter' }, el('h3', { text: 'Precio (COP)' }), el('div', { class: 'price-inputs' }, mn, el('span', { text: '–' }), mx));
    var body = document.getElementById('filters-body');
    body.parentNode.insertBefore(box, body);
  }
  function syncPriceUI() {
    var mn = document.getElementById('pf-min'), mx = document.getElementById('pf-max');
    if (mn) mn.value = S.min == null ? '' : S.min;
    if (mx) mx.value = S.max == null ? '' : S.max;
  }

  function renderFilters() {
    var box = document.getElementById('filters-body');
    var focusId = document.activeElement && document.activeElement.id;
    box.textContent = '';
    var pool = base();
    activeDefs().forEach(function (d) {
      var counts = {};
      pool.filter(function (p) { return passes(p, d.key); }).forEach(function (p) { d.values(p).forEach(function (v) { if (v) counts[v] = (counts[v] || 0) + 1; }); });
      var keys = Object.keys(counts);
      if (d.order) keys.sort(function (a, b) { return d.order.indexOf(a) - d.order.indexOf(b); });
      else if (d.bySize) keys.sort(function (a, b) { return sizeNum(a) - sizeNum(b); });
      else if (d.numericDesc) keys.sort(function (a, b) { return b.localeCompare(a, 'es', { numeric: true }); });
      else keys.sort(function (a, b) { return a.localeCompare(b, 'es'); });
      if (!keys.length) return;
      var wrap = el('div', { class: d.scroll ? 'fscroll' : '' });
      keys.forEach(function (k, i) {
        var id = 'f-' + d.key + '-' + i;
        var cb = el('input', { type: 'checkbox', id: id });
        cb.checked = !!selOf(d.key)[k];
        cb.addEventListener('change', function () {
          var s = selOf(d.key);
          if (cb.checked) s[k] = true; else delete s[k];
          S.shown = PAGE; ivSel = {}; renderFilters(); renderGrid();
        });
        wrap.appendChild(el('label', { class: 'fopt', for: id }, cb, el('span', { text: d.fmt ? d.fmt(k) : k }), el('span', { class: 'n', text: String(counts[k]) })));
      });
      box.appendChild(el('div', { class: 'fgroup' }, el('h3', { text: d.label }), wrap));
    });
    if (!box.childNodes.length) box.appendChild(el('p', { class: 'finfo', text: 'No hay filtros para esta búsqueda.' }));
    if (focusId) { var f = document.getElementById(focusId); if (f) f.focus(); }
  }

  function renderNav() {
    var nav = document.getElementById('catnav');
    nav.textContent = '';
    CATS.forEach(function (c) {
      var b = el('button', { type: 'button', text: c.nav, 'aria-current': c.id === S.cat ? 'true' : 'false' });
      b.addEventListener('click', function () { setCat(c.id); });
      nav.appendChild(b);
    });
  }
  function renderInfo() {
    var c = CATS.filter(function (x) { return x.id === S.cat; })[0];
    var box = document.getElementById('catinfo');
    box.textContent = '';
    box.appendChild(el('h1', { text: c.title }));
    box.appendChild(el('p', { text: c.desc }));
  }

  function setCat(id) {
    S.cat = id; S.sel = {}; S.shown = PAGE; ivSel = {}; S.min = null; S.max = null; S.view = 'all'; syncPriceUI();
    if (!(qv && qv.open)) { try { history.replaceState(null, '', id === 'all' ? location.pathname : '#c=' + id); } catch (e) { /* ignore */ } }
    renderNav(); renderInfo(); renderFilters(); renderGrid();
    document.getElementById('filters').classList.remove('open');
  }

  /* --------------------------------- carga ---------------------------------- */
  function load() {
    fetch('data/products.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        products = (d.products || []).filter(function (p) { return p && p.id && p.price > 0; });
        if (d.demo) {
          var b = document.getElementById('demo-banner');
          b.textContent = 'Estás viendo productos de demostración. Cuando se ejecute la sincronización con los proveedores aparecerá el inventario real.';
          b.hidden = false;
        }
        if (d.updatedAt) {
          var dt = new Date(d.updatedAt);
          document.getElementById('updated').textContent = 'Inventario actualizado: ' + dt.toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' });
        }
        // Le dice al carrito los precios/stock vigentes (por clave de item)
        var map = new Map();
        products.forEach(function (p) {
          if (p.variants) p.variants.forEach(function (v) { map.set(v.id, { price: v.price, inStock: v.inStock !== false }); });
          else map.set(p.id, { price: p.price, inStock: p.inStock !== false });
        });
        window.LPCart.reconcile(map);
        // Accesorios sugeridos al comprar un iPhone: los mas baratos (desde $15.000), con foto primero, de 3 subcategorias
        window.LPCart.setSuggester(function () {
          var out = [];
          ['Carga rápida', 'Audífonos', 'Smart Watch'].forEach(function (sc) {
            var c = products.filter(function (p) { return p.cat === 'tech' && p.inStock !== false && p.subcatLabel === sc && p.price >= 15000; })
              .sort(function (x, y) { return (y.image ? 1 : 0) - (x.image ? 1 : 0) || (y.refPrice ? 1 : 0) - (x.refPrice ? 1 : 0) || x.price - y.price; })[0];
            if (c) out.push({ key: c.id, cat: 'tech', name: c.name, variant: '', price: c.price, image: c.image });
          });
          return out;
        });
        var m = /#c=(\w+)/.exec(location.hash);
        var start = m && CATS.some(function (c) { return c.id === m[1]; }) ? m[1] : 'all';
        var pm = /#p=([^&]+)/.exec(location.hash), hashP = pm ? pm[0] : null;
        setCat(start);
        if (hashP) { try { history.replaceState(null, '', hashP); } catch (e) { /* ignore */ } openFromHash(); }
        // Destacados: data/destacados.json -> { "ids": ["p11-...", "iphone-..."] } (opcional)
        fetch('data/destacados.json', { cache: 'no-cache' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (j) {
            if (!j || !Array.isArray(j.ids) || !j.ids.length) return;
            j.ids.forEach(function (id) { DEST[String(id)] = true; });
            renderFilters(); renderGrid();
          })
          .catch(function () { /* sin destacados */ });
      })
      .catch(function () {
        document.getElementById('grid').appendChild(el('p', { class: 'muted', text: 'No pudimos cargar el catálogo en este momento. Recarga la página en unos minutos.' }));
      });
  }

  /* ------------------- barra superior en movimiento (ticker) ------------------- */
  function initTicker() {
    var row = document.querySelector('.trustbar-in');
    if (!row || row.getAttribute('data-ticker')) return;
    row.setAttribute('data-ticker', '1');
    var set = el('div', { class: 'ticker-set' });
    Array.prototype.slice.call(row.children).forEach(function (k) { set.appendChild(k); });
    var copy = set.cloneNode(true); copy.setAttribute('aria-hidden', 'true'); // la copia hace el bucle continuo
    var track = el('div', { class: 'ticker-track' }, set, copy);
    row.appendChild(track); row.classList.add('ticker');
    row.addEventListener('click', function () { row.classList.toggle('paused'); }); // en el celular: toca para pausar / seguir
    var w = set.offsetWidth;
    if (w) track.style.animationDuration = Math.max(18, Math.round(w / 55)) + 's'; // velocidad constante y suave
  }

  /* --------------- nieve navideña (1 dic - 10 ene), ligera y sin bloquear clics --------------- */
  function initSnow() {
    var d = new Date(), m = d.getMonth() + 1, day = d.getDate();
    if (!((m === 12) || (m === 1 && day <= 10))) return;
    try { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return; } catch (e) { /* ignore */ }
    try { if (localStorage.getItem('lp_nosnow') === '1') return; } catch (e) { /* ignore */ }
    var box = el('div', { id: 'lp-snow', 'aria-hidden': 'true' });
    var n = window.innerWidth < 700 ? 30 : 42, rnd = Math.random;
    for (var i = 0; i < n; i++) {
      var f = el('span', { class: 'snowflake' + (i % 5 === 0 ? ' gold' : '') });
      var size = 3 + rnd() * 6, dur = 10 + rnd() * 12;
      f.style.left = (rnd() * 100).toFixed(1) + '%';
      f.style.width = f.style.height = size.toFixed(1) + 'px';
      f.style.opacity = (0.55 + rnd() * 0.4).toFixed(2);
      f.style.animationDuration = dur.toFixed(1) + 's';
      f.style.animationDelay = '-' + (rnd() * dur).toFixed(1) + 's'; // ya vienen cayendo al entrar
      f.style.setProperty('--dx', ((rnd() - 0.5) * 120).toFixed(0) + 'px');
      box.appendChild(f);
    }
    document.body.appendChild(box);
    document.addEventListener('visibilitychange', function () { box.classList.toggle('paused', document.hidden); }); // sin gastar bateria en segundo plano
  }

  function init() {
    var q = document.getElementById('q');
    var t;
    q.addEventListener('input', function () {
      clearTimeout(t);
      t = setTimeout(function () { S.qRaw = q.value.trim().replace(/\s+/g, ' ').slice(0, 80); S.q = norm(S.qRaw); S.shown = PAGE; renderFilters(); renderGrid(); }, 150);
    });
    document.getElementById('search-form').addEventListener('submit', function (e) { e.preventDefault(); });
    document.getElementById('sort').addEventListener('change', function (e) { S.sort = e.target.value; S.shown = PAGE; renderGrid(); });
    document.getElementById('more').addEventListener('click', function () { S.shown += PAGE; renderGrid(); });
    document.getElementById('filters-clear').addEventListener('click', function () { S.sel = {}; S.min = null; S.max = null; S.view = 'all'; S.shown = PAGE; ivSel = {}; syncPriceUI(); renderFilters(); renderGrid(); });
    document.getElementById('filters-toggle').addEventListener('click', function () { document.getElementById('filters').classList.toggle('open'); });
    var close = el('button', { type: 'button', class: 'icon-btn filters-close', 'aria-label': 'Cerrar filtros' }, '✕');
    close.addEventListener('click', function () { document.getElementById('filters').classList.remove('open'); });
    document.querySelector('.filters-head').appendChild(close);
    qv = document.getElementById('qv'); qvBody = document.getElementById('qv-body');
    document.getElementById('qv-close').addEventListener('click', function () { qv.close(); });
    qv.addEventListener('click', function (e) { if (e.target === qv) qv.close(); }); // clic fuera de la ventana
    qv.addEventListener('close', function () { qvProduct = null; restoreHash(); });
    window.addEventListener('hashchange', function () { if (!openFromHash() && qv.open && !/#p=/.test(location.hash)) qv.close(); });
    buildPriceUI();
    initTicker(); initSnow();
    // Proteccion basica de fotos: sin menu de clic derecho / pulsacion larga y sin arrastrar. Es solo un freno, no una garantia.
    document.addEventListener('contextmenu', function (e) { if (e.target && e.target.tagName === 'IMG') e.preventDefault(); });
    document.addEventListener('dragstart', function (e) { if (e.target && e.target.tagName === 'IMG') e.preventDefault(); });
    renderNav(); renderInfo();
    load();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
