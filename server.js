'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const {
  COLOR_SETS,
  COLOR_KEYS,
  ACTION_META,
  shuffle,
  buildDeck,
  createEmptySets,
  getSetInfo,
  countCompleteSets,
  getBankTotal,
  getPayableItems,
  totalPayableValue,
  pickBestColorForWild,
} = require('./shared/deck');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SHARED_DIR = path.join(__dirname, 'shared');
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BOT_NAMES = ['خالد (بوت)', 'ليلى (بوت)', 'عمر (بوت)', 'سارة (بوت)'];

const rooms = new Map();

function genRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
  return rooms.has(code) ? genRoomCode() : code;
}

function genToken() {
  return crypto.randomBytes(16).toString('hex');
}

function getLanIps() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  return ips;
}

function formatTime() {
  try {
    return new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return new Date().toISOString().slice(11, 16);
  }
}

/* =====================================================
   HTTP STATIC SERVER + /api/info
   ===================================================== */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (url.pathname === '/api/info') {
    const ips = getLanIps();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      ok: true,
      service: 'monopoly-deal-ar',
      online: true,
      roomsActive: rooms.size,
      lanUrls: ips.map(ip => `http://${ip}:${PORT}`),
    }));
    return;
  }

  let filePath;
  if (url.pathname === '/shared/deck.js') {
    filePath = path.join(SHARED_DIR, 'deck.js');
  } else {
    const clean = path.normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.(\/|\\|$))+/, '');
    filePath = path.join(PUBLIC_DIR, clean);
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback for invite links like /?room=XXXXXX
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' || filePath.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600',
  });
  fs.createReadStream(filePath).pipe(res);
});

/* =====================================================
   ROOM & WEBSOCKET MANAGEMENT
   ===================================================== */
const wss = new WebSocketServer({ server });

function send(ws, type, payload = {}) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type, ...payload }));
  }
}

function broadcast(room, type, payload = {}) {
  const msg = JSON.stringify({ type, ...payload });
  for (const seat of room.seats) {
    if (seat.ws && seat.ws.readyState === 1) {
      seat.ws.send(msg);
    }
  }
}

function addRoomLog(room, text, kind = 'normal') {
  room.log.unshift({ text, kind, time: formatTime() });
  if (room.log.length > 80) room.log.pop();
}

function toastRoom(room, text, kind = 'normal') {
  broadcast(room, 'event_toast', { text, kind });
}

function buildLobbyView(room) {
  return {
    roomCode: room.code,
    hostToken: undefined, // never leak hostToken
    status: room.status,
    maxPlayers: room.maxPlayers,
    difficulty: room.difficulty,
    showArOnCards: room.showArOnCards,
    seats: room.seats.map((s, idx) => ({
      id: idx,
      name: s.name,
      isAI: s.isAI,
      isHost: s.token === room.hostToken,
      connected: s.isAI ? true : Boolean(s.ws && s.ws.readyState === 1),
    })),
    lanUrls: getLanIps().map(ip => `http://${ip}:${PORT}/?room=${room.code}`),
  };
}

function buildPlayerGameView(room, viewerIdx) {
  const p = room.pending;
  let pendingForViewer = null;
  if (p) {
    if (p.type === 'jsn') {
      pendingForViewer = {
        type: 'jsn',
        responderId: p.responderId,
        responderName: room.players[p.responderId].name,
        attackerName: room.players[p.otherId].name,
        actionLabel: p.actionLabel,
        isCancelling: p.isCancelling,
        isMine: p.responderId === viewerIdx,
      };
    } else if (p.type === 'payment') {
      pendingForViewer = {
        type: 'payment',
        debtorId: p.debtorId,
        debtorName: room.players[p.debtorId].name,
        creditorId: p.creditorId,
        creditorName: room.players[p.creditorId].name,
        amount: p.amount,
        reasonLabel: p.reasonLabel,
        isMine: p.debtorId === viewerIdx,
        payableItems: p.debtorId === viewerIdx ? getPayableItems(room.players[p.debtorId]) : [],
      };
    }
  }

  return {
    roomCode: room.code,
    mode: 'online',
    status: room.status,
    phase: room.phase,
    deckCount: room.deck.length,
    discardCount: room.discard.length,
    discardTop: room.discard.length > 0 ? room.discard[room.discard.length - 1] : null,
    turnIdx: room.turnIdx,
    actionsLeft: room.actionsLeft,
    difficulty: room.difficulty,
    showArOnCards: room.showArOnCards,
    myPlayerId: viewerIdx,
    isHost: room.seats[viewerIdx] && room.seats[viewerIdx].token === room.hostToken,
    log: room.log,
    winnerId: room.winnerId,
    winSets: room.winSets,
    pending: pendingForViewer,
    players: room.players.map((pl, idx) => ({
      id: pl.id,
      name: pl.name,
      isAI: pl.isAI,
      connected: room.seats[idx].isAI ? true : Boolean(room.seats[idx].ws && room.seats[idx].ws.readyState === 1),
      handCount: pl.hand.length,
      hand: idx === viewerIdx ? pl.hand : [], // TRUE HIDDEN HANDS: opponents only see handCount!
      bank: pl.bank,
      sets: pl.sets,
    })),
  };
}

function broadcastRoomState(room) {
  room.lastActivity = Date.now();
  if (room.status === 'lobby') {
    broadcast(room, 'lobby_update', { lobby: buildLobbyView(room) });
    return;
  }
  for (let i = 0; i < room.seats.length; i++) {
    const s = room.seats[i];
    if (s.ws && s.ws.readyState === 1) {
      send(s.ws, 'game_state', { view: buildPlayerGameView(room, i) });
    }
  }
}

/* =====================================================
   AUTHORITATIVE GAME ENGINE (PER ROOM)
   ===================================================== */
function createRoomGame(room) {
  room.status = 'playing';
  room.phase = 'playing';
  room.deck = buildDeck();
  room.discard = [];
  room.log = [];
  room.winnerId = null;
  room.winSets = [];
  room.pending = null;
  room.turnIdx = 0;
  room.actionsLeft = 3;
  room.aiRunning = false;
  room.matchGen = (room.matchGen || 0) + 1;

  room.players = room.seats.map((seat, idx) => ({
    id: idx,
    name: seat.name,
    isAI: seat.isAI,
    hand: [],
    bank: [],
    sets: createEmptySets(),
  }));

  for (const pl of room.players) {
    for (let i = 0; i < 5; i++) {
      const c = drawCard(room);
      if (c) pl.hand.push(c);
    }
  }

  addRoomLog(room, `بدأت المباراة في الغرفة ${room.code} (${room.players.length} لاعبين)!`);
  beginTurn(room, 0);
}

function drawCard(room) {
  if (room.deck.length === 0) {
    if (room.discard.length === 0) return null;
    room.deck = shuffle(room.discard);
    room.discard = [];
    addRoomLog(room, 'تمت إعادة خلط كومة الرمي وتكوين كومة سحب جديدة.');
  }
  return room.deck.pop();
}

function removeFromHand(player, cardId) {
  const idx = player.hand.findIndex(c => c.id === cardId);
  return idx === -1 ? null : player.hand.splice(idx, 1)[0];
}

function findInSets(player, cardId) {
  for (const k of COLOR_KEYS) {
    const idx = player.sets[k].cards.findIndex(c => c.id === cardId);
    if (idx !== -1) return { color: k, idx, card: player.sets[k].cards[idx] };
  }
  return null;
}

function overflowBuildingsToBank(room, player, color) {
  const s = player.sets[color];
  if (!getSetInfo(player, color).complete && (s.houses > 0 || s.hotels > 0)) {
    while (s.houses > 0) {
      s.houses--;
      player.bank.push({ id: `bh_${crypto.randomUUID()}`, type: 'action', action: 'house', value: 3, en: 'House', ar: 'منزل', enDesc: ACTION_META.house.enDesc, arDesc: ACTION_META.house.arDesc });
    }
    while (s.hotels > 0) {
      s.hotels--;
      player.bank.push({ id: `bht_${crypto.randomUUID()}`, type: 'action', action: 'hotel', value: 4, en: 'Hotel', ar: 'فندق', enDesc: ACTION_META.hotel.enDesc, arDesc: ACTION_META.hotel.arDesc });
    }
    addRoomLog(room, `تم نقل مباني مجموعة ${COLOR_SETS[color].ar} إلى بنك ${player.name}.`);
  }
}

function checkWinner(room) {
  for (const pl of room.players) {
    if (countCompleteSets(pl) >= 3) {
      room.phase = 'ended';
      room.status = 'ended';
      room.winnerId = pl.id;
      room.winSets = COLOR_KEYS.filter(k => getSetInfo(pl, k).complete);
      room.pending = null;
      addRoomLog(room, `🏆 فاز ${pl.name} بعد إكمال 3 مجموعات عقارية!`, 'win');
      toastRoom(room, `🏆 مبروك! فاز ${pl.name}`, 'win');
      broadcastRoomState(room);
      return true;
    }
  }
  return false;
}

function waitRoomMs(room, ms, gen) {
  return new Promise(resolve => {
    setTimeout(() => resolve(room.matchGen === gen && room.phase !== 'ended'), ms);
  });
}

function beginTurn(room, idx) {
  if (room.phase === 'ended') return;
  room.turnIdx = idx;
  room.actionsLeft = 3;
  room.phase = 'playing';
  const pl = room.players[idx];
  const drawNum = pl.hand.length === 0 ? 5 : 2;
  for (let i = 0; i < drawNum; i++) {
    const c = drawCard(room);
    if (c) pl.hand.push(c);
  }
  addRoomLog(room, `🎲 دور ${pl.name} — ${drawNum === 2 ? 'سحب بطاقتين' : 'سحب 5 بطاقات'}.`);
  broadcastRoomState(room);

  if (pl.isAI) {
    runAITurn(room, room.matchGen);
  }
}

function advanceTurn(room) {
  if (room.phase === 'ended') return;
  beginTurn(room, (room.turnIdx + 1) % room.players.length);
}

/* =====================================================
   JUST SAY NO! & PAYMENT ASYNC PROMPTS (SERVER-AUTHORITATIVE)
   ===================================================== */
function askJSN(room, attackerId, defenderId, actionLabel, isCancelling = false, gen = room.matchGen) {
  return new Promise(async (resolve) => {
    if (room.matchGen !== gen || room.phase === 'ended') return resolve(isCancelling);
    const defender = room.players[defenderId];
    const jsnCard = defender.hand.find(c => c.type === 'action' && c.action === 'justSayNo');
    if (!jsnCard) return resolve(isCancelling);

    if (defender.isAI) {
      const willPlay = aiShouldPlayJSN(room, actionLabel, isCancelling);
      if (!willPlay) return resolve(isCancelling);
      removeFromHand(defender, jsnCard.id);
      room.discard.push(jsnCard);
      const nextCancel = !isCancelling;
      const msg = nextCancel
        ? `🛡️ ${defender.name} لعب Just Say No! وألغى «${actionLabel}»!`
        : `⚔️ ${defender.name} رد بـ Just Say No! أخرى وأعاد تفعيل «${actionLabel}»!`;
      addRoomLog(room, msg, 'alert');
      toastRoom(room, msg, 'alert');
      broadcastRoomState(room);
      if (!(await waitRoomMs(room, 650, gen))) return resolve(true);
      return resolve(await askJSN(room, defenderId, attackerId, actionLabel, nextCancel, gen));
    }

    // Ask human defender over WebSocket
    room.pending = {
      type: 'jsn',
      responderId: defenderId,
      otherId: attackerId,
      actionLabel,
      isCancelling,
      resolve: async (willPlay) => {
        room.pending = null;
        if (!willPlay) {
          broadcastRoomState(room);
          return resolve(isCancelling);
        }
        const card = defender.hand.find(c => c.type === 'action' && c.action === 'justSayNo');
        if (!card) {
          broadcastRoomState(room);
          return resolve(isCancelling);
        }
        removeFromHand(defender, card.id);
        room.discard.push(card);
        const nextCancel = !isCancelling;
        const msg = nextCancel
          ? `🛡️ ${defender.name} لعب Just Say No! وألغى «${actionLabel}»!`
          : `⚔️ ${defender.name} رد بـ Just Say No! أخرى وأعاد تفعيل «${actionLabel}»!`;
        addRoomLog(room, msg, 'alert');
        toastRoom(room, msg, 'alert');
        broadcastRoomState(room);
        if (!(await waitRoomMs(room, 550, gen))) return resolve(true);
        return resolve(await askJSN(room, defenderId, attackerId, actionLabel, nextCancel, gen));
      },
    };
    broadcastRoomState(room);
  });
}

function transferPayment(room, debtor, creditor, chosenItems) {
  let paid = 0;
  for (const it of chosenItems) {
    if (it.source === 'bank') {
      const idx = debtor.bank.findIndex(c => c.id === it.cardId);
      if (idx !== -1) {
        const card = debtor.bank.splice(idx, 1)[0];
        paid += card.value;
        creditor.bank.push(card);
      }
    } else if (it.source === 'property') {
      const s = debtor.sets[it.color];
      if (!s) continue;
      const idx = s.cards.findIndex(c => c.id === it.cardId);
      if (idx !== -1 && s.cards[idx].value > 0) {
        const card = s.cards.splice(idx, 1)[0];
        paid += card.value;
        overflowBuildingsToBank(room, debtor, it.color);
        const dest = card.type === 'property' ? card.color : pickBestColorForWild(creditor, card);
        card.assignedColor = dest;
        creditor.sets[dest].cards.push(card);
      }
    } else if (it.source === 'house') {
      const s = debtor.sets[it.color];
      if (s && s.houses > 0) {
        s.houses--;
        paid += 3;
        creditor.bank.push({ id: `bh_${crypto.randomUUID()}`, type: 'action', action: 'house', value: 3, en: 'House', ar: 'منزل', enDesc: ACTION_META.house.enDesc, arDesc: ACTION_META.house.arDesc });
        if (s.hotels > 0) {
          s.hotels--;
          debtor.bank.push({ id: `bht_${crypto.randomUUID()}`, type: 'action', action: 'hotel', value: 4, en: 'Hotel', ar: 'فندق', enDesc: ACTION_META.hotel.enDesc, arDesc: ACTION_META.hotel.arDesc });
          addRoomLog(room, `تم نقل الفندق في مجموعة ${COLOR_SETS[it.color].ar} إلى بنك ${debtor.name}.`);
        }
      }
    } else if (it.source === 'hotel') {
      const s = debtor.sets[it.color];
      if (s && s.hotels > 0) {
        s.hotels--;
        paid += 4;
        creditor.bank.push({ id: `bht_${crypto.randomUUID()}`, type: 'action', action: 'hotel', value: 4, en: 'Hotel', ar: 'فندق', enDesc: ACTION_META.hotel.enDesc, arDesc: ACTION_META.hotel.arDesc });
      }
    }
  }
  return paid;
}

function askPayment(room, creditorId, debtorId, amount, reasonLabel, gen = room.matchGen) {
  return new Promise(async (resolve) => {
    if (room.matchGen !== gen || room.phase === 'ended') return resolve();
    const creditor = room.players[creditorId];
    const debtor = room.players[debtorId];
    const avail = totalPayableValue(debtor);
    if (avail === 0) {
      addRoomLog(room, `${debtor.name} لا يملك نقوداً أو عقارات لدفع $${amount}M إلى ${creditor.name}.`);
      toastRoom(room, `${debtor.name} مفلس على الطاولة.`);
      broadcastRoomState(room);
      return resolve();
    }

    if (debtor.isAI) {
      const chosen = aiChoosePayment(debtor, amount).map(it => ({ source: it.source, color: it.color, cardId: it.card.id }));
      const paid = transferPayment(room, debtor, creditor, chosen);
      addRoomLog(room, `💰 دفع ${debtor.name} ما قيمته $${paid}M إلى ${creditor.name}.`);
      toastRoom(room, `${debtor.name} دفع $${paid}M إلى ${creditor.name}`);
      broadcastRoomState(room);
      await waitRoomMs(room, 420, gen);
      return resolve();
    }

    room.pending = {
      type: 'payment',
      creditorId,
      debtorId,
      amount,
      reasonLabel,
      resolve: async (rawItems) => {
        const allItems = getPayableItems(debtor);
        const totalAvail = allItems.reduce((s, it) => s + it.card.value, 0);
        const chosenMap = new Map(allItems.map(it => [it.card.id, it]));
        let validItems = [];
        if (totalAvail <= amount) {
          validItems = allItems.map(it => ({ source: it.source, color: it.color, cardId: it.card.id }));
        } else {
          const seen = new Set();
          let sum = 0;
          for (const req of (Array.isArray(rawItems) ? rawItems : [])) {
            if (!req || seen.has(req.cardId)) continue;
            const found = chosenMap.get(req.cardId);
            if (found) {
              seen.add(req.cardId);
              sum += found.card.value;
              validItems.push({ source: found.source, color: found.color, cardId: found.card.id });
            }
          }
          if (sum < amount) {
            const ws = room.seats[debtorId].ws;
            send(ws, 'error', { message: `المبلغ المختار ($${sum}M) أقل من المطلوب ($${amount}M).` });
            return; // keep pending open!
          }
        }
        room.pending = null;
        const paid = transferPayment(room, debtor, creditor, validItems);
        addRoomLog(room, `💰 دفع ${debtor.name} ما قيمته $${paid}M إلى ${creditor.name}.`);
        toastRoom(room, `${debtor.name} دفع $${paid}M إلى ${creditor.name}`);
        broadcastRoomState(room);
        await waitRoomMs(room, 320, gen);
        return resolve();
      },
    };
    broadcastRoomState(room);
  });
}

/* =====================================================
   EXECUTE PLAYER MOVES (VALIDATED SERVER-SIDE)
   ===================================================== */
async function executeMoveAction(room, playerIdx, msg) {
  if (room.phase !== 'playing' || room.pending || room.turnIdx !== playerIdx || room.actionsLeft <= 0) return false;
  const pl = room.players[playerIdx];
  const card = pl.hand.find(c => c.id === msg.cardId);
  if (!card) return false;
  const gen = room.matchGen;
  const opponents = room.players.filter(p => p.id !== playerIdx);

  if (card.type === 'action' && card.action === 'passGo') {
    removeFromHand(pl, card.id);
    room.discard.push(card);
    room.actionsLeft--;
    const d1 = drawCard(room), d2 = drawCard(room);
    if (d1) pl.hand.push(d1);
    if (d2) pl.hand.push(d2);
    addRoomLog(room, `▶ ${pl.name} لعب Pass Go وسحب بطاقتين.`);
    toastRoom(room, `${pl.name} سحب بطاقتين (Pass Go)`);
    broadcastRoomState(room);
    return true;
  }

  if (card.type === 'action' && card.action === 'house') {
    const col = msg.color;
    if (!col || !COLOR_SETS[col] || !COLOR_SETS[col].canBuild) return false;
    const info = getSetInfo(pl, col);
    if (!info.complete || info.houses > 0) return false;
    removeFromHand(pl, card.id);
    pl.sets[col].houses = 1;
    room.actionsLeft--;
    addRoomLog(room, `🏠 ${pl.name} بنى منزلاً على مجموعة ${COLOR_SETS[col].ar}.`);
    toastRoom(room, `${pl.name} بنى منزلاً!`);
    broadcastRoomState(room);
    return true;
  }

  if (card.type === 'action' && card.action === 'hotel') {
    const col = msg.color;
    if (!col || !COLOR_SETS[col] || !COLOR_SETS[col].canBuild) return false;
    const info = getSetInfo(pl, col);
    if (!info.complete || info.houses < 1 || info.hotels > 0) return false;
    removeFromHand(pl, card.id);
    pl.sets[col].hotels = 1;
    room.actionsLeft--;
    addRoomLog(room, `🏨 ${pl.name} بنى فندقاً على مجموعة ${COLOR_SETS[col].ar}.`);
    toastRoom(room, `${pl.name} بنى فندقاً!`);
    broadcastRoomState(room);
    return true;
  }

  if (card.type === 'action' && card.action === 'birthday') {
    removeFromHand(pl, card.id);
    room.discard.push(card);
    room.actionsLeft--;
    addRoomLog(room, `🎂 ${pl.name} لعب It's My Birthday! على الجميع دفع $2M.`, 'alert');
    toastRoom(room, `🎂 عيد ميلاد ${pl.name}! الجميع يدفع $2M`, 'alert');
    broadcastRoomState(room);
    room.resolving = true;
    for (const opp of opponents) {
      if (room.matchGen !== gen || room.phase === 'ended') break;
      const cancelled = await askJSN(room, pl.id, opp.id, `عيد ميلاد ${pl.name} ($2M)`, false, gen);
      if (!cancelled) {
        await askPayment(room, pl.id, opp.id, 2, `إنه عيد ميلاد ${pl.name} ($2M)`, gen);
        if (checkWinner(room)) break;
      }
    }
    room.resolving = false;
    broadcastRoomState(room);
    return true;
  }

  if (card.type === 'action' && card.action === 'debtCollector') {
    const opp = room.players.find(p => p.id === msg.targetId && p.id !== pl.id);
    if (!opp) return false;
    removeFromHand(pl, card.id);
    room.discard.push(card);
    room.actionsLeft--;
    addRoomLog(room, `💸 ${pl.name} لعب Debt Collector ضد ${opp.name} ($5M)!`, 'alert');
    toastRoom(room, `💸 محصّل الديون ضد ${opp.name}!`, 'alert');
    broadcastRoomState(room);
    room.resolving = true;
    const cancelled = await askJSN(room, pl.id, opp.id, `محصّل الديون ($5M)`, false, gen);
    if (!cancelled) {
      await askPayment(room, pl.id, opp.id, 5, `محصّل الديون من ${pl.name} ($5M)`, gen);
      checkWinner(room);
    }
    room.resolving = false;
    broadcastRoomState(room);
    return true;
  }

  if (card.type === 'rent') {
    const col = msg.color;
    if (!col || !card.colors.includes(col) || getSetInfo(pl, col).count === 0) return false;
    const targets = card.isWild
      ? room.players.filter(p => p.id === msg.targetId && p.id !== pl.id)
      : opponents;
    if (targets.length === 0) return false;

    const doubleReq = Math.max(0, Math.min(2, Number(msg.doubleCount) || 0));
    removeFromHand(pl, card.id);
    room.discard.push(card);
    room.actionsLeft--;

    let actualDoubles = 0;
    for (let i = 0; i < doubleReq; i++) {
      const dc = pl.hand.find(c => c.type === 'action' && c.action === 'doubleRent');
      if (dc && room.actionsLeft > 0) {
        removeFromHand(pl, dc.id);
        room.discard.push(dc);
        room.actionsLeft--;
        actualDoubles++;
      }
    }

    const totalRent = getSetInfo(pl, col).rent * Math.pow(2, actualDoubles);
    const dLabel = actualDoubles > 0 ? ` (×${Math.pow(2, actualDoubles)})` : '';
    addRoomLog(room, `🏘️ ${pl.name} طلب إيجار ${COLOR_SETS[col].ar} بقيمة $${totalRent}M${dLabel}!`, 'alert');
    toastRoom(room, `إيجار ${COLOR_SETS[col].ar}: $${totalRent}M${dLabel}`, 'alert');
    broadcastRoomState(room);

    room.resolving = true;
    for (const opp of targets) {
      if (room.matchGen !== gen || room.phase === 'ended') break;
      const cancelled = await askJSN(room, pl.id, opp.id, `إيجار ${COLOR_SETS[col].ar} ($${totalRent}M)${dLabel}`, false, gen);
      if (!cancelled) {
        await askPayment(room, pl.id, opp.id, totalRent, `إيجار ${COLOR_SETS[col].ar} من ${pl.name}`, gen);
        if (checkWinner(room)) break;
      }
    }
    room.resolving = false;
    broadcastRoomState(room);
    return true;
  }

  if (card.type === 'action' && card.action === 'slyDeal') {
    const pick = msg.pick;
    if (!pick) return false;
    const opp = room.players.find(p => p.id === pick.playerId && p.id !== pl.id);
    if (!opp || !opp.sets[pick.color] || getSetInfo(opp, pick.color).complete) return false;
    const exists = opp.sets[pick.color].cards.some(c => c.id === pick.cardId);
    if (!exists) return false;

    removeFromHand(pl, card.id);
    room.discard.push(card);
    room.actionsLeft--;
    addRoomLog(room, `🕵️ ${pl.name} يحاول سرقة عقار ${COLOR_SETS[pick.color].ar} من ${opp.name}!`, 'alert');
    broadcastRoomState(room);

    room.resolving = true;
    const cancelled = await askJSN(room, pl.id, opp.id, `صفقة خبيثة Sly Deal (${COLOR_SETS[pick.color].ar})`, false, gen);
    if (!cancelled) {
      const idx = opp.sets[pick.color].cards.findIndex(c => c.id === pick.cardId);
      if (idx !== -1) {
        const stolen = opp.sets[pick.color].cards.splice(idx, 1)[0];
        const dest = stolen.type === 'property' ? stolen.color : pickBestColorForWild(pl, stolen);
        stolen.assignedColor = dest;
        pl.sets[dest].cards.push(stolen);
        addRoomLog(room, `🕵️ ${pl.name} سرق «${stolen.ar}» من ${opp.name}!`, 'alert');
        toastRoom(room, `${pl.name} سرق ${stolen.ar}!`, 'alert');
        checkWinner(room);
      }
    }
    room.resolving = false;
    broadcastRoomState(room);
    return true;
  }

  if (card.type === 'action' && card.action === 'forcedDeal') {
    const { givePick, takePick } = msg;
    if (!givePick || !takePick) return false;
    const opp = room.players.find(p => p.id === takePick.playerId && p.id !== pl.id);
    if (!opp) return false;
    if (!pl.sets[givePick.color] || getSetInfo(pl, givePick.color).complete) return false;
    if (!opp.sets[takePick.color] || getSetInfo(opp, takePick.color).complete) return false;
    if (!pl.sets[givePick.color].cards.some(c => c.id === givePick.cardId)) return false;
    if (!opp.sets[takePick.color].cards.some(c => c.id === takePick.cardId)) return false;

    removeFromHand(pl, card.id);
    room.discard.push(card);
    room.actionsLeft--;
    addRoomLog(room, `🔁 ${pl.name} عرض تبادلاً إجبارياً مع ${opp.name}!`, 'alert');
    broadcastRoomState(room);

    room.resolving = true;
    const cancelled = await askJSN(room, pl.id, opp.id, `تبادل إجباري Forced Deal`, false, gen);
    if (!cancelled) {
      const gIdx = pl.sets[givePick.color].cards.findIndex(c => c.id === givePick.cardId);
      const tIdx = opp.sets[takePick.color].cards.findIndex(c => c.id === takePick.cardId);
      if (gIdx !== -1 && tIdx !== -1) {
        const given = pl.sets[givePick.color].cards.splice(gIdx, 1)[0];
        const taken = opp.sets[takePick.color].cards.splice(tIdx, 1)[0];
        const dOpp = given.type === 'property' ? given.color : pickBestColorForWild(opp, given);
        const dMe = taken.type === 'property' ? taken.color : pickBestColorForWild(pl, taken);
        given.assignedColor = dOpp;
        taken.assignedColor = dMe;
        opp.sets[dOpp].cards.push(given);
        pl.sets[dMe].cards.push(taken);
        addRoomLog(room, `🔁 تم التبادل: «${given.ar}» ↔ «${taken.ar}».`, 'alert');
        checkWinner(room);
      }
    }
    room.resolving = false;
    broadcastRoomState(room);
    return true;
  }

  if (card.type === 'action' && card.action === 'dealBreaker') {
    const pick = msg.setPick;
    if (!pick) return false;
    const opp = room.players.find(p => p.id === pick.playerId && p.id !== pl.id);
    if (!opp || !opp.sets[pick.color] || !getSetInfo(opp, pick.color).complete) return false;

    removeFromHand(pl, card.id);
    room.discard.push(card);
    room.actionsLeft--;
    addRoomLog(room, `💥 ${pl.name} لعب Deal Breaker على مجموعة ${COLOR_SETS[pick.color].ar} عند ${opp.name}!`, 'alert');
    toastRoom(room, `💥 كاسر الصفقة ضد ${opp.name}!`, 'alert');
    broadcastRoomState(room);

    room.resolving = true;
    const cancelled = await askJSN(room, pl.id, opp.id, `كاسر الصفقة Deal Breaker (${COLOR_SETS[pick.color].ar})`, false, gen);
    if (!cancelled) {
      const src = opp.sets[pick.color];
      const dst = pl.sets[pick.color];
      dst.cards.push(...src.cards);
      dst.houses += src.houses;
      dst.hotels += src.hotels;
      src.cards = [];
      src.houses = 0;
      src.hotels = 0;
      addRoomLog(room, `💥 ${pl.name} سرق مجموعة ${COLOR_SETS[pick.color].ar} الكاملة من ${opp.name}!`, 'win');
      toastRoom(room, `${pl.name} سرق مجموعة ${COLOR_SETS[pick.color].ar}!`, 'alert');
      checkWinner(room);
    }
    room.resolving = false;
    broadcastRoomState(room);
    return true;
  }

  return false;
}

/* =====================================================
   AI HELPERS FOR ONLINE BOTS
   ===================================================== */
function aiShouldPlayJSN(room, actionLabel, isCountering) {
  const diff = room.difficulty;
  const isBig = /Deal Breaker|كاسر الصفقة|Sly Deal|\$[5-9]M|\$10M|×2|×4/.test(actionLabel);
  if (diff === 'easy') return isBig && Math.random() < 0.45;
  if (isCountering) return /Deal Breaker|كاسر الصفقة/.test(actionLabel) || (diff === 'hard' && isBig);
  return isBig || (diff === 'medium' && actionLabel.includes('إيجار') && Math.random() < 0.25);
}

function aiChoosePayment(ai, amount) {
  const items = getPayableItems(ai);
  if (items.reduce((s, it) => s + it.card.value, 0) <= amount) return items;
  const scored = items.map(it => {
    let keep = 0;
    if (it.source === 'bank') keep = 10 + it.card.value;
    else if (it.source === 'property') {
      const info = getSetInfo(ai, it.color);
      keep = info.complete ? 500 + it.card.value : info.count + 1 === info.req ? 180 + it.card.value : 70 + info.count * 20 + it.card.value;
      if (it.card.type === 'wildcard') keep += 25;
    } else keep = 220 + it.card.value;
    return { it, keep };
  }).sort((a, b) => a.keep - b.keep);
  const picked = [];
  let sum = 0;
  for (const s of scored) {
    if (sum >= amount) break;
    picked.push(s.it);
    sum += s.it.card.value;
  }
  for (let i = picked.length - 1; i >= 0; i--) {
    if (sum - picked[i].card.value >= amount) {
      sum -= picked[i].card.value;
      picked.splice(i, 1);
    }
  }
  return picked;
}

async function runAITurn(room, gen) {
  if (room.aiRunning) return;
  room.aiRunning = true;
  try {
    const ai = room.players[room.turnIdx];
    if (!ai || !ai.isAI || room.phase !== 'playing') return;
    if (!(await waitRoomMs(room, 650, gen))) return;

    let guard = 0;
    while (room.actionsLeft > 0 && ai.hand.length > 0 && room.phase === 'playing' && guard < 12) {
      guard++;
      const opps = room.players.filter(p => p.id !== ai.id);

      const db = ai.hand.find(c => c.type === 'action' && c.action === 'dealBreaker');
      const fullOpps = opps.filter(p => countCompleteSets(p) > 0);
      if (db && fullOpps.length > 0) {
        const tgt = fullOpps.sort((a, b) => countCompleteSets(b) - countCompleteSets(a))[0];
        const col = COLOR_KEYS.filter(k => getSetInfo(tgt, k).complete)[0];
        await executeMoveAction(room, ai.id, { cardId: db.id, setPick: { playerId: tgt.id, color: col } });
        if (!(await waitRoomMs(room, 700, gen))) return;
        continue;
      }

      const pg = ai.hand.find(c => c.type === 'action' && c.action === 'passGo');
      if (pg && ai.hand.length <= 7) {
        await executeMoveAction(room, ai.id, { cardId: pg.id });
        if (!(await waitRoomMs(room, 580, gen))) return;
        continue;
      }

      const house = ai.hand.find(c => c.type === 'action' && c.action === 'house');
      if (house) {
        const vc = COLOR_KEYS.filter(k => COLOR_SETS[k].canBuild && getSetInfo(ai, k).complete && getSetInfo(ai, k).houses === 0);
        if (vc.length > 0) {
          await executeMoveAction(room, ai.id, { cardId: house.id, color: vc[0] });
          if (!(await waitRoomMs(room, 580, gen))) return;
          continue;
        }
      }

      const prop = ai.hand.find(c => c.type === 'property' || c.type === 'wildcard');
      if (prop) {
        const col = prop.type === 'property' ? prop.color : pickBestColorForWild(ai, prop);
        removeFromHand(ai, prop.id);
        prop.assignedColor = col;
        ai.sets[col].cards.push(prop);
        room.actionsLeft--;
        addRoomLog(room, `${ai.name} وضع «${prop.ar}» في مجموعة ${COLOR_SETS[col].ar}.`);
        broadcastRoomState(room);
        if (checkWinner(room)) return;
        if (!(await waitRoomMs(room, 550, gen))) return;
        continue;
      }

      const rentCard = ai.hand.find(c => c.type === 'rent' && c.colors.some(k => getSetInfo(ai, k).count > 0));
      if (rentCard) {
        const col = rentCard.colors.filter(k => getSetInfo(ai, k).count > 0).sort((a, b) => getSetInfo(ai, b).rent - getSetInfo(ai, a).rent)[0];
        const dbl = (room.difficulty !== 'easy' && room.actionsLeft >= 2 && getSetInfo(ai, col).rent >= 3 && ai.hand.some(c => c.action === 'doubleRent')) ? 1 : 0;
        const tgt = rentCard.isWild ? opps.sort((a, b) => totalPayableValue(b) - totalPayableValue(a))[0].id : undefined;
        await executeMoveAction(room, ai.id, { cardId: rentCard.id, color: col, targetId: tgt, doubleCount: dbl });
        if (!(await waitRoomMs(room, 700, gen))) return;
        continue;
      }

      const dc = ai.hand.find(c => c.type === 'action' && c.action === 'debtCollector');
      const rich = opps.slice().sort((a, b) => totalPayableValue(b) - totalPayableValue(a))[0];
      if (dc && rich && totalPayableValue(rich) > 0) {
        await executeMoveAction(room, ai.id, { cardId: dc.id, targetId: rich.id });
        if (!(await waitRoomMs(room, 650, gen))) return;
        continue;
      }

      const bd = ai.hand.find(c => c.type === 'action' && c.action === 'birthday');
      if (bd && opps.some(o => totalPayableValue(o) > 0)) {
        await executeMoveAction(room, ai.id, { cardId: bd.id });
        if (!(await waitRoomMs(room, 650, gen))) return;
        continue;
      }

      const money = ai.hand.filter(c => c.type === 'money').sort((a, b) => b.value - a.value)[0];
      if (money) {
        removeFromHand(ai, money.id);
        ai.bank.push(money);
        room.actionsLeft--;
        addRoomLog(room, `${ai.name} وضع $${money.value}M في البنك.`);
        broadcastRoomState(room);
        if (!(await waitRoomMs(room, 480, gen))) return;
        continue;
      }

      if (ai.hand.length > 5) {
        const bankable = ai.hand.filter(c => c.value > 0 && c.action !== 'justSayNo' && c.action !== 'dealBreaker').sort((a, b) => b.value - a.value)[0];
        if (bankable) {
          removeFromHand(ai, bankable.id);
          ai.bank.push(bankable);
          room.actionsLeft--;
          addRoomLog(room, `${ai.name} وضع «${bankable.ar}» في البنك.`);
          broadcastRoomState(room);
          if (!(await waitRoomMs(room, 480, gen))) return;
          continue;
        }
      }
      break;
    }

    while (ai.hand.length > 7) {
      const idx = Math.max(0, ai.hand.findIndex(c => c.value <= 2 && c.type !== 'property' && c.type !== 'wildcard'));
      const dropped = ai.hand.splice(idx, 1)[0];
      room.discard.push(dropped);
      addRoomLog(room, `${ai.name} تخلّص من بطاقة زائدة (${dropped.ar}).`);
    }

    if (room.phase !== 'ended' && room.matchGen === gen) {
      await waitRoomMs(room, 380, gen);
      advanceTurn(room);
    }
  } finally {
    room.aiRunning = false;
  }
}

/* =====================================================
   WEBSOCKET MESSAGE ROUTER
   ===================================================== */
wss.on('connection', (ws) => {
  ws.roomCode = null;
  ws.playerToken = null;

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    // CREATE ROOM
    if (msg.type === 'create_room') {
      const code = genRoomCode();
      const token = (typeof msg.playerToken === 'string' && msg.playerToken.length >= 8) ? msg.playerToken : genToken();
      const name = String(msg.name || 'المضيف').trim().slice(0, 16) || 'المضيف';
      const maxPlayers = Math.max(2, Math.min(4, Number(msg.maxPlayers) || 4));
      const difficulty = ['easy', 'medium', 'hard'].includes(msg.difficulty) ? msg.difficulty : 'medium';
      const showArOnCards = msg.showAr !== false;

      const room = {
        code,
        hostToken: token,
        status: 'lobby',
        phase: 'lobby',
        maxPlayers,
        difficulty,
        showArOnCards,
        seats: [{ token, name, isAI: false, ws }],
        players: [],
        deck: [],
        discard: [],
        log: [],
        pending: null,
        resolving: false,
        lastActivity: Date.now(),
      };
      rooms.set(code, room);
      ws.roomCode = code;
      ws.playerToken = token;

      send(ws, 'room_joined', {
        roomCode: code,
        playerToken: token,
        myPlayerId: 0,
        isHost: true,
        lobby: buildLobbyView(room),
      });
      return;
    }

    // JOIN ROOM (or RECONNECT)
    if (msg.type === 'join_room') {
      const code = String(msg.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const room = rooms.get(code);
      if (!room) {
        return send(ws, 'error', { message: `الغرفة «${code}» غير موجودة أو انتهت صلاحيتها.` });
      }
      const token = (typeof msg.playerToken === 'string' && msg.playerToken.length >= 8) ? msg.playerToken : genToken();
      const existingIdx = room.seats.findIndex(s => s.token === token);

      if (existingIdx !== -1) {
        room.seats[existingIdx].ws = ws;
        ws.roomCode = code;
        ws.playerToken = token;
        send(ws, 'room_joined', {
          roomCode: code,
          playerToken: token,
          myPlayerId: existingIdx,
          isHost: room.hostToken === token,
          lobby: room.status === 'lobby' ? buildLobbyView(room) : undefined,
          view: room.status !== 'lobby' ? buildPlayerGameView(room, existingIdx) : undefined,
        });
        broadcastRoomState(room);
        return;
      }

      if (room.status !== 'lobby') {
        return send(ws, 'error', { message: 'المباراة بدأت بالفعل في هذه الغرفة.' });
      }
      if (room.seats.length >= room.maxPlayers) {
        return send(ws, 'error', { message: 'الغرفة ممتلئة حالياً.' });
      }

      const name = String(msg.name || `لاعب ${room.seats.length + 1}`).trim().slice(0, 16) || `لاعب ${room.seats.length + 1}`;
      const seatIdx = room.seats.length;
      room.seats.push({ token, name, isAI: false, ws });
      ws.roomCode = code;
      ws.playerToken = token;

      send(ws, 'room_joined', {
        roomCode: code,
        playerToken: token,
        myPlayerId: seatIdx,
        isHost: false,
        lobby: buildLobbyView(room),
      });
      toastRoom(room, `👋 انضم ${name} إلى الغرفة!`);
      broadcastRoomState(room);
      return;
    }

    const room = ws.roomCode ? rooms.get(ws.roomCode) : null;
    if (!room) return;
    const seatIdx = room.seats.findIndex(s => s.token === ws.playerToken);
    if (seatIdx === -1) return;
    const isHost = room.seats[seatIdx].token === room.hostToken;

    // LOBBY CONTROLS
    if (msg.type === 'update_room_settings' && isHost && room.status === 'lobby') {
      if (msg.maxPlayers) room.maxPlayers = Math.max(room.seats.length, Math.min(4, Number(msg.maxPlayers)));
      if (['easy', 'medium', 'hard'].includes(msg.difficulty)) room.difficulty = msg.difficulty;
      if (typeof msg.showAr === 'boolean') room.showArOnCards = msg.showAr;
      broadcastRoomState(room);
      return;
    }

    if (msg.type === 'add_bot' && isHost && room.status === 'lobby') {
      if (room.seats.length >= room.maxPlayers) return;
      const botCount = room.seats.filter(s => s.isAI).length;
      room.seats.push({ token: 'bot_' + genToken(), name: BOT_NAMES[botCount % BOT_NAMES.length], isAI: true, ws: null });
      broadcastRoomState(room);
      return;
    }

    if (msg.type === 'remove_seat' && isHost && room.status === 'lobby') {
      const idx = Number(msg.seatIdx);
      if (idx > 0 && idx < room.seats.length) {
        const removed = room.seats.splice(idx, 1)[0];
        if (removed.ws) send(removed.ws, 'room_closed', { reason: 'تم إخراجك من الغرفة من قبل المضيف.' });
        broadcastRoomState(room);
      }
      return;
    }

    if (msg.type === 'start_game' && isHost && room.status === 'lobby') {
      if (room.seats.length < 2) {
        return send(ws, 'error', { message: 'تحتاج لاعبين اثنين على الأقل (أو أضف بوت ذكي).' });
      }
      createRoomGame(room);
      return;
    }

    if (msg.type === 'rematch' && isHost && room.status === 'ended') {
      createRoomGame(room);
      return;
    }

    if (msg.type === 'leave_room') {
      if (room.status === 'lobby') {
        room.seats.splice(seatIdx, 1);
        if (room.seats.filter(s => !s.isAI).length === 0) {
          rooms.delete(room.code);
        } else {
          if (isHost) {
            const newHost = room.seats.find(s => !s.isAI);
            if (newHost) room.hostToken = newHost.token;
          }
          broadcastRoomState(room);
        }
      } else {
        room.seats[seatIdx].ws = null;
        broadcastRoomState(room);
      }
      ws.roomCode = null;
      return;
    }

    if (msg.type === 'chat') {
      const text = String(msg.text || '').trim().slice(0, 80);
      if (!text) return;
      broadcast(room, 'chat_msg', { fromName: room.seats[seatIdx].name, text, time: formatTime() });
      return;
    }

    // Host takeover if a disconnected player stalls the turn
    if (msg.type === 'ai_takeover' && isHost && room.status === 'playing') {
      const targetIdx = Number(msg.seatIdx);
      if (targetIdx >= 0 && targetIdx < room.seats.length && !room.seats[targetIdx].isAI) {
        room.seats[targetIdx].isAI = true;
        room.players[targetIdx].isAI = true;
        room.players[targetIdx].name += ' (بوت)';
        addRoomLog(room, `🤖 تولّى البوت اللعب بدلاً من ${room.seats[targetIdx].name}.`);
        broadcastRoomState(room);
        if (room.pending && room.pending.type === 'jsn' && room.pending.responderId === targetIdx) {
          room.pending.resolve(aiShouldPlayJSN(room, room.pending.actionLabel, room.pending.isCancelling));
        } else if (room.pending && room.pending.type === 'payment' && room.pending.debtorId === targetIdx) {
          const items = aiChoosePayment(room.players[targetIdx], room.pending.amount).map(it => ({ source: it.source, color: it.color, cardId: it.card.id }));
          room.pending.resolve(items);
        } else if (room.turnIdx === targetIdx && room.phase === 'playing') {
          runAITurn(room, room.matchGen);
        }
      }
      return;
    }

    // PENDING RESPONSES
    if (msg.type === 'jsn_response' && room.pending && room.pending.type === 'jsn' && room.pending.responderId === seatIdx) {
      room.pending.resolve(Boolean(msg.play));
      return;
    }
    if (msg.type === 'payment_response' && room.pending && room.pending.type === 'payment' && room.pending.debtorId === seatIdx) {
      room.pending.resolve(msg.items);
      return;
    }

    // TURN PLAYS
    if (room.status !== 'playing' || room.resolving || room.pending) return;

    if (msg.type === 'discard_card' && room.phase === 'discard' && room.turnIdx === seatIdx) {
      const pl = room.players[seatIdx];
      const card = removeFromHand(pl, msg.cardId);
      if (!card) return;
      room.discard.push(card);
      addRoomLog(room, `${pl.name} تخلّص من «${card.ar}».`);
      if (pl.hand.length <= 7) advanceTurn(room);
      else broadcastRoomState(room);
      return;
    }

    if (room.phase !== 'playing' || room.turnIdx !== seatIdx) return;
    const pl = room.players[seatIdx];

    if (msg.type === 'end_turn') {
      if (pl.hand.length > 7) {
        room.phase = 'discard';
        broadcastRoomState(room);
      } else {
        advanceTurn(room);
      }
      return;
    }

    if (msg.type === 'flip_wildcard') {
      const found = findInSets(pl, msg.cardId);
      if (!found || found.card.type !== 'wildcard') return;
      const toCol = msg.toColor;
      if (!found.card.colors.includes(toCol) || toCol === found.color) return;
      const srcSet = pl.sets[found.color];
      if (srcSet.houses > 0 || srcSet.hotels > 0) return;
      srcSet.cards.splice(found.idx, 1);
      found.card.assignedColor = toCol;
      pl.sets[toCol].cards.push(found.card);
      addRoomLog(room, `↔ ${pl.name} نقل بطاقة جوكر إلى مجموعة ${COLOR_SETS[toCol].ar}.`);
      broadcastRoomState(room);
      checkWinner(room);
      return;
    }

    if (room.actionsLeft <= 0) return;

    if (msg.type === 'play_bank') {
      const card = pl.hand.find(c => c.id === msg.cardId);
      if (!card || card.value <= 0) return;
      removeFromHand(pl, card.id);
      pl.bank.push(card);
      room.actionsLeft--;
      addRoomLog(room, `${pl.name} وضع «${card.ar}» ($${card.value}M) في البنك.`);
      broadcastRoomState(room);
      return;
    }

    if (msg.type === 'play_property') {
      const card = pl.hand.find(c => c.id === msg.cardId);
      if (!card || (card.type !== 'property' && card.type !== 'wildcard')) return;
      const col = card.type === 'property' ? card.color : msg.color;
      if (!COLOR_SETS[col] || (card.type === 'wildcard' && !card.colors.includes(col))) return;
      removeFromHand(pl, card.id);
      card.assignedColor = col;
      pl.sets[col].cards.push(card);
      room.actionsLeft--;
      const info = getSetInfo(pl, col);
      addRoomLog(room, info.complete
        ? `✨ ${pl.name} أكمل مجموعة ${COLOR_SETS[col].ar}!`
        : `${pl.name} وضع «${card.ar}» في مجموعة ${COLOR_SETS[col].ar} (${info.count}/${info.req}).`);
      broadcastRoomState(room);
      checkWinner(room);
      return;
    }

    if (msg.type === 'play_action') {
      await executeMoveAction(room, seatIdx, msg);
    }
  });

  ws.on('close', () => {
    const room = ws.roomCode ? rooms.get(ws.roomCode) : null;
    if (!room) return;
    const seat = room.seats.find(s => s.token === ws.playerToken);
    if (seat && seat.ws === ws) {
      seat.ws = null;
      broadcastRoomState(room);
    }
  });
});

// Periodically purge stale rooms (2 hours idle)
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    const anyConn = room.seats.some(s => s.ws && s.ws.readyState === 1);
    if (!anyConn && room.lastActivity < cutoff) rooms.delete(code);
  }
}, 10 * 60 * 1000);

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLanIps();
  console.log(`\n🎴 صفقة مونوبولي (Monopoly Deal AR) running on:`);
  console.log(`   Local:   http://localhost:${PORT}`);
  ips.forEach(ip => console.log(`   Network: http://${ip}:${PORT}`));
  console.log('');
});
