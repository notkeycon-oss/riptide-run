// Go Fast Rally — the TV helicopter that follows you down the stage.
(function () {
  const G = window.G;
  const V3 = THREE.Vector3;

  class Heli {
    constructor(scene, night) {
      this.scene = scene;
      const g = (this.group = new THREE.Group());
      const mats = (this.mats = []);
      const mat = (c, o) => {
        const m = new THREE.MeshPhongMaterial(Object.assign({ color: c, shininess: 40, flatShading: true }, o || {}));
        mats.push(m);
        return m;
      };
      const body = mat(0x1b3d8f), white = mat(0xf2f2f2), dark = mat(0x22262c), glass = mat(0x1c2a36, { shininess: 120, specular: 0x88aacc });
      const add = (geo, m, x, y, z, shadow) => {
        const o = new THREE.Mesh(geo, m);
        o.position.set(x, y, z);
        o.castShadow = shadow !== false;
        g.add(o);
        return o;
      };
      // forward is -z, like the cars
      const cab = add(new THREE.SphereGeometry(1, 10, 7), body, 0, 0, 0);
      cab.scale.set(1.15, 1.05, 1.9);
      const nose = add(new THREE.SphereGeometry(1, 10, 7, 0, Math.PI * 2, 0, Math.PI / 2), glass, 0, 0.05, -0.75);
      nose.scale.set(1.08, 0.95, 1.35);
      nose.rotation.x = -Math.PI / 2;
      add(new THREE.BoxGeometry(2.2, 0.16, 1.4), white, 0, -0.35, 0.25);
      const boom = add(new THREE.CylinderGeometry(0.12, 0.26, 4.6, 7), body, 0, 0.3, 3.4);
      boom.rotation.x = Math.PI / 2;
      add(new THREE.BoxGeometry(0.1, 1.3, 0.8), white, 0, 0.85, 5.6);
      add(new THREE.BoxGeometry(1.4, 0.08, 0.45), body, 0, 0.35, 5.2);
      add(new THREE.BoxGeometry(0.5, 0.35, 1.0), dark, 0, 1.05, 0.1);
      // skids
      for (const sx of [-1, 1]) {
        add(new THREE.BoxGeometry(0.1, 0.1, 3.0), dark, sx * 0.85, -1.25, 0.1);
        for (const sz of [-0.7, 0.8]) {
          const st = add(new THREE.BoxGeometry(0.08, 0.6, 0.08), dark, sx * 0.72, -0.95, sz);
          st.rotation.z = sx * 0.35;
        }
      }
      // camera pod under the nose
      add(new THREE.SphereGeometry(0.28, 8, 6), dark, 0, -0.9, -1.2);
      // main rotor: two blades plus a faint disc that reads as motion blur
      this.rotor = new THREE.Group();
      this.rotor.position.set(0, 1.3, 0.1);
      for (const a of [0, Math.PI]) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.04, 4.6), dark);
        b.position.z = 2.3;
        const arm = new THREE.Group();
        arm.rotation.y = a;
        arm.add(b);
        this.rotor.add(arm);
      }
      g.add(this.rotor);
      const discMat = new THREE.MeshBasicMaterial({ color: 0x9aa3ad, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
      mats.push(discMat);
      const disc = new THREE.Mesh(new THREE.CircleGeometry(4.7, 24), discMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(0, 1.32, 0.1);
      g.add(disc);
      // tail rotor
      this.tail = new THREE.Group();
      this.tail.position.set(0.14, 0.9, 5.7);
      const tb = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.2, 0.14), dark);
      this.tail.add(tb);
      g.add(this.tail);
      // beacon + searchlight beam at night
      this.beaconMat = new THREE.MeshBasicMaterial({ color: 0xff2020 });
      mats.push(this.beaconMat);
      add(new THREE.SphereGeometry(0.1, 6, 4), this.beaconMat, 0, -0.55, 1.2, false);
      this.beam = null;
      if (night) {
        const bm = new THREE.MeshBasicMaterial({ color: 0xfff2cc, transparent: true, opacity: 0.09, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
        mats.push(bm);
        const cone = new THREE.ConeGeometry(1, 1, 18, 1, true);
        cone.translate(0, -0.5, 0); // tip at the origin, opening down -y
        this.beam = new THREE.Mesh(cone, bm);
        this.beam.renderOrder = 3;
        scene.add(this.beam);
      }
      g.scale.setScalar(1.15);
      scene.add(g);
      this.pos = new V3();
      this.vel = new V3();
      this.yaw = 0;
      this.pitch = 0;
      this.roll = 0;
      this.placed = false;
      this.t = 0;
      this.side = 1;
      this._v = [new V3(), new V3(), new V3()];
      this._e = new THREE.Euler(0, 0, 0, 'YXZ');
      this.dist = 999;
    }

    _target(car, world, out) {
      // flat forward / right of the car
      const fx = car.fwd.x, fz = car.fwd.z;
      const fl = Math.hypot(fx, fz) || 1;
      const ux = fx / fl, uz = fz / fl;
      const rx = -uz, rz = ux;
      const ahead = 58 + Math.min(22, car.speed * 0.5);
      out.set(car.pos.x + ux * ahead + rx * 28 * this.side, 0, car.pos.z + uz * ahead + rz * 28 * this.side);
      out.y = Math.max(world.heightAt(out.x, out.z) + 17, car.pos.y + 15);
      return out;
    }

    place(car, world) {
      this._target(car, world, this.pos);
      this.vel.set(0, 0, 0);
      this.placed = true;
    }

    update(dt, car, world, camera) {
      if (!dt) return;
      this.t += dt;
      const tgt = this._target(car, world, this._v[0]);
      if (!this.placed || this.pos.distanceTo(tgt) > 450) this.place(car, world);
      // critically damped spring toward the filming spot
      const k = 1.4, c = 2 * Math.sqrt(k);
      const acc = this._v[1].copy(tgt).sub(this.pos).multiplyScalar(k).addScaledVector(this.vel, -c);
      this.vel.addScaledVector(acc, dt);
      const vmax = 95;
      if (this.vel.length() > vmax) this.vel.setLength(vmax);
      this.pos.addScaledVector(this.vel, dt);
      // never through a hillside
      const gy = world.heightAt(this.pos.x, this.pos.z) + 14;
      if (this.pos.y < gy) {
        this.pos.y = gy;
        if (this.vel.y < 0) this.vel.y = 0;
      }
      // nose toward the car (it's filming), lean into the motion
      const dx = car.pos.x - this.pos.x, dz = car.pos.z - this.pos.z;
      const wantYaw = Math.atan2(-dx, -dz);
      this.yaw += G.wrapAngle(wantYaw - this.yaw) * Math.min(1, dt * 1.6);
      const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
      const fwdV = -(this.vel.x * sy) - this.vel.z * cy; // speed along the nose
      const sideV = this.vel.x * cy - this.vel.z * sy; // speed to the right
      this.pitch = G.damp(this.pitch, G.clamp(-fwdV * 0.006, -0.3, 0.3), 2, dt);
      this.roll = G.damp(this.roll, G.clamp(-sideV * 0.006, -0.3, 0.3), 2, dt);
      this.group.position.copy(this.pos);
      this.group.position.y += Math.sin(this.t * 0.9) * 0.4;
      this._e.set(this.pitch, this.yaw, this.roll, 'YXZ');
      this.group.quaternion.setFromEuler(this._e);
      this.rotor.rotation.y += dt * 34;
      this.tail.rotation.x += dt * 70;
      this.beaconMat.color.setHex(Math.sin(this.t * 6) > 0.6 ? 0xff2020 : 0x330505);
      if (this.beam) {
        // a searchlight from the belly to the car
        const from = this._v[2].copy(this.pos);
        from.y -= 1;
        const d = from.distanceTo(car.pos);
        this.beam.position.copy(from);
        this.beam.scale.set(d * 0.12, d, d * 0.12);
        const dir = this._v[1].copy(car.pos).sub(from).normalize();
        this.beam.quaternion.setFromUnitVectors(this._v[0].set(0, -1, 0), dir);
      }
      this.dist = camera ? camera.position.distanceTo(this.pos) : 999;
    }

    setVisible(on) {
      this.group.visible = on;
      if (this.beam) this.beam.visible = on;
    }

    // 0..1 loudness for the rotor sound
    loudness() {
      return this.group.visible ? G.clamp(28 / Math.max(10, this.dist), 0, 1) : 0;
    }

    dispose() {
      this.scene.remove(this.group);
      if (this.beam) {
        this.scene.remove(this.beam);
        this.beam.geometry.dispose();
      }
      this.group.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
      });
      for (const m of this.mats) m.dispose();
    }
  }

  G.Heli = Heli;
})();
