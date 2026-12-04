// Go Fast Rally — app bootstrap: renderer, quality presets, dynamic resolution, session lifecycle.
(function () {
  const G = window.G;
  const UI = G.UI;

  const PRESETS = {
    low: { name: 'low', view: 520, hi: 120, mid: 240, treeDist: 270, treeDensity: 0.55, shadows: false, shadowSize: 512, treeShadows: false, particles: 1000, skids: 900, fxMul: 0.6, pixel: 0.75, aa: false },
    medium: { name: 'medium', view: 760, hi: 150, mid: 330, treeDist: 380, treeDensity: 0.85, shadows: true, shadowSize: 1024, treeShadows: false, particles: 1800, skids: 1500, fxMul: 0.85, pixel: 1.0, aa: true },
    high: { name: 'high', view: 1000, hi: 190, mid: 430, treeDist: 520, treeDensity: 1, shadows: true, shadowSize: 2048, treeShadows: true, particles: 3000, skids: 2400, fxMul: 1, pixel: 1.5, aa: true },
  };

  const PHOTO_FILTERS = [
    { n: 'NATURAL', css: 'none' },
    { n: 'VIVID', css: 'saturate(1.45) contrast(1.08)' },
    { n: 'MONO', css: 'grayscale(1) contrast(1.18)' },
    { n: 'RETRO', css: 'sepia(0.45) saturate(1.25) contrast(1.05) brightness(1.03)' },
    { n: 'COLD', css: 'hue-rotate(-14deg) saturate(1.12) brightness(1.03)' },
  ];

  const App = {
    session: null,
    state: 'boot',
    paused: false,

    init() {
      G.save.load();
      const S = G.save.data.settings;
      this.quality = this.computeQuality();
      const canvas = document.getElementById('gl');
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.quality.aa, powerPreference: 'high-performance', stencil: false });
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.basePixel = Math.min(window.devicePixelRatio || 1, this.quality.pixel);
      this.dynScale = 1;
      this.applyPixelRatio();
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 1400);
      this.rig = new G.CamRig(this.camera);
      this.rig.mode = S.camera || 0;
      this.hud = new G.HUD();
      G.input.sens = S.steerSens || 1;
      UI.init(this);
      window.addEventListener('resize', () => this.resize());
      const unlock = () => {
        G.audio.init();
        G.audio.setSettings(G.save.data.settings);
        if (this.state === 'menu') G.audio.musicStart();
      };
      window.addEventListener('pointerdown', unlock);
      window.addEventListener('keydown', unlock);
      // lobby races never pause: the others keep racing
      const soloRun = () => this.state === 'race' && this.session && this.session.state === 'run' && this.session.cfg.mode !== 'mp';
      window.addEventListener('blur', () => {
        if (soloRun()) this.pause();
      });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden && soloRun()) this.pause();
      });
      this.last = performance.now();
      this.frameAvg = 16;
      this.slowT = 0;
      this.fastT = 0;
      this.fpsN = 0;
      this.fpsT = 0;
      requestAnimationFrame((t) => this.loop(t));
      this.bootDemo();
      // signed in to Riptide Run on this site? Use the same racer here.
      G.NET.autoSignIn().then((name) => {
        if (name) this.hud.toast('SIGNED IN AS ' + name.toUpperCase() + ' (RIPTIDE RUN)', 3);
        // cloud save: pull credits/upgrades from another device
        if (G.NET.signedIn() && !name) return G.NET.pullProfile();
      }).then(() => this.checkAdmin()).catch(() => {});
      setInterval(() => this.checkAdmin(), 60000);
      // event settings and announcements from the admin panel: picked up within about 10 seconds
      const cfgTick = () => G.NET.pollCfg().then(() => this.onCfg());
      cfgTick();
      setInterval(cfgTick, 10000);
      setInterval(() => this.showAnn(), 1000);
      document.getElementById('ntOk').onclick = () => {
        G.audio.click();
        document.getElementById('notice').classList.add('hidden');
      };
      setInterval(() => G.NET.presence(this.state === 'race' ? 'racing' : 'menu'), 5000);
      this.photoInit();
      window.addEventListener('pagehide', () => G.NET.goOffline());
    },

    onCfg() {
      const c = G.NET.cfg;
      const sig = JSON.stringify([c.msg, c.payMul, c.eg, c.gfeat, c.maint]);
      if (sig !== this._cfgSig) {
        this._cfgSig = sig;
        if (UI.current === 'menu') UI.renderMenu();
        if (UI.current === 'stages') UI.renderStages();
      }
      if (G.NET.maint && G.MP.code) G.MP.maintKick();
      this.showAnn();
    },
    // an announcement pops up once, but never in the middle of driving
    showAnn() {
      const a = G.NET.cfg.ann, S = G.save.data;
      if (!a || typeof a !== 'object' || !(+a.t > (S.annSeen || 0))) return;
      if (!G.NET.forRally(a.g) || Date.now() - a.t > 864e5) {
        S.annSeen = +a.t;
        G.save.write();
        return;
      }
      const s = this.session;
      const driving = this.state === 'race' && s && ['intro', 'ready', 'countdown', 'run'].includes(s.state) && !this.paused && !this.mpMenu;
      if (driving || this.state === 'loading' || this.photo) return;
      S.annSeen = +a.t;
      G.save.write();
      document.getElementById('ntText').textContent = String(a.text || '').slice(0, 200);
      document.getElementById('notice').classList.remove('hidden');
      G.audio.chime();
    },

    async checkAdmin() {
      const ch = await G.NET.pollAdmin();
      if (ch === 'reset' && this.state === 'menu') this.refreshDemoCar();
      if (UI.current === 'menu') UI.renderMenu();
      if (UI.current === 'garage') UI.renderGarage();
    },

    computeQuality() {
      const S = G.save.data.settings;
      let q = S.quality;
      if (q === 'auto') {
        const cores = navigator.hardwareConcurrency || 4;
        const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && window.innerWidth < 1100);
        q = mobile ? 'low' : cores <= 4 ? 'medium' : 'high';
        this.autoQ = true;
      } else this.autoQ = false;
      const p = Object.assign({}, PRESETS[q] || PRESETS.medium);
      if (!S.shadows) p.shadows = false;
      return p;
    },

    applyPixelRatio() {
      const S = G.save.data.settings;
      const pr = Math.max(0.4, this.basePixel * (S.resScale || 1) * this.dynScale);
      this.renderer.setPixelRatio(pr);
      if (this.session && this.session.fx) this.session.fx.resize(this.camera, this.renderer);
    },

    resize() {
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      if (this.session && this.session.fx) this.session.fx.resize(this.camera, this.renderer);
    },

    applySettings(live) {
      const S = G.save.data.settings;
      G.audio.setSettings(S);
      G.input.sens = S.steerSens || 1;
      this.applyPixelRatio();
      this.hud.fps(S.fps, '');
      if (!live) {
        const nq = this.computeQuality();
        const changed = nq.name !== this.quality.name || nq.shadows !== this.quality.shadows;
        this.quality = nq;
        this.basePixel = Math.min(window.devicePixelRatio || 1, nq.pixel);
        this.applyPixelRatio();
        if (changed && this.state === 'menu') this.bootDemo(true);
      }
    },

    // ---------- sessions ----------
    async loadSession(cfg, label) {
      if (this.session) {
        this.session.dispose();
        this.session = null;
      }
      UI.loading(true, 0, label || 'Building the stage…');
      const s = new G.Session(this, cfg);
      this.loadingSession = s;
      await s.load((f) => UI.loading(true, f));
      this.loadingSession = null;
      this.session = s;
      this.camera.far = s.world.viewDist + 60;
      this.camera.updateProjectionMatrix();
      this.resize();
      return s;
    },

    async bootDemo(silent) {
      const pick = ['f1', 'f3', 'f7', 'f5', 'f2'];
      const id = pick[Math.floor(Math.random() * pick.length)];
      const f = G.FEATURED.find((x) => x.id === id);
      const carId = G.save.data.car;
      this.state = 'loading';
      this.hud.show(false);
      await this.loadSession({ demo: true, stage: UI.featuredStage(f), carId, livery: UI.livery(carId) }, silent ? 'Applying settings…' : 'Warming up the engine…');
      UI.loading(false);
      this.state = 'menu';
      if (this.afterBoot) {
        const f = this.afterBoot;
        this.afterBoot = null;
        f();
      } else UI.open('menu');
      if (G.audio.ready) G.audio.musicStart();
      if (!G.save.data.seenHelp && !silent) {
        G.save.data.seenHelp = true;
        G.save.write();
        UI.backTo = 'menu';
        UI.show('help');
      }
    },

    refreshDemoCar() {
      const s = this.session;
      if (!s || !s.demo) return;
      const carId = G.save.data.car;
      s.model.dispose();
      s.cfg.carId = carId;
      s.spec = G.carById(carId);
      const old = s.ph;
      s.ph = new G.CarPhysics(s.spec, s.world, old.settings);
      s.ph.place(old.pos.x, old.pos.z, old.heading());
      s.ph.held = s.demoCam === 'orbit';
      for (let i = 0; i < 120; i++) s.ph.step(G.PHYS_DT);
      s.ph.events.length = 0;
      s.model = new G.CarModel(s.spec, UI.livery(carId), { night: s.world.night });
      s.ph.bonnetLocal = s.model.bonnetLocal;
      s.ph.eyeLocal = s.model.eyeLocal;
      this.scene.add(s.model.group);
      s.model.update(s.ph);
    },

    // quick: straight to the countdown (restarts), otherwise play the stage intro first
    async startStage(cfg, quick) {
      G.audio.init();
      G.audio.setSettings(G.save.data.settings);
      G.audio.musicStop();
      UI.hideAll();
      this.state = 'loading';
      this.hud.show(false);
      this.lastCfg = cfg;
      this.paused = false;
      const s = await this.loadSession(cfg, 'Building ' + (cfg.stage.name || 'stage') + '…');
      UI.loading(false);
      this.state = 'race';
      this.hud.show(true);
      document.getElementById('replayBar').classList.add('hidden');
      this.hud.fps(G.save.data.settings.fps, '');
      this.rig.mode = G.save.data.settings.camera || 0;
      G.input.clear();
      this.mpMenu = false;
      // lobby race: wait on the grid until the host's lights start
      if (cfg.mode === 'mp') G.MP.loaded(s);
      else if (quick || G.save.data.settings.intro === false) s.start();
      else s.intro();
    },

    restart() {
      if (!this.lastCfg) return;
      if (this.lastCfg.mode === 'event' || this.lastCfg.mode === 'mp') return;
      this.startStage(this.lastCfg, true);
    },

    // after: optional callback that opens a panel once the menu scene is ready
    quitToMenu(after) {
      this.paused = false;
      G.audio.duck(false);
      document.getElementById('replayBar').classList.add('hidden');
      this.afterBoot = typeof after === 'function' ? after : null;
      if (!this.afterBoot) UI.ev = null;
      UI.hideAll();
      this.bootDemo(true);
    },

    pause() {
      if (this.state !== 'race' || !this.session || this.paused || this.mpMenu) return;
      if (this.session.state === 'replay') return;
      const s = this.session, mp = s.cfg.mode === 'mp';
      if (mp) {
        // a lobby race keeps going behind the menu
        if (UI.current === 'mpres') return;
        this.mpMenu = true;
      } else {
        this.paused = true;
        G.audio.duck(true);
        G.audio.hush();
      }
      document.getElementById('pauseInfo').textContent = mp ? 'The race keeps going while this menu is open.' : (s.cfg.stage.name || '') + ' · ' + G.fmtTime(s.t + s.pen);
      document.getElementById('pRestart').classList.toggle('hidden', s.cfg.mode === 'event' || mp);
      document.getElementById('pPhoto').classList.toggle('hidden', mp);
      document.getElementById('pQuit').textContent = mp ? 'LEAVE RACE' : 'QUIT TO MENU';
      UI.backTo = 'pause';
      UI.show('pause');
    },
    resume() {
      this.paused = false;
      this.mpMenu = false;
      G.audio.duck(false);
      UI.hideAll();
      G.input.clear();
      this.last = performance.now();
    },
    togglePause() {
      if (this.paused || this.mpMenu) this.resume();
      else this.pause();
    },

    // ---------- photo mode (from the pause menu) ----------
    photoInit() {
      const $ = (id) => document.getElementById(id);
      const canvas = this.renderer.domElement;
      const pts = new Map();
      let pinch = 0;
      canvas.addEventListener('pointerdown', (e) => {
        if (!this.photo) return;
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.size === 2) {
          const [a, b] = [...pts.values()];
          pinch = Math.hypot(a.x - b.x, a.y - b.y);
        }
      });
      window.addEventListener('pointermove', (e) => {
        if (!this.photo || !pts.has(e.pointerId)) return;
        const P = this.photo, prev = pts.get(e.pointerId);
        if (pts.size === 1) {
          P.yaw -= (e.clientX - prev.x) * 0.006;
          P.pitch = G.clamp(P.pitch + (e.clientY - prev.y) * 0.005, -0.25, 1.45);
        }
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.size === 2) {
          const [a, b] = [...pts.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (pinch > 0) P.dist = G.clamp(P.dist * (pinch / Math.max(1, d)), 2.2, 40);
          pinch = d;
        }
      });
      const up = (e) => {
        pts.delete(e.pointerId);
        if (pts.size < 2) pinch = 0;
      };
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      canvas.addEventListener('wheel', (e) => {
        if (!this.photo) return;
        e.preventDefault();
        this.photo.dist = G.clamp(this.photo.dist * Math.exp(e.deltaY * 0.0012), 2.2, 40);
      }, { passive: false });
      $('phShot').onclick = () => this.photoSave();
      $('phExit').onclick = () => this.photoEnd();
      $('phFilter').onclick = () => {
        const P = this.photo;
        if (!P) return;
        P.filter = (P.filter + 1) % PHOTO_FILTERS.length;
        this.photoFilter();
      };
      $('phFov').oninput = () => {
        if (this.photo) this.photo.fov = +$('phFov').value;
      };
    },
    photoStart() {
      const s = this.session;
      if (!s || this.photo || s.cfg.mode === 'mp') return;
      const cam = this.camera;
      const c = s.ph.pos;
      const target = new THREE.Vector3(c.x, c.y + 0.5, c.z);
      const off = cam.position.clone().sub(target);
      const len = Math.max(0.1, off.length());
      this.photo = {
        target,
        yaw: Math.atan2(off.x, off.z),
        pitch: G.clamp(Math.asin(G.clamp(off.y / len, -1, 1)), -0.25, 1.45),
        dist: G.clamp(len, 3.5, 40),
        fov: G.clamp(Math.round(cam.fov), 20, 90),
        filter: 0,
      };
      UI.hideAll();
      this.hud.show(false);
      document.getElementById('phFov').value = this.photo.fov;
      document.getElementById('photoBar').classList.remove('hidden');
      this.photoFilter();
    },
    photoFilter() {
      const f = PHOTO_FILTERS[this.photo ? this.photo.filter : 0];
      this.renderer.domElement.style.filter = f.css === 'none' ? '' : f.css;
      document.getElementById('phFilter').textContent = 'FILTER: ' + f.n;
    },
    photoUpdate(dt) {
      const P = this.photo, cam = this.camera, K = G.input.keys;
      P.yaw += ((K.left ? 1 : 0) - (K.right ? 1 : 0)) * dt * 1.4;
      P.pitch = G.clamp(P.pitch + ((K.up ? 1 : 0) - (K.down ? 1 : 0)) * dt * 0.9, -0.25, 1.45);
      const cp = Math.cos(P.pitch);
      const x = P.target.x + Math.sin(P.yaw) * cp * P.dist, z = P.target.z + Math.cos(P.yaw) * cp * P.dist;
      let y = P.target.y + Math.sin(P.pitch) * P.dist;
      const w = this.session && this.session.world;
      if (w) y = Math.max(y, w.heightAt(x, z) + 0.35);
      cam.position.set(x, y, z);
      cam.up.set(0, 1, 0);
      cam.lookAt(P.target);
      this.rig.viewShift(0);
      if (Math.abs(cam.fov - P.fov) > 0.01) {
        cam.fov = P.fov;
        cam.updateProjectionMatrix();
      }
    },
    photoSave() {
      if (!this.photo) return;
      this.photoUpdate(0);
      this.renderer.render(this.scene, this.camera);
      const src = this.renderer.domElement;
      const c2 = document.createElement('canvas');
      c2.width = src.width;
      c2.height = src.height;
      const x = c2.getContext('2d');
      const f = PHOTO_FILTERS[this.photo.filter];
      if (f.css !== 'none' && 'filter' in x) x.filter = f.css;
      x.drawImage(src, 0, 0);
      x.filter = 'none';
      // small watermark
      const fs = Math.max(14, Math.round(c2.height * 0.028));
      x.font = `italic 800 ${fs}px 'Barlow Condensed', sans-serif`;
      x.textAlign = 'right';
      x.fillStyle = 'rgba(255,255,255,0.85)';
      x.shadowColor = 'rgba(0,0,0,0.6)';
      x.shadowBlur = fs * 0.3;
      x.fillText('GO FAST RALLY', c2.width - fs, c2.height - fs * 0.9);
      const a = document.createElement('a');
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      a.download = `go-fast-rally-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
      try {
        a.href = c2.toDataURL('image/png');
        document.body.appendChild(a);
        a.click();
        a.remove();
      } catch (e) {
        /* blocked by the host page */
      }
      G.audio.shutter();
      const fl = document.getElementById('photoFlash');
      fl.classList.remove('on');
      void fl.offsetWidth;
      fl.classList.add('on');
    },
    photoEnd() {
      if (!this.photo) return;
      this.photo = null;
      this.renderer.domElement.style.filter = '';
      document.getElementById('photoBar').classList.add('hidden');
      this.rig.reset();
      this.hud.show(!this.session || this.session.state !== 'intro');
      UI.backTo = 'pause';
      UI.show('pause');
    },

    onStageDone(r) {
      if (r.mp) return G.MP.showResults(r);
      UI.showResults(r);
    },
    watchReplay() {
      if (!this.session || !this.session.startReplay()) return;
      UI.hideAll();
      document.getElementById('replayBar').classList.remove('hidden');
    },
    exitReplay() {
      document.getElementById('replayBar').classList.add('hidden');
      this.session.stopReplay();
      UI.showResults(UI.lastResult);
    },

    // ---------- loop ----------
    loop(now) {
      requestAnimationFrame((t) => this.loop(t));
      let dt = (now - this.last) / 1000;
      this.last = now;
      if (!(dt > 0)) dt = 0.016;
      if (dt > 0.1) dt = 0.1;
      const inp = G.input;
      // global keys
      if (inp.take('mute')) {
        const m = G.audio.toggleMute();
        document.getElementById('bMute').style.opacity = m ? 0.4 : 1;
      }
      if (inp.take('fps')) {
        G.save.data.settings.fps = !G.save.data.settings.fps;
        this.hud.fps(G.save.data.settings.fps, '');
      }
      if (this.photo) {
        this.photoUpdate(dt);
        if (inp.take('pause')) this.photoEnd();
        inp.clear();
      } else if (this.state === 'race' && this.session) {
        if (inp.take('pause')) {
          if (this.session.state === 'replay') this.exitReplay();
          else if (UI.current === 'results' || UI.current === 'mpres') { /* ignore */ }
          else this.togglePause();
        }
        if (inp.take('restart') && !this.paused && this.lastCfg && this.lastCfg.mode !== 'event' && this.lastCfg.mode !== 'mp' && this.session.state !== 'replay') {
          this.restart();
          return;
        }
      } else if (this.state === 'menu') {
        if (inp.take('pause') && UI.current && UI.current !== 'menu') UI.open('menu');
      }
      // drop unused actions
      for (const a of ['help', 'look', 'confirm']) inp.take(a);
      const s = this.session;
      if (s && !this.paused && this.state !== 'loading') {
        s.update(dt);
      }
      if (s && this.state !== 'loading') this.renderer.render(this.scene, this.camera);
      this.perf(dt);
    },

    perf(dt) {
      // dynamic resolution keeps the frame rate smooth
      this.frameAvg = this.frameAvg * 0.95 + dt * 1000 * 0.05;
      if (this.state === 'race' || this.state === 'menu') {
        if (this.frameAvg > 21) this.slowT += dt;
        else this.slowT = 0;
        if (this.frameAvg < 14.5) this.fastT += dt;
        else this.fastT = 0;
        if (this.slowT > 1.5 && this.dynScale > 0.55) {
          this.dynScale = Math.max(0.55, this.dynScale * 0.88);
          this.applyPixelRatio();
          this.slowT = 0;
        } else if (this.fastT > 4 && this.dynScale < 1) {
          this.dynScale = Math.min(1, this.dynScale * 1.06);
          this.applyPixelRatio();
          this.fastT = 0;
        }
      }
      this.fpsN++;
      this.fpsT += dt;
      if (this.fpsT > 0.5) {
        if (G.save.data.settings.fps) this.hud.fps(true, Math.round(this.fpsN / this.fpsT) + ' FPS · ' + Math.round(this.dynScale * 100) + '% res · ' + this.quality.name);
        this.fpsN = 0;
        this.fpsT = 0;
      }
    },
  };

  G.App = App;
  window.addEventListener('DOMContentLoaded', () => App.init());
})();
