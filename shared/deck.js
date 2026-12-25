(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MD_SHARED = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const COLOR_SETS = {
    brown:      { key: 'brown',      en: 'Brown',      ar: 'بني',          hex: '#8B4513', text: '#fff',    req: 2, rent: [1, 2],       canBuild: true },
    lightblue:  { key: 'lightblue',  en: 'Light Blue', ar: 'أزرق فاتح',    hex: '#4FB4DF', text: '#0b2530', req: 3, rent: [1, 2, 3],    canBuild: true },
    pink:       { key: 'pink',       en: 'Pink',       ar: 'وردي',         hex: '#D6418A', text: '#fff',    req: 3, rent: [1, 2, 4],    canBuild: true },
    orange:     { key: 'orange',     en: 'Orange',     ar: 'برتقالي',      hex: '#E6731E', text: '#fff',    req: 3, rent: [1, 3, 5],    canBuild: true },
    red:        { key: 'red',        en: 'Red',        ar: 'أحمر',         hex: '#D12626', text: '#fff',    req: 3, rent: [2, 3, 6],    canBuild: true },
    yellow:     { key: 'yellow',     en: 'Yellow',     ar: 'أصفر',         hex: '#DFB00B', text: '#261d00', req: 3, rent: [2, 4, 6],    canBuild: true },
    green:      { key: 'green',      en: 'Green',      ar: 'أخضر',         hex: '#1C8047', text: '#fff',    req: 3, rent: [2, 4, 7],    canBuild: true },
    darkblue:   { key: 'darkblue',   en: 'Dark Blue',  ar: 'أزرق داكن',    hex: '#1B49B8', text: '#fff',    req: 2, rent: [3, 8],       canBuild: true },
    railroad:   { key: 'railroad',   en: 'Railroad',   ar: 'سكة حديد',     hex: '#2C3A47', text: '#fff',    req: 4, rent: [1, 2, 3, 4], canBuild: false },
    utility:    { key: 'utility',    en: 'Utility',    ar: 'مرافق عامة',   hex: '#6B9F35', text: '#fff',    req: 2, rent: [1, 2],       canBuild: false },
  };
  const COLOR_KEYS = Object.keys(COLOR_SETS);

  const MONEY_COLORS = {
    1:  { bg: '#F2E5C6', band: '#C9AD6E', text: '#3F3010' },
    2:  { bg: '#DDF0E1', band: '#67A876', text: '#163D20' },
    3:  { bg: '#DFEAF5', band: '#5C8EB8', text: '#13314B' },
    4:  { bg: '#E6E2F2', band: '#7D72A8', text: '#262042' },
    5:  { bg: '#FAE7BF', band: '#C9962E', text: '#422E05' },
    10: { bg: '#F7D8C3', band: '#C25F27', text: '#421A04' },
  };

  const ACTION_META = {
    dealBreaker: {
      en: 'Deal Breaker', ar: 'كاسر الصفقة', value: 5, accent: '#A61C24',
      enDesc: 'Steal a complete set from any player (incl. buildings).',
      arDesc: 'اسرق مجموعة عقارية كاملة من أي لاعب (شاملة المنازل والفنادق).'
    },
    justSayNo: {
      en: 'Just Say No!', ar: 'قل لا فقط!', value: 4, accent: '#214E9C',
      enDesc: 'Use anytime to cancel an action card played against you.',
      arDesc: 'استخدمها في أي وقت لإلغاء أي بطاقة أوامر موجهة ضدك.'
    },
    slyDeal: {
      en: 'Sly Deal', ar: 'صفقة خبيثة', value: 3, accent: '#127370',
      enDesc: 'Steal 1 property from a player (not in a complete set).',
      arDesc: 'اسرق عقاراً واحداً من أي لاعب (بشرط ألا يكون ضمن مجموعة كاملة).'
    },
    forcedDeal: {
      en: 'Forced Deal', ar: 'تبادل إجباري', value: 3, accent: '#1B7A58',
      enDesc: 'Swap 1 of your properties with another player (not complete sets).',
      arDesc: 'بدّل عقاراً من عقاراتك مع عقار لاعب آخر (خارج المجموعات الكاملة).'
    },
    debtCollector: {
      en: 'Debt Collector', ar: 'محصّل الديون', value: 3, accent: '#B85D19',
      enDesc: 'Force any player to pay you $5M.',
      arDesc: 'أجبر أي لاعب تختاره على دفع $5M لك.'
    },
    birthday: {
      en: "It's My Birthday", ar: 'إنه عيد ميلادي', value: 2, accent: '#C44569',
      enDesc: 'All other players must pay you $2M.',
      arDesc: 'كل اللاعبين الآخرين يدفعون لك $2M فوراً.'
    },
    passGo: {
      en: 'Pass Go', ar: 'تجاوز نقطة الانطلاق', value: 1, accent: '#2E7D32',
      enDesc: 'Draw 2 extra cards.',
      arDesc: 'اسحب بطاقتين إضافيتين من كومة السحب.'
    },
    house: {
      en: 'House', ar: 'منزل', value: 3, accent: '#1E8449',
      enDesc: 'Add to a complete set (not RR/Utility): +$3M rent.',
      arDesc: 'يُضاف لمجموعة كاملة (عدا القطارات/المرافق): +$3M إيجار.'
    },
    hotel: {
      en: 'Hotel', ar: 'فندق', value: 4, accent: '#B02A37',
      enDesc: 'Add to a complete set with a House: +$4M rent.',
      arDesc: 'يُضاف لمجموعة كاملة فيها منزل: +$4M إيجار.'
    },
    doubleRent: {
      en: 'Double The Rent', ar: 'مضاعفة الإيجار', value: 1, accent: '#9E3A14',
      enDesc: 'Play with a Rent card to double the rent owed.',
      arDesc: 'تُلعب مع بطاقة إيجار لمضاعفة المبلغ المطلوب (×2).'
    }
  };

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function buildDeck() {
    const cards = [];
    let uid = 1;
    const push = (obj) => cards.push({ id: 'c' + (uid++), ...obj });

    // 28 Single Properties
    const props = [
      ['brown', 1, 'Mediterranean Ave', 'جادة البحر المتوسط'],
      ['brown', 1, 'Baltic Ave', 'جادة البلطيق'],
      ['lightblue', 1, 'Oriental Ave', 'جادة الشرق'],
      ['lightblue', 1, 'Vermont Ave', 'جادة فيرمونت'],
      ['lightblue', 1, 'Connecticut Ave', 'جادة كونيتيكت'],
      ['pink', 2, 'St. Charles Place', 'ساحة سانت تشارلز'],
      ['pink', 2, 'States Ave', 'جادة الولايات'],
      ['pink', 2, 'Virginia Ave', 'جادة فرجينيا'],
      ['orange', 2, 'St. James Place', 'ساحة سانت جيمس'],
      ['orange', 2, 'Tennessee Ave', 'جادة تينيسي'],
      ['orange', 2, 'New York Ave', 'جادة نيويورك'],
      ['red', 3, 'Kentucky Ave', 'جادة كنتاكي'],
      ['red', 3, 'Indiana Ave', 'جادة إنديانا'],
      ['red', 3, 'Illinois Ave', 'جادة إلينوي'],
      ['yellow', 3, 'Atlantic Ave', 'جادة أتلانتيك'],
      ['yellow', 3, 'Ventnor Ave', 'جادة فينتنور'],
      ['yellow', 3, 'Marvin Gardens', 'حدائق مارفين'],
      ['green', 4, 'Pacific Ave', 'جادة المحيط الهادئ'],
      ['green', 4, 'North Carolina Ave', 'جادة كارولاينا الشمالية'],
      ['green', 4, 'Pennsylvania Ave', 'جادة بنسلفانيا'],
      ['darkblue', 4, 'Park Place', 'بارك بليس'],
      ['darkblue', 4, 'Boardwalk', 'الممشى الساحلي'],
      ['railroad', 2, 'Reading Railroad', 'سكة حديد ريدينغ'],
      ['railroad', 2, 'Pennsylvania RR', 'سكة حديد بنسلفانيا'],
      ['railroad', 2, 'B. & O. Railroad', 'سكة حديد بي آند أو'],
      ['railroad', 2, 'Short Line', 'الخط القصير'],
      ['utility', 2, 'Electric Company', 'شركة الكهرباء'],
      ['utility', 2, 'Water Works', 'شركة المياه'],
    ];
    props.forEach(([color, value, en, ar]) => {
      push({ type: 'property', color, assignedColor: color, value, en, ar });
    });

    // 11 Property Wildcards
    const wilds = [
      { colors: COLOR_KEYS.slice(), isRainbow: true, value: 0, en: 'Property Wildcard', ar: 'جوكر عقارات (كل الألوان)', count: 2 },
      { colors: ['brown', 'lightblue'], isRainbow: false, value: 1, en: 'Wild Property', ar: 'عقار جوكر', count: 1 },
      { colors: ['lightblue', 'railroad'], isRainbow: false, value: 4, en: 'Wild Property', ar: 'عقار جوكر', count: 1 },
      { colors: ['pink', 'orange'], isRainbow: false, value: 2, en: 'Wild Property', ar: 'عقار جوكر', count: 2 },
      { colors: ['red', 'yellow'], isRainbow: false, value: 3, en: 'Wild Property', ar: 'عقار جوكر', count: 2 },
      { colors: ['darkblue', 'green'], isRainbow: false, value: 4, en: 'Wild Property', ar: 'عقار جوكر', count: 1 },
      { colors: ['green', 'railroad'], isRainbow: false, value: 4, en: 'Wild Property', ar: 'عقار جوكر', count: 1 },
      { colors: ['railroad', 'utility'], isRainbow: false, value: 2, en: 'Wild Property', ar: 'عقار جوكر', count: 1 },
    ];
    wilds.forEach(w => {
      for (let i = 0; i < w.count; i++) {
        push({
          type: 'wildcard',
          colors: w.colors.slice(),
          isRainbow: w.isRainbow,
          assignedColor: w.isRainbow ? null : w.colors[0],
          value: w.value,
          en: w.en,
          ar: w.ar
        });
      }
    });

    // 20 Money Cards
    [[1, 6], [2, 5], [3, 3], [4, 3], [5, 2], [10, 1]].forEach(([val, cnt]) => {
      for (let i = 0; i < cnt; i++) {
        push({ type: 'money', value: val, en: `$${val}M Cash`, ar: `نقود ${val} مليون` });
      }
    });

    // 34 Action Cards
    [
      ['dealBreaker', 2],
      ['justSayNo', 3],
      ['slyDeal', 3],
      ['forcedDeal', 3],
      ['debtCollector', 3],
      ['birthday', 3],
      ['passGo', 10],
      ['house', 3],
      ['hotel', 2],
      ['doubleRent', 2],
    ].forEach(([action, cnt]) => {
      const m = ACTION_META[action];
      for (let i = 0; i < cnt; i++) {
        push({
          type: 'action',
          action,
          value: m.value,
          en: m.en,
          ar: m.ar,
          enDesc: m.enDesc,
          arDesc: m.arDesc
        });
      }
    });

    // 13 Rent Cards
    [
      { colors: ['brown', 'lightblue'], value: 1, isWild: false, count: 2 },
      { colors: ['pink', 'orange'], value: 1, isWild: false, count: 2 },
      { colors: ['red', 'yellow'], value: 1, isWild: false, count: 2 },
      { colors: ['darkblue', 'green'], value: 1, isWild: false, count: 2 },
      { colors: ['railroad', 'utility'], value: 1, isWild: false, count: 2 },
      { colors: COLOR_KEYS.slice(), value: 3, isWild: true, count: 3 },
    ].forEach(r => {
      for (let i = 0; i < r.count; i++) {
        push({
          type: 'rent',
          colors: r.colors.slice(),
          isWild: r.isWild,
          value: r.value,
          en: r.isWild ? 'Wild Rent' : 'Rent',
          ar: r.isWild ? 'إيجار شامل (لاعب واحد)' : 'إيجار (الجميع)'
        });
      }
    });

    return shuffle(cards);
  }

  function createEmptySets() {
    const sets = {};
    COLOR_KEYS.forEach(k => { sets[k] = { cards: [], houses: 0, hotels: 0 }; });
    return sets;
  }

  function getSetInfo(player, color) {
    const s = player.sets[color];
    const cfg = COLOR_SETS[color];
    const count = s.cards.length;
    const hasRealOrDual = s.cards.some(c => c.type === 'property' || (c.type === 'wildcard' && !c.isRainbow));
    const complete = count >= cfg.req && hasRealOrDual;
    const effCount = Math.min(count, cfg.req);
    let rent = effCount > 0 ? cfg.rent[effCount - 1] : 0;
    if (complete) rent += (s.houses || 0) * 3 + (s.hotels || 0) * 4;
    return { count, req: cfg.req, complete, rent, houses: s.houses || 0, hotels: s.hotels || 0 };
  }

  function countCompleteSets(player) {
    let n = 0;
    for (const k of COLOR_KEYS) if (getSetInfo(player, k).complete) n++;
    return n;
  }

  function getBankTotal(player) {
    return player.bank.reduce((sum, c) => sum + c.value, 0);
  }

  function getPayableItems(player) {
    const items = [];
    player.bank.forEach(c => items.push({ card: c, source: 'bank' }));
    for (const k of COLOR_KEYS) {
      const s = player.sets[k];
      s.cards.forEach(c => {
        if (c.value > 0) items.push({ card: c, source: 'property', color: k });
      });
      for (let i = 0; i < s.houses; i++) {
        items.push({
          card: { id: `bld_h_${k}_${i}_${player.id}`, type: 'action', action: 'house', value: 3, en: 'House', ar: 'منزل', enDesc: ACTION_META.house.enDesc, arDesc: ACTION_META.house.arDesc },
          source: 'house',
          color: k
        });
      }
      for (let i = 0; i < s.hotels; i++) {
        items.push({
          card: { id: `bld_ht_${k}_${i}_${player.id}`, type: 'action', action: 'hotel', value: 4, en: 'Hotel', ar: 'فندق', enDesc: ACTION_META.hotel.enDesc, arDesc: ACTION_META.hotel.arDesc },
          source: 'hotel',
          color: k
        });
      }
    }
    return items;
  }

  function totalPayableValue(player) {
    return getPayableItems(player).reduce((s, it) => s + it.card.value, 0);
  }

  function pickBestColorForWild(player, card) {
    const options = card.isRainbow ? COLOR_KEYS : card.colors;
    let best = options[0];
    let bestScore = -999;
    for (const k of options) {
      const info = getSetInfo(player, k);
      let score = !info.complete
        ? (info.count + 1 === info.req ? 100 : 20 + info.count * 12) + COLOR_SETS[k].rent[info.req - 1]
        : -10 + COLOR_SETS[k].rent[info.req - 1];
      if (score > bestScore) { bestScore = score; best = k; }
    }
    return best;
  }

  return {
    COLOR_SETS,
    COLOR_KEYS,
    MONEY_COLORS,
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
  };
});
