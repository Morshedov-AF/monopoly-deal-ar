(() => {
  'use strict';

  const {
    COLOR_SETS, COLOR_KEYS, MONEY_COLORS, ACTION_META,
    shuffle, buildDeck, createEmptySets, getSetInfo,
    countCompleteSets, getBankTotal, getPayableItems,
    totalPayableValue, pickBestColorForWild,
  } = window.MD_SHARED;

  /* =====================================================
     1. SOUND ENGINE (Web Audio API)
     ===================================================== */
  const Sound = {
    enabled: true, ctx: null,
    unlock() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    },
    tone(freq, dur = 0.09, type = 'sine', gainVal = 0.08, delay = 0) {
      if (!this.enabled) return;
      this.unlock();
      if (!this.ctx) return;
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator(), gain = this.ctx.createGain();
      osc.type = type; osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain); gain.connect(this.ctx.destination);
      osc.start(now); osc.stop(now + dur + 0.02);
    },
    card() { this.tone(520, 0.06, 'triangle', 0.06); this.tone(680, 0.05, 'triangle', 0.04, 0.025); },
    coin() { this.tone(1046, 0.09, 'sine', 0.08); this.tone(1318, 0.14, 'sine', 0.07, 0.06); },
    rent() { this.tone(587, 0.1, 'triangle', 0.08); this.tone(784, 0.12, 'triangle', 0.08, 0.07); this.tone(1046, 0.18, 'sine', 0.08, 0.14); },
    alert() { this.tone(240, 0.16, 'sawtooth', 0.06); this.tone(185, 0.22, 'sawtooth', 0.06, 0.1); },
    jsn() { this.tone(740, 0.09, 'square', 0.05); this.tone(988, 0.16, 'square', 0.05, 0.08); },
    setDone() { this.tone(523, 0.1, 'triangle', 0.09); this.tone(659, 0.1, 'triangle', 0.09, 0.08); this.tone(784, 0.12, 'triangle', 0.09, 0.16); this.tone(1046, 0.28, 'sine', 0.1, 0.24); },
    win() { [523, 659, 784, 1046, 988, 1046, 1318].forEach((f, i) => this.tone(f, i === 6 ? 0.45 : 0.14, 'triangle', 0.09, i * 0.095)); },
  };

  /* =====================================================
     2. PERSISTENT TOKEN & APP STATE
     ===================================================== */
  const lsGet = (k, d = '') => { try { return localStorage.getItem(k) || d; } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

  let playerToken = lsGet('md_player_token');
  if (!playerToken) {
    playerToken = 'p_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    lsSet('md_player_token', playerToken);
  }

  const app = {
    mode: 'offline',          // 'offline' | 'online'
    offlineKind: 'ai',        // 'ai' | 'local'
    offlineCount: 3,
    difficulty: 'medium',
    showArOnCards: true,
    sessionId: 0,

    // Online state
    ws: null,
    wsConnected: false,
    serverUrl: lsGet('md_server_url', ''),
    roomCode: null,
    isHost: false,
    lobby: null,
    chat: [],
    unreadChat: 0,
    lastShownPendingKey: null,

    // Unified view state for rendering
    view: null,

    // Offline internal state
    deck: [],
    discard: [],
    players: [],
    turnIdx: 0,
    viewerIdx: 0,
    actionsLeft: 3,
    phase: 'setup',
    log: [],
    winnerId: null,
    winSets: [],

    activePromptResolve: null,
  };

  /* =====================================================
     3. UI UTILITIES & TOASTS
     ===================================================== */
  const $ = (id) => document.getElementById(id);
  const dlgSetup = $('dlg-setup');
  const dlgLobby = $('dlg-lobby');
  const dlgCard = $('dlg-card');
  const dlgPrompt = $('dlg-prompt');
  const dlgPass = $('dlg-pass');
  const dlgLog = $('dlg-log');
  const dlgChat = $('dlg-chat');
  const dlgRules = $('dlg-rules');
  const dlgWin = $('dlg-win');
  const dlgInfo = $('dlg-info');

  function showToast(text, kind = 'normal', ms = 2700) {
    const region = $('toast-region');
    if (!region) return;
    const pill = document.createElement('div');
    pill.className = 'toast-pill' + (kind === 'alert' ? ' alert' : kind === 'win' ? ' win' : '');
    pill.textContent = text;
    region.appendChild(pill);
    while (region.children.length > 3) region.removeChild(region.firstChild);
    setTimeout(() => {
      pill.style.transition = 'opacity 0.25s, transform 0.25s';
      pill.style.opacity = '0';
      pill.style.transform = 'translateY(-8px)';
      setTimeout(() => pill.remove(), 260);
    }, ms);
    const live = $('live-announcer');
    if (live) live.textContent = text;
  }

  function applyTranslationMode() {
    document.body.classList.toggle('hide-ar-cards', !app.showArOnCards);
    $('ar-toggle-label').textContent = app.showArOnCards ? 'الترجمة: ظاهرة' : 'الترجمة: عند التكبير';
  }

  function updateConnectionBadge() {
    const dot = $('conn-dot');
    const txt = $('conn-text');
    const statusBox = $('online-status-box');
    if (app.wsConnected) {
      dot.className = 'conn-dot online';
      txt.textContent = app.roomCode ? `أونلاين` : 'متصل';
      if (statusBox) {
        statusBox.style.borderColor = 'rgba(52,194,128,0.5)';
        statusBox.style.color = '#8ff0bf';
        statusBox.textContent = '✅ متصل بسيرفر الغرف — يمكنك إنشاء غرفة ودعوة أصدقائك!';
      }
    } else {
      dot.className = 'conn-dot offline';
      txt.textContent = 'أوفلاين';
      if (statusBox) {
        statusBox.style.borderColor = 'rgba(217,178,95,0.45)';
        statusBox.style.color = '#f7dfa0';
        statusBox.textContent = '📴 السيرفر غير متصل حالياً — يمكنك اللعب أوفلاين فوراً، أو إدخال رابط سيرفر أونلاين بالأسفل.';
      }
    }
    const roomBadge = $('active-room-badge');
    if (app.mode === 'online' && app.roomCode) {
      roomBadge.style.display = 'inline-flex';
      roomBadge.textContent = `ROOM: ${app.roomCode}`;
      $('btn-invite-top').style.display = 'inline-flex';
      $('btn-chat').style.display = 'inline-flex';
    } else {
      roomBadge.style.display = 'none';
      $('btn-invite-top').style.display = 'none';
      $('btn-chat').style.display = 'none';
    }
  }

  function sleep(ms, sessionId) {
    return new Promise((resolve) => setTimeout(() => resolve(sessionId === undefined || sessionId === app.sessionId), ms));
  }

  /* =====================================================
     4. BILINGUAL CARD RENDERER
     ===================================================== */
  function getActionIcon(action, color = '#1a1f1c') {
    const s = `stroke="${color}" fill="none" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"`;
    const icons = {
      dealBreaker: `<path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" fill="${color}" fill-opacity="0.18"/>`,
      justSayNo: `<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>`,
      slyDeal: `<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.8" fill="${color}"/>`,
      forcedDeal: `<path d="M7 7h12l-3-3"/><path d="M17 17H5l3 3"/>`,
      debtCollector: `<circle cx="12" cy="12" r="9"/><path d="M15 9.5c0-1.4-1.3-2.5-3-2.5s-3 1-3 2.3 1.2 2 3 2.4 3 1.1 3 2.6-1.3 2.7-3 2.7-3-1.1-3-2.5M12 5.5v13"/>`,
      birthday: `<rect x="4" y="11" width="16" height="9" rx="2"/><path d="M4 15h16M9 11V8M12 11V7M15 11V8"/><circle cx="12" cy="4.5" r="1" fill="${color}"/>`,
      passGo: `<path d="M4 12h15"/><path d="M13 6l6 6-6 6"/><path d="M4 7v10"/>`,
      house: `<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" fill="${color}" fill-opacity="0.18"/>`,
      hotel: `<rect x="4" y="4" width="16" height="17" rx="1.5" fill="${color}" fill-opacity="0.18"/><path d="M9 8h2M13 8h2M9 12h2M13 12h2M10 21v-4h4v4"/>`,
      doubleRent: `<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5l3-3-3-3M13.5 14.5l3-3-3-3"/>`,
    };
    return `<svg viewBox="0 0 24 24" style="width:100%;height:100%;" ${s}>${icons[action] || '<circle cx="12" cy="12" r="8"/>'}</svg>`;
  }

  function renderCardEl(card, size = 'hand', opts = {}) {
    const el = document.createElement('div');
    el.className = `md-card card-${size}${opts.selected ? ' selected' : ''}${opts.discardMode ? ' discard-mode' : ''}`;
    el.dataset.cardId = card.id;
    const inner = document.createElement('div');
    inner.className = 'md-card-inner';
    el.appendChild(inner);

    const val = document.createElement('span');
    val.className = 'card-value' + (card.value === 0 ? ' zero-val' : '');
    val.textContent = `$${card.value}M`;
    inner.appendChild(val);

    const isMini = size === 'mini', isTable = size === 'table', isLarge = size === 'large';

    if (card.type === 'money') {
      const mc = MONEY_COLORS[card.value] || MONEY_COLORS[1];
      inner.style.background = mc.bg;
      inner.insertAdjacentHTML('beforeend', `
        <div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:${isMini ? '4px' : isLarge ? '16px' : '8px'};border:2px dashed ${mc.band};margin:${isMini ? '2px' : isLarge ? '10px' : '5px'};border-radius:${isLarge ? '12px' : '7px'};color:${mc.text};">
          <div style="font-weight:900;font-size:${isMini ? '14px' : isTable ? '22px' : isLarge ? '52px' : '28px'};line-height:1;">$${card.value}M</div>
          ${!isMini ? `<div style="font-size:${isLarge ? '13px' : '8.5px'};font-weight:800;margin-top:${isLarge ? '6px' : '3px'};opacity:.85;">MONEY</div>` : ''}
          ${!isMini && !isTable ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '15px' : '9.5px'};font-weight:800;margin-top:2px;">${card.ar}</div>` : ''}
        </div>`);
    } else if (card.type === 'property') {
      const cfg = COLOR_SETS[card.color];
      const rentRows = isMini ? '' : cfg.rent.map((r, i) => `
        <div class="rent-row ${i === cfg.rent.length - 1 ? 'highlight' : ''}">
          <span>${i + 1} ${i === 0 ? 'card' : 'cards'}</span><strong>$${r}M</strong>
        </div>`).join('');
      inner.insertAdjacentHTML('beforeend', `
        <div style="background:${cfg.hex};color:${cfg.text};padding:${isMini ? '13px 2px 3px' : isTable ? '16px 3px 4px' : isLarge ? '38px 10px 10px' : '18px 4px 5px'};border-bottom:1.5px solid rgba(0,0,0,.22);min-height:${isMini ? '30px' : isTable ? '36px' : isLarge ? '90px' : '46px'};display:flex;flex-direction:column;justify-content:center;align-items:center;">
          <div style="font-weight:900;font-size:${isMini ? '6.5px' : isTable ? '8px' : isLarge ? '17px' : '9.5px'};line-height:1.12;text-transform:uppercase;">${card.en}</div>
          ${!isMini ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '13px' : isTable ? '7.5px' : '8.5px'};font-weight:700;margin-top:2px;">${card.ar}</div>` : ''}
        </div>
        <div style="flex:1;display:flex;flex-direction:column;justify-content:space-between;padding:${isMini ? '2px' : isTable ? '3px 4px' : isLarge ? '12px 10px' : '5px'};">
          ${isMini ? `<div style="font-size:8px;font-weight:900;color:${cfg.hex};margin-top:4px;">${cfg.req}×</div>` : `
            <div style="text-align:center;font-size:${isLarge ? '11.5px' : isTable ? '7px' : '8px'};font-weight:800;color:${cfg.hex};">
              ${isLarge ? `${cfg.en} (${cfg.req} cards)` : `${cfg.req} for set`}
              <span class="card-ar card-ar-text" style="display:block;color:#3d4440;">${cfg.ar}</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:${isLarge ? '4px' : '1.5px'};border-top:1px solid rgba(0,0,0,.1);padding-top:${isLarge ? '6px' : '2px'};">${rentRows}</div>`}
        </div>`);
    } else if (card.type === 'wildcard') {
      if (card.isRainbow) {
        const assigned = card.assignedColor ? COLOR_SETS[card.assignedColor] : null;
        inner.insertAdjacentHTML('beforeend', `
          <div class="bg-rainbow" style="height:${isMini ? '26px' : isTable ? '38px' : isLarge ? '98px' : '50px'};display:flex;flex-direction:column;justify-content:center;align-items:center;color:#fff;padding-top:${isLarge ? '22px' : '10px'};text-shadow:0 1px 3px rgba(0,0,0,.65);">
            <div style="font-weight:900;font-size:${isMini ? '6.5px' : isTable ? '8px' : isLarge ? '16px' : '9px'};">WILD PROPERTY</div>
            ${!isMini ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '13px' : '8px'};font-weight:800;">جوكر كل الألوان</div>` : ''}
          </div>
          <div style="flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:${isMini ? '2px' : '6px'};gap:${isLarge ? '8px' : '3px'};">
            ${assigned && !isMini ? `<span style="background:${assigned.hex};color:${assigned.text};padding:2px 7px;border-radius:999px;font-size:${isLarge ? '12px' : '8px'};font-weight:800;">${assigned.en}</span>` : ''}
            ${!isMini ? `<div style="font-size:${isLarge ? '11.5px' : '8px'};font-weight:700;color:#2b312e;">Use as ANY color. Cannot be banked.</div>` : `<div style="font-size:8px;font-weight:900;">★</div>`}
            ${!isMini ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '12px' : '8px'};font-weight:700;color:#4a5450;">تُستخدم كأي لون • لا تُدفع</div>` : ''}
          </div>`);
      } else {
        const cA = COLOR_SETS[card.colors[0]], cB = COLOR_SETS[card.colors[1]];
        const active = card.assignedColor || card.colors[0];
        const topC = active === card.colors[0] ? cA : cB;
        const botC = active === card.colors[0] ? cB : cA;
        inner.insertAdjacentHTML('beforeend', `
          <div style="background:${topC.hex};color:${topC.text};padding:${isMini ? '10px 2px 3px' : isTable ? '15px 2px 4px' : isLarge ? '36px 8px 10px' : '17px 3px 5px'};border-bottom:2px solid #fff;">
            <div style="font-weight:900;font-size:${isMini ? '6.5px' : isTable ? '7.5px' : isLarge ? '15px' : '8.5px'};text-transform:uppercase;">${topC.en}</div>
            ${!isMini ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '12px' : '7.5px'};font-weight:700;">${topC.ar}</div>` : ''}
          </div>
          <div style="flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:4px;gap:2px;">
            <div style="font-size:${isLarge ? '12px' : '7.5px'};font-weight:900;">↔ WILD</div>
            ${!isMini ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '12.5px' : '8px'};font-weight:800;color:#414a46;">قابل للقلب</div>` : ''}
          </div>
          <div style="background:${botC.hex};color:${botC.text};padding:${isMini ? '3px 2px' : isTable ? '4px 2px' : isLarge ? '12px 8px' : '5px 3px'};border-top:2px solid #fff;">
            <div style="font-weight:900;font-size:${isMini ? '6.5px' : isTable ? '7.5px' : isLarge ? '15px' : '8.5px'};text-transform:uppercase;">${botC.en}</div>
            ${!isMini ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '12px' : '7.5px'};font-weight:700;">${botC.ar}</div>` : ''}
          </div>`);
      }
    } else if (card.type === 'action') {
      const m = ACTION_META[card.action];
      inner.insertAdjacentHTML('beforeend', `
        <div style="background:${m.accent};color:#fff;padding:${isMini ? '10px 2px 3px' : isLarge ? '34px 10px 10px' : '16px 4px 5px'};border-bottom:1.5px solid rgba(0,0,0,.2);">
          <div style="font-weight:900;font-size:${isMini ? '6px' : isTable ? '7px' : isLarge ? '14px' : '7.5px'};opacity:.9;">ACTION</div>
          <div style="font-weight:900;font-size:${isMini ? '6.5px' : isTable ? '7.8px' : isLarge ? '17px' : '9px'};line-height:1.1;margin-top:1px;">${m.en}</div>
          ${!isMini ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '14px' : '8.5px'};font-weight:800;margin-top:2px;">${m.ar}</div>` : ''}
        </div>
        <div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:${isMini ? '3px' : isLarge ? '14px 12px' : '6px 5px'};gap:${isLarge ? '10px' : '4px'};">
          <div style="width:${isMini ? '18px' : isTable ? '24px' : isLarge ? '54px' : '28px'};height:${isMini ? '18px' : isTable ? '24px' : isLarge ? '54px' : '28px'};border-radius:999px;background:${m.accent}18;padding:${isLarge ? '10px' : '4px'};border:1.5px solid ${m.accent}55;">
            ${getActionIcon(card.action, m.accent)}
          </div>
          ${!isMini && !isTable ? `
            <div style="font-size:${isLarge ? '12px' : '7.8px'};line-height:1.25;color:#222825;font-weight:700;">${m.enDesc}</div>
            <div class="card-ar card-ar-text" style="font-size:${isLarge ? '13px' : '8.3px'};line-height:1.28;color:#3d4743;font-weight:800;">${m.arDesc}</div>` : ''}
        </div>`);
    } else if (card.type === 'rent') {
      const swatch = card.isWild
        ? `<div class="bg-rainbow" style="width:${isMini ? '24px' : isTable ? '34px' : isLarge ? '92px' : '48px'};height:${isMini ? '24px' : isTable ? '34px' : isLarge ? '92px' : '48px'};border-radius:999px;border:2.5px solid #2b2a26;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:900;font-size:${isLarge ? '18px' : '9px'};">ALL</div>`
        : `<div style="width:${isMini ? '24px' : isTable ? '34px' : isLarge ? '92px' : '48px'};height:${isMini ? '24px' : isTable ? '34px' : isLarge ? '92px' : '48px'};border-radius:999px;border:2.5px solid #2b2a26;overflow:hidden;display:flex;flex-direction:column;">
             <div style="flex:1;background:${COLOR_SETS[card.colors[0]].hex};"></div>
             <div style="flex:1;background:${COLOR_SETS[card.colors[1]].hex};"></div>
           </div>`;
      const pairEn = card.isWild ? 'Any Color • 1 Player' : `${COLOR_SETS[card.colors[0]].en} / ${COLOR_SETS[card.colors[1]].en}`;
      const pairAr = card.isWild ? 'أي لون • لاعب واحد' : `${COLOR_SETS[card.colors[0]].ar} / ${COLOR_SETS[card.colors[1]].ar}`;
      inner.insertAdjacentHTML('beforeend', `
        <div style="background:#3A3122;color:#f7dfa0;padding:${isMini ? '10px 2px 3px' : isLarge ? '34px 8px 10px' : '15px 3px 5px'};">
          <div style="font-weight:900;font-size:${isMini ? '6.5px' : isTable ? '8px' : isLarge ? '19px' : '10px'};">${card.isWild ? 'WILD RENT' : 'RENT'}</div>
          ${!isMini ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '14px' : '8.5px'};font-weight:800;">${card.isWild ? 'إيجار شامل' : 'بطاقة إيجار'}</div>` : ''}
        </div>
        <div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:${isMini ? '2px' : isLarge ? '14px 10px' : '6px 4px'};gap:${isLarge ? '10px' : '4px'};">
          ${swatch}
          ${!isMini ? `<div style="font-size:${isLarge ? '12px' : isTable ? '6.8px' : '8px'};font-weight:800;color:#222;">${pairEn}</div>` : ''}
          ${!isMini && !isTable ? `<div class="card-ar card-ar-text" style="font-size:${isLarge ? '13px' : '8.2px'};font-weight:800;color:#444;">${pairAr}</div>` : ''}
        </div>`);
    }
    return el;
  }

  /* =====================================================
     5. DIALOG PROMISE HELPERS
     ===================================================== */
  function closePrompt(val = null) {
    const res = app.activePromptResolve;
    app.activePromptResolve = null;
    if (dlgPrompt.open) dlgPrompt.close();
    if (res) res(val);
  }

  function openPrompt({ title, bodyEl, footerEl = null, cancellable = false }) {
    return new Promise((resolve) => {
      app.activePromptResolve = resolve;
      $('dlg-prompt-title').textContent = title;
      const body = $('dlg-prompt-body');
      body.innerHTML = ''; body.appendChild(bodyEl);
      const footer = $('dlg-prompt-footer');
      footer.innerHTML = '';
      if (footerEl) { footer.appendChild(footerEl); footer.style.display = 'flex'; }
      else footer.style.display = 'none';
      const cancelBtn = $('dlg-prompt-cancel');
      if (cancellable) { cancelBtn.style.display = 'inline-flex'; cancelBtn.onclick = () => closePrompt(null); }
      else cancelBtn.style.display = 'none';
      if (!dlgPrompt.open) dlgPrompt.showModal();
    });
  }

  dlgPrompt.addEventListener('cancel', (e) => {
    if ($('dlg-prompt-cancel').style.display === 'none') e.preventDefault();
  });
  dlgPrompt.addEventListener('close', () => {
    if (app.activePromptResolve) {
      const r = app.activePromptResolve;
      app.activePromptResolve = null;
      r(null);
    }
  });

  async function promptChooseColor(colors, title = 'اختر لون المجموعة') {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;';
    colors.forEach(k => {
      const cfg = COLOR_SETS[k];
      const b = document.createElement('button');
      b.type = 'button';
      b.style.cssText = `background:${cfg.hex};color:${cfg.text};padding:12px;border-radius:12px;border:2px solid rgba(255,255,255,.3);font-weight:900;display:flex;flex-direction:column;align-items:center;gap:3px;`;
      b.innerHTML = `<span>${cfg.ar}</span><span dir="ltr" style="font-size:11px;opacity:.9;">${cfg.en} (${cfg.req})</span>`;
      b.onclick = () => closePrompt(k);
      wrap.appendChild(b);
    });
    return openPrompt({ title, bodyEl: wrap, cancellable: true });
  }

  async function promptChooseTargetPlayer(candidates, title = 'اختر اللاعب المستهدف') {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;';
    candidates.forEach(p => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn-soft';
      b.style.cssText = 'padding:14px;display:flex;align-items:center;justify-content:space-between;text-align:right;';
      b.innerHTML = `<div><div style="font-weight:900;font-size:14px;">${p.name}</div><div style="font-size:11px;color:var(--muted-light);">البنك: $${getBankTotal(p)}M • مكتمل: ${countCompleteSets(p)}/3</div></div><span class="pill pill-gold">اختيار</span>`;
      b.onclick = () => closePrompt(p.id);
      wrap.appendChild(b);
    });
    return openPrompt({ title, bodyEl: wrap, cancellable: true });
  }

  async function promptChooseDoubleRent(player, maxAllowed) {
    const doubles = player.hand.filter(c => c.type === 'action' && c.action === 'doubleRent');
    if (doubles.length === 0 || maxAllowed <= 0) return 0;
    const wrap = document.createElement('div');
    wrap.style.cssText = 'text-align:center;display:flex;flex-direction:column;gap:12px;';
    wrap.innerHTML = `<p style="margin:0;font-size:14px;">هل تريد دمج <strong dir="ltr">Double The Rent</strong> لمضاعفة الإيجار؟</p>`;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;';
    [[0, 'عادي (×1)', 'btn-soft'], [1, 'مضاعفة (×2)', 'btn-gold']].forEach(([n, lbl, cls]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = cls; b.textContent = lbl;
      b.onclick = () => closePrompt(n);
      row.appendChild(b);
    });
    if (doubles.length >= 2 && maxAllowed >= 2) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn-danger'; b.textContent = 'مضاعفتان! (×4)';
      b.onclick = () => closePrompt(2);
      row.appendChild(b);
    }
    wrap.appendChild(row);
    return openPrompt({ title: 'مضاعفة الإيجار؟', bodyEl: wrap, cancellable: true });
  }

  async function promptChoosePropertyFromPlayers(players, excludeComplete, title) {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:12px;';
    let any = false;
    players.forEach(p => {
      const list = [];
      for (const k of COLOR_KEYS) {
        if (excludeComplete && getSetInfo(p, k).complete) continue;
        p.sets[k].cards.forEach(c => list.push({ card: c, color: k }));
      }
      if (list.length === 0) return;
      any = true;
      const box = document.createElement('div');
      box.style.cssText = 'padding:10px;border-radius:12px;background:rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.1);';
      box.innerHTML = `<div style="font-size:12px;font-weight:900;color:#f7dfa0;margin-bottom:8px;">${p.name}</div>`;
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;';
      list.forEach(({ card, color }) => {
        const el = renderCardEl(card, 'select');
        el.onclick = () => closePrompt({ playerId: p.id, cardId: card.id, color });
        row.appendChild(el);
      });
      box.appendChild(row);
      wrap.appendChild(box);
    });
    if (!any) { showToast('لا توجد عقارات متاحة لهذا الإجراء.', 'alert'); return null; }
    return openPrompt({ title, bodyEl: wrap, cancellable: true });
  }

  async function promptChooseCompleteSet(opponents) {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;';
    opponents.forEach(p => {
      COLOR_KEYS.forEach(k => {
        const info = getSetInfo(p, k);
        if (!info.complete) return;
        const cfg = COLOR_SETS[k];
        const b = document.createElement('button');
        b.type = 'button';
        b.style.cssText = `background:${cfg.hex};color:${cfg.text};padding:14px;border-radius:12px;border:2px solid rgba(255,255,255,.3);text-align:right;font-weight:800;`;
        b.innerHTML = `<div>${cfg.ar} — <span dir="ltr">${cfg.en}</span></div><div style="font-size:12px;opacity:.92;margin-top:4px;">المالك: ${p.name} (${info.count} بطاقات)${info.houses ? ' 🏠' : ''}${info.hotels ? ' 🏨' : ''}</div>`;
        b.onclick = () => closePrompt({ playerId: p.id, color: k });
        wrap.appendChild(b);
      });
    });
    return openPrompt({ title: 'كاسر الصفقة — اختر مجموعة كاملة لسرقتها', bodyEl: wrap, cancellable: true });
  }

  async function promptJustSayNo(responderName, actionLabel, attackerName, isCountering = false) {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'text-align:center;display:flex;flex-direction:column;gap:14px;';
    wrap.innerHTML = `
      <div style="font-size:14px;line-height:1.6;">
        <strong style="color:#f7dfa0;">${attackerName}</strong> ${isCountering ? 'يرد بـ Just Say No! على:' : 'يلعب ضدك:'}
        <div style="font-size:16px;font-weight:900;color:#fff;margin-top:6px;">${actionLabel}</div>
      </div>
      <div style="font-size:12px;color:var(--muted-light);">لديك <strong dir="ltr">Just Say No!</strong> — هل تريد استخدامها؟</div>`;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:10px;justify-content:center;flex-wrap:wrap;';
    const bYes = document.createElement('button');
    bYes.type = 'button'; bYes.className = 'btn-emerald';
    bYes.textContent = '🛡️ نعم — قل لا فقط! (Just Say No!)';
    bYes.onclick = () => closePrompt(true);
    const bNo = document.createElement('button');
    bNo.type = 'button'; bNo.className = 'btn-soft';
    bNo.textContent = 'لا، تقبّل الحركة';
    bNo.onclick = () => closePrompt(false);
    row.append(bYes, bNo);
    wrap.appendChild(row);
    return openPrompt({ title: `دفاع ${responderName}`, bodyEl: wrap, cancellable: false });
  }

  async function promptPayment(items, creditorName, debtorName, amount, reasonLabel) {
    const totalAvail = items.reduce((s, it) => s + it.card.value, 0);
    if (totalAvail === 0) return [];
    const mustPayAll = totalAvail <= amount;
    const selected = new Set(mustPayAll ? items.map(it => it.card.id) : []);

    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;';
    const hdr = document.createElement('div');
    hdr.style.cssText = 'padding:10px 12px;border-radius:12px;background:rgba(0,0,0,.3);border:1px solid var(--gold-dim);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:13px;';
    hdr.innerHTML = `
      <div><strong>${reasonLabel}</strong><div style="font-size:11px;color:var(--muted-light);">المستلم: ${creditorName} • لا يوجد باقٍ!</div></div>
      <div style="display:flex;gap:6px;">
        <span class="pill pill-red">المطلوب: $${amount}M</span>
        <span id="pay-sum" class="pill pill-gold">المختار: $0M</span>
      </div>`;
    wrap.appendChild(hdr);

    if (mustPayAll) {
      const w = document.createElement('div');
      w.style.cssText = 'font-size:12px;font-weight:700;color:#ffd4d4;background:#521818;padding:8px 12px;border-radius:9px;';
      w.textContent = `إجمالي ما تملكه ($${totalAvail}M) أقل من أو يساوي المطلوب — يجب دفع الكل.`;
      wrap.appendChild(w);
    }

    const grid = document.createElement('div');
    grid.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;justify-content:center;';
    wrap.appendChild(grid);

    const warnExcess = document.createElement('div');
    warnExcess.style.cssText = 'text-align:center;font-size:12px;font-weight:700;color:#f7dfa0;min-height:18px;';
    wrap.appendChild(warnExcess);

    const footer = document.createElement('div');
    footer.style.cssText = 'width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;';
    const hint = document.createElement('span');
    hint.style.cssText = 'font-size:12px;color:var(--muted-light);';
    hint.textContent = 'اختر الأوراق للدفع (من البنك أو العقارات)';
    const btnConfirm = document.createElement('button');
    btnConfirm.type = 'button'; btnConfirm.className = 'btn-gold'; btnConfirm.textContent = 'تأكيد الدفع';
    footer.append(hint, btnConfirm);

    function update() {
      const sum = items.filter(it => selected.has(it.card.id)).reduce((s, it) => s + it.card.value, 0);
      const pill = wrap.querySelector('#pay-sum');
      if (pill) {
        pill.textContent = `المختار: $${sum}M`;
        pill.className = 'pill ' + ((mustPayAll || sum >= amount) ? 'pill-green' : 'pill-gold');
      }
      warnExcess.textContent = (!mustPayAll && sum > amount) ? `ملاحظة: لا يوجد باقٍ — ستدفع زيادة $${sum - amount}M` : '';
      btnConfirm.disabled = !(mustPayAll || sum >= amount);
    }

    items.forEach(it => {
      const slot = document.createElement('div');
      slot.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:4px;';
      const cEl = renderCardEl(it.card, 'select', { selected: selected.has(it.card.id) });
      const tag = document.createElement('span');
      tag.className = 'pill ' + (it.source === 'bank' ? 'pill-green' : '');
      tag.style.fontSize = '10px';
      tag.textContent = it.source === 'bank' ? 'البنك' : it.source === 'property' ? COLOR_SETS[it.color].ar : it.source === 'house' ? 'منزل' : 'فندق';
      cEl.onclick = () => {
        if (mustPayAll) return;
        if (selected.has(it.card.id)) { selected.delete(it.card.id); cEl.classList.remove('selected'); }
        else { selected.add(it.card.id); cEl.classList.add('selected'); }
        Sound.card(); update();
      };
      slot.append(cEl, tag);
      grid.appendChild(slot);
    });

    btnConfirm.onclick = () => closePrompt(items.filter(it => selected.has(it.card.id)));
    update();
    return openPrompt({ title: `دفع مستحقات — ${debtorName}`, bodyEl: wrap, footerEl: footer, cancellable: false });
  }

  /* =====================================================
     6. WEBSOCKET ONLINE CLIENT
     ===================================================== */
  function getWsUrl() {
    if (app.serverUrl) {
      const cleaned = app.serverUrl.trim().replace(/\/+$/, '');
      if (cleaned.startsWith('ws://') || cleaned.startsWith('wss://')) return cleaned;
      if (cleaned.startsWith('http://')) return cleaned.replace(/^http/, 'ws');
      if (cleaned.startsWith('https://')) return cleaned.replace(/^https/, 'wss');
      return 'wss://' + cleaned;
    }
    if (location.protocol === 'file:') return 'ws://localhost:3000';
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}`;
  }

  function wsSend(type, payload = {}) {
    if (app.ws && app.ws.readyState === 1) {
      app.ws.send(JSON.stringify({ type, ...payload }));
      return true;
    }
    showToast('لا يوجد اتصال بالسيرفر حالياً.', 'alert');
    return false;
  }

  function connectWS(silent = false) {
    if (app.ws && (app.ws.readyState === 0 || app.ws.readyState === 1)) return;
    let url;
    try { url = getWsUrl(); } catch { return; }
    try {
      const ws = new WebSocket(url);
      app.ws = ws;
      ws.onopen = () => {
        app.wsConnected = true;
        updateConnectionBadge();
        // Auto-rejoin room if we had one in this session
        const savedRoom = lsGet('md_last_room');
        const params = new URLSearchParams(location.search);
        const urlRoom = params.get('room');
        if (urlRoom && !app.roomCode) {
          $('join-code-input').value = urlRoom.toUpperCase();
          document.querySelector('[data-tab="online"]').click();
        } else if (savedRoom && app.mode === 'online' && app.roomCode) {
          wsSend('join_room', { roomCode: savedRoom, playerToken, name: getMyNameInput() });
        }
      };
      ws.onclose = () => {
        app.wsConnected = false;
        updateConnectionBadge();
        if (app.mode === 'online' && app.roomCode) {
          showToast('انقطع الاتصال بالسيرفر — جاري إعادة المحاولة...', 'alert');
          setTimeout(() => connectWS(true), 2500);
        }
      };
      ws.onerror = () => {
        if (!silent && !app.wsConnected) updateConnectionBadge();
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        handleServerMessage(msg);
      };
    } catch {
      app.wsConnected = false;
      updateConnectionBadge();
    }
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case 'error':
        Sound.alert();
        showToast(msg.message, 'alert', 3400);
        break;
      case 'event_toast':
        showToast(msg.text, msg.kind || 'normal');
        if (msg.kind === 'alert') Sound.alert();
        else if (msg.kind === 'win') Sound.win();
        break;
      case 'room_joined':
        app.mode = 'online';
        app.roomCode = msg.roomCode;
        app.isHost = msg.isHost;
        lsSet('md_last_room', msg.roomCode);
        updateConnectionBadge();
        if (dlgSetup.open) dlgSetup.close();
        if (msg.lobby) {
          app.lobby = msg.lobby;
          renderLobby();
          if (!dlgLobby.open) dlgLobby.showModal();
        } else if (msg.view) {
          if (dlgLobby.open) dlgLobby.close();
          app.view = msg.view;
          render();
          handleOnlinePendingPrompt(msg.view.pending);
        }
        break;
      case 'lobby_update':
        app.lobby = msg.lobby;
        if (msg.lobby.seats) {
          const me = msg.lobby.seats.find(s => s.isHost && app.view && s.id === app.view.myPlayerId);
          if (me) app.isHost = true;
        }
        renderLobby();
        break;
      case 'game_state':
        app.mode = 'online';
        app.view = msg.view;
        app.isHost = msg.view.isHost;
        app.showArOnCards = msg.view.showArOnCards ?? app.showArOnCards;
        if (dlgLobby.open) dlgLobby.close();
        if (dlgSetup.open) dlgSetup.close();
        render();
        handleOnlinePendingPrompt(msg.view.pending);
        if (msg.view.phase === 'ended' && msg.view.winnerId !== null) {
          Sound.win();
          openWinDialog(msg.view.players[msg.view.winnerId], msg.view.winSets, msg.view.myPlayerId);
        } else if (dlgWin.open) {
          dlgWin.close();
        }
        break;
      case 'chat_msg':
        app.chat.push(msg);
        if (!dlgChat.open) {
          app.unreadChat++;
          $('chat-badge').textContent = `(${app.unreadChat})`;
          showToast(`💬 ${msg.fromName}: ${msg.text}`, 'normal', 2500);
        }
        renderChat();
        break;
      case 'room_closed':
        showToast(msg.reason || 'أُغلقت الغرفة.', 'alert', 3500);
        app.roomCode = null; app.lobby = null; app.view = null;
        lsSet('md_last_room', '');
        if (dlgLobby.open) dlgLobby.close();
        updateConnectionBadge();
        dlgSetup.showModal();
        break;
    }
  }

  async function handleOnlinePendingPrompt(pending) {
    if (!pending || !pending.isMine) {
      app.lastShownPendingKey = null;
      return;
    }
    const key = `${pending.type}_${pending.actionLabel || pending.reasonLabel}_${pending.amount || 0}_${pending.isCancelling}`;
    if (app.lastShownPendingKey === key) return;
    app.lastShownPendingKey = key;

    if (pending.type === 'jsn') {
      Sound.alert();
      const res = await promptJustSayNo(pending.responderName, pending.actionLabel, pending.attackerName, pending.isCancelling);
      wsSend('jsn_response', { play: Boolean(res) });
    } else if (pending.type === 'payment') {
      Sound.rent();
      const chosen = await promptPayment(pending.payableItems, pending.creditorName, pending.debtorName, pending.amount, pending.reasonLabel);
      wsSend('payment_response', {
        items: (chosen || []).map(it => ({ source: it.source, color: it.color, cardId: it.card.id })),
      });
    }
  }

  function getInviteUrl() {
    if (!app.roomCode) return '';
    const base = location.protocol === 'file:' ? 'http://localhost:3000' : `${location.origin}${location.pathname}`;
    return `${base}?room=${app.roomCode}`;
  }

  function renderLobby() {
    const lb = app.lobby;
    if (!lb) return;
    $('lobby-code').textContent = lb.roomCode;
    const url = getInviteUrl();
    $('lobby-link-preview').textContent = url;
    const waText = encodeURIComponent(`تعال نلعب صفقة مونوبولي! 🎴\nكود الغرفة: ${lb.roomCode}\nرابط الدخول: ${url}`);
    $('btn-share-wa').href = `https://wa.me/?text=${waText}`;
    $('btn-share-native').style.display = navigator.share ? 'inline-flex' : 'none';

    const lanBox = $('lobby-lan-links');
    if (lb.lanUrls && lb.lanUrls.length > 0 && (location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      lanBox.innerHTML = `على نفس شبكة الواي فاي: <span dir="ltr" style="font-weight:800;">${lb.lanUrls[0]}</span>`;
    } else {
      lanBox.textContent = '';
    }

    $('lobby-count').textContent = `${lb.seats.length}/${lb.maxPlayers}`;
    const seatsEl = $('lobby-seats');
    seatsEl.innerHTML = '';
    lb.seats.forEach(s => {
      const row = document.createElement('div');
      row.className = 'seat-row';
      row.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;">
          <span>${s.isAI ? '🤖' : s.connected ? '🟢' : '🔴'}</span>
          <strong>${s.name}</strong>
          ${s.isHost ? '<span class="pill pill-gold">المضيف</span>' : ''}
        </div>`;
      if (app.isHost && s.id > 0) {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'btn-soft'; btn.textContent = 'إزالة';
        btn.onclick = () => wsSend('remove_seat', { seatIdx: s.id });
        row.appendChild(btn);
      }
      seatsEl.appendChild(row);
    });

    $('btn-lobby-add-bot').style.display = (app.isHost && lb.seats.length < lb.maxPlayers) ? 'inline-flex' : 'none';
    $('lobby-host-settings').style.display = app.isHost ? 'flex' : 'none';
    document.querySelectorAll('.lobby-max').forEach(b => b.classList.toggle('active', Number(b.dataset.max) === lb.maxPlayers));
    $('btn-lobby-start').style.display = app.isHost ? 'block' : 'none';
    $('btn-lobby-start').disabled = lb.seats.length < 2;
    $('lobby-wait-msg').style.display = app.isHost ? 'none' : 'block';
  }

  function renderChat() {
    const box = $('chat-messages');
    box.innerHTML = '';
    if (app.chat.length === 0) {
      box.innerHTML = '<div style="text-align:center;color:var(--muted-light);font-size:12px;margin:auto;">لا توجد رسائل بعد</div>';
      return;
    }
    app.chat.forEach(m => {
      const div = document.createElement('div');
      div.style.cssText = 'padding:6px 10px;border-radius:8px;background:rgba(255,255,255,.07);font-size:12px;';
      div.innerHTML = `<strong style="color:#f7dfa0;">${m.fromName}:</strong> <span>${m.text}</span> <span style="float:left;font-size:10px;color:var(--muted-light);">${m.time}</span>`;
      box.appendChild(div);
    });
    box.scrollTop = box.scrollHeight;
  }

  /* =====================================================
     7. OFFLINE GAME ENGINE (VS AI & PASS-AND-PLAY)
     ===================================================== */
  const BOT_NAMES = ['خالد (ذكي)', 'ليلى (ذكية)', 'عمر (ذكي)'];
  const LOCAL_NAMES = ['اللاعب 1', 'اللاعب 2', 'اللاعب 3', 'اللاعب 4'];

  function offDraw() {
    if (app.deck.length === 0) {
      if (app.discard.length === 0) return null;
      app.deck = shuffle(app.discard);
      app.discard = [];
      offLog('تمت إعادة خلط كومة الرمي وتكوين كومة سحب جديدة.');
    }
    return app.deck.pop();
  }

  function offLog(text, kind = 'normal') {
    const time = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    app.log.unshift({ text, kind, time });
    if (app.log.length > 80) app.log.pop();
    syncOfflineView();
  }

  function syncOfflineView() {
    if (app.mode !== 'offline') return;
    app.view = {
      mode: 'offline',
      phase: app.phase,
      deckCount: app.deck.length,
      discardCount: app.discard.length,
      discardTop: app.discard.length ? app.discard[app.discard.length - 1] : null,
      turnIdx: app.turnIdx,
      actionsLeft: app.actionsLeft,
      myPlayerId: app.viewerIdx,
      isHost: true,
      log: app.log,
      winnerId: app.winnerId,
      winSets: app.winSets,
      pending: null,
      players: app.players.map((p, idx) => ({
        ...p,
        connected: true,
        handCount: p.hand.length,
        hand: idx === app.viewerIdx ? p.hand : [],
      })),
    };
  }

  function offRemoveHand(p, id) {
    const i = p.hand.findIndex(c => c.id === id);
    return i === -1 ? null : p.hand.splice(i, 1)[0];
  }

  function offOverflowBuildings(p, col) {
    const s = p.sets[col];
    if (!getSetInfo(p, col).complete && (s.houses > 0 || s.hotels > 0)) {
      while (s.houses > 0) { s.houses--; p.bank.push({ id: `bh_${Math.random()}`, type: 'action', action: 'house', value: 3, en: 'House', ar: 'منزل', enDesc: ACTION_META.house.enDesc, arDesc: ACTION_META.house.arDesc }); }
      while (s.hotels > 0) { s.hotels--; p.bank.push({ id: `bht_${Math.random()}`, type: 'action', action: 'hotel', value: 4, en: 'Hotel', ar: 'فندق', enDesc: ACTION_META.hotel.enDesc, arDesc: ACTION_META.hotel.arDesc }); }
    }
  }

  function offCheckWinner() {
    for (const p of app.players) {
      if (countCompleteSets(p) >= 3) {
        app.phase = 'ended';
        app.winnerId = p.id;
        app.winSets = COLOR_KEYS.filter(k => getSetInfo(p, k).complete);
        Sound.win();
        offLog(`🏆 فاز ${p.name}!`, 'win');
        syncOfflineView(); render();
        openWinDialog(p, app.winSets, app.viewerIdx);
        return true;
      }
    }
    return false;
  }

  function startOfflineMatch() {
    app.mode = 'offline';
    app.roomCode = null;
    app.sessionId++;
    app.deck = buildDeck();
    app.discard = [];
    app.log = [];
    app.winnerId = null;
    app.winSets = [];
    app.players = [];
    app.viewerIdx = 0;

    const p1Name = getMyNameInput() || (app.offlineKind === 'ai' ? 'أنت' : LOCAL_NAMES[0]);
    for (let i = 0; i < app.offlineCount; i++) {
      const isAI = app.offlineKind === 'ai' && i > 0;
      const name = i === 0 ? p1Name : (app.offlineKind === 'ai' ? BOT_NAMES[i - 1] : LOCAL_NAMES[i]);
      const p = { id: i, name, isAI, hand: [], bank: [], sets: createEmptySets() };
      for (let d = 0; d < 5; d++) { const c = offDraw(); if (c) p.hand.push(c); }
      app.players.push(p);
    }

    if (dlgSetup.open) dlgSetup.close();
    if (dlgWin.open) dlgWin.close();
    updateConnectionBadge();
    offLog(`بدأت مباراة أوفلاين (${app.offlineCount} لاعبين)!`);
    offBeginTurn(0);
  }

  function offBeginTurn(idx) {
    if (app.phase === 'ended') return;
    app.turnIdx = idx;
    app.actionsLeft = 3;
    const p = app.players[idx];
    const drawNum = p.hand.length === 0 ? 5 : 2;
    for (let i = 0; i < drawNum; i++) { const c = offDraw(); if (c) p.hand.push(c); }
    offLog(`🎲 دور ${p.name} — ${drawNum === 2 ? 'سحب بطاقتين' : 'سحب 5 بطاقات'}.`);

    if (p.isAI) {
      app.viewerIdx = 0; app.phase = 'playing';
      syncOfflineView(); render();
      offRunAI(app.sessionId);
    } else if (app.offlineKind === 'local') {
      app.phase = 'busy';
      $('dlg-pass-title').textContent = `دور ${p.name}`;
      $('dlg-pass-sub').textContent = `مرّر الجهاز إلى ${p.name} واضغط المتابعة.`;
      dlgPass.showModal();
      syncOfflineView(); render();
    } else {
      app.viewerIdx = 0; app.phase = 'playing';
      Sound.card(); syncOfflineView(); render();
    }
  }

  function offAdvanceTurn() {
    if (app.phase === 'ended') return;
    offBeginTurn((app.turnIdx + 1) % app.players.length);
  }

  async function offResolveJSN(attacker, defender, actionLabel, sid) {
    let cancel = false, cur = defender, oth = attacker;
    while (true) {
      if (sid !== app.sessionId) return true;
      const card = cur.hand.find(c => c.type === 'action' && c.action === 'justSayNo');
      if (!card) return cancel;
      let play = false;
      if (cur.isAI) {
        const isBig = /Deal Breaker|كاسر الصفقة|Sly Deal|\$[5-9]M|\$10M|×2|×4/.test(actionLabel);
        play = app.difficulty === 'easy' ? (isBig && Math.random() < 0.45) : isBig;
      } else {
        play = await promptJustSayNo(cur.name, actionLabel, oth.name, cancel);
      }
      if (!play) return cancel;
      offRemoveHand(cur, card.id); app.discard.push(card);
      Sound.jsn(); cancel = !cancel;
      const msg = cancel ? `🛡️ ${cur.name} ألغى الحركة بـ Just Say No!` : `⚔️ ${cur.name} رد بـ Just Say No! أخرى!`;
      offLog(msg, 'alert'); showToast(msg, 'alert');
      syncOfflineView(); render();
      if (!(await sleep(600, sid))) return true;
      [cur, oth] = [oth, cur];
    }
  }

  function offAiPickPayment(ai, amount) {
    const items = getPayableItems(ai);
    if (items.reduce((s, it) => s + it.card.value, 0) <= amount) return items;
    const scored = items.map(it => {
      let keep = it.source === 'bank' ? 10 + it.card.value : it.source === 'property'
        ? (getSetInfo(ai, it.color).complete ? 500 : 70 + getSetInfo(ai, it.color).count * 20) + it.card.value
        : 220 + it.card.value;
      return { it, keep };
    }).sort((a, b) => a.keep - b.keep);
    const out = []; let sum = 0;
    for (const s of scored) { if (sum >= amount) break; out.push(s.it); sum += s.it.card.value; }
    for (let i = out.length - 1; i >= 0; i--) {
      if (sum - out[i].card.value >= amount) { sum -= out[i].card.value; out.splice(i, 1); }
    }
    return out;
  }

  async function offCollectDebt(creditor, debtor, amount, reason, sid) {
    if (totalPayableValue(debtor) === 0) {
      offLog(`${debtor.name} لا يملك نقوداً أو عقارات للدفع.`);
      return;
    }
    const chosen = debtor.isAI
      ? offAiPickPayment(debtor, amount)
      : await promptPayment(getPayableItems(debtor), creditor.name, debtor.name, amount, reason);
    let paid = 0;
    for (const it of (chosen || [])) {
      paid += it.card.value;
      if (it.source === 'bank') {
        const i = debtor.bank.findIndex(c => c.id === it.card.id);
        if (i !== -1) creditor.bank.push(debtor.bank.splice(i, 1)[0]);
      } else if (it.source === 'property') {
        const s = debtor.sets[it.color];
        const i = s.cards.findIndex(c => c.id === it.card.id);
        if (i !== -1) {
          const card = s.cards.splice(i, 1)[0];
          offOverflowBuildings(debtor, it.color);
          const dest = card.type === 'property' ? card.color : pickBestColorForWild(creditor, card);
          card.assignedColor = dest;
          creditor.sets[dest].cards.push(card);
        }
      } else if (it.source === 'house' && debtor.sets[it.color].houses > 0) {
        debtor.sets[it.color].houses--;
        creditor.bank.push({ id: `bh_${Math.random()}`, type: 'action', action: 'house', value: 3, en: 'House', ar: 'منزل', enDesc: ACTION_META.house.enDesc, arDesc: ACTION_META.house.arDesc });
        if (debtor.sets[it.color].hotels > 0) {
          debtor.sets[it.color].hotels--;
          debtor.bank.push({ id: `bht_${Math.random()}`, type: 'action', action: 'hotel', value: 4, en: 'Hotel', ar: 'فندق', enDesc: ACTION_META.hotel.enDesc, arDesc: ACTION_META.hotel.arDesc });
        }
      } else if (it.source === 'hotel' && debtor.sets[it.color].hotels > 0) {
        debtor.sets[it.color].hotels--;
        creditor.bank.push({ id: `bht_${Math.random()}`, type: 'action', action: 'hotel', value: 4, en: 'Hotel', ar: 'فندق', enDesc: ACTION_META.hotel.enDesc, arDesc: ACTION_META.hotel.arDesc });
      }
    }
    Sound.coin();
    offLog(`💰 دفع ${debtor.name} ما قيمته $${paid}M إلى ${creditor.name}.`);
    syncOfflineView(); render();
    await sleep(340, sid);
  }

  async function offPlayAction(player, card, opts = {}) {
    const sid = app.sessionId;
    const opps = app.players.filter(p => p.id !== player.id);

    if (card.action === 'passGo') {
      offRemoveHand(player, card.id); app.discard.push(card); app.actionsLeft--;
      const d1 = offDraw(), d2 = offDraw();
      if (d1) player.hand.push(d1); if (d2) player.hand.push(d2);
      Sound.card(); offLog(`▶ ${player.name} لعب Pass Go وسحب بطاقتين.`);
      syncOfflineView(); render(); return true;
    }
    if (card.action === 'house') {
      const vc = COLOR_KEYS.filter(k => COLOR_SETS[k].canBuild && getSetInfo(player, k).complete && getSetInfo(player, k).houses === 0);
      if (!vc.length) { if (!player.isAI) showToast('تحتاج مجموعة كاملة بدون منزل!', 'alert'); return false; }
      const col = opts.color || (vc.length === 1 ? vc[0] : await promptChooseColor(vc, 'اختر مجموعة لبناء منزل (+$3M)'));
      if (!col) return false;
      offRemoveHand(player, card.id); player.sets[col].houses = 1; app.actionsLeft--;
      Sound.setDone(); offLog(`🏠 ${player.name} بنى منزلاً على ${COLOR_SETS[col].ar}.`);
      syncOfflineView(); render(); return true;
    }
    if (card.action === 'hotel') {
      const vc = COLOR_KEYS.filter(k => COLOR_SETS[k].canBuild && getSetInfo(player, k).complete && getSetInfo(player, k).houses >= 1 && getSetInfo(player, k).hotels === 0);
      if (!vc.length) { if (!player.isAI) showToast('تحتاج مجموعة كاملة فيها منزل أولاً!', 'alert'); return false; }
      const col = opts.color || (vc.length === 1 ? vc[0] : await promptChooseColor(vc, 'اختر مجموعة لبناء فندق (+$4M)'));
      if (!col) return false;
      offRemoveHand(player, card.id); player.sets[col].hotels = 1; app.actionsLeft--;
      Sound.setDone(); offLog(`🏨 ${player.name} بنى فندقاً على ${COLOR_SETS[col].ar}.`);
      syncOfflineView(); render(); return true;
    }
    if (card.action === 'birthday') {
      offRemoveHand(player, card.id); app.discard.push(card); app.actionsLeft--;
      Sound.rent(); offLog(`🎂 عيد ميلاد ${player.name}! الجميع يدفع $2M.`, 'alert');
      syncOfflineView(); render();
      for (const opp of opps) {
        if (!(await offResolveJSN(player, opp, `عيد ميلاد ${player.name} ($2M)`, sid))) {
          await offCollectDebt(player, opp, 2, `عيد ميلاد ${player.name}`, sid);
          if (offCheckWinner()) return true;
        }
      }
      return true;
    }
    if (card.action === 'debtCollector') {
      const tid = opts.targetId ?? (opps.length === 1 ? opps[0].id : await promptChooseTargetPlayer(opps, 'محصّل الديون — اختر اللاعب ($5M)'));
      if (tid === null || tid === undefined) return false;
      const opp = app.players.find(p => p.id === tid);
      offRemoveHand(player, card.id); app.discard.push(card); app.actionsLeft--;
      Sound.rent(); offLog(`💸 ${player.name} لعب Debt Collector ضد ${opp.name} ($5M)!`, 'alert');
      syncOfflineView(); render();
      if (!(await offResolveJSN(player, opp, `محصّل الديون ($5M)`, sid))) {
        await offCollectDebt(player, opp, 5, `محصّل الديون من ${player.name}`, sid);
        offCheckWinner();
      }
      return true;
    }
    if (card.type === 'rent') {
      const vc = card.colors.filter(k => getSetInfo(player, k).count > 0);
      if (!vc.length) { if (!player.isAI) showToast('لا تملك عقارات من ألوان هذا الإيجار!', 'alert'); return false; }
      const col = opts.color || (vc.length === 1 ? vc[0] : await promptChooseColor(vc, 'اختر لون الإيجار'));
      if (!col) return false;
      let tid = opts.targetId;
      if (card.isWild && tid === undefined) {
        tid = opps.length === 1 ? opps[0].id : await promptChooseTargetPlayer(opps, `إيجار شامل (${COLOR_SETS[col].ar})`);
        if (tid === null || tid === undefined) return false;
      }
      let dbl = opts.doubleCount ?? (!player.isAI ? await promptChooseDoubleRent(player, app.actionsLeft - 1) : 0);
      if (dbl === null) return false;
      offRemoveHand(player, card.id); app.discard.push(card); app.actionsLeft--;
      let usedDbl = 0;
      for (let i = 0; i < dbl; i++) {
        const dc = player.hand.find(c => c.action === 'doubleRent');
        if (dc && app.actionsLeft > 0) { offRemoveHand(player, dc.id); app.discard.push(dc); app.actionsLeft--; usedDbl++; }
      }
      const totalRent = getSetInfo(player, col).rent * Math.pow(2, usedDbl);
      const targets = card.isWild ? [app.players.find(p => p.id === tid)] : opps;
      Sound.rent(); offLog(`🏘️ ${player.name} طلب إيجار ${COLOR_SETS[col].ar} ($${totalRent}M)!`, 'alert');
      syncOfflineView(); render();
      for (const opp of targets) {
        if (!(await offResolveJSN(player, opp, `إيجار ${COLOR_SETS[col].ar} ($${totalRent}M)`, sid))) {
          await offCollectDebt(player, opp, totalRent, `إيجار ${COLOR_SETS[col].ar} من ${player.name}`, sid);
          if (offCheckWinner()) return true;
        }
      }
      return true;
    }
    if (card.action === 'slyDeal') {
      const pick = opts.pick || await promptChoosePropertyFromPlayers(opps, true, 'صفقة خبيثة — اختر عقاراً لسرقته');
      if (!pick) return false;
      const opp = app.players.find(p => p.id === pick.playerId);
      offRemoveHand(player, card.id); app.discard.push(card); app.actionsLeft--;
      Sound.alert(); syncOfflineView(); render();
      if (!(await offResolveJSN(player, opp, `صفقة خبيثة Sly Deal`, sid))) {
        const i = opp.sets[pick.color].cards.findIndex(c => c.id === pick.cardId);
        if (i !== -1) {
          const stolen = opp.sets[pick.color].cards.splice(i, 1)[0];
          const dest = stolen.type === 'property' ? stolen.color : pickBestColorForWild(player, stolen);
          stolen.assignedColor = dest; player.sets[dest].cards.push(stolen);
          offLog(`🕵️ ${player.name} سرق «${stolen.ar}» من ${opp.name}!`, 'alert');
          syncOfflineView(); render(); offCheckWinner();
        }
      }
      return true;
    }
    if (card.action === 'forcedDeal') {
      const give = opts.givePick || await promptChoosePropertyFromPlayers([player], true, 'اختر عقاراً من عقاراتك لإعطائه');
      if (!give) return false;
      const take = opts.takePick || await promptChoosePropertyFromPlayers(opps, true, 'اختر عقار الخصم الذي ستأخذه');
      if (!take) return false;
      const opp = app.players.find(p => p.id === take.playerId);
      offRemoveHand(player, card.id); app.discard.push(card); app.actionsLeft--;
      Sound.alert(); syncOfflineView(); render();
      if (!(await offResolveJSN(player, opp, `تبادل إجباري Forced Deal`, sid))) {
        const gi = player.sets[give.color].cards.findIndex(c => c.id === give.cardId);
        const ti = opp.sets[take.color].cards.findIndex(c => c.id === take.cardId);
        if (gi !== -1 && ti !== -1) {
          const gc = player.sets[give.color].cards.splice(gi, 1)[0];
          const tc = opp.sets[take.color].cards.splice(ti, 1)[0];
          const doC = gc.type === 'property' ? gc.color : pickBestColorForWild(opp, gc);
          const dmC = tc.type === 'property' ? tc.color : pickBestColorForWild(player, tc);
          gc.assignedColor = doC; tc.assignedColor = dmC;
          opp.sets[doC].cards.push(gc); player.sets[dmC].cards.push(tc);
          offLog(`🔁 ${player.name} بدّل «${gc.ar}» بـ «${tc.ar}»!`, 'alert');
          syncOfflineView(); render(); offCheckWinner();
        }
      }
      return true;
    }
    if (card.action === 'dealBreaker') {
      const validOpps = opps.filter(p => countCompleteSets(p) > 0);
      if (!validOpps.length) { if (!player.isAI) showToast('لا توجد مجموعات كاملة عند الخصوم!', 'alert'); return false; }
      const pick = opts.setPick || await promptChooseCompleteSet(validOpps);
      if (!pick) return false;
      const opp = app.players.find(p => p.id === pick.playerId);
      offRemoveHand(player, card.id); app.discard.push(card); app.actionsLeft--;
      Sound.alert(); syncOfflineView(); render();
      if (!(await offResolveJSN(player, opp, `كاسر الصفقة (${COLOR_SETS[pick.color].ar})`, sid))) {
        const s = opp.sets[pick.color], d = player.sets[pick.color];
        d.cards.push(...s.cards); d.houses += s.houses; d.hotels += s.hotels;
        s.cards = []; s.houses = 0; s.hotels = 0;
        Sound.setDone(); offLog(`💥 ${player.name} سرق مجموعة ${COLOR_SETS[pick.color].ar} الكاملة!`, 'win');
        syncOfflineView(); render(); offCheckWinner();
      }
      return true;
    }
    return false;
  }

  async function offRunAI(sid) {
    const ai = app.players[app.turnIdx];
    if (!ai || !ai.isAI || app.phase !== 'playing') return;
    if (!(await sleep(600, sid))) return;
    let guard = 0;
    while (app.actionsLeft > 0 && ai.hand.length > 0 && app.phase === 'playing' && guard < 12) {
      guard++;
      const opps = app.players.filter(p => p.id !== ai.id);
      const db = ai.hand.find(c => c.action === 'dealBreaker');
      const fullOpps = opps.filter(p => countCompleteSets(p) > 0);
      if (db && fullOpps.length) {
        const tgt = fullOpps[0];
        const col = COLOR_KEYS.filter(k => getSetInfo(tgt, k).complete)[0];
        await offPlayAction(ai, db, { setPick: { playerId: tgt.id, color: col } });
        if (app.phase === 'ended' || !(await sleep(650, sid))) return;
        continue;
      }
      const pg = ai.hand.find(c => c.action === 'passGo');
      if (pg && ai.hand.length <= 7) { await offPlayAction(ai, pg); if (!(await sleep(520, sid))) return; continue; }
      const prop = ai.hand.find(c => c.type === 'property' || c.type === 'wildcard');
      if (prop) {
        const col = prop.type === 'property' ? prop.color : pickBestColorForWild(ai, prop);
        offRemoveHand(ai, prop.id); prop.assignedColor = col; ai.sets[col].cards.push(prop); app.actionsLeft--;
        offLog(`${ai.name} وضع «${prop.ar}» في ${COLOR_SETS[col].ar}.`);
        syncOfflineView(); render();
        if (offCheckWinner()) return;
        if (!(await sleep(520, sid))) return;
        continue;
      }
      const rent = ai.hand.find(c => c.type === 'rent' && c.colors.some(k => getSetInfo(ai, k).count > 0));
      if (rent) {
        const col = rent.colors.filter(k => getSetInfo(ai, k).count > 0).sort((a, b) => getSetInfo(ai, b).rent - getSetInfo(ai, a).rent)[0];
        const dbl = (app.difficulty !== 'easy' && app.actionsLeft >= 2 && getSetInfo(ai, col).rent >= 3 && ai.hand.some(c => c.action === 'doubleRent')) ? 1 : 0;
        await offPlayAction(ai, rent, { color: col, targetId: rent.isWild ? opps[0].id : undefined, doubleCount: dbl });
        if (app.phase === 'ended' || !(await sleep(650, sid))) return;
        continue;
      }
      const dc = ai.hand.find(c => c.action === 'debtCollector');
      if (dc) { await offPlayAction(ai, dc, { targetId: opps.sort((a, b) => totalPayableValue(b) - totalPayableValue(a))[0].id }); if (app.phase === 'ended' || !(await sleep(650, sid))) return; continue; }
      const bd = ai.hand.find(c => c.action === 'birthday');
      if (bd) { await offPlayAction(ai, bd); if (app.phase === 'ended' || !(await sleep(650, sid))) return; continue; }
      const m = ai.hand.filter(c => c.type === 'money').sort((a, b) => b.value - a.value)[0];
      if (m) { offRemoveHand(ai, m.id); ai.bank.push(m); app.actionsLeft--; Sound.coin(); offLog(`${ai.name} وضع $${m.value}M في البنك.`); syncOfflineView(); render(); if (!(await sleep(450, sid))) return; continue; }
      break;
    }
    while (ai.hand.length > 7) {
      const idx = Math.max(0, ai.hand.findIndex(c => c.value <= 2 && c.type !== 'property' && c.type !== 'wildcard'));
      app.discard.push(ai.hand.splice(idx, 1)[0]);
    }
    if (app.phase !== 'ended' && sid === app.sessionId) { await sleep(380, sid); offAdvanceTurn(); }
  }

  /* =====================================================
     8. UNIFIED ACTION DISPATCHER (OFFLINE OR ONLINE)
     ===================================================== */
  function openCardModal(card, ctx = {}) {
    const v = app.view;
    if (!v) return;
    const me = v.players[v.myPlayerId];
    const isMyTurn = v.phase === 'playing' && v.turnIdx === v.myPlayerId && !v.pending;

    $('dlg-card-title').textContent = `${card.ar} — ${card.en}`;
    const body = $('dlg-card-body'); body.innerHTML = '';
    body.appendChild(renderCardEl(card, 'large'));

    const info = document.createElement('div');
    info.style.cssText = 'flex:1;min-width:210px;display:flex;flex-direction:column;gap:10px;';
    info.innerHTML = `
      <div>
        <div style="font-size:18px;font-weight:900;">${card.ar}</div>
        <div dir="ltr" style="font-size:14px;font-weight:700;color:#f7dfa0;text-align:right;">${card.en}</div>
        <div style="margin-top:6px;"><span class="pill pill-gold">القيمة: $${card.value}M</span></div>
      </div>`;
    if (card.type === 'action') {
      info.insertAdjacentHTML('beforeend', `<div style="padding:10px;border-radius:10px;background:rgba(0,0,0,.25);font-size:12px;"><strong>${card.arDesc}</strong><div dir="ltr" style="color:var(--muted-light);margin-top:4px;text-align:left;">${card.enDesc}</div></div>`);
    }

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-direction:column;gap:8px;';

    if (ctx.fromHand && isMyTurn && v.actionsLeft > 0) {
      if (card.type === 'money') {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn-emerald';
        b.textContent = `💰 أضف للبنك (+$${card.value}M)`;
        b.onclick = () => {
          dlgCard.close();
          if (app.mode === 'online') wsSend('play_bank', { cardId: card.id });
          else { offRemoveHand(me, card.id); me.bank.push(card); app.actionsLeft--; Sound.coin(); offLog(`${me.name} وضع $${card.value}M في البنك.`); syncOfflineView(); render(); }
        };
        actions.appendChild(b);
      } else if (card.type === 'property') {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn-gold';
        b.textContent = `🏘️ ضع في مجموعة ${COLOR_SETS[card.color].ar}`;
        b.onclick = () => {
          dlgCard.close();
          if (app.mode === 'online') wsSend('play_property', { cardId: card.id, color: card.color });
          else { offRemoveHand(me, card.id); card.assignedColor = card.color; me.sets[card.color].cards.push(card); app.actionsLeft--; Sound.card(); offLog(`${me.name} وضع «${card.ar}».`); syncOfflineView(); render(); offCheckWinner(); }
        };
        actions.appendChild(b);
      } else if (card.type === 'wildcard') {
        const cols = card.isRainbow ? COLOR_KEYS : card.colors;
        if (card.isRainbow) {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'btn-gold'; b.textContent = '★ اختر اللون وضعها على الطاولة';
          b.onclick = async () => {
            dlgCard.close();
            const col = await promptChooseColor(cols, 'اختر مجموعة للجوكر');
            if (!col) return;
            if (app.mode === 'online') wsSend('play_property', { cardId: card.id, color: col });
            else { offRemoveHand(me, card.id); card.assignedColor = col; me.sets[col].cards.push(card); app.actionsLeft--; Sound.card(); syncOfflineView(); render(); offCheckWinner(); }
          };
          actions.appendChild(b);
        } else {
          cols.forEach(col => {
            const cfg = COLOR_SETS[col];
            const b = document.createElement('button');
            b.type = 'button';
            b.style.cssText = `background:${cfg.hex};color:${cfg.text};padding:10px;border-radius:10px;border:1px solid rgba(255,255,255,.3);font-weight:800;`;
            b.textContent = `ضع كـ ${cfg.ar} (${cfg.en})`;
            b.onclick = () => {
              dlgCard.close();
              if (app.mode === 'online') wsSend('play_property', { cardId: card.id, color: col });
              else { offRemoveHand(me, card.id); card.assignedColor = col; me.sets[col].cards.push(card); app.actionsLeft--; Sound.card(); syncOfflineView(); render(); offCheckWinner(); }
            };
            actions.appendChild(b);
          });
        }
      } else if (card.type === 'action' || card.type === 'rent') {
        const canUse = !(card.type === 'action' && (card.action === 'justSayNo' || card.action === 'doubleRent'));
        if (canUse) {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'btn-gold';
          b.textContent = `⚡ استخدم: ${card.ar}`;
          b.onclick = async () => {
            dlgCard.close();
            if (app.mode === 'online') await dispatchOnlineAction(me, card);
            else await offPlayAction(me, card);
          };
          actions.appendChild(b);
        }
        if (card.value > 0) {
          const bk = document.createElement('button');
          bk.type = 'button'; bk.className = 'btn-emerald';
          bk.textContent = `💰 أو ضعها في البنك ($${card.value}M)`;
          bk.onclick = () => {
            dlgCard.close();
            if (app.mode === 'online') wsSend('play_bank', { cardId: card.id });
            else { offRemoveHand(me, card.id); me.bank.push(card); app.actionsLeft--; Sound.coin(); offLog(`${me.name} وضع «${card.ar}» في البنك.`); syncOfflineView(); render(); }
          };
          actions.appendChild(bk);
        }
      }
    } else if (ctx.onBoardColor && ctx.ownerId === v.myPlayerId && isMyTurn && card.type === 'wildcard') {
      const s = me.sets[ctx.onBoardColor];
      if (s.houses === 0 && s.hotels === 0) {
        const otherCols = card.isRainbow ? COLOR_KEYS.filter(x => x !== ctx.onBoardColor) : card.colors.filter(x => x !== ctx.onBoardColor);
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn-gold';
        b.textContent = card.isRainbow ? '↔ انقل الجوكر للون آخر (مجاناً)' : `↔ اقلب إلى ${COLOR_SETS[otherCols[0]].ar} (مجاناً)`;
        b.onclick = async () => {
          dlgCard.close();
          const toColor = card.isRainbow ? await promptChooseColor(otherCols, 'اختر اللون الجديد') : otherCols[0];
          if (!toColor) return;
          if (app.mode === 'online') wsSend('flip_wildcard', { cardId: card.id, toColor });
          else {
            const i = me.sets[ctx.onBoardColor].cards.findIndex(c => c.id === card.id);
            if (i !== -1) {
              const moved = me.sets[ctx.onBoardColor].cards.splice(i, 1)[0];
              moved.assignedColor = toColor; me.sets[toColor].cards.push(moved);
              Sound.card(); syncOfflineView(); render(); offCheckWinner();
            }
          }
        };
        actions.appendChild(b);
      }
    }

    info.appendChild(actions);
    body.appendChild(info);
    dlgCard.showModal();
  }

  async function dispatchOnlineAction(me, card) {
    const v = app.view;
    const opps = v.players.filter(p => p.id !== me.id);
    if (card.action === 'passGo' || card.action === 'birthday') {
      wsSend('play_action', { cardId: card.id });
    } else if (card.action === 'house') {
      const vc = COLOR_KEYS.filter(k => COLOR_SETS[k].canBuild && getSetInfo(me, k).complete && getSetInfo(me, k).houses === 0);
      if (!vc.length) return showToast('تحتاج مجموعة كاملة بدون منزل!', 'alert');
      const col = vc.length === 1 ? vc[0] : await promptChooseColor(vc, 'اختر المجموعة لبناء منزل');
      if (col) wsSend('play_action', { cardId: card.id, color: col });
    } else if (card.action === 'hotel') {
      const vc = COLOR_KEYS.filter(k => COLOR_SETS[k].canBuild && getSetInfo(me, k).complete && getSetInfo(me, k).houses >= 1 && getSetInfo(me, k).hotels === 0);
      if (!vc.length) return showToast('تحتاج مجموعة كاملة فيها منزل أولاً!', 'alert');
      const col = vc.length === 1 ? vc[0] : await promptChooseColor(vc, 'اختر المجموعة لبناء فندق');
      if (col) wsSend('play_action', { cardId: card.id, color: col });
    } else if (card.action === 'debtCollector') {
      const tid = opps.length === 1 ? opps[0].id : await promptChooseTargetPlayer(opps, 'محصّل الديون ($5M)');
      if (tid !== null && tid !== undefined) wsSend('play_action', { cardId: card.id, targetId: tid });
    } else if (card.type === 'rent') {
      const vc = card.colors.filter(k => getSetInfo(me, k).count > 0);
      if (!vc.length) return showToast('لا تملك عقارات من هذه الألوان!', 'alert');
      const col = vc.length === 1 ? vc[0] : await promptChooseColor(vc, 'اختر لون الإيجار');
      if (!col) return;
      let tid;
      if (card.isWild) {
        tid = opps.length === 1 ? opps[0].id : await promptChooseTargetPlayer(opps, 'اختر لاعباً لتحصيل الإيجار');
        if (tid === null || tid === undefined) return;
      }
      const dbl = await promptChooseDoubleRent(me, v.actionsLeft - 1);
      if (dbl === null) return;
      wsSend('play_action', { cardId: card.id, color: col, targetId: tid, doubleCount: dbl });
    } else if (card.action === 'slyDeal') {
      const pick = await promptChoosePropertyFromPlayers(opps, true, 'صفقة خبيثة — اختر عقاراً');
      if (pick) wsSend('play_action', { cardId: card.id, pick });
    } else if (card.action === 'forcedDeal') {
      const give = await promptChoosePropertyFromPlayers([me], true, 'اختر عقارك للتبادل');
      if (!give) return;
      const take = await promptChoosePropertyFromPlayers(opps, true, 'اختر عقار الخصم');
      if (take) wsSend('play_action', { cardId: card.id, givePick: give, takePick: take });
    } else if (card.action === 'dealBreaker') {
      const valid = opps.filter(p => countCompleteSets(p) > 0);
      if (!valid.length) return showToast('لا توجد مجموعات كاملة عند الخصوم!', 'alert');
      const setPick = await promptChooseCompleteSet(valid);
      if (setPick) wsSend('play_action', { cardId: card.id, setPick });
    }
  }

  /* =====================================================
     9. RENDER TABLE FROM UNIFIED VIEW
     ===================================================== */
  function render() {
    const v = app.view;
    if (!v) return;
    const me = v.players[v.myPlayerId];
    $('deck-count').textContent = String(v.deckCount);
    $('discard-count').textContent = String(v.discardCount);
    $('log-count').textContent = String(v.log.length);
    if (v.log.length) $('last-event').textContent = v.log[0].text;

    const ds = $('discard-slot'); ds.innerHTML = '';
    if (v.discardTop) {
      const c = renderCardEl(v.discardTop, 'mini');
      c.style.width = '100%'; c.style.height = '100%';
      c.onclick = () => openCardModal(v.discardTop);
      ds.appendChild(c);
    } else {
      ds.innerHTML = '<span style="font-size:10px;color:rgba(189,209,198,.7);">فارغ</span>';
    }

    const activeP = v.players[v.turnIdx];
    $('turn-label').textContent = v.phase === 'ended' ? 'انتهت المباراة!' : v.phase === 'discard' ? `تخلّص من الزائد — ${activeP.name}` : `دور: ${activeP.name}`;
    $('turn-dot').style.background = v.phase === 'ended' ? '#34c280' : (activeP.isAI ? '#f08a24' : '#34c280');

    const pips = $('action-pips'); pips.innerHTML = '';
    for (let i = 0; i < 3; i++) {
      const sp = document.createElement('span');
      sp.className = 'action-pip' + (i < v.actionsLeft ? ' filled' : '');
      pips.appendChild(sp);
    }
    $('action-count-text').textContent = `${v.actionsLeft} / 3`;

    // Waiting banner (online)
    const wb = $('waiting-banner');
    if (v.pending && !v.pending.isMine) {
      wb.style.display = 'flex';
      $('waiting-text').textContent = v.pending.type === 'jsn'
        ? `⏳ بانتظار رد ${v.pending.responderName} على Just Say No!...`
        : `⏳ بانتظار قيام ${v.pending.debtorName} بدفع $${v.pending.amount}M...`;
      const takeBtn = $('btn-ai-takeover');
      const targetIdx = v.pending.type === 'jsn' ? v.pending.responderId : v.pending.debtorId;
      const targetDisconnected = !v.players[targetIdx].connected;
      takeBtn.style.display = (app.isHost && targetDisconnected) ? 'inline-flex' : 'none';
      takeBtn.onclick = () => wsSend('ai_takeover', { seatIdx: targetIdx });
    } else if (app.mode === 'online' && !activeP.connected && v.phase !== 'ended') {
      wb.style.display = 'flex';
      $('waiting-text').textContent = `⚠️ ${activeP.name} منقطع عن الاتصال...`;
      const takeBtn = $('btn-ai-takeover');
      takeBtn.style.display = app.isHost ? 'inline-flex' : 'none';
      takeBtn.onclick = () => wsSend('ai_takeover', { seatIdx: activeP.id });
    } else {
      wb.style.display = 'none';
    }

    // End turn button
    const canEnd = v.turnIdx === v.myPlayerId && !me.isAI && (v.phase === 'playing' || v.phase === 'discard') && !v.pending;
    const btnEnd = $('btn-end-turn');
    btnEnd.disabled = !canEnd;
    btnEnd.classList.toggle('pulse-danger', canEnd && (v.phase === 'discard' || v.actionsLeft === 0));
    btnEnd.textContent = (canEnd && v.phase === 'discard') ? `تخلّص من ${me.hand.length - 7} بطاقات` : 'إنهاء الدور';

    // Opponents
    const oppRow = $('opponents-row'); oppRow.innerHTML = '';
    const opps = v.players.filter(p => p.id !== v.myPlayerId);
    oppRow.className = `opponents-grid cols-${Math.min(3, opps.length)}`;
    opps.forEach(p => {
      const isAct = v.turnIdx === p.id && v.phase !== 'ended';
      const el = document.createElement('article');
      el.className = 'table-panel' + (isAct ? ' active-seat' : '');
      el.style.cssText = 'padding:10px 12px;display:flex;flex-direction:column;gap:8px;';
      const head = document.createElement('div');
      head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;';
      head.innerHTML = `
        <div style="display:flex;align-items:center;gap:6px;">
          <span>${p.isAI ? '🤖' : p.connected ? '🟢' : '🔴'}</span>
          <strong style="font-size:13px;">${p.name}</strong>
          ${isAct ? '<span class="pill pill-gold" style="font-size:10px;">يلعب</span>' : ''}
        </div>
        <div style="display:flex;gap:5px;align-items:center;">
          <span class="pill" title="عدد أوراق اليد">🃏 ${p.handCount}</span>
          <button type="button" class="pill pill-green opp-bank" style="cursor:pointer;">💰 $${getBankTotal(p)}M</button>
          <span class="pill pill-gold">✓ ${countCompleteSets(p)}/3</span>
        </div>`;
      head.querySelector('.opp-bank').onclick = () => {
        $('dlg-info-title').textContent = `بنك ${p.name} ($${getBankTotal(p)}M)`;
        const b = $('dlg-info-body'); b.innerHTML = '';
        if (!p.bank.length) b.innerHTML = '<div style="text-align:center;color:var(--muted-light);padding:20px;">البنك فارغ</div>';
        else {
          const r = document.createElement('div'); r.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;';
          p.bank.forEach(c => { const ce = renderCardEl(c, 'select'); ce.onclick = () => { dlgInfo.close(); openCardModal(c); }; r.appendChild(ce); });
          b.appendChild(r);
        }
        dlgInfo.showModal();
      };
      el.appendChild(head);

      const pw = document.createElement('div');
      pw.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;min-height:68px;padding:6px;border-radius:10px;background:rgba(0,0,0,.22);';
      let anyP = false;
      for (const k of COLOR_KEYS) {
        const s = p.sets[k];
        if (!s.cards.length) continue;
        anyP = true;
        const info = getSetInfo(p, k), cfg = COLOR_SETS[k];
        const st = document.createElement('div');
        st.className = 'prop-stack prop-stack-mini' + (info.complete ? ' complete' : '');
        st.innerHTML = `<div style="background:${cfg.hex};color:${cfg.text};font-size:9px;font-weight:900;padding:1px 6px;border-radius:999px;margin-bottom:4px;">${info.count}/${info.req}${info.complete ? ' ✓' : ''}${info.houses ? ' 🏠' : ''}${info.hotels ? ' 🏨' : ''}</div>`;
        s.cards.forEach(c => {
          const ce = renderCardEl(c, 'mini'); ce.classList.add('prop-stack-card');
          ce.onclick = () => openCardModal(c);
          st.appendChild(ce);
        });
        pw.appendChild(st);
      }
      if (!anyP) pw.innerHTML = '<span style="font-size:11px;color:rgba(189,209,198,.6);margin:auto;">لا توجد عقارات بعد</span>';
      el.appendChild(pw);
      oppRow.appendChild(el);
    });

    // My Board
    $('my-name-heading').textContent = `طاولة ${me.name}`;
    $('my-sets-badge').textContent = `المجموعات المكتملة: ${countCompleteSets(me)} / 3`;
    $('my-bank-badge').textContent = `البنك: $${getBankTotal(me)}M`;
    $('my-bank-total').textContent = `$${getBankTotal(me)}M`;
    $('player-board').classList.toggle('active-seat', v.turnIdx === v.myPlayerId && v.phase !== 'ended');

    const mp = $('my-properties'); mp.innerHTML = '';
    let tp = 0;
    for (const k of COLOR_KEYS) {
      const s = me.sets[k];
      if (!s.cards.length) continue;
      tp += s.cards.length;
      const info = getSetInfo(me, k), cfg = COLOR_SETS[k];
      const grp = document.createElement('div');
      grp.className = 'prop-stack' + (info.complete ? ' complete' : '');
      grp.innerHTML = `<div style="background:${cfg.hex};color:${cfg.text};font-size:10px;font-weight:900;padding:2px 8px;border-radius:999px;margin-bottom:5px;white-space:nowrap;">${cfg.ar} ${info.count}/${info.req} • $${info.rent}M${info.complete ? ' ★' : ''}${info.houses ? ' 🏠' : ''}${info.hotels ? ' 🏨' : ''}</div>`;
      s.cards.forEach(c => {
        const ce = renderCardEl(c, 'table'); ce.classList.add('prop-stack-card');
        ce.onclick = () => openCardModal(c, { onBoardColor: k, ownerId: me.id });
        grp.appendChild(ce);
      });
      mp.appendChild(grp);
    }
    $('my-props-count').textContent = `${tp} بطاقة`;
    if (!tp) mp.innerHTML = '<div class="zone-empty">لا توجد عقارات بعد — ضع بطاقات العقارات هنا!</div>';

    const mb = $('my-bank'); mb.innerHTML = '';
    if (!me.bank.length) mb.innerHTML = '<div class="zone-empty">البنك فارغ</div>';
    else me.bank.slice().sort((a, b) => b.value - a.value).forEach(c => {
      const ce = renderCardEl(c, 'table'); ce.onclick = () => openCardModal(c); mb.appendChild(ce);
    });

    // My Hand
    const hand = $('my-hand'); hand.innerHTML = '';
    $('hand-count-badge').textContent = `${me.hand.length} / 7`;
    const isDisc = v.phase === 'discard' && v.turnIdx === v.myPlayerId;
    $('hand-hint').textContent = isDisc
      ? `⚠️ انقر مباشرة على بطاقة للتخلص منها (${me.hand.length - 7} متبقية)`
      : (v.turnIdx === v.myPlayerId && v.phase === 'playing')
        ? (v.actionsLeft > 0 ? 'انقر على أي بطاقة لعرض الترجمة واللعب بها' : 'انتهت حركاتك الثلاث — اضغط إنهاء الدور')
        : 'انتظر دورك...';
    me.hand.forEach(c => {
      const ce = renderCardEl(c, 'hand', { discardMode: isDisc });
      ce.onclick = () => {
        if (isDisc) {
          if (app.mode === 'online') wsSend('discard_card', { cardId: c.id });
          else {
            offRemoveHand(me, c.id); app.discard.push(c); Sound.card();
            if (me.hand.length <= 7) offAdvanceTurn(); else { syncOfflineView(); render(); }
          }
        } else openCardModal(c, { fromHand: true, ownerId: me.id });
      };
      hand.appendChild(ce);
    });
  }

  function openWinDialog(winner, winSets, myId) {
    $('dlg-win-title').textContent = winner.id === myId ? '🎉 مبروك! أنت الفائز!' : `🏆 فاز ${winner.name}!`;
    $('dlg-win-sub').textContent = `أكمل 3 مجموعات عقارية مختلفة! (البنك: $${getBankTotal(winner)}M)`;
    const box = $('dlg-win-sets'); box.innerHTML = '';
    (winSets || []).forEach(k => {
      const cfg = COLOR_SETS[k];
      const sp = document.createElement('span');
      sp.className = 'pill';
      sp.style.cssText = `background:${cfg.hex};color:${cfg.text};padding:6px 12px;font-size:12px;`;
      sp.textContent = `${cfg.ar} (${cfg.en})`;
      box.appendChild(sp);
    });
    const rematchBtn = $('btn-win-rematch');
    rematchBtn.style.display = (app.mode === 'offline' || app.isHost) ? 'block' : 'none';
    if (!dlgWin.open) dlgWin.showModal();
  }

  function getMyNameInput() {
    return ($('setup-player-name').value || '').trim().slice(0, 16) || 'أنت';
  }

  /* =====================================================
     10. WIRING & BOOT
     ===================================================== */
  // Populate rules color table
  COLOR_KEYS.forEach(k => {
    const cfg = COLOR_SETS[k];
    const d = document.createElement('div');
    d.style.cssText = `background:${cfg.hex};color:${cfg.text};padding:8px;border-radius:8px;text-align:center;`;
    d.innerHTML = `<strong>${cfg.ar}</strong><div dir="ltr" style="font-size:10px;">${cfg.en} (${cfg.req})</div><div>${cfg.rent.map(r => `$${r}`).join('/')}M</div>`;
    $('rules-color-table').appendChild(d);
  });

  // Setup tabs
  document.querySelectorAll('.mode-tab').forEach(tab => {
    tab.onclick = () => {
      document.querySelectorAll('.mode-tab').forEach(t => { t.classList.remove('active'); t.setAttribute('aria-selected', 'false'); });
      tab.classList.add('active'); tab.setAttribute('aria-selected', 'true');
      const isOnline = tab.dataset.tab === 'online';
      $('panel-offline').style.display = isOnline ? 'none' : 'flex';
      $('panel-online').style.display = isOnline ? 'flex' : 'none';
      if (isOnline && !app.wsConnected) connectWS();
    };
  });

  document.querySelectorAll('.off-mode').forEach(b => b.onclick = () => {
    document.querySelectorAll('.off-mode').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    app.offlineKind = b.dataset.offmode;
    $('off-diff-wrap').style.display = app.offlineKind === 'ai' ? 'block' : 'none';
  });
  document.querySelectorAll('.off-count').forEach(b => b.onclick = () => {
    document.querySelectorAll('.off-count').forEach(x => x.classList.remove('active'));
    b.classList.add('active'); app.offlineCount = Number(b.dataset.count);
  });
  document.querySelectorAll('.off-diff').forEach(b => b.onclick = () => {
    document.querySelectorAll('.off-diff').forEach(x => x.classList.remove('active'));
    b.classList.add('active'); app.difficulty = b.dataset.diff;
  });
  document.querySelectorAll('.tr-opt').forEach(b => b.onclick = () => {
    document.querySelectorAll('.tr-opt').forEach(x => x.classList.remove('active'));
    b.classList.add('active'); app.showArOnCards = b.dataset.tr === 'always'; applyTranslationMode();
  });

  $('custom-server-url').value = app.serverUrl;
  $('btn-save-server').onclick = () => {
    app.serverUrl = $('custom-server-url').value.trim();
    lsSet('md_server_url', app.serverUrl);
    if (app.ws) { try { app.ws.close(); } catch {} }
    connectWS();
    showToast('جاري الاتصال بالسيرفر...');
  };

  $('btn-start-offline').onclick = () => { Sound.unlock(); startOfflineMatch(); };

  $('btn-create-room').onclick = () => {
    Sound.unlock();
    if (!app.wsConnected) { connectWS(); return showToast('تأكد من تشغيل سيرفر الغرف أوفلاين/أونلاين.', 'alert'); }
    wsSend('create_room', { name: getMyNameInput(), playerToken, maxPlayers: 4, difficulty: app.difficulty, showAr: app.showArOnCards });
  };
  $('btn-join-room').onclick = () => {
    Sound.unlock();
    const code = $('join-code-input').value.trim().toUpperCase();
    if (code.length < 4) return showToast('أدخل كود الغرفة الصحيح.', 'alert');
    if (!app.wsConnected) { connectWS(); return showToast('لا يوجد اتصال بسيرفر الغرف.', 'alert'); }
    wsSend('join_room', { roomCode: code, name: getMyNameInput(), playerToken });
  };

  // Lobby buttons
  $('btn-copy-code').onclick = () => navigator.clipboard?.writeText(app.roomCode || '').then(() => showToast('✅ تم نسخ كود الغرفة!'));
  $('btn-copy-link').onclick = () => navigator.clipboard?.writeText(getInviteUrl()).then(() => showToast('✅ تم نسخ رابط الدعوة!'));
  $('btn-share-native').onclick = () => navigator.share?.({ title: 'صفقة مونوبولي', text: `ادخل غرفتي بكود: ${app.roomCode}`, url: getInviteUrl() }).catch(() => {});
  $('btn-lobby-add-bot').onclick = () => wsSend('add_bot');
  $('btn-lobby-start').onclick = () => wsSend('start_game');
  $('btn-lobby-leave').onclick = () => {
    wsSend('leave_room'); app.roomCode = null; app.lobby = null; lsSet('md_last_room', '');
    dlgLobby.close(); updateConnectionBadge(); dlgSetup.showModal();
  };
  document.querySelectorAll('.lobby-max').forEach(b => b.onclick = () => wsSend('update_room_settings', { maxPlayers: Number(b.dataset.max) }));

  // Top bar & game buttons
  $('btn-toggle-ar').onclick = () => { app.showArOnCards = !app.showArOnCards; applyTranslationMode(); };
  $('btn-sound').onclick = (e) => { Sound.enabled = !Sound.enabled; e.currentTarget.textContent = Sound.enabled ? '🔊' : '🔇'; };
  $('btn-menu').onclick = () => dlgSetup.showModal();
  $('btn-invite-top').onclick = () => {
    if (!app.lobby) return;
    renderLobby();
    dlgLobby.showModal();
  };
  $('btn-end-turn').onclick = () => {
    if (app.mode === 'online') wsSend('end_turn');
    else {
      const p = app.players[app.turnIdx];
      if (p.hand.length > 7) { app.phase = 'discard'; syncOfflineView(); render(); }
      else offAdvanceTurn();
    }
  };
  $('btn-pass-ready').onclick = () => { dlgPass.close(); app.viewerIdx = app.turnIdx; app.phase = 'playing'; Sound.card(); syncOfflineView(); render(); };
  $('btn-win-rematch').onclick = () => { if (app.mode === 'online') wsSend('rematch'); else startOfflineMatch(); };
  $('btn-win-menu').onclick = () => { dlgWin.close(); dlgSetup.showModal(); };

  // Chat
  $('btn-chat').onclick = () => { app.unreadChat = 0; $('chat-badge').textContent = ''; renderChat(); dlgChat.showModal(); };
  document.querySelectorAll('.quick-chat').forEach(b => b.onclick = () => wsSend('chat', { text: b.textContent }));
  $('chat-form').onsubmit = (e) => {
    e.preventDefault();
    const inp = $('chat-input');
    if (inp.value.trim()) { wsSend('chat', { text: inp.value.trim() }); inp.value = ''; }
  };

  // Logs & Rules
  $('btn-log').onclick = () => {
    const list = $('log-list'); list.innerHTML = '';
    const logs = app.view ? app.view.log : [];
    if (!logs.length) list.innerHTML = '<div style="text-align:center;color:var(--muted-light);padding:20px;">لا توجد أحداث</div>';
    else logs.forEach(en => {
      const d = document.createElement('div');
      d.style.cssText = 'padding:8px 10px;border-radius:8px;background:rgba(0,0,0,.28);display:flex;justify-content:space-between;gap:8px;';
      d.innerHTML = `<strong>${en.text}</strong><span style="font-size:10px;color:var(--muted-light);">${en.time}</span>`;
      list.appendChild(d);
    });
    dlgLog.showModal();
  };
  $('btn-rules').onclick = () => dlgRules.showModal();

  ['dlg-card', 'dlg-log', 'dlg-rules', 'dlg-info', 'dlg-chat'].forEach(id => {
    const btn = $(`${id}-close`);
    if (btn) btn.onclick = () => $(id).close();
  });

  // Service worker for offline PWA support
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Fallback light dismiss
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, d) => { const r = d.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
    document.querySelectorAll('dialog[closedby="any"]').forEach(d => {
      let down = false;
      d.addEventListener('pointerdown', (e) => { down = outside(e, d); });
      d.addEventListener('pointerup', (e) => { if (down && outside(e, d)) d.close(); });
    });
  }

  // Boot
  applyTranslationMode();
  updateConnectionBadge();
  const savedName = lsGet('md_player_name');
  if (savedName) $('setup-player-name').value = savedName;
  $('setup-player-name').addEventListener('input', (e) => lsSet('md_player_name', e.target.value));

  const initParams = new URLSearchParams(location.search);
  if (initParams.get('room')) {
    $('join-code-input').value = initParams.get('room').toUpperCase();
    document.querySelector('[data-tab="online"]').click();
  }
  dlgSetup.showModal();
  if (location.protocol.startsWith('http')) connectWS(true);
})();
