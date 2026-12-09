// Go Fast Rally — driver level (XP) and daily challenges.
(function () {
  const G = window.G;
  const fmt = (n) => Math.round(n).toLocaleString('en-US');

  // Daily challenge pool. tiers = [easy, medium, hard] targets.
  // mode 'sum' adds up over the day, 'max' needs it in a single stage.
  const DEFS = [
    { id: 'style', tiers: [3000, 6000, 10000], mode: 'max', text: (n) => `Score ${fmt(n)} style points in one stage`, val: (st) => st.style },
    { id: 'air', tiers: [5, 9, 15], mode: 'sum', text: (n) => `Spend ${n} seconds in the air`, val: (st) => st.air, unit: 's' },
    { id: 'km', tiers: [6, 12, 20], mode: 'sum', text: (n) => `Drive ${n} km`, val: (st) => st.km, unit: 'km' },
    { id: 'clean', tiers: [1, 2, 3], mode: 'sum', text: (n) => (n > 1 ? `Finish ${n} stages with no resets` : 'Finish a stage with no resets'), val: (st) => (st.resets === 0 ? 1 : 0) },
    { id: 'gold', tiers: [1, 1, 2], mode: 'sum', text: (n) => (n > 1 ? `Win ${n} gold medals` : 'Win a gold medal'), val: (st) => (st.medal === 3 ? 1 : 0) },
    { id: 'speed', tiers: [130, 150, 170], mode: 'max', text: (n, mph) => `Hit ${mph ? Math.round(n * 0.6214) + ' mph' : n + ' km/h'}`, val: (st) => st.top * 3.6 },
    { id: 'launch', tiers: [1, 2, 3], mode: 'sum', text: (n) => (n > 1 ? `Get ${n} perfect launches` : 'Get a perfect launch'), val: (st) => (st.launch ? 1 : 0) },
    { id: 'jumps', tiers: [6, 12, 20], mode: 'sum', text: (n) => `Land ${n} jumps`, val: (st) => st.jumps },
    { id: 'combo', tiers: [3, 4, 5], mode: 'max', text: (n) => `Reach a ×${n} style combo`, val: (st) => st.bestMult },
    { id: 'cockpit', tiers: [1, 1, 2], mode: 'sum', text: (n) => (n > 1 ? `Finish ${n} stages in the cockpit camera` : 'Finish a stage in the cockpit camera'), val: (st) => (st.cockpit ? 1 : 0) },
    { id: 'theme', tiers: [1, 2, 3], mode: 'sum', param: true, text: (n, mph, p) => `Finish ${n > 1 ? n + ' ' + G.THEMES[p].name + ' stages' : 'a ' + G.THEMES[p].name + ' stage'}`, val: (st, p) => (st.theme === p ? 1 : 0) },
  ];
  const REWARD = [200, 350, 550];
  const REWARD_XP = [100, 175, 275];

  const P = {
    DEFS,
    // XP needed to go from level L to L+1
    need(L) {
      return 500 + 250 * (L - 1);
    },
    levelInfo(xp) {
      let L = 1, rem = Math.max(0, xp | 0);
      while (rem >= this.need(L) && L < 999) {
        rem -= this.need(L);
        L++;
      }
      return { level: L, into: rem, need: this.need(L), frac: rem / this.need(L) };
    },
    level() {
      return this.levelInfo(G.save.data.xp | 0).level;
    },
    // credits paid for reaching level L
    levelReward(L) {
      return 100 + 50 * L;
    },
    // add XP; pays level-up rewards. Returns the levels reached.
    addXP(n) {
      const S = G.save.data;
      const before = this.levelInfo(S.xp | 0).level;
      S.xp = (S.xp | 0) + Math.max(0, Math.round(n));
      const after = this.levelInfo(S.xp).level;
      const ups = [];
      for (let L = before + 1; L <= after; L++) {
        const cr = this.levelReward(L);
        G.save.earn(cr);
        ups.push({ level: L, cr });
      }
      return ups;
    },

    dayKey() {
      const d = new Date();
      return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    },
    // today's three challenges (easy, medium, hard), the same for everyone
    today() {
      const key = this.dayKey();
      const r = G.rng(G.hashStr('challenges' + key));
      const pool = DEFS.slice();
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(r() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const themes = G.themesOn(new Date());
      const S = this._state();
      const mph = G.save.data.settings.units === 'mph';
      return pool.slice(0, 3).map((d, tier) => {
        const target = d.tiers[tier];
        const param = d.param ? themes[Math.floor(r() * themes.length)] : null;
        const uid = d.id + (param ? '_' + param : '');
        const prog = S.p[uid] || 0;
        return { uid, def: d, tier, target, param, prog, done: !!S.d[uid], reward: REWARD[tier], xp: REWARD_XP[tier], text: d.text(target, mph, param) };
      });
    },
    _state() {
      const S = G.save.data;
      const key = this.dayKey();
      if (!S.ch || S.ch.day !== key) S.ch = { day: key, p: {}, d: {} };
      return S.ch;
    },
    // apply one finished stage. Returns the challenges completed by it.
    record(st) {
      const C = this._state();
      const out = [];
      for (const c of this.today()) {
        if (c.done) continue;
        const v = Number(c.def.val(st, c.param)) || 0;
        const p = c.def.mode === 'sum' ? (C.p[c.uid] || 0) + v : Math.max(C.p[c.uid] || 0, v);
        C.p[c.uid] = Math.round(p * 100) / 100;
        if (p >= c.target) {
          C.d[c.uid] = true;
          G.save.earn(c.reward);
          out.push(c);
        }
      }
      return out;
    },
    // XP for one finished stage
    stageXP(st) {
      if (st.endless) return Math.round(50 * st.km + st.style / 40);
      return Math.round(60 + 40 * st.km + [0, 40, 80, 150][st.medal | 0] + st.style / 40 + (st.newBest && st.hadBest ? 30 : 0));
    },
    // everything that happens at the end of a stage: XP, challenges, level-ups
    stageDone(st) {
      // st.mul: the admin's event multiplier
      const res = { xp: Math.round(this.stageXP(st) * (st.mul || 1)), challenges: [], levels: [], credits: 0 };
      res.challenges = this.record(st);
      for (const c of res.challenges) {
        res.xp += c.xp;
        res.credits += c.reward;
      }
      const before = G.save.data.xp | 0;
      res.levels = this.addXP(res.xp);
      for (const l of res.levels) res.credits += l.cr;
      res.from = this.levelInfo(before);
      res.to = this.levelInfo(G.save.data.xp | 0);
      return res;
    },
  };

  G.Progress = P;
})();
