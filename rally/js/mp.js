// Go Fast Rally — play with friends. Make a lobby, share the 4-letter code, race up to 8 friends live.
// Uses the same Firebase database (and racer accounts) as Riptide Run. Rally lobbies live under
// lobbies/R-XXXX, so they never mix with Riptide Run's plain 4-letter lobby codes.
// Live updates come over the database's event stream; when that goes quiet the lobby is fetched directly.
(function () {
  const G = window.G;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const DB = 'https://riptide-run-default-rtdb.firebaseio.com';
  const MAX = 8;
  const LOAD_WAIT = 25000; // the host waits this long (ms) for slow loaders before starting anyway
  const LIGHTS = 4200; // ms of start lights before GO (the session's countdown: six steps of 0.7 s)
  const SV = { '.sv': 'timestamp' };
  const V3 = THREE.Vector3;
  const ORD = (n) => n + (n % 10 === 1 && n !== 11 ? 'ST' : n % 10 === 2 && n !== 12 ? 'ND' : n % 10 === 3 && n !== 13 ? 'RD' : 'TH');
  const PLACE_CR = [0, 450, 300, 200, 140, 100, 80, 60, 50];
  const HEX = /^#[0-9a-f]{6}$/i;
  const MAINT = 'Online play is down for maintenance. Try again a bit later. Solo stages still work.';

  // only plain colours, a known pattern and a small number come from other players
  function cleanLivery(lv, carId) {
    const c = G.carById(carId) || G.CARS[0];
    const out = { primary: c.colors[0], secondary: c.colors[1], accent: c.colors[2], pattern: 'stripes', number: 7, rim: '#e8e8e8' };
    if (lv && typeof lv === 'object') {
      for (const k of ['primary', 'secondary', 'accent', 'rim']) if (HEX.test(lv[k])) out[k] = lv[k];
      if (G.LIVERY_PATTERNS.includes(lv.pattern)) out.pattern = lv.pattern;
      const n = parseInt(lv.number, 10);
      if (n >= 0 && n <= 99) out.number = n;
    }
    return out;
  }
  const carOk = (id) => (G.CARS.some((c) => c.id === id) ? id : G.CARS[0].id);

  // ---------- another racer's car ----------
  // Their updates go into a short buffer and the car is drawn a little in the past, smoothly in between
  // two real updates (a curve that follows both positions and speeds). How far in the past adapts to the
  // connection: just enough that the next update has nearly always arrived, so late or bunched-up updates
  // never make the car jump. Only if updates stop does it carry on along its last heading for a moment.
  class Remote {
    constructor(scene, id, info, coll) {
      this.id = id;
      this.scene = scene;
      this.n = String((info && info.n) || 'Racer').slice(0, 14);
      this.carId = carOk(info && info.c);
      const base = G.carById(this.carId);
      this.base = base;
      this.coll = coll;
      this.model = new G.CarModel(base, cleanLivery(info && info.lv, this.carId), coll ? {} : { ghost: true });
      this.model.group.visible = false;
      scene.add(this.model.group);
      this.pos = new V3();
      this.q = new THREE.Quaternion();
      this.vel = new V3();
      this.tp = new V3();
      this.tq = new THREE.Quaternion();
      this.yq = new THREE.Quaternion();
      this.last = null; // the newest update (for status: progress, finish, left)
      this.buf = []; // recent updates, oldest first
      this.lags = []; // how long recent updates took to get here (ms, on the shared clock)
      this.gap = 100; // usual time between their updates (ms)
      this.delay = 250; // how far in the past the car is drawn (ms)
      this.target = 250;
      this.snap = true;
      this.vt = new V3();
      this.st = 0;
      this.wt = 0;
      this.lead = new V3(); // how far ahead of the buffered path it's drawn
      this.leadT = new V3();
      this.leadYaw = 0;
      this.err = new V3(); // correction still being faded out
      this.jmp = new V3();
      this.prevTp = new V3();
      this.rot = 0;
      this.s = 0;
      this.f = null;
      this.out = false;
      this.dist = 1e9;
      this.col = cleanLivery(info && info.lv, this.carId).primary;
      // name tag
      const cv = document.createElement('canvas');
      cv.width = 256;
      cv.height = 64;
      const g = cv.getContext('2d');
      g.font = '800 34px "Barlow Condensed", "Arial Narrow", sans-serif';
      const w = Math.min(244, g.measureText(this.n.toUpperCase()).width + 28);
      g.fillStyle = 'rgba(8,12,18,.72)';
      g.beginPath();
      if (g.roundRect) g.roundRect(128 - w / 2, 8, w, 46, 10);
      else g.rect(128 - w / 2, 8, w, 46);
      g.fill();
      g.fillStyle = this.col;
      g.fillRect(128 - w / 2 + 8, 18, 5, 26);
      g.fillStyle = '#fff';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(this.n.toUpperCase(), 131, 32);
      this.tex = new THREE.CanvasTexture(cv);
      this.tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex, depthTest: false, transparent: true }));
      this.tag.renderOrder = 10;
      this.tag.visible = false;
      scene.add(this.tag);
    }

    take(x) {
      if (!x || !Array.isArray(x.p) || x.p.length < 7) return;
      const t = +x.t || 0, B = this.buf;
      // already have it, or too old to matter
      if (B.some((b) => b.t === t) || (B.length > 1 && t <= B[0].t)) return;
      const p = x.p.map((v) => +v || 0), v = Array.isArray(x.v) ? x.v.map((u) => +u || 0) : [0, 0, 0];
      const smp = { t, p: new V3(p[0], p[1], p[2]), q: new THREE.Quaternion(p[3], p[4], p[5], p[6]).normalize(), v: new V3(v[0], v[1], v[2]), w: +x.w || 0, st: G.clamp(+x.st || 0, -0.8, 0.8) };
      let i = B.length;
      while (i > 0 && B[i - 1].t > t) i--;
      B.splice(i, 0, smp);
      if (B.length > 60) B.shift();
      const newest = B[B.length - 1] === smp;
      if (newest) {
        this.last = smp;
        this.s = +x.s || 0;
        this.f = typeof x.f === 'number' ? x.f : null;
        this.out = !!x.o;
        if (B.length > 1) {
          const gap = t - B[B.length - 2].t;
          if (gap > 0 && gap < 1500) this.gap += (gap - this.gap) * 0.15;
        }
      }
      // how late updates arrive; the clock offset between the two of us cancels out here
      this.lags.push(G.MP.now() - t);
      if (this.lags.length > 40) this.lags.shift();
      const sorted = this.lags.slice().sort((a, b) => a - b);
      // three updates in four have arrived by then; for the rest the forward carry (in update) fills in
      const hi = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.75))];
      this.target = G.clamp(hi + this.gap * 0.5 + 10, -8000, 8000);
      if (this.snap) this.delay = this.target;
    }

    get active() {
      return !!this.last && !this.out && this.f == null;
    }

    // where the car was at time rt (ms, shared clock) -> this.tp / this.tq / this.vt / this.st
    sample(rt) {
      const B = this.buf, N = B[B.length - 1];
      if (rt <= B[0].t) {
        const a = B[0];
        this.tp.copy(a.p);
        this.tq.copy(a.q);
        this.vt.copy(a.v);
        this.st = a.st;
        this.wt = a.w;
        return;
      }
      if (rt >= N.t) {
        // ran out of updates: keep going along the last heading for a short while, then wait
        const age = Math.min((rt - N.t) / 1000, 0.35);
        this.tp.copy(N.p).addScaledVector(N.v, age);
        this.tq.copy(N.q);
        this.yq.setFromAxisAngle(this.yaxis || (this.yaxis = new V3(0, 1, 0)), N.w * age);
        this.tq.premultiply(this.yq);
        this.vt.copy(N.v);
        this.st = N.st;
        this.wt = N.w;
        return;
      }
      let i = B.length - 2;
      while (i > 0 && B[i].t > rt) i--;
      const a = B[i], b = B[i + 1];
      const h = (b.t - a.t) / 1000, u = (rt - a.t) / (b.t - a.t);
      // a reset or a respawn: don't draw a curve between the two places
      const far = a.p.distanceTo(b.p) > (a.v.length() + b.v.length()) * 0.5 * h * 1.6 + 8;
      if (far) {
        const c = u < 1 ? a : b;
        this.tp.copy(c.p);
        this.tq.copy(c.q);
        this.vt.copy(c.v);
        this.st = c.st;
        this.wt = c.w;
        return;
      }
      // cubic Hermite: passes through both positions with the right speeds
      const u2 = u * u, u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1, h10 = (u3 - 2 * u2 + u) * h, h01 = -2 * u3 + 3 * u2, h11 = (u3 - u2) * h;
      this.tp.set(
        a.p.x * h00 + a.v.x * h10 + b.p.x * h01 + b.v.x * h11,
        a.p.y * h00 + a.v.y * h10 + b.p.y * h01 + b.v.y * h11,
        a.p.z * h00 + a.v.z * h10 + b.p.z * h01 + b.v.z * h11,
      );
      this.tq.copy(a.q).slerp(b.q, u);
      this.vt.copy(a.v).lerp(b.v, u);
      this.st = a.st + (b.st - a.st) * u;
      this.wt = a.w + (b.w - a.w) * u;
    }

    update(dt, now, cam, me) {
      const L = this.last;
      if (!L || this.out || !this.buf.length) {
        this.model.group.visible = false;
        this.tag.visible = false;
        return;
      }
      // grow the delay quickly when updates get later, shrink it gently when they speed up again
      const dd = this.target - this.delay;
      this.delay += dd * Math.min(1, dt * (dd > 0 ? 3 : 0.4));
      const rt = now - this.delay;
      this.sample(rt);
      // that smooth path is from a moment ago (the network delay); carry it forward to now along the car's
      // speed and turn rate, so a racer beside you shows beside you and bumps land where they should
      const lead = G.clamp((now - rt) / 1000, 0, 0.6);
      const yaw = G.clamp(this.wt * lead, -1.2, 1.2), half = yaw * 0.5, c = Math.cos(half), sn = Math.sin(half);
      this.leadT.set((this.vt.x * c + this.vt.z * sn) * lead, this.vt.y * lead * 0.5, (-this.vt.x * sn + this.vt.z * c) * lead);
      // eased, so a sudden stop (a crash) settles back instead of snapping
      const ke = this.snap ? 1 : 1 - Math.exp(-dt * 8);
      this.lead.lerp(this.leadT, ke);
      this.leadYaw += (yaw - this.leadYaw) * ke;
      this.tp.add(this.lead);
      this.yq.setFromAxisAngle(this.yaxis || (this.yaxis = new V3(0, 1, 0)), this.leadYaw);
      this.tq.premultiply(this.yq);
      const B = this.buf;
      while (B.length > 3 && B[1].t < rt - 600) B.shift();
      // when a fresh update moves the path, don't jump to it: keep the car where it was heading and fade the
      // difference out over a fraction of a second
      if (this.snap || this.err.length() > 25) {
        this.snap = false;
        this.err.set(0, 0, 0);
        this.q.copy(this.tq);
      } else {
        this.jmp.copy(this.tp).sub(this.prevTp).addScaledVector(this.vt, -dt);
        if (this.jmp.lengthSq() > 0.0025) this.err.sub(this.jmp);
        this.err.multiplyScalar(Math.exp(-dt * 5));
        this.q.slerp(this.tq, 1 - Math.exp(-dt * 14));
      }
      this.prevTp.copy(this.tp);
      this.pos.copy(this.tp).add(this.err);
      this.vel.copy(this.vt);
      const fx = -2 * (this.q.x * this.q.z + this.q.w * this.q.y), fz = -(1 - 2 * (this.q.x * this.q.x + this.q.y * this.q.y));
      this.rot += ((this.vel.x * fx + this.vel.z * fz) / (this.base.wheelR || 0.32)) * dt;
      this.model.setState(this.pos, this.q, this.st, this.rot, null, false);
      this.dist = me ? this.pos.distanceTo(me) : 1e9;
      // with collisions off they're see-through, and fade away as they get close so they never block your view
      if (!this.coll) {
        const op = 0.42 * G.smoothstep(3, 14, this.dist);
        this.model.setOpacity(op);
        this.model.group.visible = op > 0.02;
      } else this.model.group.visible = true;
      // name tag: about the same size on screen at any distance
      const cd = cam ? cam.position.distanceTo(this.pos) : 30;
      this.tag.visible = cd < 420 && cd > 3 && this.model.group.visible;
      if (this.tag.visible) {
        const h = G.clamp(cd * 0.065, 0.8, 22);
        this.tag.scale.set(h * 4, h, 1);
        this.tag.position.set(this.pos.x, this.pos.y + 1.5 + h * 0.4, this.pos.z);
        this.tag.material.opacity = G.clamp((420 - cd) / 80, 0, 1);
      }
    }

    // what the physics needs to bump into this car
    body() {
      const d = this.base.dims;
      return { id: this.id, pos: this.pos.clone(), vel: this.vel.clone(), q: this.q.clone(), L: d[0], W: d[1], H: d[2], m: this.base.mass + 150 };
    }

    dispose() {
      this.scene.remove(this.model.group);
      this.model.dispose();
      this.scene.remove(this.tag);
      this.tag.material.dispose();
      this.tex.dispose();
    }
  }

  const MP = {
    code: null,
    doc: null,
    es: null,
    off: 0,
    round: 0,
    race: null,
    joining: false,
    lastEvt: 0,
    polling: false,
    first: true,
    sel: { co: true },

    now() {
      return Date.now() + this.off;
    },
    myId() {
      const m = G.NET.me();
      return m && m.id;
    },
    path(...a) {
      return ['lobbies', 'R-' + this.code].concat(a).join('/');
    },
    api(path, method, body) {
      return G.NET.api(path, method, body);
    },
    isHost() {
      return !!(this.doc && this.doc.h === this.myId());
    },
    err(t, id) {
      const el = $(id || (this.code ? 'frErr' : 'fErr'));
      if (el) el.textContent = t || '';
    },

    // the shared clock (for synced start lights and smooth cars): the quickest of three round trips is the most accurate
    async syncClock() {
      let best = 1e9;
      for (let i = 0; i < 3; i++) {
        try {
          const t0 = Date.now();
          let v = await this.api('time/' + this.myId(), 'PUT', SV);
          const t1 = Date.now();
          if (typeof v !== 'number') v = await this.api('time/' + this.myId());
          if (typeof v === 'number' && t1 - t0 < best) {
            best = t1 - t0;
            this.off = v - (t0 + t1) / 2;
          }
        } catch (e) {
          /* keep the last offset */
        }
      }
    },

    // ---------- maps ----------
    stageFor(mp) {
      if (typeof mp !== 'string') return null;
      const w = G.WIDE_STAGES.find((x) => x.id === mp);
      if (w) return Object.assign({}, w);
      const f = G.FEATURED.find((x) => x.id === mp);
      if (f) return G.UI.featuredStage(f);
      if (mp === 'daily') return G.UI.dailyStage();
      if (mp.startsWith('q:')) {
        const c = G.UI.parseCode(mp.slice(2));
        if (c) return Object.assign(c, { name: G.THEMES[c.theme].name + ' #' + c.seed });
      }
      return null;
    },
    mapName(mp) {
      const st = this.stageFor(mp);
      if (!st) return 'Stage';
      return mp === 'daily' ? 'Daily Stage' : st.name;
    },
    // a stage object from the lobby, checked before it builds a world
    cleanStage(sg) {
      if (!sg || typeof sg !== 'object' || !G.THEMES[sg.theme] || !G.DIFFICULTY[sg.diff] || !G.TIMES[sg.time] || !G.WEATHER[sg.weather]) return null;
      const seed = Math.max(1, Math.min(99999, parseInt(sg.seed, 10) || 1));
      const km = Math.max(1, Math.min(10, parseInt(sg.km, 10) || 3));
      return { theme: sg.theme, seed, km, diff: sg.diff, time: sg.time, weather: sg.weather, name: String(sg.name || 'Stage').slice(0, 40), wide: !!sg.wide };
    },

    // ---------- opening, creating and joining ----------
    async open() {
      if (!G.NET.signedIn()) {
        G.UI.open('login');
        $('lerr').textContent = 'Sign in first so your friends can see who you are.';
        return;
      }
      if (G.NET.banned) {
        G.UI.open('menu');
        G.App.hud.toast('YOUR ACCOUNT IS BANNED FROM ONLINE PLAY', 3);
        return;
      }
      G.UI.show('friends');
      $('fHome').classList.toggle('hidden', !!this.code);
      $('fRoom').classList.toggle('hidden', !this.code);
      this.err('', 'fErr');
      this.err('', 'frErr');
      if (this.code) {
        this.pushMe();
        this.render();
      } else {
        $('fCode').value = '';
        if (G.NET.maint) this.err(MAINT, 'fErr');
      }
    },
    // the admin turned on maintenance mode: leave the lobby (and the race)
    async maintKick() {
      if (!this.code) return;
      const inRace = G.App.session && G.App.session.cfg && G.App.session.cfg.mode === 'mp';
      await this.leave();
      const show = () => {
        G.UI.show('friends');
        $('fHome').classList.remove('hidden');
        $('fRoom').classList.add('hidden');
        this.err(MAINT, 'fErr');
      };
      if (inRace) G.App.quitToMenu(show);
      else if (G.UI.current === 'friends' || G.UI.current === 'mpres') show();
    },
    me() {
      const id = G.save.data.car;
      return { n: G.NET.me().name, c: id, lv: G.UI.livery(id), pi: G.perfIndex(G.carById(id), G.save.ups(id)), r: false, j: SV };
    },
    async create() {
      if (G.NET.maint) return this.err(MAINT, 'fErr');
      if (this.joining) return;
      this.joining = true;
      this.err('Creating…', 'fErr');
      try {
        await this.syncClock();
        const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
        let code = '';
        for (let k = 0; k < 6; k++) {
          code = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
          if (!(await this.api('lobbies/R-' + code + '/h'))) break;
        }
        const mp = G.WIDE_STAGES[0].id;
        await this.api('lobbies/R-' + code, 'PUT', { g: 'rally', h: this.myId(), md: 'rally', mp, m: this.mapName(mp), co: true, st: 'wait', rn: 0, cr: SV, p: { [this.myId()]: this.me() } });
        this.enter(code);
      } catch (e) {
        this.err("Couldn't create a lobby. Check your connection.", 'fErr');
      }
      this.joining = false;
    },
    async join(raw) {
      const code = String(raw || '').trim().toUpperCase().replace(/^R-/, '');
      if (G.NET.maint) return this.err(MAINT, 'fErr');
      if (!/^[A-Z]{4}$/.test(code)) return this.err('Lobby codes are 4 letters.', 'fErr');
      if (this.joining) return;
      this.joining = true;
      this.err('Joining…', 'fErr');
      try {
        await this.syncClock();
        const d = await this.api('lobbies/R-' + code);
        if (!d || !d.h || d.g !== 'rally') this.err('No rally lobby with that code. (Riptide Run lobbies are joined from Riptide Run.)', 'fErr');
        else if (Object.keys(d.p || {}).length >= MAX && !(d.p || {})[this.myId()]) this.err('That lobby is full (8 racers).', 'fErr');
        else {
          const me = this.me();
          if (d.p && d.p[this.myId()]) me.j = d.p[this.myId()].j || SV;
          await this.api('lobbies/R-' + code + '/p/' + this.myId(), 'PUT', me);
          this.enter(code);
        }
      } catch (e) {
        this.err("Couldn't join. Check the code and your connection.", 'fErr');
      }
      this.joining = false;
    },
    enter(code) {
      this.shut();
      Object.assign(this, { code, doc: null, round: 0, race: null, first: true, lastEvt: 0, polling: false, xsig: {} });
      try {
        const es = new EventSource(`${DB}/lobbies/R-${code}.json`);
        const h = (ev) => this.onEvent(ev);
        es.addEventListener('put', h);
        es.addEventListener('patch', h);
        es.addEventListener('cancel', () => this.closed('Lost access to the lobby.'));
        this.es = es;
      } catch (e) {
        /* polling still works */
      }
      this.poll(true);
      this.open();
      // the round that's already running (if any) isn't ours
      this.skipOld = true;
    },
    shut() {
      if (this.es) {
        this.es.close();
        this.es = null;
      }
      this.endRace();
      this.code = null;
      this.doc = null;
    },
    async leave() {
      const code = this.code, d = this.doc, id = this.myId();
      if (!code) return;
      this.shut();
      try {
        const others = d && d.p ? Object.keys(d.p).filter((k) => k !== id).sort((a, b) => (d.p[a].j || 0) - (d.p[b].j || 0)) : [];
        if (!others.length) await G.NET.api('lobbies/R-' + code, 'DELETE');
        else {
          if (d.h === id) await G.NET.api(`lobbies/R-${code}/h`, 'PUT', others[0]);
          await G.NET.api(`lobbies/R-${code}/p/${id}`, 'DELETE');
          G.NET.api(`lobbies/R-${code}/x/${id}`, 'DELETE').catch(() => {});
        }
      } catch (e) {
        /* the lobby tidies itself when the others leave */
      }
    },
    closed(msg) {
      if (!this.code) return;
      const inRace = G.App.session && G.App.session.cfg && G.App.session.cfg.mode === 'mp';
      this.shut();
      const show = () => {
        G.UI.show('friends');
        $('fHome').classList.remove('hidden');
        $('fRoom').classList.add('hidden');
        this.err(msg, 'fErr');
      };
      if (inRace) G.App.quitToMenu(show);
      else if (G.UI.current === 'friends' || G.UI.current === 'mpres') show();
    },

    // ---------- keeping the lobby in sync ----------
    async poll(force) {
      if (!this.code || this.polling) return;
      if (!force && this.doc && performance.now() - this.lastEvt < 2500) return;
      this.polling = true;
      const code = this.code;
      try {
        const d = await fetch(`${DB}/lobbies/R-${code}.json`).then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))));
        if (this.code !== code) return;
        this.doc = d && typeof d === 'object' ? d : null;
        this.changed(true);
      } catch (e) {
        /* try again on the next tick */
      } finally {
        this.polling = false;
      }
    },
    onEvent(ev) {
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      if (!m || typeof m.path !== 'string') return;
      this.lastEvt = performance.now();
      const parts = m.path.split('/').filter(Boolean);
      if (ev.type === 'put' && !parts.length) this.doc = m.data && typeof m.data === 'object' ? m.data : null;
      else {
        if (!this.doc) this.doc = {};
        if (ev.type === 'put') setAt(this.doc, parts, m.data);
        else if (m.data && typeof m.data === 'object') for (const k in m.data) setAt(this.doc, parts.concat(k.split('/').filter(Boolean)), m.data[k]);
      }
      this.changed(parts[0] !== 'x');
    },
    changed(full) {
      const d = this.doc, me = this.myId();
      if (!d || !d.p) return this.closed('The lobby was closed.');
      if (!d.p[me]) return this.closed('You left the lobby (or were removed).');
      // the host left: the racer who joined first takes over
      if (!d.p[d.h] && performance.now() - (this._takeT || 0) > 2000) {
        const ids = Object.keys(d.p).sort((a, b) => (d.p[a].j || 0) - (d.p[b].j || 0));
        if (ids[0] === me) {
          this._takeT = performance.now();
          this.api(this.path('h'), 'PUT', me).catch(() => {});
        }
      }
      if (this.skipOld) {
        this.skipOld = false;
        this.round = Math.max(this.round, d.st === 'wait' ? 0 : d.rn | 0);
      }
      // a new race that includes us
      if ((d.st === 'load' || d.st === 'run') && (d.rn | 0) > this.round && Array.isArray(d.ro) && d.ro.includes(me) && (d.ls || 0) > this.now() - 60000) this.begin(d);
      const R = this.race;
      if (R) {
        const xs = d.x || {};
        for (const id in R.remotes) {
          const x = xs[id];
          if (x && x.rn === R.rn) R.remotes[id].take(x);
          else if (!d.p[id] && R.remotes[id].last) R.remotes[id].out = true;
        }
        this.startCheck();
      }
      if (full || !R) {
        if (G.UI.current === 'friends') this.render();
        if (G.UI.current === 'mpres') this.renderResults();
      }
    },

    // ---------- the room ----------
    pushMe() {
      if (!this.code || !this.doc || !this.doc.p || !this.doc.p[this.myId()]) return;
      const cur = this.doc.p[this.myId()], m = this.me();
      if (cur.c === m.c && JSON.stringify(cur.lv) === JSON.stringify(m.lv) && cur.pi === m.pi && cur.n === m.n) return;
      this.api(this.path('p', this.myId()), 'PATCH', { n: m.n, c: m.c, lv: m.lv, pi: m.pi }).catch(() => {});
    },
    render() {
      const d = this.doc;
      $('frCode').textContent = this.code || '----';
      G.UI.carline('carline4');
      if (!d || !d.p) {
        $('frPlayers').innerHTML = '<div class="fpl"><span class="nm">Connecting to the lobby…</span></div>';
        $('frSetup').innerHTML = '';
        $('frInfo').textContent = '';
        $('frStart').classList.add('hidden');
        $('frReady').classList.add('hidden');
        return;
      }
      const me = this.myId(), host = this.isHost();
      const ids = Object.keys(d.p).sort((a, b) => (d.p[a].j || 0) - (d.p[b].j || 0));
      $('frPlayers').innerHTML = ids
        .map((id) => {
          const p = d.p[id], car = G.carById(carOk(p.c)), col = cleanLivery(p.lv, carOk(p.c)).primary;
          const tag = id === d.h ? '<i class="ok">HOST</i>' : p.r ? '<i class="ok">READY</i>' : '<i>NOT READY</i>';
          return `<div class="fpl${id === me ? ' me' : ''}"><span class="dot" style="background:${col}"></span><span class="nm">${id === d.h ? '👑 ' : ''}${esc(p.n)}${id === me ? ' <small>(you)</small>' : ''}</span><span class="car">${esc(car.name)}${p.pi ? ' · PI ' + (p.pi | 0) : ''}</span>${tag}</div>`;
        })
        .join('') + (ids.length < MAX ? `<div class="fpl empty">${MAX - ids.length} more can join with the code</div>` : '');
      // setup
      const co = d.co !== false, st = this.stageFor(d.mp);
      if (host) {
        let h = `<div class="set"><span>Collisions<small>${co ? 'Cars bump into each other · wide stages only' : 'Cars drive through each other · any stage'}</small></span><div class="seg" id="frCo"><button data-co="1" class="${co ? 'on' : ''}">ON</button><button data-co="0" class="${co ? '' : 'on'}">OFF</button></div></div>`;
        h += '<div class="fgh">WIDE STAGES</div><div class="fmaps">' + G.WIDE_STAGES.map((w) => mapBtn(w.id, w.name, `${G.THEMES[w.theme].name} · ${w.km} km${w.time === 'night' ? ' · night' : w.weather !== 'clear' ? ' · ' + w.weather : ''}`, d.mp)).join('') + '</div>';
        if (!co) {
          h += '<div class="fgh">FEATURED STAGES</div><div class="fmaps">' + G.FEATURED.map((f) => mapBtn(f.id, f.name, `${G.THEMES[f.theme].name} · ${f.km} km`, d.mp)).join('') + mapBtn('daily', 'Daily Stage', "Today's stage", d.mp) + '</div>';
          const qc = typeof d.mp === 'string' && d.mp.startsWith('q:') ? d.mp.slice(2) : '';
          h += `<div class="set"><span>Stage code<small>Any quick stage, e.g. F1201-2FMC</small></span><div class="row"><input id="frQ" type="text" spellcheck="false" autocomplete="off" value="${esc(qc)}"><button class="sec" id="frQGo">USE</button></div></div>`;
        }
        $('frSetup').innerHTML = h;
        $('frCo').querySelectorAll('button').forEach((b) => (b.onclick = () => {
          const on = b.dataset.co === '1';
          const patch = { co: on };
          // collisions need a wide road
          if (on && !(this.stageFor(d.mp) || {}).wide) Object.assign(patch, { mp: G.WIDE_STAGES[0].id, m: G.WIDE_STAGES[0].name });
          G.audio.click();
          this.api(this.path(), 'PATCH', patch).catch(() => {});
        }));
        $('frSetup').querySelectorAll('[data-mp]').forEach((b) => (b.onclick = () => {
          G.audio.click();
          this.api(this.path(), 'PATCH', { mp: b.dataset.mp, m: this.mapName(b.dataset.mp) }).catch(() => {});
        }));
        const qb = $('frQGo');
        if (qb)
          qb.onclick = () => {
            const v = $('frQ').value.trim().toUpperCase();
            if (!G.UI.parseCode(v)) {
              $('frQ').style.borderColor = '#ff4d4f';
              return;
            }
            this.api(this.path(), 'PATCH', { mp: 'q:' + v, m: this.mapName('q:' + v) }).catch(() => {});
          };
      } else {
        $('frSetup').innerHTML = `<div class="fsum"><div><span>STAGE</span><b>${esc(this.mapName(d.mp))}</b></div>${st ? `<div><span>WHERE</span><b>${esc(G.THEMES[st.theme].name)} · ${st.km} km${st.wide ? ' · wide road' : ''}</b></div><div><span>CONDITIONS</span><b>${esc(G.TIMES[st.time].name)} · ${esc(G.WEATHER[st.weather].name)}</b></div>` : ''}<div><span>COLLISIONS</span><b>${co ? 'ON · cars bump' : 'OFF · ghost cars'}</b></div></div>`;
      }
      // a race is still running if someone in it hasn't finished or left
      const res = (d.res && d.res[d.rn]) || {}, xs = d.x || {};
      const live = !this.race && (d.st === 'load' || d.st === 'run') && Array.isArray(d.ro) && (d.ls || 0) > this.now() - 900000 && d.ro.some((id) => d.p[id] && !res[id] && !(xs[id] && xs[id].o));
      $('frInfo').innerHTML = (co ? 'Everyone starts side by side on a wide road. Bump, block and race to the finish.' : 'Everyone starts together as see-through cars. No bumping, just the fastest time.') + (live ? '<br><b>A race is running. You\'ll join the next one.</b>' : '') + (host ? '' : '<br>Waiting for the host to start…');
      $('frStart').classList.toggle('hidden', !host);
      $('frReady').classList.toggle('hidden', host);
      const mine = d.p[me];
      $('frReady').textContent = mine && mine.r ? 'READY ✓' : 'READY';
      $('frReady').classList.toggle('on', !!(mine && mine.r));
      $('frStart').textContent = ids.length > 1 ? 'START RACE' : 'START (SOLO)';
    },
    toggleReady() {
      const p = this.doc && this.doc.p && this.doc.p[this.myId()];
      if (p) this.api(this.path('p', this.myId(), 'r'), 'PUT', !p.r).catch(() => {});
    },
    async hostStart() {
      const d = this.doc;
      if (!d || !this.isHost() || this._starting) return;
      const st = this.cleanStage(this.stageFor(d.mp));
      if (!st) return this.err('Pick a stage first.', 'frErr');
      this._starting = true;
      try {
        await this.syncClock();
        const ro = Object.keys(d.p).sort((a, b) => (d.p[a].j || 0) - (d.p[b].j || 0)).slice(0, MAX);
        const rn = (d.rn | 0) + 1;
        const co = d.co !== false && st.wide;
        await this.api(this.path(), 'PATCH', { st: 'load', rn, ro, sg: st, co, ls: Math.round(this.now()), go: null, ld: null, x: null });
        for (const id of ro) this.api(this.path('p', id, 'r'), 'PUT', false).catch(() => {});
      } catch (e) {
        this.err("Couldn't start the race. Check your connection.", 'frErr');
      }
      this._starting = false;
    },

    // ---------- the race ----------
    begin(d) {
      const st = this.cleanStage(d.sg);
      if (!st) return;
      // a stage that is still loading (the menu scene) has to finish first
      if (G.App.loadingSession || G.App.state === 'loading') {
        clearTimeout(this._beginT);
        this._beginT = setTimeout(() => this.doc && this.begin(this.doc), 300);
        return;
      }
      this.endRace();
      const me = this.myId();
      const R = (this.race = { rn: d.rn | 0, ro: d.ro.slice(0, MAX), co: d.co !== false && st.wide, st, remotes: {}, loaded: false, started: false, goSent: false, fin: null, out: false, done: false, place: 0, field: 0, sendT: 0, k: 0, standT: 0, results: {} });
      this.round = R.rn;
      R.slot = Math.max(0, R.ro.indexOf(me));
      G.App.mpMenu = false;
      if (G.UI.current) G.UI.hideAll();
      G.App.startStage({ mode: 'mp', stage: st, carId: G.save.data.car, livery: G.UI.livery(G.save.data.car), mp: { slot: R.slot, n: R.ro.length, coll: R.co } });
    },
    // the session has built the stage and put the car on the grid
    loaded(s) {
      const R = this.race;
      if (!R || !this.doc) return;
      R.session = s;
      R.loaded = true;
      const d = this.doc;
      for (const id of R.ro) if (id !== this.myId()) R.remotes[id] = new Remote(G.App.scene, id, (d.p && d.p[id]) || { n: 'Racer' }, R.co);
      // anything already sent this round
      const xs = d.x || {};
      for (const id in R.remotes) if (xs[id] && xs[id].rn === R.rn) R.remotes[id].take(xs[id]);
      this.api(this.path('ld', this.myId()), 'PUT', R.rn).catch(() => {});
      this.send(true);
      G.App.hud.flashSub('WAITING FOR THE OTHER RACERS…', 30);
      this.startCheck();
    },
    // the host starts the lights once everyone has loaded (or the slow ones have had long enough)
    startCheck() {
      const R = this.race, d = this.doc;
      if (!R || !d || (d.rn | 0) !== R.rn) return;
      if (this.isHost() && R.loaded && d.st === 'load' && !R.goSent) {
        const ld = d.ld || {};
        const all = R.ro.every((id) => !d.p[id] || ld[id] === R.rn);
        if (all || this.now() - (d.ls || 0) > LOAD_WAIT) {
          R.goSent = true;
          this.api(this.path(), 'PATCH', { st: 'run', go: Math.round(this.now() + LIGHTS + 900) }).catch(() => {
            R.goSent = false;
          });
        }
      }
      if (R.loaded && !R.started && d.st === 'run' && typeof d.go === 'number') {
        R.started = true;
        R.go = d.go;
        const s = R.session;
        if (s && s.state === 'ready') {
          s.mpGo = d.go;
          G.App.hud.flashSub('', 0.01);
          s.start();
        }
      }
    },
    // called every frame by the session while a lobby race is on
    frame(dt, s) {
      const R = this.race;
      if (!R || R.session !== s) return;
      const now = this.now();
      const cam = G.App.camera;
      for (const id in R.remotes) R.remotes[id].update(dt, now, cam, s.ph.pos);
      // the slow-loader timeout needs a tick even when nothing new arrives
      if (!R.started && this.isHost()) this.startCheck();
      // bumping: only while you and they are still racing
      const ph = s.ph;
      if (R.co && s.state === 'run' && R.fin == null) {
        const list = (ph.others = ph.others || []);
        list.length = 0;
        for (const id in R.remotes) {
          const r = R.remotes[id];
          if (r.active && now - r.last.t < 2500) list.push(r.body());
        }
      } else ph.others = null;
      if (ph.carHit) {
        const h = ph.carHit;
        ph.carHit = null;
        if (h.v > 4 && s.fx) s.fx.sparks(ph.pos, ph.vel, Math.min(24, h.v * 2));
      }
      // send our car
      const hz = s.state === 'ready' ? 2 : s.state === 'finished' && s.finT > 8 ? 1 : 10;
      R.sendT -= dt;
      if (R.sendT <= 0) {
        R.sendT = 1 / hz;
        this.send();
      }
      R.standT -= dt;
      if (R.standT <= 0) {
        R.standT = 0.25;
        this.hudStand(s);
      }
    },
    send(force) {
      const R = this.race;
      // several writes can be on the way at once, so a slow round trip doesn't lower the update rate
      if (!R || !R.session || !this.code || ((R.inflight | 0) >= 4 && !force)) return;
      const s = R.session, ph = s.ph;
      const r2 = (x) => Math.round(x * 100) / 100, r4 = (x) => Math.round(x * 10000) / 10000;
      R.inflight = (R.inflight | 0) + 1;
      R.k = (R.k + 1) % 100000;
      const x = {
        rn: R.rn,
        t: Math.round(this.now()),
        p: [r2(ph.pos.x), r2(ph.pos.y), r2(ph.pos.z), r4(ph.q.x), r4(ph.q.y), r4(ph.q.z), r4(ph.q.w)],
        v: [r2(ph.vel.x), r2(ph.vel.y), r2(ph.vel.z)],
        w: r2(ph.w.y),
        st: r2(ph.steerAngle || 0),
        s: Math.round(Math.max(0, s.sMax - s.track.START)),
        k: R.k,
        n: G.NET.me().name,
      };
      if (R.fin != null) x.f = R.fin;
      if (R.out) x.o = true;
      this.api(this.path('x', this.myId()), 'PUT', x)
        .catch(() => {})
        .finally(() => {
          R.inflight--;
        });
    },
    // everyone in this race, best first
    standings() {
      const R = this.race, d = this.doc || {};
      if (!R) return [];
      const me = this.myId(), res = (d.res && d.res[R.rn]) || {};
      const s = R.session;
      const rows = R.ro.map((id) => {
        const p = (d.p && d.p[id]) || {};
        const rm = R.remotes[id];
        const mine = id === me;
        const f = res[id] && typeof res[id].t === 'number' ? res[id].t : mine ? R.fin : rm ? rm.f : null;
        let prog = mine ? (s ? Math.max(0, s.sMax - s.track.START) : 0) : rm ? rm.s : 0;
        const out = mine ? R.out : !p.n || (rm ? rm.out || (!rm.last && R.go && this.now() > R.go + 20000) : false);
        // where their car is on the road right now (their own number can be a few updates old)
        if (rm && rm.last && s && !rm.out && rm.f == null) {
          const q = s.track.nearestLocal(rm.pos.x, rm.pos.z, rm.hint || 0, 40, this._q || (this._q = {}));
          if (q.i >= 0 && q.dist < 30) {
            rm.hint = q.i;
            prog = Math.max(0, q.s - s.track.START);
          } else rm.hint = Math.max(0, Math.floor((rm.s + s.track.START) / s.track.DS)); // lost them: search near their own number next time
        }
        return { id, n: p.n || (rm ? rm.n : 'Racer'), f, prog, out, me: mine, col: cleanLivery(p.lv, carOk(p.c)).primary, car: G.carById(carOk(p.c)).name };
      });
      rows.sort((a, b) => {
        if ((a.f != null) !== (b.f != null)) return a.f != null ? -1 : 1;
        if (a.f != null) return a.f - b.f;
        if (a.out !== b.out) return a.out ? 1 : -1;
        return b.prog - a.prog;
      });
      return rows;
    },
    hudStand(s) {
      const el = $('mpStand');
      const rows = this.standings();
      if (!rows.length) return;
      const i = rows.findIndex((r) => r.me);
      const myProg = rows[i] ? rows[i].prog : 0;
      el.classList.remove('hidden');
      const head = `<div class="mph"><b>${ORD(i + 1).replace(/\D+$/, '')}</b><span>${ORD(i + 1).replace(/^\d+/, '')} / ${rows.length}</span></div>`;
      el.innerHTML =
        head +
        rows
          .slice(0, MAX)
          .map((r, k) => {
            let right;
            if (r.f != null) right = G.fmtTime(r.f);
            else if (r.out) right = 'OUT';
            else if (r.me) right = '';
            else {
              const g = Math.round(r.prog - myProg);
              right = (g >= 0 ? '+' : '−') + Math.abs(g) + ' m';
            }
            return `<div class="mpr${r.me ? ' me' : ''}${r.out ? ' out' : ''}"><i>${k + 1}</i><span class="dot" style="background:${r.col}"></span><span class="nm">${esc(r.n)}</span><em>${right}</em></div>`;
          })
          .join('');
      void s;
    },
    // minimap dots for the other cars
    dots() {
      const R = this.race;
      if (!R) return null;
      const out = [];
      for (const id in R.remotes) {
        const r = R.remotes[id];
        if (r.last && !r.out) out.push({ x: r.pos.x, z: r.pos.z, c: r.col });
      }
      return out;
    },
    // our car crossed the line: post the time and work out the place
    finish(total) {
      const R = this.race;
      if (!R) return { place: 1, field: 1 };
      R.fin = Math.round(total * 1000) / 1000;
      this.api(this.path('res', R.rn, this.myId()), 'PUT', { t: R.fin }).catch(() => {});
      this.send(true);
      const res = (this.doc && this.doc.res && this.doc.res[R.rn]) || {};
      let ahead = 0;
      for (const id in res) if (id !== this.myId() && res[id] && typeof res[id].t === 'number' && res[id].t < R.fin) ahead++;
      R.place = ahead + 1;
      R.field = R.ro.length;
      R.done = true;
      return { place: R.place, field: R.field };
    },
    payout(place, field, km) {
      return Math.round(50 * km + (field > 1 ? PLACE_CR[place] || 40 : 0));
    },
    // left the race before the finish (from the pause menu or results)
    abandon() {
      const R = this.race;
      if (!R || R.done) return;
      R.out = true;
      R.done = true;
      this.send(true);
    },
    leaveRace() {
      this.abandon();
      G.App.quitToMenu(() => this.open());
    },
    backToRoom() {
      this.abandon();
      G.App.quitToMenu(() => this.open());
    },
    endRace() {
      const R = this.race;
      if (!R) return;
      for (const id in R.remotes) R.remotes[id].dispose();
      R.remotes = {};
      if (R.session && R.session.ph) R.session.ph.others = null;
      this.race = null;
      $('mpStand').classList.add('hidden');
    },
    sessionGone(s) {
      if (this.race && this.race.session === s) {
        this.abandon();
        this.endRace();
      }
    },

    // ---------- results ----------
    showResults(r) {
      this.lastResult = r;
      G.UI.show('mpres');
      this.renderResults();
      G.UI.renderResProg(r, 'mrProg', 'mrXp');
      const st = [
        ['TOP SPEED', Math.round(r.topSpeed * (G.save.data.settings.units === 'mph' ? 2.237 : 3.6)) + (G.save.data.settings.units === 'mph' ? ' MPH' : ' KM/H')],
        ['RESETS', r.resets],
        ['BIGGEST AIR', r.maxAir.toFixed(1) + ' S'],
        ['CREDITS', '+' + r.credits.toLocaleString() + ' CR'],
      ];
      $('mrStats').innerHTML = st.map(([k, v]) => `<div class="stat"><small>${k}</small><b>${v}</b></div>`).join('');
    },
    renderResults() {
      const r = this.lastResult, R = this.race;
      if (!r) return;
      const rows = R ? this.standings() : [];
      const i = rows.findIndex((x) => x.me);
      const place = i >= 0 ? i + 1 : r.place;
      $('mrTitle').textContent = (r.cfg.stage.name || 'STAGE').toUpperCase() + (R && R.co ? ' · COLLISIONS ON' : ' · COLLISIONS OFF');
      $('mrHead').textContent = place === 1 && rows.length > 1 ? 'WINNER!' : ORD(place) + ' PLACE';
      $('mrHead').style.color = place === 1 ? 'var(--accent)' : '';
      $('mrSub').textContent = 'Your time ' + G.fmtTime(r.time) + (r.pen ? ` (includes +${r.pen}s in resets)` : '');
      if (rows.length)
        $('mrList').innerHTML = rows
          .map((x, k) => `<div class="mpr${x.me ? ' me' : ''}${x.out ? ' out' : ''}"><i>${ORD(k + 1)}</i><span class="dot" style="background:${x.col}"></span><span class="nm">${esc(x.n)}<small>${esc(x.car)}</small></span><em>${x.f != null ? G.fmtTime(x.f) : x.out ? 'DID NOT FINISH' : 'racing… ' + (x.prog / 1000).toFixed(2) + ' km'}</em></div>`)
          .join('');
    },
  };

  function mapBtn(id, name, sub, cur) {
    return `<button data-mp="${id}" class="${id === cur ? 'on' : ''}"><b>${esc(name)}</b><small>${esc(sub)}</small></button>`;
  }
  // keep a local copy of the lobby from the stream's put/patch events
  function setAt(root, parts, val) {
    let o = root;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof o[parts[i]] !== 'object' || o[parts[i]] === null) o[parts[i]] = {};
      o = o[parts[i]];
    }
    if (val === null) delete o[parts[parts.length - 1]];
    else o[parts[parts.length - 1]] = val;
  }

  // backup for networks that block or buffer the stream: fetch the lobby when it's been quiet
  setInterval(() => {
    if (!MP.code) return;
    const now = performance.now();
    if (now - (MP.lastPoll || 0) >= (MP.race ? 400 : 1000)) {
      MP.lastPoll = now;
      MP.poll();
    }
  }, 100);
  // tell the others we're gone when the page closes
  window.addEventListener('pagehide', () => {
    if (!MP.code || !G.NET.token) return;
    try {
      const base = `${DB}/lobbies/R-${MP.code}`, q = `.json?auth=${G.NET.token}`, id = MP.myId();
      fetch(`${base}/x/${id}${q}`, { method: 'DELETE', keepalive: true });
      fetch(`${base}/p/${id}${q}`, { method: 'DELETE', keepalive: true });
    } catch (e) {
      /* page closing */
    }
  });

  MP.Remote = Remote;
  G.MP = MP;
})();
