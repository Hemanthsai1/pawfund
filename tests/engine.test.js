// Unit tests for web/pawfund.js (run: node tests/engine.test.js). No dependencies.
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const store = {}; const storage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
const ctx = { console, Math, Date, JSON, Number, String, Set, Object, Array, isFinite, navigator: { userAgent: 'Mozilla/5.0 Test' },
  localStorage: storage, addEventListener() {}, dispatchEvent() {}, CustomEvent: function () {} };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ['models.js', 'pawfund.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8'), ctx);
const P = ctx.PawFund; let n = 0; const ok = (name, fn) => { fn(); n++; console.log('  ✓', name); };

const pet = { PetID: 't1', Name: 'Milo', Type: 1, Age: 30, Breed1: 307, Gender: 1, MaturitySize: 2, FurLength: 1,
  Vaccinated: 1, Dewormed: 1, Sterilized: 2, Health: 1, Quantity: 1, Fee: 0, State: 41326, VideoAmt: 0, PhotoAmt: 1,
  Description: 'Friendly boy rescued from the street.' };

ok('scores a normal listing', () => { const a = P.assess(pet); assert(a.risk > 0 && a.risk < 1); assert(a.need > 0); });
ok('empty record still scores (defaults)', () => { const a = P.assess({}); assert(Number.isFinite(a.risk) && a.need > 0); });
ok('junk and hostile values are clamped', () => {
  const a = P.assess({ ...pet, Age: 'abc', PhotoAmt: 1e9, Fee: -50, Quantity: 1e6, Raised: -10, Description: '<script>'.repeat(5000) });
  assert(Number.isFinite(a.risk) && a.need > 0 && a.raised === 0 && a.qty === 20);
});
ok('more photos lowers risk (fix is consistent)', () => { assert(P.assess({ ...pet, PhotoAmt: 6 }).risk < P.assess(pet).risk); });
ok('ask never exceeds unmet need (unless smallest ask)', () => {
  const r = P.recommend({ ...pet, Raised: 1e6 }); assert(r.ask === P.models.donor_response.asks[0]);
});
ok('Malay text works', () => { P.configure({ lang: 'ms' }); assert(/RM/.test(P.recommend(pet).message)); P.configure({ lang: 'en' }); });
ok('guard: success without receipt is rejected', () => { assert.strictEqual(P.recordOutcome('story', 'email', true, {}).accepted, false); });
ok('guard: receipt accepted once, replay rejected', () => {
  assert(P.recordOutcome('story', 'email', true, { receipt: 'RCPT-00000001' }).accepted);
  assert.strictEqual(P.recordOutcome('story', 'email', true, { receipt: 'RCPT-00000001' }).reason, 'receipt already used');
});
ok('guard: bounce and no-interaction visits rejected', () => {
  assert.strictEqual(P.recordOutcome('story', 'email', false, { interacted: true, dwellMs: 500 }).reason, 'left too quickly');
  assert.strictEqual(P.recordOutcome('story', 'email', false, { interacted: false, dwellMs: 9000 }).reason, 'no human interaction');
});
ok('guard: unknown style/channel rejected', () => { assert.strictEqual(P.recordOutcome('x', 'email', false, {}).accepted, false); });
ok('guard: daily cap per browser', () => {
  let last; for (let i = 0; i < 40; i++) last = P.recordOutcome('urgent', 'listing_page', false, { interacted: true, dwellMs: 9000 });
  assert.strictEqual(last.reason, 'daily limit for this browser');
});
ok('guard: automated browser ignored', () => {
  ctx.navigator.userAgent = 'HeadlessChrome/120'; const r = P.recordOutcome('story', 'email', false, { interacted: true, dwellMs: 9000 });
  ctx.navigator.userAgent = 'Mozilla/5.0 Test'; assert.strictEqual(r.reason, 'automated browser');
});
ok('pool allocation never exceeds the pool', () => {
  const a = P.allocate([pet, { ...pet, PetID: 't2', Age: 120, Quantity: 5 }], 500); assert(a.reduce((s, x) => s + x.amount, 0) <= 501);
});
console.log(`\n${n} tests passed`);
