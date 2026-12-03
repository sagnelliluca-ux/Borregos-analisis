// Prototype of the match centre (Centro de partido) — NOT the app. Real styles (assets/app.css) and real
// content from a match in play; three alternative arrangements selected with ?opt=A|B|C.
const OPT = new URLSearchParams(location.search).get('opt') || 'A';
const H = { short: 'MTY', name: 'Borregos Monterrey', color: '#1d4ed8' };
const A = { short: 'AGU', name: 'Águilas Blancas', color: '#dc2626' };
const mark = (n) => `<span class="pmark">${n}</span>`;

const sidebar = `
<aside class="sidebar">
  <div class="brand"><span class="app-mark" style="width:36px;height:36px;border-radius:10px;background:linear-gradient(135deg,#2563eb,#0c3aa6);display:grid;place-items:center;color:#fff;font-weight:800">B</span>
    <div class="brand-name"><b>Borregos Performance</b><span>Voleibol</span></div></div>
  <nav class="nav">${['Inicio', 'Partidos', 'Equipos', 'Jugadores', 'Análisis de video', 'Videoteca', 'Centro de control', 'Ajustes']
    .map((l) => `<a class="${l === 'Partidos' ? 'active' : ''}" href="#">${l}</a>`).join('')}</nav>
  <div class="sidebar-foot"><div class="user-card"><span class="avatar">A</span><div class="who"><b>Analista</b><span>Administrador · Borregos Monterrey</span></div></div></div>
</aside>`;
const topbar = `<header class="topbar"><span class="dim" style="font-size:13px;font-weight:500">Temporada</span><select class="input" style="width:150px;height:34px"><option>2026/27</option></select><div class="spacer"></div><button class="btn btn-ghost btn-sm">Salir</button></header>`;

const teamAbbr = (t, s = 40) => `<span class="team-abbr" style="background:${t.color};width:${s}px;height:${s}px;font-size:${s / 3.4}px">${t.short}</span>`;
const rotGrid = (cells, serving) => `
<div class="rot-grid"><div class="rot-net"></div>${cells.map(([p, n, r]) => `<div class="rot-cell ${serving && p === 'P1' ? 'server' : ''}"><span class="rot-p">${p}</span><span class="rot-n">${n}</span><span class="rot-r">${r}</span></div>`).join('')}</div>`;
const rotH = [['P4', 3, 'C1'], ['P3', 11, 'R1'], ['P2', 9, 'C'], ['P5', 5, 'O'], ['P6', 7, 'R2'], ['P1', 17, 'C2']];
const rotA = [['P4', 4, 'R1'], ['P3', 8, 'C'], ['P2', 14, 'C2'], ['P5', 6, 'C1'], ['P6', 10, 'O'], ['P1', 2, 'R2']];
const rotPanel = (t, cells, rot, serving) => `
<div class="rot-panel" style="--team:${t.color}"><div class="rot-head">${teamAbbr(t, 24)}<b>Rotación ${rot}</b>${serving ? '<span class="badge badge-live">Saca</span>' : ''}<span class="spacer"></span><button class="chip">Líbero</button></div>${rotGrid(cells, serving)}</div>`;
const serverCard = `<div class="server-card" style="--team:${H.color}"><span class="server-ball">●</span><div class="server-main"><span class="server-k">Saca MTY</span><b><span class="num">17</span> Luca Sagnelli</b></div><span class="server-meta">Central 2 · P1 · Rot 2</span></div>`;

const rallies = [
  ['S2 · R21', '10-10', 'AGU', 'MTY', [['MTY', '#5 Rodrigues', 'Saque', 'Saque positivo', 'good'], ['AGU', 'Equipo', 'Recepción', 'Negativa', 'poor'], ['MTY', '#17 Sagnelli', 'Ataque', 'Punto directo', 'great']]],
  ['S2 · R20', '10-9', 'MTY', 'AGU', [['AGU', '#10 Soto', 'Ataque', 'Punto directo', 'great']]],
  ['S2 · R19', '9-9', 'AGU', 'MTY', [['MTY', '#11 Miranda', 'Ataque', 'Punto directo', 'great']]],
  ['S2 · R18', '9-8', 'MTY', 'AGU', [['AGU', '#4 Luna', 'Ataque', 'Punto directo', 'great']]],
  ['S2 · R17', '8-8', 'AGU', 'MTY', [['MTY', '#3 Alvarado', 'Saque', 'Saque positivo', 'good'], ['AGU', 'Equipo', 'Recepción', 'Negativa', 'poor'], ['MTY', '#7 Ayala', 'Ataque', 'Punto directo', 'great']]],
  ['S2 · R16', '8-7', 'MTY', 'AGU', [['AGU', '#2 Ríos', 'Ataque', 'Punto directo', 'great']]],
];
const feed = (n = rallies.length) => rallies.slice(0, n).map(([id, sc, saca, win, acts]) => `
<div class="feed-rally"><div class="feed-rally-head"><span class="num" style="font-weight:600">${id}</span><span class="num">${sc}</span><span>saca ${saca}</span><span class="badge" style="margin-left:auto"><span class="team-dot" style="background:${win === 'MTY' ? H.color : A.color};width:8px;height:8px"></span>Punto ${win}</span></div>
${acts.map(([t, who, sk, ev, tone]) => `<div class="feed-action"><span class="team-dot" style="background:${t === 'MTY' ? H.color : A.color};width:8px;height:8px"></span><b>${who}</b> <span class="dim">${sk}</span> <span class="tone-${tone}" style="color:var(--tone);font-weight:600">${ev}</span></div>`).join('')}</div>`).join('');

const meters = [['Side-out', '62 %', '58 %'], ['Break-point', '41 %', '38 %'], ['Recepción positiva', '64 %', '55 %'], ['Eficacia de ataque', '+0.42', '+0.31'], ['Puntos directos', '36', '30'], ['Errores', '9', '12']];
const comparativa = `<div class="cmp">${meters.map(([n, a, b]) => `<div class="cmp-row"><span class="cmp-n">${n}</span><span class="cmp-v" style="color:${H.color}">${a}</span><span class="cmp-bar"><i style="width:${40 + (n.length % 5) * 6}%;background:${H.color}"></i><i style="width:${34 + (n.length % 4) * 6}%;background:${A.color}"></i></span><span class="cmp-v" style="color:${A.color}">${b}</span></div>`).join('')}</div>`;
const chart = `<svg viewBox="0 0 600 150" class="pchart"><line x1="0" y1="75" x2="600" y2="75" stroke="var(--border)"/><polyline fill="none" stroke="${H.color}" stroke-width="2.5" points="${Array.from({ length: 46 }, (_, i) => `${i * 13},${75 - Math.round(Math.sin(i / 3) * 14 + (i > 30 ? 10 : 0) - (i > 38 ? 18 : 0))}`).join(' ')}"/><text x="4" y="14" class="pchart-t">+5 MTY</text><text x="4" y="146" class="pchart-t">+5 AGU</text><text x="300" y="146" class="pchart-t">Set 1 · Set 2</text></svg>`;
const players = [['17 Sagnelli', 11, 1, 0, 0, 2, '50%', '0%', 0, 14, 9, 1, 0, '64%', '+0.57', 2, 1, 1], ['7 Ayala', 10, 1, 0, 0, 9, '67%', '22%', 1, 16, 8, 2, 1, '50%', '+0.31', 0, 3, 4], ['11 Miranda', 6, 1, 0, 0, 8, '63%', '25%', 0, 12, 5, 1, 1, '42%', '+0.25', 1, 2, 2], ['3 Alvarado', 6, 1, 1, 0, 0, '—', '—', 0, 8, 4, 0, 0, '50%', '+0.50', 2, 0, 0], ['5 Rodrigues', 3, 2, 0, 1, 1, '0%', '0%', 0, 10, 3, 2, 1, '30%', '+0.00', 0, 1, 4], ['9 Bernal', 0, 1, 0, 0, 0, '—', '—', 0, 1, 0, 0, 0, '0%', '+0.00', 0, 4, 0]];
const statsTable = (t) => `
<table class="table stats-table ptable"><thead><tr><th>Jugador</th><th>Pts</th><th colspan="3" class="gs">Saque</th><th colspan="4" class="gs">Recepción</th><th colspan="6" class="gs">Ataque</th><th class="gs">Blq</th><th>Def</th><th>Err</th></tr>
<tr class="sub"><th></th><th></th><th class="gs">Tot</th><th>Ace</th><th>Err</th><th class="gs">Tot</th><th>Pos%</th><th>Perf%</th><th>Err</th><th class="gs">Tot</th><th>Pto</th><th>Err</th><th>Blq</th><th>Pto%</th><th>Ef.</th><th class="gs">Pts</th><th></th><th></th></tr></thead>
<tbody>${players.map((r) => `<tr>${r.map((v, i) => `<td class="${[2, 5, 9, 15].includes(i) ? 'gs' : ''}" ${i === 1 ? 'style="font-weight:700"' : ''}>${v}</td>`).join('')}</tr>`).join('')}
<tr class="total"><td>Total ${t.short}</td><td>36</td><td class="gs">7</td><td>1</td><td>1</td><td class="gs">20</td><td>60%</td><td>20%</td><td>1</td><td class="gs">61</td><td>29</td><td>6</td><td>3</td><td>48%</td><td>+0.33</td><td class="gs">5</td><td>11</td><td>11</td></tr></tbody></table>`;
const camera = (big = true) => `
<div class="pcam ${big ? 'big' : ''}"><div class="pcam-scene"><span class="pcourt"></span></div>
  <div class="pbug"><div class="pbug-h">SET 2</div><div class="pbug-r"><i style="background:${H.color}"></i>MTY<span class="pbug-dot">●</span><b>1</b><em>11</em></div><div class="pbug-r"><i style="background:${A.color}"></i>AGU<span></span><b>0</b><em>10</em></div></div>
  <div class="pcam-badges"><span class="badge badge-live">● REC 42:18</span></div></div>
<div class="cam-tile-foot"><b>Celular 1</b><span class="faint num">720p · 30 fps · retraso ~90 ms · subido 812 MB</span><span class="spacer"></span><button class="btn btn-sm btn-danger">■ Detener</button><button class="btn btn-sm">Transmitir…</button></div>`;

const scoreBar = (extra = '') => `
<div class="panel pscore">
  <div class="pscore-team">${teamAbbr(H, 44)}<div><div class="pscore-name">${H.name}</div><div class="faint" style="font-size:13px">Rotación 2 · <b style="color:var(--text)">saca #17 Sagnelli</b></div></div><span class="serve-dot"></span><span class="pscore-pts">11</span></div>
  <div class="pscore-mid"><div class="faint pscore-set">SET 2</div><div class="pscore-sets num">1 – 0</div><div class="set-chips"><span>25-20</span></div></div>
  <div class="pscore-team away"><span class="pscore-pts">10</span><div style="text-align:right"><div class="pscore-name">${A.name}</div><div class="faint" style="font-size:13px">Rotación 3</div></div>${teamAbbr(A, 44)}</div>
  ${extra}
</div>`;
const headActions = `<div class="pactions"><span class="sync-badge sync-connected">Conectado</span><button class="btn btn-sm">Dispositivos <span class="pcount">2</span></button><button class="btn btn-sm">Avisos <span class="pcount warn">4</span></button><button class="btn btn-sm">Reporte</button><button class="btn btn-sm btn-tinted">Abrir controlador</button></div>`;
const pageHead = (sub) => `<div class="page-head" style="margin-bottom:12px"><div><div class="crumbs">Partidos › Centro de partido</div><h1 class="large-title" style="font-size:30px">Borregos Monterrey <span class="faint">–</span> Águilas Blancas</h1><p class="subtitle">Conferencia Nacional · Varonil · Arena Borregos, Monterrey</p></div><div class="spacer"></div>${sub}</div>`;
const panel = (title, body, right = '', cls = '') => `<div class="panel ${cls}"><div class="panel-head"><h2>${title}</h2><div class="spacer"></div>${right}</div><div class="panel-body">${body}</div></div>`;
const seg = (opts, on = 0) => `<div class="segmented">${opts.map((o, i) => `<button aria-pressed="${i === on}">${o}</button>`).join('')}</div>`;

const OPTIONS = {
  A: {
    title: 'P01 · Centro de partido · Opción A — «Cabina»: video + rotación/rallies, estadísticas a todo el ancho',
    body: () => `
${pageHead(headActions)}
${scoreBar()}
<div class="pa-row">
  <div>${panel(`Cámara ${mark(1)}`, camera(), seg(['Celular', 'Computador']))}</div>
  <div class="pcol">${panel(`Rotación y saque ${mark(2)}`, `${serverCard}<div class="ptwo">${rotPanel(H, rotH, 2, true)}${rotPanel(A, rotA, 3, false)}</div><div class="prow-btns"><button class="btn btn-sm">Cambio</button><button class="btn btn-sm">Líbero</button></div>`)}
    ${panel(`Rallies ${mark(3)}`, `<div class="pfeed">${feed(4)}</div>`, '<span class="faint num" style="font-size:13px">78 acciones</span>', 'flush')}</div>
</div>
${panel(`Estadísticas ${mark(4)}`, `<div class="pa-stats"><div><div class="lb-q-title">Comparativa</div>${comparativa}</div><div><div class="lb-q-title">Evolución del marcador</div>${chart}</div></div><div class="lb-q-title" style="margin-top:14px">Por jugador · ${seg(['MTY', 'AGU'])}</div>${statsTable(H)}`, seg(['Partido', 'Set 1', 'Set 2'], 0))}
<div class="plegend"><b>Cambios respecto a C03</b>
<span>${mark(1)} La <b>cámara</b> sube junto al marcador y ocupa 2/3 del ancho (sin video: aquí van Comparativa y Evolución).</span>
<span>${mark(2)} <b>Rotación y saque</b> a la derecha con las dos rotaciones juntas; <b>Cambio</b> y <b>Líbero</b> como botones dentro de la tarjeta.</span>
<span>${mark(3)} <b>Rallies</b> bajo la rotación (últimos rallies, desplazable).</span>
<span>${mark(4)} <b>Estadísticas a todo el ancho</b>: tabla por jugador completa (18 columnas, sin cortes), selector MTY/AGU.</span>
<span>Arriba, en una sola fila: <b>Dispositivos</b> (QR en panel lateral al tocar), <b>Avisos</b> (contador; ya no ocupan columna), Reporte y Controlador.</span></div>`,
  },
  B: {
    title: 'P02 · Centro de partido · Opción B — Pestañas: «En vivo», «Estadísticas», «Video y transmisión», «Dispositivos»',
    body: () => `
${pageHead('<div class="pactions"><span class="sync-badge sync-connected">Conectado</span><button class="btn btn-sm">Reporte</button><button class="btn btn-sm btn-tinted">Abrir controlador</button></div>')}
${scoreBar()}
<div class="ptabs tabs"><button class="tab active">En vivo ${mark(1)}</button><button class="tab">Estadísticas</button><button class="tab">Video y transmisión <span class="badge badge-live" style="height:18px">REC</span></button><button class="tab">Dispositivos <span class="pcount">2</span></button><button class="tab">Avisos <span class="pcount warn">4</span></button></div>
<div class="pb-row">
  <div class="pcol">${panel(`Rotación y saque ${mark(2)}`, `${serverCard}${rotPanel(H, rotH, 2, true)}${rotPanel(A, rotA, 3, false)}<div class="prow-btns"><button class="btn btn-sm">Cambio</button><button class="btn btn-sm">Líbero</button></div>`)}</div>
  <div class="pcol">${panel(`Resumen ${mark(3)}`, `<div class="lb-q-title">Evolución del marcador</div>${chart}<div class="lb-q-title" style="margin-top:10px">Comparativa</div>${comparativa}`, seg(['Partido', 'Set 2'], 1))}
    ${panel('Cámara (miniatura)', camera(false), '<a class="link" href="#">Abrir pestaña ›</a>')}</div>
  <div class="pcol">${panel(`Rallies ${mark(4)}`, `<div class="pfeed tall">${feed()}</div>`, '<span class="faint num" style="font-size:13px">78 acciones</span>', 'flush')}</div>
</div>
<div class="plegend"><b>Cambios respecto a C03</b>
<span>${mark(1)} La pantalla se divide en <b>pestañas</b>: cada una ocupa todo el ancho. «En vivo» es lo que se mira durante el set; «Estadísticas» tiene las tablas completas; «Video y transmisión» el estudio actual; «Dispositivos» el QR; «Avisos» con contador.</span>
<span>${mark(2)} <b>Rotación y saque</b> a la izquierda, ancho suficiente (sin nombres cortados).</span>
<span>${mark(3)} En el centro, <b>Evolución + Comparativa</b> del set y una miniatura de la cámara.</span>
<span>${mark(4)} <b>Rallies</b> a la derecha, a toda la altura.</span>
<span>Ventaja: nada compite por espacio. Desventaja: hay que cambiar de pestaña para ver video y tablas a la vez.</span></div>`,
  },
  C: {
    title: 'P03 · Centro de partido · Opción C — Espacio de trabajo + panel lateral plegable',
    body: () => `
<div class="pc-wrap"><div class="pc-main">
${pageHead('<div class="pactions"><span class="sync-badge sync-connected">Conectado</span><button class="btn btn-sm">Reporte</button><button class="btn btn-sm btn-tinted">Abrir controlador</button></div>')}
<div class="panel pc-score">${scoreBar().replace('class="panel pscore"', 'class="pscore inner"')}
  <div class="pc-server">${mark(1)}${serverCard}</div>
  <div class="pc-rots ptwo">${rotPanel(H, rotH, 2, true)}${rotPanel(A, rotA, 3, false)}</div></div>
${panel(`Cámara ${mark(2)}`, camera(), seg(['Celular', 'Computador']))}
</div>
<aside class="pc-side">${mark(4)}<div class="pc-side-head">${seg(['Rallies', 'Dispositivos', 'Cambio', 'Avisos 4'])}<button class="btn btn-sm btn-ghost" title="Plegar">⟩</button></div><div class="pfeed tall">${feed()}</div></aside></div>
<div style="margin-top:16px">${panel(`Estadísticas ${mark(3)}`, `<div class="pa-stats"><div>${comparativa}</div><div>${chart}</div></div>${statsTable(H)}`, seg(['Partido', 'Set 1', 'Set 2'], 0))}</div>
<div class="plegend"><b>Cambios respecto a C03</b>
<span>${mark(1)} El <b>marcador incluye la rotación y el sacador</b> de ambos equipos: lo más consultado, junto y arriba.</span>
<span>${mark(2)} <b>Cámara</b> grande en el área principal.</span>
<span>${mark(3)} <b>Estadísticas</b> completas debajo, a todo el ancho de la página.</span>
<span>${mark(4)} <b>Panel lateral plegable</b> (derecha, ~380 px) con selector: Rallies · Dispositivos (QR) · Cambio · Avisos. Se pliega con «⟩» para dar todo el ancho al video y las estadísticas.</span></div>`,
  },
};

const o = OPTIONS[OPT];
document.title = o.title;
document.getElementById('root').innerHTML = `<div class="ptitle">${o.title}<span>Prototipo — no es la app · contenido real de un partido en curso</span></div>
<div class="shell proto">${sidebar}<div class="main">${topbar}<div class="page" style="max-width:1760px">${o.body()}</div></div></div>`;
