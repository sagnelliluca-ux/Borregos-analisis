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

// ───────── Option C, chosen by the user: responsive versions and the other states ─────────
const qr = (px = 168) => {
  const n = 25, c = px / n; let x = 987654, r = '';
  const inF = (i, j) => (i < 8 && j < 8) || (i < 8 && j > n - 9) || (i > n - 9 && j < 8);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { x = (x * 48271) % 2147483647; if (!inF(i, j) && x % 3 === 0) r += `<rect x="${j * c}" y="${i * c}" width="${c}" height="${c}"/>`; }
  const f = (i, j) => `<rect x="${(j + 0.5) * c}" y="${(i + 0.5) * c}" width="${6 * c}" height="${6 * c}" fill="none" stroke="#111" stroke-width="${c}"/><rect x="${(j + 2) * c}" y="${(i + 2) * c}" width="${3 * c}" height="${3 * c}"/>`;
  return `<div class="qr-box" style="max-width:${px + 24}px"><svg viewBox="0 0 ${px} ${px}" fill="#111">${r}${f(0, 0)}${f(0, n - 7)}${f(n - 7, 0)}</svg></div>`;
};
const sw = (on) => `<span class="switch"><input type="checkbox" ${on ? 'checked' : ''}/><span></span></span>`;
const sideTabs = (on, fold = true) => `<div class="pc-side-head">${seg(["Rallies", "Dispositivos", "Cambio", "Avisos 4"], on)}${fold ? `<button class="btn btn-sm btn-ghost" title="Plegar">⟩</button>` : ""}</div>`;
const scoreBlock = () => `<div class="panel pc-score">${scoreBar().replace('class="panel pscore"', 'class="pscore inner"')}
  <div class="pc-server">${serverCard}</div>
  <div class="pc-rots ptwo">${rotPanel(H, rotH, 2, true)}${rotPanel(A, rotA, 3, false)}</div></div>`;
const statsPanel = (n) => panel(`Estadísticas${n ? ' ' + mark(n) : ''}`, `<div class="pa-stats"><div>${comparativa}</div><div>${chart}</div></div>${statsTable(H)}`, `<span class="faint" style="font-size:13px">Por jugador</span>${seg(['MTY', 'AGU'])}${seg(['Partido', 'Set 1', 'Set 2'], 0)}`);
const devicesPane = `<div class="pdev">
  <div class="faint" style="font-size:13px;font-weight:600">¿Qué vas a conectar?</div>
  ${seg(['Controlador (scouting)', 'Cámara (video)'])}
  ${qr(150)}
  <div style="text-align:center"><div class="faint" style="font-size:13px">o entra a <b class="num">192.168.1.20:4000/join</b> con el código</div><div class="pcode num">225528</div></div>
  <div class="faint" style="font-size:12px;text-align:center">El mismo QR sirve para los dos: arriba eliges qué será el dispositivo.</div>
  <div><div class="lb-q-title" style="margin:6px 0 2px">Conectados (2)</div>
    <div class="device-row"><span class="team-dot" style="background:var(--success);width:8px;height:8px"></span><b>iPad de Analista</b><span class="spacer"></span><span class="faint">Controlador</span></div>
    <div class="device-row"><span class="team-dot" style="background:var(--success);width:8px;height:8px"></span><b>Celular 1</b><span class="spacer"></span><span class="faint">Cámara · 720p</span></div></div>
  <button class="btn btn-sm btn-ghost" style="color:var(--danger);align-self:center">Cerrar sesión compartida</button></div>`;
const court = () => {
  const P = [[55, 92, 5, 'Rodrigues', 'O'], [150, 92, 3, 'Alvarado', 'C1'], [245, 92, 11, 'Miranda', 'R1'], [55, 215, 7, 'Ayala', 'R2'], [150, 215, 17, 'Sagnelli', 'C2'], [245, 215, 9, 'Bernal', 'COL']];
  const ln = (a, b, col) => `<line x1="${P[a][0]}" y1="${P[a][1]}" x2="${P[b][0]}" y2="${P[b][1]}" stroke="${col}" stroke-width="3"/>`;
  return `<svg viewBox="0 0 300 290" style="width:100%;border-radius:14px;background:var(--court)"><rect x="12" y="22" width="276" height="256" fill="none" stroke="rgba(255,255,255,.85)" stroke-width="2"/><line x1="12" y1="22" x2="288" y2="22" stroke="#fff" stroke-width="5"/><text x="150" y="15" fill="#fff" font-size="10" font-weight="700" text-anchor="middle" letter-spacing="2">RED</text><line x1="12" y1="140" x2="288" y2="140" stroke="rgba(255,255,255,.4)"/>
  ${ln(0, 5, '#f5b301')}${ln(2, 3, '#22c55e')}${ln(1, 4, '#f97316')}
  ${P.map(([x, y, n, who, r]) => `<circle cx="${x}" cy="${y}" r="25" fill="#2563eb" stroke="${r === 'COL' || r === 'O' ? '#f5b301' : r[0] === 'R' ? '#22c55e' : '#f97316'}" stroke-width="3"/><text x="${x}" y="${y + 7}" fill="#fff" font-size="21" font-weight="800" text-anchor="middle">${n}</text><text x="${x}" y="${y + 41}" fill="#fff" font-size="11" text-anchor="middle">${who}</text>`).join('')}</svg>
  <div class="lb-legend"><span><i style="background:#f5b301"></i>Colocador-Opuesto</span><span><i style="background:#22c55e"></i>Receptores</span><span><i style="background:#f97316"></i>Centrales</span></div>`;
};
const lineupBuilder = `<div class="lb-grid"><div class="lb-court">${court()}</div><div class="lb-side">
  <div class="lb-q"><div class="lb-q-title">1 · ¿Quién es el colocador?</div><div class="lb-field on"><span class="lb-field-v">#9 Bernal</span></div></div>
  <div class="lb-q"><div class="lb-q-title">2 · ¿En qué posición empieza el colocador?</div><div class="lb-slots">${['P4', 'P3', 'P2', 'P5', 'P6', 'P1'].map((p) => `<button class="lb-slot-btn ${p === 'P1' ? 'on' : ''}">${p}</button>`).join('')}</div></div>
  <div class="lb-q"><div class="lb-q-title">3 · ¿En qué diagonal van los receptores?</div><div class="lb-pairs"><button class="lb-pair on"><b>Receptores P2-P5</b><span>Centrales P3-P6</span></button><button class="lb-pair"><b>Receptores P3-P6</b><span>Centrales P2-P5</span></button></div></div>
  <div class="lb-q"><div class="lb-q-title">4 · Asigna opuesto, receptores, centrales y líberos</div><div class="lb-fields">${[['Opuesto · P4', '#5 Rodrigues'], ['Receptor 1 · P2', '#11 Miranda'], ['Receptor 2 · P5', '#7 Ayala'], ['Central 1 · P3', '#3 Alvarado'], ['Central 2 · P6', '#17 Sagnelli'], ['Líberos (máx. 2)', '#16']].map(([k, v]) => `<div class="lb-field"><span class="lb-field-k">${k}</span><span class="lb-field-v">${v}</span></div>`).join('')}</div></div>
  <div class="alert" style="background:color-mix(in srgb,var(--success) 12%,transparent);color:var(--success);padding:10px 12px;border-radius:12px;font-size:14px">Alineación válida: 6 titulares, diagonales correctas.</div>
</div></div>`;
const prepSide = `<div class="pprep">
  <div class="pprep-h"><b>Preparar set 3</b><span class="faint" style="font-size:13px">4 pasos</span></div>
  <div class="pstep"><div class="lb-q-title">1 · Alineaciones</div>
    <div class="pteam on">${teamAbbr(H, 24)}<b>Borregos Monterrey</b><span class="spacer"></span><span style="color:var(--success);font-weight:600;font-size:13px">Lista ✓</span></div>
    <div class="pteam">${teamAbbr(A, 24)}<b>Águilas Blancas</b><span class="spacer"></span><span style="color:var(--warning);font-weight:600;font-size:13px">Incompleta</span></div></div>
  <div class="pstep"><div class="lb-q-title">2 · Video del partido (opcional)</div>
    <div class="pchoices">${[['Sin video', 'Solo scouting'], ['Celular', 'Cámara por Wi-Fi (QR)'], ['Cámara del computador', 'Webcam USB o capturadora HDMI']].map(([b, s], i) => `<button class="media-choice ${i === 1 ? 'on' : ''}"><b>${b}</b><span>${s}</span></button>`).join('')}</div>
    <div class="prow"><span>Transmitir en vivo<br><span class="faint" style="font-size:12px">YouTube, Facebook… (se configura en «Transmitir…»)</span></span>${sw(false)}</div></div>
  <div class="pstep"><div class="lb-q-title">3 · Direcciones en el controlador</div>
    <div class="prow"><span>Dirección del saque</span>${sw(true)}</div><div class="prow"><span>Dirección del remate</span>${sw(false)}</div></div>
  <div class="pstep"><div class="lb-q-title">4 · ¿Quién saca primero?</div><div class="lb-pairs"><button class="lb-pair on" style="min-height:48px"><b style="color:var(--text)">MTY saca</b></button><button class="lb-pair" style="min-height:48px"><b style="color:var(--text)">AGU saca</b></button></div></div>
  <button class="btn btn-primary" style="width:100%;min-height:52px;font-size:16px" disabled>Confirmar e iniciar set 3</button>
  <div class="faint" style="font-size:12px;text-align:center">Falta: AGU · elegir al colocador</div></div>`;

Object.assign(OPTIONS, {
  D: {
    title: 'P04 · Opción C en iPad (1180 px, horizontal)',
    body: () => `
${pageHead('<div class="pactions"><span class="sync-badge sync-connected">Conectado</span><button class="btn btn-sm">Reporte</button><button class="btn btn-sm btn-tinted">Abrir controlador</button></div>')}
<div class="pmark-anchor">${mark(1)}</div>${scoreBlock()}
<div class="pd-row">${panel(`Cámara ${mark(2)}`, camera(), seg(['Celular', 'Computador']))}
<aside class="pc-side static">${mark(3)}${sideTabs(0, false)}<div class="pfeed">${feed()}</div></aside></div>
<div style="margin-top:16px">${statsPanel(4)}</div>
<div class="plegend"><b>Opción C adaptada al iPad</b>
<span>${mark(1)} Igual que en la computadora: marcador, sacador y las dos rotaciones juntos arriba.</span>
<span>${mark(2)} ${mark(3)} No hay ancho para un panel a toda la altura: el <b>panel lateral se pone al lado de la cámara</b> (mismo selector Rallies · Dispositivos · Cambio · Avisos).</span>
<span>${mark(4)} Estadísticas a todo el ancho; la tabla cabe completa.</span>
<span>iPad vertical (820 px): el panel pasa debajo de la cámara.</span></div>`,
  },
  E: {
    title: 'P05 · Opción C en celular (390 px)',
    phone: true,
    body: () => `
<div class="crumbs">Partidos › Centro de partido</div><h1 class="large-title" style="font-size:22px;margin:2px 0">MTY <span class="faint">–</span> AGU</h1><p class="subtitle" style="font-size:13px;margin:0 0 10px">Conferencia Nacional · Arena Borregos</p>
<div class="pactions" style="margin-bottom:12px"><span class="sync-badge sync-connected">Conectado</span><span class="spacer" style="flex:1"></span><button class="btn btn-sm">Reporte</button><button class="btn btn-sm btn-tinted">Controlador</button></div>
<div class="pmark-anchor">${mark(1)}</div>
<div class="panel ph-score">${teamAbbr(H, 32)}<span class="pscore-pts">11</span><div class="pscore-mid"><div class="faint pscore-set">SET 2</div><div class="num" style="font-weight:700;color:var(--text-dim)">1 – 0</div></div><span class="pscore-pts">10</span>${teamAbbr(A, 32)}</div>
${serverCard}
<div class="ptwo" style="margin:10px 0 14px">${rotPanel(H, rotH, 2, true)}${rotPanel(A, rotA, 3, false)}</div>
<div class="ph-tabs">${mark(2)}${seg(['Rallies', 'Video', 'Estadísticas', 'Más ▾'])}</div>
<div class="panel flush"><div class="panel-body"><div class="pfeed" style="max-height:none">${feed().split('<div class="feed-rally">').slice(0, 4).join('<div class="feed-rally">')}</div></div></div>
<div class="plegend"><b>Opción C en celular</b>
<span>${mark(1)} Arriba lo del set: marcador compacto, quién saca y las dos rotaciones (pequeñas, lado a lado).</span>
<span>${mark(2)} El panel lateral se convierte en una <b>barra fija</b>: Rallies · Video · Estadísticas · Más (Dispositivos, Cambio, Avisos). Se queda arriba al desplazarse.</span></div>`,
  },
  F: {
    title: 'P06 · Opción C · entre sets (preparar el set)',
    body: () => `
<div class="pc-wrap"><div class="pc-main">
${pageHead('<div class="pactions"><span class="sync-badge sync-connected">Conectado</span><button class="btn btn-sm">Reporte</button><button class="btn btn-sm btn-tinted">Abrir controlador</button></div>')}
<div class="panel pscore" style="margin:0"><div class="pscore-team">${teamAbbr(H, 40)}<div class="pscore-name">Borregos Monterrey</div><span class="pscore-pts" style="font-size:44px;margin-left:auto">0</span></div><div class="pscore-mid"><div class="faint pscore-set">SET 3 · POR EMPEZAR</div><div class="pscore-sets num">2 – 0</div><div class="set-chips"><span>25-20</span><span>25-23</span></div></div><div class="pscore-team away"><span class="pscore-pts" style="font-size:44px;margin-right:auto">0</span><div class="pscore-name">Águilas Blancas</div>${teamAbbr(A, 40)}</div></div>
${panel(`Alineación inicial · Borregos Monterrey ${mark(1)}`, `<div class="lb-team-tabs" style="margin-bottom:4px"><button class="lb-pair on" style="min-height:44px;flex-direction:row;align-items:center;gap:8px">${teamAbbr(H, 22)}<b style="color:var(--text)">MTY</b><span style="color:var(--success);margin-left:auto">Lista ✓</span></button><button class="lb-pair" style="min-height:44px;flex-direction:row;align-items:center;gap:8px">${teamAbbr(A, 22)}<b style="color:var(--text)">AGU</b><span style="margin-left:auto">Incompleta</span></button></div><div>${seg(['Sistema 5-1', 'Avanzado (libre)', 'Sin alineación'])}</div>${lineupBuilder}`)}
</div>
<aside class="pc-side">${mark(2)}${prepSide}</aside></div>
<div style="margin-top:16px">${statsPanel(3)}</div>
<div class="plegend"><b>Entre sets (hoy la preparación ocupa pantalla y media, C04)</b>
<span>${mark(1)} El área principal muestra el <b>constructor de alineación</b> (el mismo de hoy, sin cambios) en lugar de la cámara.</span>
<span>${mark(2)} El panel lateral se convierte en <b>«Preparar set 3»</b>: alineaciones listas o no, video, direcciones y quién saca, con el botón <b>Confirmar</b> siempre visible. Al confirmar vuelve a Rallies y aparece la cámara.</span>
<span>${mark(3)} Las estadísticas del partido siguen debajo.</span>
<span>Mismos controles y mismas reglas que hoy; solo cambia dónde están.</span></div>`,
  },
  G: {
    title: 'P07 · Opción C · sin video y panel «Dispositivos» abierto',
    body: () => `
<div class="pc-wrap"><div class="pc-main">
${pageHead('<div class="pactions"><span class="sync-badge sync-connected">Conectado</span><button class="btn btn-sm">Reporte</button><button class="btn btn-sm btn-tinted">Abrir controlador</button></div>')}
${scoreBlock()}
<div class="panel pnovid">${mark(1)}<span class="faint">Sin video en este set (solo scouting).</span><span class="spacer" style="flex:1"></span><button class="btn btn-sm">+ Agregar cámara</button></div>
${panel(`Resumen del set ${mark(2)}`, `<div class="pa-stats one"><div>${comparativa}</div><div>${chart}</div></div>`, seg(['Partido', 'Set 1', 'Set 2'], 2))}
</div>
<aside class="pc-side">${mark(3)}${sideTabs(1)}${devicesPane}</aside></div>
<div style="margin-top:16px">${panel(`Estadísticas por jugador ${mark(4)}`, statsTable(H), seg(['MTY', 'AGU']))}</div>
<div class="plegend"><b>Sin cámara + un solo QR</b>
<span>${mark(1)} Si el set va sin video, la cámara se reduce a una línea con «Agregar cámara» (abre Dispositivos → Cámara).</span>
<span>${mark(2)} Ese espacio lo usan Comparativa y Evolución.</span>
<span>${mark(3)} <b>Un solo QR</b> para todo: eliges si el dispositivo es controlador o cámara; abajo la lista de conectados. Se acaban los dos QR a la vez.</span>
<span>${mark(4)} La tabla por jugador queda a todo el ancho.</span></div>`,
  },
});

const o = OPTIONS[OPT];
document.title = o.title;
document.getElementById('root').innerHTML = `<div class="ptitle">${o.title}<span>Prototipo — no es la app · contenido real de un partido en curso</span></div>
<div class="shell proto ${o.phone ? 'phone' : ''}">${sidebar}<div class="main">${o.phone ? '' : topbar}<div class="page" style="max-width:1760px">${o.body()}</div></div></div>`;
