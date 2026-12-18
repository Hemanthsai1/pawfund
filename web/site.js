// Shared helpers for the site (header, data, formatting).
(function () {
  const P = window.PawFund;
  const LANG_KEY = 'pawfund_demo_lang';
  P.configure({ lang: localStorage.getItem(LANG_KEY) || 'en' });

  // Listings + any "raised" amounts donated in this browser during the demo.
  const RAISED_KEY = 'pawfund_demo_raised';
  const extra = JSON.parse(localStorage.getItem(RAISED_KEY) || '{}');
  const pets = (window.PAWFUND_SAMPLE || []).map((p) => ({ ...p, Raised: (p.Raised || 0) + (extra[p.PetID] || 0) }));

  const S = {
    pets,
    byId: (id) => pets.find((p) => p.PetID === id),
    addRaised(id, amount) { extra[id] = (extra[id] || 0) + amount; localStorage.setItem(RAISED_KEY, JSON.stringify(extra)); const p = S.byId(id); if (p) p.Raised += amount; },
    rm: (v) => 'RM ' + Math.round(v).toLocaleString(),
    pct: (x) => Math.round(x * 100) + '%',
    esc: (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    name(p) { const n = String(p.Name || '').trim(); return n.length > 1 ? n.replace(/\s*\(.*?\)\s*/g, ' ').trim() : (+p.Type === 2 ? 'Unnamed cat' : 'Unnamed dog'); },
    age(m) { m = +m || 0; return m < 12 ? `${m} month${m === 1 ? '' : 's'}` : `${Math.floor(m / 12)} year${Math.floor(m / 12) === 1 ? '' : 's'}${m % 12 ? ' ' + (m % 12) + ' mo' : ''}`; },
    sex: (g) => ({ 1: 'Male', 2: 'Female', 3: 'Mixed group' }[+g] || ''),
    size: (s) => ({ 1: 'Small', 2: 'Medium', 3: 'Large', 4: 'Extra large' }[+s] || ''),
    photo: (p) => p.Photo ? `url('${p.Photo}')` : 'none',
    tierLabel: (t) => ({ high: 'Needs support', medium: 'Waiting a while', low: 'Likely to find a home soon' }[t]),
    initials: (p) => S.name(p).slice(0, 1).toUpperCase(),
  };

  function header(active) {
    const lang = P.config.lang;
    return `<header class="site"><div class="wrap">
      <a class="logo" href="index.html"><span class="mark">🐾</span>PawFund</a>
      <nav class="main">
        <a href="index.html" class="${active === 'adopt' ? 'on' : ''}">Adopt a pet</a>
        <a href="rescuer.html" class="${active === 'rescuer' ? 'on' : ''}">For rescuers</a>
        <a href="developers.html" class="${active === 'dev' ? 'on' : ''}">For developers</a>
      </nav>
      <select class="lang" id="lang" aria-label="Language"><option value="en" ${lang === 'en' ? 'selected' : ''}>English</option><option value="ms" ${lang === 'ms' ? 'selected' : ''}>Bahasa Malaysia</option></select>
    </div></header>`;
  }
  S.mount = (active, onLang) => {
    document.body.insertAdjacentHTML('afterbegin', header(active));
    document.getElementById('lang').onchange = (e) => { localStorage.setItem(LANG_KEY, e.target.value); P.configure({ lang: e.target.value }); onLang && onLang(); };
  };
  window.Site = S;
})();
