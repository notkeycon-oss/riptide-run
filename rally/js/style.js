// Go Fast Rally — style points. Drifts, jumps and perfect launches build a combo.
// Each extra move in the same combo adds to the multiplier (up to x5). The combo
// banks once you've gone a moment without a new move. Crashing or resetting loses it.
(function () {
  const G = window.G;
  const $ = (id) => document.getElementById(id);
  const WINDOW = 2.4; // seconds a combo survives without a new move
  const MAX_MULT = 5;
  const fmt = (n) => Math.round(n).toLocaleString('en-US');

  class Style {
    constructor() {
      this.total = 0; // banked points this stage
      this.air = 0; // seconds in the air this stage
      this.bestMult = 1;
      this.launch = false;
      this.combo = null; // { pts, acts, idle, label }
      this.driftOn = false;
      this.driftT = 0;
      this.el = { box: $('style'), lbl: $('styleLbl'), pts: $('stylePts'), mult: $('styleMult'), bar: $('styleBar'), tot: $('styleTot'), pop: $('stylePop') };
      this._shown = { lbl: '', pts: '', mult: '', tot: '', bar: '', on: null };
      this._popT = 0;
      this.el.pop.className = '';
      this.el.pop.textContent = '';
      this._render(true);
    }

    get mult() {
      return this.combo ? Math.min(MAX_MULT, Math.max(1, this.combo.acts)) : 1;
    }

    // a finished move (a drift, a jump, a launch) raises the multiplier
    _act(label) {
      const c = this._open(label);
      c.acts++;
      this.bestMult = Math.max(this.bestMult, this.mult);
    }
    _open(label) {
      if (!this.combo) this.combo = { pts: 0, acts: 0, idle: 0, label };
      const c = this.combo;
      c.idle = 0;
      if (label) c.label = label;
      return c;
    }
    add(pts, label) {
      const c = this._open(label);
      c.pts += pts;
    }

    perfectLaunch() {
      this.launch = true;
      this.add(300, 'PERFECT LAUNCH');
      this._act();
      G.audio.styleTick(1);
    }

    land(air) {
      if (air < 0.45) return;
      this.air += air;
      const big = air > 1;
      this.add(260 * air + (big ? 250 : 0), big ? 'BIG AIR' : 'AIR');
      this._act();
      G.audio.styleTick(this.mult);
    }

    // a hard hit or a reset throws the combo away
    crash(reason) {
      this.driftOn = false;
      this.driftT = 0;
      if (!this.combo || this.combo.pts < 1) {
        this.combo = null;
        return;
      }
      this.combo = null;
      this._pop(reason || 'WIPED OUT', 'lost');
      G.audio.styleLost();
    }

    bank() {
      const c = this.combo;
      this.combo = null;
      if (!c || c.pts < 1) return 0;
      const pts = Math.round(c.pts * Math.min(MAX_MULT, Math.max(1, c.acts)));
      this.total += pts;
      this._pop('+' + fmt(pts), 'bank');
      G.audio.styleBank(Math.min(MAX_MULT, Math.max(1, c.acts)));
      return pts;
    }

    update(dt, ph, active) {
      if (!active) {
        this.driftOn = false;
        this.driftT = 0;
        this._render();
        return;
      }
      // drifting: the car is moving at an angle to where it points
      let on = 0;
      for (const w of ph.wheels) if (w.contact) on++;
      const lat = ph.vel.dot(ph.right);
      const fwd = ph.fwdSpeed;
      const ang = (Math.atan2(Math.abs(lat), Math.max(1, fwd)) * 180) / Math.PI;
      // normal cornering stays under ~2 degrees in arcade handling and ~6 in sim
      const drifting = on >= 2 && ph.speed > 9 && fwd > 3 && ang > 7 && ang < 100;
      if (drifting) {
        this.driftOn = true;
        this.driftT += dt;
        const rate = 18 * ph.speed * Math.min(1.6, (ang - 6) / 6);
        this.add(rate * dt, 'DRIFT');
      } else if (this.driftOn) {
        this.driftOn = false;
        if (this.driftT >= 0.6) {
          this._act(this.driftT > 2.2 ? 'LONG DRIFT' : 'DRIFT');
          G.audio.styleTick(this.mult);
        }
        this.driftT = 0;
      }
      if (this.combo && !this.driftOn) {
        this.combo.idle += dt;
        if (this.combo.idle > WINDOW) this.bank();
      }
      this._render();
    }

    // end of the stage: bank whatever is still running
    finish() {
      if (this.driftOn && this.driftT >= 0.6) this._act();
      this.driftOn = false;
      this.bank();
      this._render(true);
    }

    hide() {
      this.el.box.classList.add('hidden');
    }

    _pop(text, cls) {
      const p = this.el.pop;
      p.textContent = text;
      p.className = '';
      void p.offsetWidth; // restart the animation
      p.className = cls;
    }

    _render(force) {
      const E = this.el, s = this._shown, c = this.combo;
      const on = !!c;
      if (force || s.on !== on) {
        E.box.classList.toggle('live', on);
        s.on = on;
      }
      const lbl = on ? c.label || 'STYLE' : '';
      const pts = on ? fmt(c.pts) : '';
      const mult = on && this.mult > 1 ? '×' + this.mult : '';
      const tot = this.total > 0 ? 'STYLE ' + fmt(this.total) : '';
      const bar = on ? (this.driftOn ? '100' : Math.max(0, 100 - (c.idle / WINDOW) * 100).toFixed(0)) : '0';
      if (force || lbl !== s.lbl) E.lbl.textContent = s.lbl = lbl;
      if (force || pts !== s.pts) E.pts.textContent = s.pts = pts;
      if (force || mult !== s.mult) {
        E.mult.textContent = s.mult = mult;
        E.mult.className = 'm' + this.mult;
      }
      if (force || tot !== s.tot) E.tot.textContent = s.tot = tot;
      if (force || bar !== s.bar) E.bar.style.width = (s.bar = bar) + '%';
    }
  }

  G.Style = Style;
})();
