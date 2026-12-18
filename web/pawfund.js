/*! PawFund v2: ML fundraising widget for PetFinder.my. No server, no dependencies.
 *  Input: a pet record using PetFinder.my's own field names and codes
 *  (Type, Age, Breed1, Breed2, Gender, Color1-3, MaturitySize, FurLength, Vaccinated,
 *   Dewormed, Sterilized, Health, Quantity, Fee, State, VideoAmt, PhotoAmt,
 *   Description, Name, RescuerListings [optional], Raised [optional, RM]).
 */
(function (root) {
  const M = root.PAWFUND_MODELS;
  if (!M) throw new Error('PawFund: load models.js before pawfund.js');
  const R = M.adoption_risk;
  const sig = (z) => 1 / (1 + Math.exp(-z));
  const dot = (w, x) => { let s = 0; for (let i = 0; i < w.length; i++) s += w[i] * x[i]; return s; };
  const STATES = { selangor: 41326, kl: 41401, penang: 41327, johor: 41336, perak: 41330 };

  // ---------------------------------------------------------------- config
  const config = {
    currency: 'RM',
    lang: 'en',                 // 'en' | 'ms'
    donateUrl: null,            // e.g. 'https://www.petfinder.my/donate?pet={PetID}&amount={amount}'
    onDonateClick: null,        // (info) => {}: open your own payment flow instead
    // Daily care cost in RM, by MaturitySize. Shelters should set their own.
    dailyFood: { 1: 2.5, 2: 4, 3: 6.5, 4: 9 },
    dailyVet: 1.2, dailyVetHealthIssue: 10,
    oneOff: { vaccination: 80, deworming: 20, sterilisation: 180 },
    storage: root.localStorage,  // where the appeal learner keeps its counts
    guard: {                     // anti-bot / anti-abuse rules for the learner and the donate button
      minDwellMs: 4000,          // a "no donation" only counts after 4 s on the page
      requireInteraction: true,  // ... and after a real scroll, tap, click or key press
      maxOutcomesPerDay: 30,     // per browser: stops one device flooding the learner
      clickCooldownMs: 3000,     // donate button can't be hammered
      minAmount: 5, maxAmount: 5000,
    },
  };
  function configure(opts) { Object.assign(config, opts || {}); return config; }

  // ---------------------------------------------------------------- features
  // Valid ranges for PetFinder.my fields; anything outside is clamped, so bad input never breaks scoring.
  const LIMITS = { Age: [0, 300], PhotoAmt: [0, 30], VideoAmt: [0, 10], Fee: [0, 5000], Quantity: [1, 20],
    MaturitySize: [1, 4], FurLength: [1, 3], Health: [1, 3], RescuerListings: [1, 500], Raised: [0, 1e6] };
  const tokens = (s) => new Set((String(s || '').toLowerCase().match(/[a-z]{3,}/g)) || []);
  function vector(p) {
    const n = (k, d) => {
      const v = p[k] === undefined || p[k] === null || p[k] === '' ? d : Number(p[k]);
      if (!Number.isFinite(v)) return d;                       // 'abc', NaN, Infinity -> default
      const r = LIMITS[k]; return r ? Math.min(r[1], Math.max(r[0], v)) : v;
    };
    const b1 = n('Breed1', 307), b2 = n('Breed2', 0), age = n('Age', 12);
    const desc = String(p.Description || '').slice(0, 5000), words = desc.trim() ? desc.trim().split(/\s+/).length : 0;
    const f = {
      is_cat: n('Type', 1) === 2 ? 1 : 0, age_months_log: Math.log1p(age), age_baby: age <= 3 ? 1 : 0,
      is_mixed_breed: b1 === 307 ? 1 : 0, pure_breed: b1 !== 307 && (b2 === 0 || b2 === b1) ? 1 : 0,
      is_female: n('Gender', 1) === 2 ? 1 : 0, size: n('MaturitySize', 2), fur_length: n('FurLength', 1),
      vaccinated: n('Vaccinated', 2) === 1 ? 1 : 0, dewormed: n('Dewormed', 2) === 1 ? 1 : 0,
      sterilized: n('Sterilized', 2) === 1 ? 1 : 0, health_issue: n('Health', 1) > 1 ? 1 : 0,
      fee_log: Math.log1p(n('Fee', 0)), photos_log: Math.log1p(n('PhotoAmt', 0)),
      has_video: n('VideoAmt', 0) > 0 ? 1 : 0, desc_words_log: Math.log1p(words),
      quantity_gt1: n('Quantity', 1) > 1 ? 1 : 0,
      n_colors: ['Color1', 'Color2', 'Color3'].filter((c) => n(c, 0) > 0).length,
      has_name: String(p.Name || '').length > 2 ? 1 : 0, rescuer_listings_log: Math.log1p(n('RescuerListings', 1)),
    };
    for (const [s, id] of Object.entries(STATES)) f['state_' + s] = n('State', 0) === id ? 1 : 0;
    const t = tokens(desc);
    for (const w of R.vocab) f['w_' + w] = t.has(w) ? 1 : 0;
    return R.features.map((k) => f[k] || 0);
  }

  // ---------------------------------------------------------------- assessment
  function dailyCost(p) {
    const size = +p.MaturitySize || 2;
    return (config.dailyFood[size] || 4) * (+p.Type === 2 ? 0.8 : 1)
      + (+p.Health > 1 ? config.dailyVetHealthIssue : config.dailyVet);
  }
  function oneOffCost(p) {
    const o = config.oneOff;
    return (+p.Vaccinated === 1 ? 0 : o.vaccination) + (+p.Dewormed === 1 ? 0 : o.deworming)
      + (+p.Sterilized === 1 ? 0 : o.sterilisation);
  }

  function assess(p) {
    const x = vector(p);
    const risk = sig(dot(R.weights, x) + R.bias);
    const days = Math.min(365, Math.max(1, Math.expm1(dot(M.days_in_care.weights, x) + M.days_in_care.bias)));
    const qty = Math.min(20, Math.max(1, +p.Quantity || 1)), daily = dailyCost(p), oneOff = oneOffCost(p);
    const need = Math.round((days * daily + oneOff) * qty);
    const raised = Math.max(0, Math.min(1e6, +p.Raised || 0));
    const drivers = [];
    R.features.forEach((f, i) => {
      const c = R.weights[i] * (x[i] - R.means[i]);
      if (Math.abs(c) > 0.02) drivers.push({ feature: f, label: label(f, x[i] - R.means[i]), effect: c });
    });
    drivers.sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect));
    return {
      risk, days, daily, oneOff, need, raised, unmet: Math.max(0, need - raised),
      priority: risk * Math.sqrt(Math.max(0, need - raised) / qty),   // per animal, so big groups don't swallow the pool
      qty,
      tier: risk > 0.5 ? 'high' : risk > 0.3 ? 'medium' : 'low',
      drivers: drivers.slice(0, 6),
    };
  }
  function label(f, dx) {
    if (f.startsWith('w_')) return `Description mentions "${f.slice(2)}"` + (dx > 0 ? '' : ' (missing)');
    const base = R.labels[f] || f;
    if (/_log$|^size$|^fur_length$|^n_colors$/.test(f)) return base + (dx > 0 ? ' (above average)' : ' (below average)');
    if (f === 'is_cat') return dx > 0 ? 'Cat' : 'Dog';
    return dx > 0 ? base : 'Not: ' + base.toLowerCase();
  }

  // Listing fixes the rescuer can make; effect measured with the model itself.
  function fixes(p) {
    const base = assess(p).risk, out = [];
    const t = (key, patch) => {
      const r = assess({ ...p, ...patch }).risk;
      if (base - r > 0.005) out.push({ key, text: T('fix_' + key, p), delta: base - r, newRisk: r });
    };
    if ((+p.PhotoAmt || 0) < 6) t('photos', { PhotoAmt: 6 });
    if (!(+p.VideoAmt > 0)) t('video', { VideoAmt: 1 });
    const words = String(p.Description || '').trim().split(/\s+/).filter(Boolean).length;
    if (words < 80) t('story', { Description: (p.Description || '') + ' ' + 'x '.repeat(90 - words) });
    if (+p.Fee > 0) t('fee', { Fee: 0 });
    if (+p.Vaccinated !== 1) t('vaccinate', { Vaccinated: 1 });
    if (+p.Dewormed !== 1) t('deworm', { Dewormed: 1 });
    if (String(p.Name || '').length <= 2) t('name', { Name: 'Named' });
    return out.sort((a, b) => b.delta - a.delta);
  }

  // ---------------------------------------------------------------- donor model + optimiser
  const D = M.donor_response;
  function pDonate(risk, photos, appeal, channel, ask) {
    const x = D.features.map((f) => {
      if (f === 'risk') return risk;
      if (f === 'log_ask') return Math.log(ask);
      if (f === 'log_ask_sq') return Math.log(ask) ** 2;
      if (f === 'photos_log') return Math.log1p(photos);
      if (f === 'urgent_x_risk') return appeal === 'urgent' ? risk : 0;
      if (f.startsWith('appeal_')) return f === 'appeal_' + appeal ? 1 : 0;
      if (f.startsWith('channel_')) return f === 'channel_' + channel ? 1 : 0;
      return 0;
    });
    return sig(dot(D.weights, x) + D.bias);
  }
  function bestAsk(risk, photos, appeal, channel, unmet) {
    const cap = unmet === undefined || unmet === null ? Infinity : Math.max(unmet, D.asks[0]);
    return D.asks.filter((a) => a <= cap)
      .map((a) => { const p = pDonate(risk, photos, appeal, channel, a); return { ask: a, p, ev: p * a }; })
      .sort((a, b) => b.ev - a.ev);
  }

  // Thompson-sampling bandit over appeal styles; prior = donor model, updated by real outcomes.
  const KEY = 'pawfund_bandit_v2';
  const loadB = () => { try { return JSON.parse(config.storage.getItem(KEY) || '{}'); } catch (e) { return {}; } };
  const saveB = (b) => { try { config.storage.setItem(KEY, JSON.stringify(b)); } catch (e) { /* private mode */ } };
  function gammaSample(k) {
    const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v; do { const u1 = Math.random() || 1e-9, u2 = Math.random();
        x = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); v = 1 + c * x; } while (v <= 0);
      v = v * v * v; const u = Math.random();
      if (Math.log(u) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
    }
  }
  const betaSample = (a, b) => { const x = gammaSample(a); return x / (x + gammaSample(b)); };
  function chooseAppeal(risk, photos, channel) {
    const B = loadB(), key = (ap) => channel + ':' + ap;
    return D.appeals.map((ap) => {
      const prior = pDonate(risk, photos, ap, channel, 20) * 20, s = B[key(ap)] || { win: 0, n: 0 };
      const a = 1 + prior + s.win, b = 1 + (20 - prior) + (s.n - s.win);
      return { appeal: ap, sample: betaSample(a, b), mean: a / (a + b), trials: s.n };
    }).sort((x, y) => y.sample - x.sample);
  }
  function learn(appeal, channel, donated) {
    const B = loadB(), k = channel + ':' + appeal;
    B[k] = B[k] || { win: 0, n: 0 }; B[k].n++; if (donated) B[k].win++; saveB(B);
  }

  // ---------------------------------------------------------------- abuse guard
  // Only evidence that is hard to fake reaches the learner:
  //  * a success needs a payment receipt id (in production: verified server-side from the
  //    payment provider's signed webhook), and each receipt counts once;
  //  * a "no donation" needs a human-looking visit (dwell time + real interaction, not a
  //    headless browser), and each browser is capped per day.
  const BOT_UA = /bot|crawl|spider|slurp|headless|phantom|puppeteer|playwright|selenium|lighthouse/i;
  function looksAutomated() {
    const nav = root.navigator || {};
    return !!nav.webdriver || BOT_UA.test(nav.userAgent || '');
  }
  const GKEY = 'pawfund_guard_v1';
  const loadG = () => { try { return JSON.parse(config.storage.getItem(GKEY) || '{}'); } catch (e) { return {}; } };
  const saveG = (g) => { try { config.storage.setItem(GKEY, JSON.stringify(g)); } catch (e) { /* private mode */ } };
  function recordOutcome(appeal, channel, donated, evidence = {}) {
    const g = loadG(), day = new Date().toISOString().slice(0, 10);
    if (g.day !== day) { g.day = day; g.count = 0; }
    g.rejected = g.rejected || {}; g.receipts = g.receipts || [];
    if (!D.appeals.includes(appeal) || !D.channels.includes(channel)) return reject('unknown appeal or channel');
    function reject(reason) { g.rejected[reason] = (g.rejected[reason] || 0) + 1; saveG(g); emit('rejected', { appeal, channel, donated, reason }); return { accepted: false, reason }; }
    if (looksAutomated() && !evidence.receipt) return reject('automated browser');
    if (donated) {
      const r = String(evidence.receipt || '');
      if (r.length < 8) return reject('no payment receipt');
      if (g.receipts.includes(r)) return reject('receipt already used');
      g.receipts = g.receipts.concat(r).slice(-500);
    } else {
      if (config.guard.requireInteraction && !evidence.interacted) return reject('no human interaction');
      if ((evidence.dwellMs || 0) < config.guard.minDwellMs) return reject('left too quickly');
      if (g.count >= config.guard.maxOutcomesPerDay) return reject('daily limit for this browser');
    }
    g.count++; saveG(g); learn(appeal, channel, !!donated);
    return { accepted: true };
  }
  function banditState() { return loadB(); }
  function guardState() { return loadG(); }

  // ---------------------------------------------------------------- recommendation (main API)
  function recommend(p, channel = 'listing_page') {
    const a = assess(p), photos = +p.PhotoAmt || 0;
    const styles = chooseAppeal(a.risk, photos, channel), appeal = styles[0].appeal;
    const asks = bestAsk(a.risk, photos, appeal, channel, a.unmet);
    const ask = asks[0].ask;
    const funded = a.unmet <= 0;   // goal reached: thank donors, send extra gifts to the shelter's general fund
    return { pet: p, assessment: a, channel, appeal, styles, asks, ask, funded,
      message: funded ? T('funded', p, a, ask) : T('appeal_' + appeal, p, a, ask), fixes: fixes(p) };
  }

  // ---------------------------------------------------------------- copy (en / ms)
  const fmt = (v) => config.currency + ' ' + Math.round(v).toLocaleString();
  const ageText = (m, ms) => m < 12 ? `${m} ${ms ? 'bulan' : 'months'}` : `${Math.round(m / 12)} ${ms ? 'tahun' : (Math.round(m / 12) === 1 ? 'year' : 'years')}`;
  const STR = {
    en: {
      appeal_urgent: (p, a, ask) => `${nm(p)} has a ${Math.round(a.risk * 100)}% chance of still waiting for a home after 100 days. ${fmt(ask)} covers about ${Math.max(1, Math.round(ask / a.daily))} days of food and care while we find a family.`,
      appeal_story: (p, a, ask) => `${nm(p)} is ${ageText(+p.Age || 0)} old and still waiting. A day of care costs about ${fmt(a.daily)}. Give ${fmt(ask)} to help write the next chapter.`,
      appeal_milestone: (p, a, ask) => `Help us reach ${fmt(a.need)}, the full cost of caring for ${nm(p, 1)} until adoption (about ${Math.round(a.days)} days)${a.raised ? `. ${fmt(a.raised)} raised so far` : ''}. Your ${fmt(ask)} gets us closer.`,
      appeal_sponsor: (p, a, ask) => `Sponsor ${nm(p, 1)} for ${fmt(a.daily * 30)} a month and cover food${+p.Health > 1 ? ' and medical care' : ''} until adoption day. Or give ${fmt(ask)} once.`,
      fix_photos: (p) => `Add ${6 - (+p.PhotoAmt || 0)} more photos`, fix_video: () => 'Add a short video',
      fix_story: () => 'Write a longer description (80+ words)', fix_fee: () => 'Waive the adoption fee and let donors cover it',
      fix_vaccinate: () => 'Vaccinate (and say so in the listing)', fix_deworm: () => 'Deworm (and say so in the listing)',
      fix_name: () => 'Give the pet a name',
      funded: (p, a, ask) => `${nm(p)}'s care is fully funded, thank you! ${fmt(ask)} now goes to the shelter's general fund for animals still waiting.`,
      donate: 'Donate', risk: 'Chance still waiting after 100 days', need: 'Care cost to adoption', raised: 'raised',
    },
    ms: {
      appeal_urgent: (p, a, ask) => `${nm(p)} berkemungkinan ${Math.round(a.risk * 100)}% masih menunggu rumah selepas 100 hari. ${fmt(ask)} menampung kira-kira ${Math.max(1, Math.round(ask / a.daily))} hari makanan dan penjagaan sementara kami mencari keluarga.`,
      appeal_story: (p, a, ask) => `${nm(p)} berumur ${ageText(+p.Age || 0, true)} dan masih menunggu. Kos penjagaan sehari kira-kira ${fmt(a.daily)}. Derma ${fmt(ask)} untuk bab seterusnya.`,
      appeal_milestone: (p, a, ask) => `Bantu kami capai ${fmt(a.need)}, kos penuh menjaga ${nm(p, 1)} sehingga diambil (kira-kira ${Math.round(a.days)} hari)${a.raised ? `. ${fmt(a.raised)} telah dikumpul` : ''}. ${fmt(ask)} anda membawa kami lebih dekat.`,
      appeal_sponsor: (p, a, ask) => `Taja ${nm(p, 1)} ${fmt(a.daily * 30)} sebulan untuk makanan${+p.Health > 1 ? ' dan rawatan' : ''} sehingga hari pengambilan. Atau derma ${fmt(ask)} sekali.`,
      fix_photos: (p) => `Tambah ${6 - (+p.PhotoAmt || 0)} lagi gambar`, fix_video: () => 'Tambah video pendek',
      fix_story: () => 'Tulis penerangan lebih panjang (80+ perkataan)', fix_fee: () => 'Kecualikan yuran pengambilan; penderma menampungnya',
      fix_vaccinate: () => 'Beri vaksin (nyatakan dalam iklan)', fix_deworm: () => 'Beri ubat cacing (nyatakan dalam iklan)',
      fix_name: () => 'Beri nama kepada haiwan ini',
      funded: (p, a, ask) => `Kos penjagaan ${nm(p, 1)} telah dipenuhi, terima kasih! ${fmt(ask)} kini disalurkan ke dana umum untuk haiwan lain yang masih menunggu.`,
      donate: 'Derma', risk: 'Peluang masih menunggu selepas 100 hari', need: 'Kos penjagaan hingga diambil', raised: 'dikumpul',
    },
  };
  const nm = (p, mid) => {
    if (String(p.Name || '').length > 2) return p.Name;
    const s = +p.Type === 2 ? (config.lang === 'ms' ? 'Kucing ini' : 'This cat') : (config.lang === 'ms' ? 'Anjing ini' : 'This dog');
    return mid ? (config.lang === 'ms' ? s.toLowerCase() : s.toLowerCase()) : s;
  };
  function T(key, ...args) { const s = (STR[config.lang] || STR.en)[key] || STR.en[key]; return typeof s === 'function' ? s(...args) : s; }

  // ---------------------------------------------------------------- pool allocation
  function allocate(pets, pool) {
    const st = pets.map((p) => ({ p, a: assess(p), got: 0 }));
    const step = Math.max(1, pool / 400);
    for (let left = pool; left >= step; left -= step) {
      let best = null, bs = -1;
      for (const s of st) {
        const unmet = s.a.unmet - s.got; if (unmet <= 0) continue;
        const score = s.a.risk * Math.sqrt(unmet / s.a.qty); if (score > bs) { bs = score; best = s; }
      }
      if (!best) break; best.got += step;
    }
    return st.map((s) => ({ PetID: s.p.PetID, Name: s.p.Name, amount: Math.round(s.got) }));
  }

  // ---------------------------------------------------------------- embeddable widget
  const CSS = `.pf-w{font:14px/1.45 system-ui,sans-serif;border:1px solid #ece4da;border-radius:12px;padding:14px;background:#fff;color:#2b2622;max-width:420px}
.pf-w .pf-msg{background:#fff6ef;border-left:4px solid #d9622b;padding:10px;border-radius:6px;margin:8px 0}
.pf-w .pf-bar{height:8px;background:#ece4da;border-radius:4px;overflow:hidden;margin:4px 0 2px}.pf-w .pf-bar i{display:block;height:100%;background:#2f8f5b}
.pf-w .pf-asks{display:flex;gap:6px;margin:8px 0}.pf-w .pf-asks button{flex:1;padding:8px 4px;border:1px solid #ece4da;background:#fff;border-radius:8px;cursor:pointer;font:inherit}
.pf-w .pf-asks button.on{border:2px solid #d9622b;font-weight:700}.pf-w .pf-go{width:100%;background:#d9622b;color:#fff;border:0;padding:10px;border-radius:8px;font:600 15px system-ui;cursor:pointer}
.pf-w .pf-mute{color:#7a716a;font-size:12px}`;
  function mount(el, pet, opts = {}) {
    if (typeof el === 'string') el = document.querySelector(el);
    if (!document.getElementById('pf-css')) { const s = document.createElement('style'); s.id = 'pf-css'; s.textContent = CSS; document.head.appendChild(s); }
    const channel = opts.channel || 'listing_page';
    const rec = recommend(pet, channel), a = rec.assessment;
    let amount = rec.ask, reported = false;
    const pct = Math.min(100, Math.round((a.raised / Math.max(1, a.need)) * 100));
    const amounts = D.asks.filter((x) => rec.asks.some((r) => r.ask === x));
    el.innerHTML = `<div class="pf-w"><div class="pf-msg">${esc(rec.message)}</div>
      <div class="pf-mute">${fmt(a.raised)} ${T('raised')} / ${fmt(a.need)}</div><div class="pf-bar"><i style="width:${pct}%"></i></div>
      <div class="pf-asks">${amounts.map((x) => `<button data-a="${x}" class="${x === amount ? 'on' : ''}">${fmt(x)}</button>`).join('')}</div>
      <button class="pf-go">${T('donate')} ${fmt(amount)}</button></div>`;
    const go = el.querySelector('.pf-go');
    el.querySelectorAll('.pf-asks button').forEach((b) => b.onclick = () => {
      amount = +b.dataset.a; el.querySelectorAll('.pf-asks button').forEach((x) => x.classList.toggle('on', x === b));
      go.textContent = `${T('donate')} ${fmt(amount)}`;
    });
    let lastClick = 0;
    go.onclick = () => {
      const now = Date.now();
      if (now - lastClick < config.guard.clickCooldownMs) return;      // debounce double-clicks and scripts
      lastClick = now;
      if (!(amount >= config.guard.minAmount && amount <= config.guard.maxAmount)) return;
      const info = { PetID: rec.funded ? 'general' : pet.PetID, amount, appeal: rec.appeal, channel, currency: config.currency, ref: impressionId };
      emit('donate_click', info);
      if (config.onDonateClick) config.onDonateClick(info);
      else if (config.donateUrl) root.open(config.donateUrl.replace('{PetID}', encodeURIComponent(pet.PetID || '')).replace('{amount}', amount), '_blank');
    };
    // Human signals for the abuse guard.
    const started = Date.now(), impressionId = 'imp_' + started.toString(36) + Math.random().toString(36).slice(2, 8);
    let interacted = false;
    const mark = () => { interacted = true; };
    ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach((e) => root.addEventListener(e, mark, { once: true, passive: true }));
    // An impression that ends without a confirmed donation counts as "no", if the guard accepts it.
    const end = (extra = {}) => {
      if (reported) return { accepted: false, reason: 'already reported' };
      reported = true;
      return recordOutcome(rec.appeal, channel, false, { interacted, dwellMs: Date.now() - started, ...extra });
    };
    root.addEventListener('pagehide', () => end(), { once: true });
    emit('impression', { PetID: pet.PetID, appeal: rec.appeal, channel, ask: rec.ask, ref: impressionId });
    return {
      rec, impressionId,
      // Call with the payment provider's receipt/transaction id once the payment is confirmed.
      confirmDonation: (receipt) => {
        if (reported) return { accepted: false, reason: 'already reported' };
        const r = recordOutcome(rec.appeal, channel, true, { receipt });
        if (r.accepted) reported = true;
        return r;
      },
      endImpression: end,
    };
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function emit(type, detail) { try { root.dispatchEvent(new CustomEvent('pawfund:' + type, { detail })); } catch (e) { /* non-browser */ } }

  root.PawFund = { version: M.version, configure, config, assess, fixes, recommend, bestAsk, pDonate,
    chooseAppeal, recordOutcome, banditState, guardState, looksAutomated, allocate, mount, models: M, t: T };
})(typeof window !== 'undefined' ? window : globalThis);
