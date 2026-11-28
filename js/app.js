/* ==========================================================================
   Room Bomb – app
   Setup → deal (QR or on this phone, per player) → rooms → rounds with timer,
   announcements and Home Assistant lights → reveal and result.
   No server: a player's role travels inside the QR link (#c=…).
   ========================================================================== */
(function () {
  'use strict';
  const RR = window.RB_ROLES, HA = window.RB_HA;
  const $app = document.getElementById('app');
  const QR_LIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@2.0.4/dist/qrcode.js';
  const QR_KEY = 'RoomBomb';

  /* ---------- storage ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  };
  const DEF = { n: 10, useNames: false, names: [], preset: 'docs', specials: ['doctor', 'engineer'], bury: false, five: false,
    roomA: 'Raum A', roomB: 'Raum B', phoneVoice: true, beeps: true };
  const setup = Object.assign({}, DEF, store.get('rb.setup', {}));
  let game = store.get('rb.game', null);
  const saveSetup = () => store.set('rb.setup', setup);
  const saveGame = () => store.set('rb.game', game);

  let view = 'home';
  let ui = { cat: null, haFilter: { lA: '', sA: '', lB: '', sB: '' }, sheet: null, hold: false, coverOpen: false };
  if (location.hash.startsWith('#c=')) view = 'card';
  else if (game && game.view) view = game.view;

  /* ---------- helpers ---------- */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const toast = msg => { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 2200); };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const minWord = m => ({ 1: 'eine Minute', 2: 'zwei Minuten', 3: 'drei Minuten', 4: 'vier Minuten', 5: 'fünf Minuten' }[m] || m + ' Minuten');
  const numWord = n => ({ 1: 'eine', 2: 'zwei', 3: 'drei', 4: 'vier', 5: 'fünf' }[n] || n);
  const teamCls = t => 't-' + t;

  function playerName(i) { return setup.useNames && game && game.names[i] ? game.names[i] : `Karte ${i + 1}`; }
  const extraCards = () => (setup.bury ? 1 : 0) + (setup.specials.includes('drunk') ? 1 : 0);
  const deckNow = () => RR.fill(setup.specials, setup.n + extraCards(), setup.n);

  /* ---------- sound + phone voice ---------- */
  let actx = null;
  function beep(freq, ms, vol) {
    if (!setup.beeps) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = freq || 880; o.type = 'sine';
      g.gain.value = vol || 0.15; o.connect(g); g.connect(actx.destination);
      o.start(); g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + (ms || 150) / 1000);
      o.stop(actx.currentTime + (ms || 150) / 1000 + 0.02);
    } catch (e) { /* ignore */ }
  }
  function boom() { beep(90, 900, 0.5); setTimeout(() => beep(60, 1200, 0.4), 120); }
  function phoneSay(text) {
    if (!setup.phoneVoice || !('speechSynthesis' in window)) return;
    try { const u = new SpeechSynthesisUtterance(text); u.lang = 'de-DE'; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) { /* ignore */ }
  }
  /** Announcement: room speakers via HA if set up, otherwise on this phone. Always shown as banner. */
  function announce(text, which) {
    const shown = document.getElementById('announce');
    if (shown) { shown.textContent = '📣 ' + text; shown.classList.remove('pop'); void shown.offsetWidth; shown.classList.add('pop'); }
    if (game) { game.lastSay = text; saveGame(); }
    if (HA.hasSpeakers()) HA.say(text, which); else phoneSay(text);
  }

  /* ---------- keep the host screen on during the game ---------- */
  let wake = null;
  async function keepAwake(on) {
    try {
      if (on && !wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
      if (!on && wake) { await wake.release(); wake = null; }
    } catch (e) { /* not supported or denied */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && game && game.view === 'game') keepAwake(true); });

  /* ---------- QR link encoding ---------- */
  function b64(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj)).map((b, i) => b ^ QR_KEY.charCodeAt(i % QR_KEY.length));
    let bin = ''; bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64(s) {
    try {
      const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
      const bytes = Uint8Array.from(bin, (c, i) => c.charCodeAt(0) ^ QR_KEY.charCodeAt(i % QR_KEY.length));
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) { return null; }
  }
  const codeOf = key => { const p = RR.parse(key); return p.role.c + (p.side ? p.side[0] : ''); };
  function fromCode(code) {
    const r = RR.byCode[code.slice(0, 2)]; if (!r) return null;
    const side = code[2] === 'b' ? 'blue' : code[2] === 'r' ? 'red' : null;
    return RR.parse(RR.keyOf(r.id, side));
  }
  function cardLink(i) {
    const key = game.cards[i];
    const uniq = [...new Set(game.deck.map(codeOf))];
    const o = { k: codeOf(key), n: game.n, d: uniq, b: game.bury ? 1 : 0, f: game.five ? 1 : 0, g: game.id };
    if (setup.useNames && game.names[i]) o.nm = game.names[i];
    return location.origin + location.pathname + '#c=' + b64(o);
  }
  function loadScript(src) {
    return new Promise((res, rej) => {
      if ([...document.scripts].some(s => s.src === src)) return res();
      const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s);
    });
  }
  async function drawQr(url) {
    const box = document.getElementById('qrBox'); if (!box) return;
    try {
      await loadScript(QR_LIB);
      const qr = window.qrcode(0, 'L'); qr.addData(url); qr.make();
      box.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    } catch (e) { box.innerHTML = '<p class="small">QR-Code konnte nicht geladen werden (Internet?). Nutzt „Hier ansehen“.</p>'; }
  }

  /* ---------- shared rule texts (adapted to player count) ---------- */
  function rulesBlock(n, five, inGameKeys, opts) {
    const rounds = RR.rounds(n, five);
    const colour = n >= 11;
    const ids = (inGameKeys || []).map(k => RR.parse(k).role.id);
    const extras = [];
    if (ids.includes('doctor')) extras.push('<li><b>Ärztin:</b> Der Präsident muss bis zum Ende mit der Ärztin Karten getauscht haben, sonst verliert Blau.</li>');
    if (ids.includes('engineer')) extras.push('<li><b>Ingenieur:</b> Der Bomber muss bis zum Ende mit dem Ingenieur Karten getauscht haben, sonst verliert Rot.</li>');
    if (ids.includes('drunk')) extras.push('<li><b>Betrunken:</b> In der Mitte liegt eine verdeckte „Nüchtern“-Karte. Der Betrunkene tauscht sie zu Beginn der letzten Runde heimlich ein.</li>');
    return `
      <div class="panel">
        <h3>🏁 Wer gewinnt?</h3>
        <div class="win2">
          <div class="win-b"><b>🔵 Blau</b><span>Präsident und Bomber sind am Ende in <u>verschiedenen</u> Räumen.</span></div>
          <div class="win-r"><b>🔴 Rot</b><span>Präsident und Bomber sind am Ende im <u>selben</u> Raum. 💥</span></div>
        </div>
        ${extras.length ? `<ul class="tight">${extras.join('')}</ul>` : ''}
      </div>
      <div class="panel">
        <h3>⏱️ Euer Spiel: ${n} Leute, ${rounds.length} Runden</h3>
        <div class="rounds">${rounds.map((r, i) => `<div><b>Runde ${i + 1}</b><span>${r[0]} Min.</span><small>${plural(r[1], 'Geisel', 'Geiseln')} pro Raum</small></div>`).join('')}</div>
      </div>
      <div class="panel">
        <h3>🔁 So läuft's</h3>
        <ol class="steps">
          <li>Ihr werdet zufällig auf <b>zwei Räume</b> verteilt. Aussuchen ist verboten.</li>
          <li>In jedem Raum zeigt jemand auf eine andere Person: „Du bist Anführer!“ Sie bekommt die Anführer-Karte.</li>
          <li>Der Timer läuft: <b>reden, lügen, Karten zeigen</b>. Kein Kontakt zum anderen Raum.</li>
          <li>Anführer stürzen: Hand hoch und auf den Wunsch-Anführer zeigen. Sobald mehr als die Hälfte auf dieselbe Person zeigt, wechselt die Anführer-Karte. Freiwillig abgeben geht auch.</li>
          <li>Zeit um: Jeder Anführer sagt laut, wer Geisel ist (nie sich selbst, danach nicht änderbar). Die Anführer treffen sich kurz in der Mitte, dann wechseln die Geiseln gleichzeitig den Raum.</li>
          <li>Nach dem letzten Tausch decken alle ihre Karte auf.</li>
        </ol>
      </div>
      <div class="panel">
        <h3>🃏 Karten zeigen</h3>
        <ul class="tight">
          <li><b>Card Share:</b> Zwei Leute zeigen sich gegenseitig heimlich die ganze Karte. Immer beide.</li>
          ${colour ? '<li><b>Color Share:</b> Ihr seid 11+, also dürft ihr auch nur die Teamfarbe zeigen.</li>' : '<li>Ihr seid höchstens 10: <b>nur die ganze Karte</b> zeigen, nie nur die Farbe.</li>'}
          <li>Öffentlich allen zeigen geht auch. Niemand muss. Karten tauschen ist verboten (außer eine Rolle erlaubt es).</li>
          <li>Lügen ist erlaubt, außer deine Rolle sagt etwas anderes.</li>
        </ul>
      </div>`;
  }
  function roleRow(p, open) {
    return `<details class="rrow" ${open ? 'open' : ''}><summary><span class="ri ${teamCls(p.team)}">${p.role.icon}</span><span class="rn">${esc(p.role.name)}</span><span class="rt">${RR.TEAM_EMO[p.team]} ${RR.TEAM_NAME[p.team]}</span></summary>
      <p><b>Ziel:</b> ${esc(RR.goalOf(p))}</p><p><b>So spielst du:</b> ${esc(p.role.how)}</p></details>`;
  }

  /* ---------- card visual ---------- */
  function cardHtml(p, name) {
    return `<div class="rcard ${teamCls(p.team)}">
      <div class="rc-top"><span>${RR.TEAM_EMO[p.team]} ${p.team === 'purple' ? '????' : 'Team ' + RR.TEAM_NAME[p.team]}</span>${name ? `<span>${esc(name)}</span>` : ''}</div>
      <div class="rc-icon">${p.role.icon}</div>
      <div class="rc-you">Du bist</div>
      <div class="rc-name">${esc(p.role.name)}</div>
      <div class="rc-goal">${esc(RR.goalOf(p))}</div>
    </div>`;
  }

  /* =======================================================================
     VIEWS
     ======================================================================= */
  function render() {
    document.body.className = 'v-' + view;
    let html = '';
    if (view === 'home') html = vHome();
    else if (view === 'roles') html = vRoles();
    else if (view === 'ha') html = vHa();
    else if (view === 'deal') html = vDeal();
    else if (view === 'rooms') html = vRooms();
    else if (view === 'game') html = vGame();
    else if (view === 'end') html = vEnd();
    else if (view === 'card') html = vCard();
    else if (view === 'rules') html = vRules();
    $app.innerHTML = html;
    after();
  }

  function logo(small) {
    return `<div class="logo ${small ? 'sm' : ''}"><div class="bomb"><span class="fuse"></span><span class="spark"></span></div><div><div class="lt">ROOM BOMB</div>${small ? '' : '<div class="ls">Zwei Räume. Eine Bombe. Niemand ist sicher.</div>'}</div></div>`;
  }

  function vHome() {
    const deck = deckNow();
    const warn = RR.check(deck, setup.n, setup.bury);
    const cnt = t => deck.filter(k => RR.parse(k).team === t).length;
    const b = cnt('blue'), r = cnt('red'), g = deck.length - b - r;
    const grouped = {};
    deck.forEach(k => { grouped[k] = (grouped[k] || 0) + 1; });
    const haOn = HA.state.status === 'on';
    const nameRows = setup.useNames ? Array.from({ length: setup.n }, (_, i) =>
      `<input class="name-in" data-name="${i}" placeholder="Spieler ${i + 1}" value="${esc(setup.names[i] || '')}" maxlength="18">`).join('') : '';
    return `<div class="screen">
      ${logo()}
      <div class="panel">
        <div class="row between"><h3>👥 Wie viele seid ihr?</h3>
          <div class="stepper big"><button data-act="n" data-d="-1">−</button><b>${setup.n}</b><button data-act="n" data-d="1">+</button></div></div>
        <label class="switch"><input type="checkbox" data-set="useNames" ${setup.useNames ? 'checked' : ''}><span></span>Mit Namen <small>(optional – ohne Namen ist die Reihenfolge egal)</small></label>
        ${setup.useNames ? `<div class="names">${nameRows}</div>` : ''}
      </div>

      <div class="panel">
        <h3>⚡ Schnellauswahl</h3>
        <div class="presets">${RR.PRESETS.map(p => `<button class="preset ${setup.preset === p.id ? 'on' : ''}" data-act="preset" data-id="${p.id}"><span class="pi">${p.icon}</span><b>${p.name}</b><small>${p.desc}</small></button>`).join('')}</div>
      </div>

      <div class="panel">
        <div class="row between"><h3>🃏 Rollen im Spiel <small class="muted">(${deck.length} Karten)</small></h3><button class="btn sm" data-act="go" data-v="roles">Anpassen</button></div>
        <div class="bal"><span class="bb" style="flex:${b}">${b} Blau</span>${g ? `<span class="bg" style="flex:${g}">${g}</span>` : ''}<span class="br" style="flex:${r}">${r} Rot</span></div>
        <div class="chips">${Object.entries(grouped).map(([k, c]) => { const p = RR.parse(k); return `<span class="chip ${teamCls(p.team)}">${p.role.icon} ${esc(p.role.name)}${c > 1 ? ' ×' + c : ''}</span>`; }).join('')}</div>
        ${warn.length ? `<div class="warn">${warn.map(w => '⚠️ ' + esc(w)).join('<br>')}</div>` : ''}
        <div class="opts">
          <label class="switch"><input type="checkbox" data-set="bury" ${setup.bury ? 'checked' : ''}><span></span>Eine Karte vergraben <small>(geheim, keiner hat sie)</small></label>
          ${setup.n > 10 ? `<label class="switch"><input type="checkbox" data-set="five" ${setup.five ? 'checked' : ''}><span></span>5 Runden statt 3</label>` : ''}
        </div>
      </div>

      <div class="panel">
        <div class="row between"><h3>🏠 Räume, Licht & Ansagen</h3><button class="btn sm" data-act="go" data-v="ha">${haOn ? 'Einstellen' : 'Home Assistant'}</button></div>
        <div class="row gap"><input class="in" data-set="roomA" value="${esc(setup.roomA)}" maxlength="18"><input class="in" data-set="roomB" value="${esc(setup.roomB)}" maxlength="18"></div>
        <p class="small muted">${haOn ? `✅ Home Assistant verbunden · ${HA.state.rooms.A.lights.length + HA.state.rooms.B.lights.length} Lichter · ${HA.state.rooms.A.speakers.length + HA.state.rooms.B.speakers.length} Lautsprecher` : 'Ohne Home Assistant kommen die Ansagen aus diesem Handy.'}</p>
      </div>

      <button class="btn primary huge" data-act="deal" ${deck.length !== setup.n + extraCards() ? 'disabled' : ''}>🎴 Karten verteilen</button>
      <button class="btn ghost block" data-act="go" data-v="rules">📖 Regeln ansehen</button>
      ${game && game.view && game.view !== 'home' ? '<button class="btn ghost block" data-act="resume">↩︎ Laufendes Spiel fortsetzen</button>' : ''}
      <p class="foot">Room Bomb · ein Fan-Projekt für private Spieleabende</p>
    </div>`;
  }

  function vRoles() {
    const count = {}; setup.specials.forEach(k => { count[k] = (count[k] || 0) + 1; });
    const deck = deckNow();
    const filler = deck.length - setup.specials.filter(k => k !== 'president' && k !== 'bomber').length - 2;
    const step = (key, cls) => `<div class="stepper ${cls || ''}"><button data-act="sp" data-k="${key}" data-d="-1">−</button><b>${count[key] || 0}</b><button data-act="sp" data-k="${key}" data-d="1">+</button></div>`;
    return `<div class="screen">
      <div class="topbar"><button class="btn sm ghost" data-act="go" data-v="home">← Zurück</button><b>Rollen anpassen</b><span></span></div>
      <p class="small muted">Präsident und Bomber sind immer dabei. Den Rest füllt die App mit Blau/Rot auf (${filler} Karten gerade). Tippe eine Rolle für die Erklärung.</p>
      ${RR.CATS.map(cat => {
        const roles = RR.R.filter(r => r.cat === cat.id && r.id !== 'president' && r.id !== 'bomber' && !r.multi);
        if (!roles.length) return '';
        return `<div class="panel"><h3>${cat.name}</h3>${roles.map(r => {
          const tags = [r.minPlayers ? `ab ${r.minPlayers}` : '', r.bury ? 'mit Vergraben' : ''].filter(Boolean);
          return `<div class="erow"><details><summary><span class="ri ${r.sides ? 't-both' : teamCls(r.team)}">${r.icon}</span><span class="rn">${esc(r.name)}${tags.map(t => `<em>${t}</em>`).join('')}</span></summary>
            <p class="small">${r.goal ? '<b>Ziel:</b> ' + esc(r.goal) + '<br>' : ''}${esc(r.how)}${r.pairs ? '<br><b>Passt zu:</b> ' + r.pairs.map(p => RR.byId[p].name).join(', ') : ''}</p></details>
            <div class="steps2">${r.sides ? step(r.id + '@blue', 'sb') + step(r.id + '@red', 'sr') : step(r.id, r.team === 'blue' ? 'sb' : r.team === 'red' ? 'sr' : '')}</div></div>`;
        }).join('')}</div>`;
      }).join('')}
      <button class="btn primary huge" data-act="go" data-v="home">Fertig</button>
    </div>`;
  }

  function haList(kind, room, filterKey) {
    const all = HA.state.all[kind] || [];
    const sel = HA.state.rooms[room][kind === 'light' ? 'lights' : 'speakers'];
    const f = (ui.haFilter[filterKey] || '').toLowerCase();
    const list = all.filter(x => !f || (x.name + ' ' + (x.area || '') + ' ' + x.id).toLowerCase().includes(f));
    return `<input class="in" data-filter="${filterKey}" placeholder="Suchen…" value="${esc(ui.haFilter[filterKey] || '')}">
      <div class="elist">${list.slice(0, 80).map(x => `<label class="echk"><input type="checkbox" data-ha="${room}|${kind}|${x.id}" ${sel.includes(x.id) ? 'checked' : ''}><span>${esc(x.name)}<small>${esc(x.area || x.id)}</small></span></label>`).join('') || '<p class="small muted">Nichts gefunden.</p>'}</div>`;
  }
  function vHa() {
    const s = HA.state;
    const st = { off: 'Nicht verbunden', connecting: 'Verbinde …', on: '✅ Verbunden', error: '⚠️ Fehler: ' + (s.error || '') }[s.status];
    const roomBox = (room, label) => `<div class="panel"><h3>🚪 ${esc(label)}</h3>
      <div class="sub">💡 Lichter <small>(${s.rooms[room].lights.length} gewählt)</small></div>${haList('light', room, 'l' + room)}
      <div class="sub">🔊 Lautsprecher <small>(${s.rooms[room].speakers.length} gewählt)</small></div>${haList('media_player', room, 's' + room)}</div>`;
    return `<div class="screen">
      <div class="topbar"><button class="btn sm ghost" data-act="go" data-v="home">← Zurück</button><b>Home Assistant</b><span></span></div>
      <div class="panel">
        <p class="small muted">Melde dich mit deinem normalen Home-Assistant-Login an. Home Assistant muss per HTTPS erreichbar sein.</p>
        ${s.status === 'on' ? `<p>${st} <small class="muted">${esc(s.url || '')}</small></p><button class="btn sm ghost" data-act="haOff">Trennen</button>` : `
          <input class="in" id="haUrl" placeholder="https://dein-home-assistant.de" value="${esc(store.get('rb.haUrl', ''))}">
          <button class="btn primary block" data-act="haConnect">Mit Home Assistant verbinden</button><p class="small">${st}</p>`}
      </div>
      ${s.status === 'on' ? `
        <div class="panel"><h3>📣 Ansagen</h3>
          <label class="switch"><input type="checkbox" data-haset="voiceOn" ${s.voiceOn ? 'checked' : ''}><span></span>Ansagen über die Lautsprecher</label>
          <label class="switch"><input type="checkbox" data-haset="lightsOn" ${s.lightsOn ? 'checked' : ''}><span></span>Lichter mitsteuern</label>
          <div class="sub">Stimme (TTS)</div>
          <select class="in" data-hasel="tts">${s.all.tts.map(t => `<option value="${t.id}" ${t.id === s.tts ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
          <div class="sub">Lautstärke ${s.volume === null ? '(unverändert)' : s.volume + ' %'}</div>
          <input type="range" min="0" max="100" step="5" value="${s.volume === null ? 50 : s.volume}" data-hasel="volume">
          <button class="btn sm ghost" data-act="haVolReset">Lautstärke nicht ändern</button>
          <button class="btn block" data-act="haTest">🔈 Test: Ansage + Lichtshow</button>
        </div>
        ${roomBox('A', setup.roomA)}${roomBox('B', setup.roomB)}` : ''}
      <button class="btn primary huge" data-act="go" data-v="home">Fertig</button>
    </div>`;
  }

  function vRules() {
    const deck = deckNow();
    const uniq = [...new Set(deck)];
    return `<div class="screen">
      <div class="topbar"><button class="btn sm ghost" data-act="go" data-v="${game && game.view === 'game' ? 'game' : 'home'}">← Zurück</button><b>Regeln</b><span></span></div>
      ${rulesBlock(setup.n, setup.five, deck)}
      <div class="panel"><h3>🃏 Rollen im Spiel</h3>${uniq.map(k => roleRow(RR.parse(k))).join('')}</div>
    </div>`;
  }

  /* ---------- deal ---------- */
  function startDeal() {
    const total = deckNow();
    let pool = shuffle(total);
    let sober = null, buried = null;
    if (pool.some(k => RR.parse(k).role.id === 'drunk')) {
      const i = pool.findIndex(k => RR.parse(k).role.id !== 'drunk');
      sober = pool.splice(i, 1)[0];
    }
    if (setup.bury) {
      const ids0 = pool.map(k => RR.parse(k).role.id);
      const ok = pool.map((k, i) => i).filter(i => { const id = RR.parse(pool[i]).role.id;
        return !(id === 'president' && !ids0.includes('daughter')) && !(id === 'bomber' && !ids0.includes('martyr')); });
      buried = pool.splice(ok[Math.floor(Math.random() * ok.length)], 1)[0];
    }
    game = {
      id: Math.random().toString(36).slice(2, 7), n: setup.n, five: setup.five && setup.n > 10, bury: setup.bury,
      deck: total, cards: pool, sober, buried, names: setup.useNames ? setup.names.slice(0, setup.n) : [],
      done: Array(setup.n).fill(false), how: Array(setup.n).fill(null), cur: null, view: 'deal',
      round: 0, phase: 'ready', endAt: null, pausedLeft: null, said: {}, rooms: null, result: null, lastSay: ''
    };
    saveGame(); view = 'deal'; render();
  }
  function vDeal() {
    const g = game; const doneN = g.done.filter(Boolean).length;
    if (g.cur !== null) return vDealOne();
    return `<div class="screen">
      <div class="topbar"><button class="btn sm ghost" data-act="home">⌂</button><b>Karten verteilen</b><span class="muted">${doneN}/${g.n}</span></div>
      <p class="small muted center">${setup.useNames ? 'Tippe auf deinen Namen.' : 'Jeder tippt auf eine freie Karte – die Reihenfolge ist egal.'} Dann wählst du: QR-Code scannen oder hier am Handy ansehen.</p>
      <div class="tiles">${g.cards.map((_, i) => `<button class="tile ${g.done[i] ? 'done' : ''}" data-act="pick" data-i="${i}">${g.done[i] ? '✅' : '🂠'}<span>${esc(playerName(i))}</span><small>${g.done[i] ? (g.how[i] === 'qr' ? 'gescannt' : 'gesehen') : 'frei'}</small></button>`).join('')}</div>
      <button class="btn primary huge" data-act="toRooms" ${doneN < g.n ? '' : ''}>${doneN < g.n ? `Noch ${g.n - doneN} offen – trotzdem weiter` : '➡️ Weiter: Räume'}</button>
    </div>`;
  }
  function vDealOne() {
    const g = game, i = g.cur, name = playerName(i), p = RR.parse(g.cards[i]);
    if (ui.sheet === 'qr') {
      return `<div class="screen center">
        <div class="topbar"><button class="btn sm ghost" data-act="back">← Zurück</button><b>${esc(name)}</b><span></span></div>
        <p>📷 Mit der Handy-Kamera scannen</p>
        <div class="qr-box" id="qrBox"><div class="spinner"></div></div>
        <p class="small muted">Deine Rolle öffnet sich auf deinem Handy – mit Erklärung für euer Spiel.</p>
        <button class="btn primary huge" data-act="seen" data-how="qr">✓ Gescannt</button>
      </div>`;
    }
    if (ui.sheet === 'here') {
      return `<div class="screen center">
        <div class="topbar"><button class="btn sm ghost" data-act="back">← Zurück</button><b>${esc(name)}</b><span></span></div>
        <p class="small muted">Nur ${esc(name)} schaut hin!</p>
        <div class="holdwrap ${ui.hold ? 'show' : ''}">
          <div class="flip"><div class="front"><div class="cover">🂠<span>Gedrückt halten<br>zum Aufdecken</span></div></div><div class="back">${cardHtml(p, setup.useNames ? name : '')}</div></div>
          <button class="holdbtn" id="hold">👆 Halten</button>
        </div>
        <details class="howto"><summary>Was muss ich tun?</summary><p>${esc(p.role.how)}</p></details>
        <button class="btn primary huge" data-act="seen" data-how="here">✓ Gesehen – Handy weitergeben</button>
      </div>`;
    }
    return `<div class="screen center">
      <div class="topbar"><button class="btn sm ghost" data-act="back">← Zurück</button><b>${esc(name)}</b><span></span></div>
      <div class="bigemo">🎴</div>
      <h2>Wie willst du deine Rolle sehen?</h2>
      <button class="btn primary huge" data-act="sheet" data-s="qr">▦ QR-Code scannen</button>
      <button class="btn huge" data-act="sheet" data-s="here">📱 Hier am Handy ansehen</button>
      <p class="small muted">Beim QR-Code bekommst du deine Rolle und eine Anleitung aufs eigene Handy.</p>
    </div>`;
  }

  /* ---------- player card page (from QR) ---------- */
  function vCard() {
    const o = unb64(location.hash.slice(3));
    if (!o || !fromCode(o.k)) return `<div class="screen center"><div class="bigemo">🤷</div><p>Dieser Link ist ungültig.</p><a class="btn" href="./">Room Bomb öffnen</a></div>`;
    const p = fromCode(o.k);
    const deck = (o.d || []).map(fromCode).filter(Boolean).map(x => x.key);
    const rounds = RR.rounds(o.n, !!o.f);
    return `<div class="screen">
      ${logo(true)}
      <div class="tapwrap ${ui.coverOpen ? 'show' : ''}" data-act="cover">
        <div class="flip"><div class="front"><div class="cover">🂠<span>Tippe, um deine Rolle zu sehen.<br><small>Pass auf, dass keiner mitschaut.</small></span></div></div>
        <div class="back">${cardHtml(p, o.nm)}</div></div>
      </div>
      <p class="small muted center">Nochmal tippen = verdecken</p>
      <div class="panel"><h3>${p.role.icon} So spielst du</h3><p>${esc(p.role.how)}</p><p><b>Ziel:</b> ${esc(RR.goalOf(p))}</p></div>
      <div class="panel"><h3>👀 Dein erstes Mal? Kurz erklärt</h3>
        <p>Ihr seid <b>${o.n}</b> Leute in <b>zwei Räumen</b>. Es gibt <b>${rounds.length} Runden</b> (${rounds.map(r => r[0] + ' Min.').join(', ')}). Nach jeder Runde schickt jeder Anführer ${rounds.map(r => r[1]).join('/')} Geisel(n) in den anderen Raum.</p>
        <p>${p.team === 'blue' ? 'Du bist <b>Blau</b>: Schützt den Präsidenten! Er darf am Ende nicht im Raum des Bombers sein.' : p.team === 'red' ? 'Du bist <b>Rot</b>: Bringt den Bomber am Ende in den Raum des Präsidenten!' : 'Du gehörst zu keinem der beiden Teams. Du spielst nur für dein eigenes Ziel.'}</p>
      </div>
      <details class="panel"><summary><h3>📖 Alle Regeln</h3></summary>${rulesBlock(o.n, !!o.f, deck)}</details>
      <details class="panel"><summary><h3>🃏 Rollen in eurem Spiel (${deck.length})</h3></summary>${deck.map(k => roleRow(RR.parse(k))).join('')}</details>
      <p class="foot">Lass diese Seite offen. Viel Spaß! 💣</p>
    </div>`;
  }

  /* ---------- rooms ---------- */
  function vRooms() {
    const g = game;
    if (!g.rooms && setup.useNames) { const idx = shuffle([...Array(g.n).keys()]); g.rooms = { A: idx.filter((_, i) => i % 2 === 0), B: idx.filter((_, i) => i % 2 === 1) }; saveGame(); }
    return `<div class="screen">
      <div class="topbar"><button class="btn sm ghost" data-act="go" data-v="deal">← Karten</button><b>Räume</b><span></span></div>
      ${setup.useNames ? `
        <div class="roomgrid">
          <div class="room"><h3>🚪 ${esc(setup.roomA)}</h3>${g.rooms.A.map(i => `<div>${esc(playerName(i))}</div>`).join('')}</div>
          <div class="room"><h3>🚪 ${esc(setup.roomB)}</h3>${g.rooms.B.map(i => `<div>${esc(playerName(i))}</div>`).join('')}</div>
        </div><button class="btn sm ghost block" data-act="reroll">🔀 Neu mischen</button>` : `
        <div class="panel center"><div class="bigemo">🔢</div><h3>Zählt im Kreis durch: 1, 2, 1, 2 …</h3>
        <p>Alle <b>Einser</b> → ${esc(setup.roomA)}<br>Alle <b>Zweier</b> → ${esc(setup.roomB)}</p></div>`}
      <div class="panel"><h3>👑 Dann in jedem Raum</h3><p>Jemand zeigt auf eine andere Person und sagt „Du bist Anführer!“. Sie bekommt die Anführer-Karte. Sich selbst ernennen geht nicht.</p></div>
      ${g.deck.some(k => RR.parse(k).role.id === 'drunk') ? '<div class="panel"><h3>🍺 Nüchtern-Karte</h3><p>Legt eine Karte verdeckt zwischen die Räume – sie steht für die „Nüchtern“-Karte. Die App merkt sich, welche Rolle es ist.</p></div>' : ''}
      <button class="btn primary huge" data-act="toGame">▶️ Zum Spiel</button>
    </div>`;
  }

  /* ---------- game ---------- */
  const plan = () => RR.rounds(game.n, game.five);
  const isLast = () => game.round === plan().length - 1;
  const left = () => game.phase === 'running' ? (game.pausedLeft !== null ? game.pausedLeft : Math.max(0, game.endAt - Date.now())) : 0;
  const fmt = ms => { const s = Math.ceil(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  function startRound() {
    const [m] = plan()[game.round];
    game.phase = 'running'; game.endAt = Date.now() + m * 60000; game.pausedLeft = null; game.said = {};
    saveGame();
    const ids = game.deck.map(k => RR.parse(k).role.id);
    let t = `Runde ${game.round + 1} läuft. ${minWord(m)}.`;
    if (isLast()) {
      t = `Letzte Runde! ${minWord(m)}.`;
      if (ids.includes('drunk')) t += ' Betrunkener: Tausch jetzt heimlich deine Karte gegen die Nüchtern-Karte.';
      if (ids.includes('doctor') || ids.includes('engineer')) t += ' Denkt an Ärztin und Ingenieur!';
    }
    announce(t); beep(660, 200); keepAwake(true);
    HA.mood('play');
    render();
  }
  function tick() {
    if (!game || game.view !== 'game' || game.phase !== 'running') return;
    const ms = left();
    const el = document.getElementById('clock'); if (el) el.textContent = fmt(ms);
    const ring = document.getElementById('ring');
    if (ring) { const tot = plan()[game.round][0] * 60000; ring.style.setProperty('--p', (1 - ms / tot) * 100); ring.classList.toggle('hot', ms <= 30000); }
    if (game.pausedLeft !== null) return;
    const s = Math.ceil(ms / 1000), once = (k, fn) => { if (!game.said[k]) { game.said[k] = 1; saveGame(); fn(); } };
    const m = plan()[game.round][0];
    if (m > 1 && s <= 60 && s > 58) once('60', () => announce('Noch eine Minute.'));
    if (s <= 30 && s > 28) once('30', () => { announce('Noch dreißig Sekunden.'); HA.mood('hurry'); });
    if (s <= 10 && s > 8) once('10', () => { announce('Noch zehn Sekunden!'); HA.flash([255, 120, 0], 2); });
    if (s <= 5 && s > 0) once('b' + s, () => beep(880, 120));
    if (ms <= 0) once('end', timeUp);
  }
  function timeUp() {
    const h = plan()[game.round][1];
    game.phase = 'hostages'; saveGame();
    beep(440, 600, 0.3);
    announce(`Die Zeit ist um! Anführer: Wählt jetzt ${h === 1 ? 'eine Geisel' : numWord(h) + ' Geiseln'} und sagt laut, wen. Danach nicht mehr ändern.`);
    HA.flash([255, 0, 0], 3).then(() => HA.mood('timeup'));
    render();
  }
  function vGame() {
    const g = game, pl = plan(), [m, h] = pl[g.round];
    const rnd = `<div class="rdots">${pl.map((r, i) => `<span class="${i < g.round ? 'past' : i === g.round ? 'now' : ''}">${i + 1}</span>`).join('')}</div>`;
    let body = '';
    if (g.phase === 'ready') {
      body = `<div class="center"><div class="bigemo">⏱️</div><h2>Runde ${g.round + 1}: ${m} Minuten</h2>
        <p class="muted">${plural(h, 'Geisel', 'Geiseln')} pro Raum am Ende der Runde</p></div>
        <button class="btn primary huge" data-act="start">▶️ Runde ${g.round + 1} starten</button>`;
    } else if (g.phase === 'running') {
      const ms = left();
      body = `<div class="ringwrap"><div class="ring" id="ring" style="--p:${(1 - ms / (m * 60000)) * 100}"><div><div class="clock" id="clock">${fmt(ms)}</div><small>Runde ${g.round + 1} · ${plural(h, 'Geisel', 'Geiseln')}</small></div></div></div>
        <div class="row gap">
          <button class="btn block" data-act="pause">${g.pausedLeft !== null ? '▶️ Weiter' : '⏸ Pause'}</button>
          <button class="btn block" data-act="plus">+30 s</button>
          <button class="btn block" data-act="skip">⏭ Zeit um</button>
        </div>`;
    } else {
      const last = isLast();
      const steps = [
        { id: 'hostages', t: `1. Geiseln gewählt`, d: `Beide Anführer haben laut gesagt, wer geht (${plural(h, 'Geisel', 'Geiseln')} pro Raum, nie sich selbst).`, btn: '✓ Geiseln stehen fest' },
        { id: 'parley', t: '2. Anführer treffen sich', d: 'Die Anführer treffen sich kurz in der Mitte – ohne Geiseln.', btn: '✓ Anführer sind fertig' },
        { id: 'exchange', t: '3. Geiseln tauschen', d: last ? 'Die Geiseln wechseln gleichzeitig den Raum. Danach ist das Spiel vorbei.' : 'Die Geiseln wechseln gleichzeitig den Raum. Die nächste Runde startet sofort.', btn: last ? '✓ Getauscht – Spiel beenden' : `✓ Getauscht – Runde ${g.round + 2} starten` }
      ];
      const idx = steps.findIndex(s => s.id === g.phase);
      body = `<div class="center"><div class="bigemo shake">🚨</div><h2>Zeit um!</h2></div>
        <div class="steplist">${steps.map((s, i) => `<div class="stp ${i < idx ? 'ok' : i === idx ? 'now' : ''}"><b>${i < idx ? '✅' : i === idx ? '👉' : '⏳'} ${s.t}</b>${i === idx ? `<p>${s.d}</p><button class="btn primary block" data-act="stepOk">${s.btn}</button>` : ''}</div>`).join('')}</div>`;
    }
    return `<div class="screen">
      <div class="topbar"><button class="btn sm ghost" data-act="home">⌂</button>${rnd}<button class="btn sm ghost" data-act="menu">⋯</button></div>
      <div id="announce" class="announce">${g.lastSay ? '📣 ' + esc(g.lastSay) : ''}</div>
      ${body}
      ${ui.sheet === 'menu' ? `<div class="sheet"><div class="panel">
        <h3>Spielmenü</h3>
        <button class="btn block" data-act="repeat">🔁 Letzte Ansage wiederholen</button>
        <button class="btn block" data-act="go" data-v="rules">📖 Regeln</button>
        ${g.deck.some(k => ['drboom', 'knight'].includes(RR.parse(k).role.id)) ? `<button class="btn block" data-act="instant" data-w="red">💥 Dr. Bumm hat gezündet</button><button class="btn block" data-act="instant" data-w="knight">🤗 Ritter hat den Bomber umarmt</button>` : ''}
        <button class="btn block" data-act="toEnd">🏁 Spiel jetzt beenden</button>
        <button class="btn ghost block" data-act="closeSheet">Schließen</button></div></div>` : ''}
    </div>`;
  }
  function stepOk() {
    const g = game, last = isLast();
    if (g.phase === 'hostages') {
      g.phase = 'parley'; saveGame();
      announce('Anführer, trefft euch jetzt in der Mitte. Die Geiseln bleiben noch im Raum.');
      HA.mood('hostage');
    } else if (g.phase === 'parley') {
      g.phase = 'exchange'; saveGame();
      announce('Geiseln: Wechselt jetzt gleichzeitig den Raum.');
    } else if (g.phase === 'exchange') {
      if (last) { g.view = 'end'; g.endStep = 0; saveGame(); view = 'end'; announce('Das Spiel ist vorbei! Alle bleiben in ihrem Raum. Gleich wird aufgedeckt.'); render(); return; }
      g.round++; g.phase = 'ready'; saveGame();
      startRound(); return;
    }
    render();
  }

  /* ---------- end ---------- */
  /** Role ids that are really in play (without the buried card). */
  function liveIds() {
    const keys = game.deck.slice(); if (game.buried) keys.splice(keys.indexOf(game.buried), 1);
    return keys.map(k => RR.parse(k).role.id);
  }
  /** Who must card share with President / Bomber: doctor, or nurse if the doctor is buried. */
  function helpers() {
    const ids = liveIds(), bur = game.buried ? RR.parse(game.buried).role.id : null;
    return { doc: ids.includes('doctor') ? 'Ärztin' : (bur === 'doctor' && ids.includes('nurse')) ? 'Krankenpfleger' : null,
             eng: ids.includes('engineer') ? 'Ingenieur' : (bur === 'engineer' && ids.includes('tinkerer')) ? 'Bastler' : null };
  }
  function vEnd() {
    const g = game, ids = g.deck.map(k => RR.parse(k).role.id);
    const pauses = RR.R.filter(r => r.pause && ids.includes(r.id)).sort((a, b) => a.pause - b.pause);
    const greys = [...new Set(g.deck)].map(RR.parse).filter(p => p.team === 'grey' || p.team === 'green' || p.team === 'purple');
    const extra = [g.buried ? `🪦 Vergraben war: <b>${RR.parse(g.buried).role.icon} ${esc(RR.parse(g.buried).role.name)}</b> (${RR.TEAM_NAME[RR.parse(g.buried).team]})` : '',
      g.sober ? `🍺 Die Nüchtern-Karte war: <b>${RR.parse(g.sober).role.icon} ${esc(RR.parse(g.sober).role.name)}</b>` : ''].filter(Boolean);
    let body = '';
    if (g.result) {
      const R = g.result;
      const txt = { red: ['💥', 'Rot gewinnt!', 'Die Bombe ist explodiert.'], blue: ['🛡️', 'Blau gewinnt!', 'Der Präsident hat überlebt.'], none: ['🤷', 'Niemand gewinnt', 'Beide Teams haben ihre Bedingung verpasst.'] }[R];
      body = `<div class="result r-${R}"><div class="bigemo">${txt[0]}</div><h1>${txt[1]}</h1><p>${txt[2]}</p></div>
        ${greys.length ? `<div class="panel"><h3>⚪ Und die anderen?</h3><p class="small muted">Prüft gemeinsam, wer sein eigenes Ziel geschafft hat:</p>${greys.map(p => `<label class="echk"><input type="checkbox"><span>${p.role.icon} <b>${esc(p.role.name)}</b><small>${esc(RR.goalOf(p))}</small></span></label>`).join('')}</div>` : ''}
        ${extra.length ? `<div class="panel">${extra.join('<br>')}</div>` : ''}
        <button class="btn primary huge" data-act="again">🔁 Nochmal mit denselben Rollen</button>
        <button class="btn block" data-act="newSetup">⚙️ Neues Setup</button>
        ${HA.lightsReady() ? '<button class="btn ghost block" data-act="lightsBack">💡 Licht zurücksetzen</button>' : ''}`;
    } else {
      const step = g.endStep || 0;
      const qs = [];
      const hp = helpers();
      if (hp.doc) qs.push(['doc', `Haben Präsident und ${hp.doc} Karten getauscht?`]);
      if (hp.eng) qs.push(['eng', `Haben Bomber und ${hp.eng} Karten getauscht?`]);
      g.ans = g.ans || {};
      body = `
        ${pauses.length ? `<div class="panel"><h3>✋ Erst noch, bevor jemand aufdeckt</h3>${pauses.map(r => `<div class="stp now"><b>${r.icon} ${esc(r.name)}</b><p>${esc(r.goal)}</p><button class="btn sm" data-act="sayPause" data-id="${r.id}">📣 Aufrufen</button></div>`).join('')}</div>` : ''}
        ${step === 0 ? `<button class="btn primary huge" data-act="reveal">🎴 3, 2, 1 – Aufdecken!</button>` : `
          <div class="panel"><h3>💣 Sind Präsident und Bomber im selben Raum?</h3>
            ${qs.map(([k, q]) => `<div class="q"><p>${q}</p><div class="row gap"><button class="btn ${g.ans[k] === true ? 'primary' : ''}" data-act="ans" data-k="${k}" data-v="1">Ja</button><button class="btn ${g.ans[k] === false ? 'primary' : ''}" data-act="ans" data-k="${k}" data-v="0">Nein</button></div></div>`).join('')}
            <div class="row gap"><button class="btn huge red" data-act="same" data-v="1" ${qs.some(([k]) => g.ans[k] === undefined) ? 'disabled' : ''}>💥 Ja, zusammen</button><button class="btn huge blue" data-act="same" data-v="0" ${qs.some(([k]) => g.ans[k] === undefined) ? 'disabled' : ''}>🛡️ Nein, getrennt</button></div>
          </div>`}`;
    }
    return `<div class="screen">
      <div class="topbar"><button class="btn sm ghost" data-act="home">⌂</button><b>Auflösung</b><span></span></div>
      <div id="announce" class="announce">${g.lastSay ? '📣 ' + esc(g.lastSay) : ''}</div>
      ${body}
    </div>`;
  }
  function decide(same) {
    const a = game.ans || {}, hp = helpers();
    const docOk = !hp.doc || a.doc === true;
    const engOk = !hp.eng || a.eng === true;
    const red = same && engOk;
    const res = red ? 'red' : docOk ? 'blue' : 'none';
    finish(res);
  }
  function finish(res) {
    game.result = res; game.view = 'end'; saveGame(); view = 'end'; keepAwake(false);
    if (res === 'red') { announce('Rot gewinnt! Die Bombe ist explodiert.'); boom(); HA.explode(); }
    else if (res === 'blue') { announce('Blau gewinnt! Der Präsident hat überlebt.'); beep(880, 300); HA.mood('blue'); }
    else { announce('Niemand gewinnt diese Runde.'); HA.mood('none'); }
    render();
  }

  /* =======================================================================
     EVENTS
     ======================================================================= */
  const ACT = {
    go(el) { view = el.dataset.v; ui.sheet = null; if (game && ['deal', 'rooms', 'game', 'end'].includes(view)) { game.view = view; saveGame(); } render(); scrollTo(0, 0); },
    home() { view = 'home'; render(); scrollTo(0, 0); },
    resume() { view = game.view; render(); },
    n(el) { setup.n = Math.min(30, Math.max(6, setup.n + +el.dataset.d)); if (setup.n <= 10) setup.five = false; saveSetup(); render(); },
    preset(el) { const p = RR.PRESETS.find(x => x.id === el.dataset.id); setup.preset = p.id; setup.specials = p.keys.slice(); if (p.id === 'big' && setup.n < 11) toast('Diese Auswahl ist für 11+ Leute gedacht.'); saveSetup(); render(); },
    sp(el) {
      const k = el.dataset.k, d = +el.dataset.d;
      if (d > 0) setup.specials.push(k); else { const i = setup.specials.lastIndexOf(k); if (i >= 0) setup.specials.splice(i, 1); }
      setup.preset = null; saveSetup(); render();
    },
    deal() {
      if (game && game.view && game.view !== 'home' && !game.result && !confirmBox) { confirmBox = true; toast('Nochmal tippen: Neues Spiel startet, das alte wird verworfen.'); setTimeout(() => { confirmBox = false; }, 3000); return; }
      confirmBox = false; HA.restore(); startDeal();
    },
    pick(el) { game.cur = +el.dataset.i; ui.sheet = null; ui.hold = false; saveGame(); render(); },
    sheet(el) { ui.sheet = el.dataset.s; render(); if (ui.sheet === 'qr') drawQr(cardLink(game.cur)); },
    back() { if (ui.sheet) ui.sheet = null; else game.cur = null; saveGame(); render(); },
    seen(el) { game.done[game.cur] = true; game.how[game.cur] = el.dataset.how; game.cur = null; ui.sheet = null; saveGame(); render(); },
    toRooms() { game.view = 'rooms'; saveGame(); view = 'rooms'; render(); scrollTo(0, 0); },
    reroll() { game.rooms = null; saveGame(); render(); },
    toGame() { game.view = 'game'; saveGame(); view = 'game'; render(); },
    start() { startRound(); },
    pause() {
      if (game.pausedLeft !== null) { game.endAt = Date.now() + game.pausedLeft; game.pausedLeft = null; announce('Weiter geht\'s.'); }
      else { game.pausedLeft = Math.max(0, game.endAt - Date.now()); announce('Pause.'); }
      saveGame(); render();
    },
    plus() { if (game.pausedLeft !== null) game.pausedLeft += 30000; else game.endAt += 30000; game.said = {}; saveGame(); tick(); },
    skip() { timeUp(); },
    stepOk() { stepOk(); },
    menu() { ui.sheet = 'menu'; render(); },
    closeSheet() { ui.sheet = null; render(); },
    repeat() { ui.sheet = null; if (game.lastSay) announce(game.lastSay); render(); },
    instant(el) { ui.sheet = null; finish(el.dataset.w === 'red' ? 'red' : 'blue'); },
    toEnd() { ui.sheet = null; game.phase = 'done'; game.view = 'end'; game.endStep = 0; saveGame(); view = 'end'; render(); },
    sayPause(el) { const r = RR.byId[el.dataset.id]; announce({ privateeye: 'Detektivin: Welche Karte ist vergraben? Sag es jetzt laut.', gambler: 'Zocker: Wer gewinnt? Blau, Rot oder keiner? Sag es jetzt laut.', sniper: 'Scharfschütze: Auf wen schießt du? Zeig jetzt auf eine Person.' }[r.id] || r.name); },
    reveal() {
      announce('Drei. Zwei. Eins. Aufdecken!'); beep(500, 150); setTimeout(() => beep(500, 150), 900); setTimeout(() => beep(1000, 400), 1800);
      HA.mood('reveal'); game.endStep = 1; saveGame(); setTimeout(render, 600);
    },
    ans(el) { game.ans = game.ans || {}; game.ans[el.dataset.k] = el.dataset.v === '1'; saveGame(); render(); },
    same(el) { decide(el.dataset.v === '1'); },
    again() { HA.restore(); const keep = game.names; startDeal(); game.names = keep; saveGame(); render(); },
    newSetup() { HA.restore(); game = null; store.set('rb.game', null); view = 'home'; render(); },
    cover() { ui.coverOpen = !ui.coverOpen; document.querySelector('.tapwrap').classList.toggle('show', ui.coverOpen); },
    haConnect() { const u = document.getElementById('haUrl').value.trim(); store.set('rb.haUrl', u); HA.connect(u); },
    haOff() { HA.disconnect(); },
    lightsBack() { HA.restore(); toast('Licht zurückgesetzt'); },
    haTest() { HA.test(); toast('Test läuft …'); },
    haVolReset() { HA.state.volume = null; HA.save(); render(); }
  };
  let confirmBox = false;

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = ACT[el.dataset.act]; if (fn) { e.preventDefault(); fn(el); }
  });
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.set) {
      setup[t.dataset.set] = t.type === 'checkbox' ? t.checked : t.value;
      if (t.dataset.set === 'useNames' && !Array.isArray(setup.names)) setup.names = [];
      saveSetup(); if (t.type === 'checkbox') render();
    } else if (t.dataset.ha) {
      const [room, kind, id] = t.dataset.ha.split('|'), list = HA.state.rooms[room][kind === 'light' ? 'lights' : 'speakers'];
      const i = list.indexOf(id); if (t.checked && i < 0) list.push(id); if (!t.checked && i >= 0) list.splice(i, 1);
      HA.save(); render();
    } else if (t.dataset.haset) { HA.state[t.dataset.haset] = t.checked; HA.save(); }
    else if (t.dataset.hasel) { HA.state[t.dataset.hasel] = t.dataset.hasel === 'volume' ? +t.value : t.value; HA.save(); if (t.dataset.hasel === 'volume') render(); }
  });
  document.addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.name !== undefined) { setup.names[+t.dataset.name] = t.value.trim(); saveSetup(); }
    else if (t.dataset.set && t.type !== 'checkbox') { setup[t.dataset.set] = t.value; saveSetup(); }
    else if (t.dataset.filter) {
      ui.haFilter[t.dataset.filter] = t.value; const pos = t.selectionStart, key = t.dataset.filter;
      render(); const n = document.querySelector(`[data-filter="${key}"]`); if (n) { n.focus(); n.setSelectionRange(pos, pos); }
    }
  });

  function after() {
    const h = document.getElementById('hold');
    if (h) {
      const set = v => { ui.hold = v; const w = document.querySelector('.holdwrap'); if (w) w.classList.toggle('show', v); };
      ['pointerdown'].forEach(ev => h.addEventListener(ev, e => { e.preventDefault(); set(true); }));
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => h.addEventListener(ev, () => set(false)));
      h.addEventListener('contextmenu', e => e.preventDefault());
    }
  }

  HA.onChange(() => { if (view === 'ha' || view === 'home') { const a = document.activeElement; if (!(a && a.dataset && a.dataset.filter)) render(); } });
  window.addEventListener('hashchange', () => { if (location.hash.startsWith('#c=')) { view = 'card'; ui.coverOpen = false; render(); } });
  window.RB_LINK = i => cardLink(i);
  setInterval(tick, 250);
  HA.resume();
  render();
})();
