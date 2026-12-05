/* Muse 2 Web Bluetooth：EEG 256 Hz、PPG 64 Hz（心率）、IMU ~52 Hz（呼吸）
   必須在 localhost 或 HTTPS，用 Chrome / Edge。 */
(function (global) {
  const MUSE_SERVICE = 0xfe8d;
  const CONTROL = "273e0001-4c4d-454d-96be-f03bac821358";
  const TELEMETRY = "273e000b-4c4d-454d-96be-f03bac821358";
  const GYRO_CHAR = "273e0009-4c4d-454d-96be-f03bac821358";
  const ACC_CHAR = "273e000a-4c4d-454d-96be-f03bac821358";
  const EEG_CHARS = [
    "273e0003-4c4d-454d-96be-f03bac821358",
    "273e0004-4c4d-454d-96be-f03bac821358",
    "273e0005-4c4d-454d-96be-f03bac821358",
    "273e0006-4c4d-454d-96be-f03bac821358"
  ];
  const PPG_CHARS = [
    "273e000f-4c4d-454d-96be-f03bac821358",
    "273e0010-4c4d-454d-96be-f03bac821358",
    "273e0011-4c4d-454d-96be-f03bac821358"
  ];
  const CH = ["TP9", "AF7", "AF8", "TP10"];
  const PPG_CH = ["ambient", "infrared", "red"];
  const FS = 256, N_SAMP = 12, SCALE = 0.48828125;
  const PPG_FS = 64, PPG_N = 6;
  const IMU_FS = 52, IMU_N = 3;
  const ACC_SCALE = 0.0000610352;
  const GYRO_SCALE = 0.0074768;

  function encodeCommand(cmd) {
    const encoded = new TextEncoder().encode("X" + cmd + "\n");
    encoded[0] = encoded.length - 1;
    return encoded;
  }

  function decodeUnsigned12Bit(bytes) {
    const out = [];
    for (let i = 0; i < bytes.length; i++) {
      if (i % 3 === 0) out.push((bytes[i] << 4) | (bytes[i + 1] >> 4));
      else {
        out.push(((bytes[i] & 0xf) << 8) | bytes[i + 1]);
        i++;
      }
    }
    return out;
  }

  function decodeEEGSamples(bytes) {
    return decodeUnsigned12Bit(bytes).map(n => SCALE * (n - 0x800));
  }

  function decodeUnsigned24Bit(bytes) {
    const out = [];
    for (let i = 0; i + 2 < bytes.length; i += 3) {
      out.push((bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]);
    }
    return out;
  }

  function parseImu(data, scale) {
    const seq = data.getUint16(0);
    const samples = [];
    for (const start of [2, 8, 14]) {
      samples.push({
        x: scale * data.getInt16(start),
        y: scale * data.getInt16(start + 2),
        z: scale * data.getInt16(start + 4)
      });
    }
    return { seq, samples };
  }

  function Clock(nSamp, freq) {
    this.nSamp = nSamp;
    this.freq = freq;
    this.lastIndex = null;
    this.lastTs = null;
  }
  Clock.prototype.stamp = function (eventIndex) {
    const delta = 1000 * (this.nSamp / this.freq);
    if (this.lastIndex === null) {
      this.lastIndex = eventIndex;
      this.lastTs = performance.now() - delta;
      return this.lastTs;
    }
    let idx = eventIndex;
    while (this.lastIndex - idx > 0x1000) idx += 0x10000;
    if (idx === this.lastIndex) return this.lastTs;
    if (idx > this.lastIndex) {
      this.lastTs += delta * (idx - this.lastIndex);
      this.lastIndex = idx;
      return this.lastTs;
    }
    return this.lastTs - delta * (this.lastIndex - idx);
  };
  Clock.prototype.reset = function () {
    this.lastIndex = null;
    this.lastTs = null;
  };

  function PeakRate(fs, minBpm, maxBpm, minAbs) {
    this.fs = fs;
    this.minBpm = minBpm;
    this.maxBpm = maxBpm;
    this.minDist = Math.max(2, Math.round(fs * 60 / maxBpm));
    this.minAbs = minAbs;
    this.af = 1 - Math.exp(-1 / (fs * (60 / maxBpm) * 0.25));
    this.as = 1 - Math.exp(-1 / (fs * (60 / minBpm) * 0.35));
    this.fast = null;
    this.slow = null;
    this.var = 0;
    this.prev = 0;
    this.dprev = 0;
    this.i = 0;
    this.lastPeakI = -1e9;
    this.lastPeakT = null;
    this.ibis = [];
    this.bpm = null;
    this.ibi = null;
    this.wave = 0;
  }
  PeakRate.prototype.push = function (x, t) {
    this.fast = this.fast == null ? x : this.fast + this.af * (x - this.fast);
    this.slow = this.slow == null ? x : this.slow + this.as * (x - this.slow);
    const y = this.fast - this.slow;
    this.wave = y;
    this.var += 0.02 * (y * y - this.var);
    const thr = Math.max(this.minAbs, 0.45 * Math.sqrt(Math.max(this.var, 0)));
    const dy = y - this.prev;
    if (this.dprev > 0 && dy <= 0 && y > thr && this.i - this.lastPeakI >= this.minDist) {
      if (this.lastPeakT != null) {
        const ibi = t - this.lastPeakT;
        const bpm = 60000 / ibi;
        if (bpm >= this.minBpm && bpm <= this.maxBpm) {
          this.ibis.push(ibi);
          if (this.ibis.length > 8) this.ibis.shift();
          const mean = this.ibis.reduce((a, b) => a + b, 0) / this.ibis.length;
          this.ibi = mean;
          this.bpm = 60000 / mean;
        }
      }
      this.lastPeakI = this.i;
      this.lastPeakT = t;
    }
    if (this.lastPeakT != null && t - this.lastPeakT > (60000 / this.minBpm) * 2) {
      this.bpm = null;
      this.ibi = null;
      this.ibis = [];
    }
    this.prev = y;
    this.dprev = dy;
    this.i++;
  };

  class MuseMonitor {
    constructor() {
      this.connected = false;
      this.streaming = false;
      this.mocking = false;
      this.hasPpg = false;
      this.hasImu = false;
      this.deviceName = "";
      this.battery = null;
      this.last = [0, 0, 0, 0];
      this.lastPpg = [0, 0, 0];
      this.lastAcc = { x: 0, y: 0, z: 0 };
      this.n = 0;
      this.nPpg = 0;
      this.nAcc = 0;
      this.hz = 0;
      this.hr = null;
      this.br = null;
      this.ibi = null;
      this.ppgWave = 0;
      this.breathWave = 0;
      this.error = "";
      this.onStatus = () => {};
      this.onSample = null;
      this.onPpg = null;
      this.onAcc = null;
      this._gatt = null;
      this._device = null;
      this._control = null;
      this._eegClock = new Clock(N_SAMP, FS);
      this._ppgClock = new Clock(PPG_N, PPG_FS);
      this._accClock = new Clock(IMU_N, IMU_FS);
      this._gyroClock = new Clock(IMU_N, IMU_FS);
      this._pending = new Map();
      this._ppgPending = new Map();
      this._hzCount = 0;
      this._hzT = 0;
      this._hr = new PeakRate(PPG_FS, 40, 140, 80);
      this._br = new PeakRate(IMU_FS, 6, 30, 0.0015);
      this._mockTimer = null;
      this._unsub = [];
    }

    secureOk() {
      return window.isSecureContext || location.hostname === "localhost" || location.hostname === "127.0.0.1";
    }

    bleOk() {
      return !!(navigator.bluetooth && navigator.bluetooth.requestDevice);
    }

    async connect() {
      this.error = "";
      if (!this.secureOk()) {
        this.error = "請用「啟動監測.bat」從 localhost 開啟，不要直接雙擊 HTML。";
        this.onStatus();
        throw new Error(this.error);
      }
      if (!this.bleOk()) {
        this.error = "這個瀏覽器沒有 Web Bluetooth。請用電腦版 Chrome 或 Edge。";
        this.onStatus();
        throw new Error(this.error);
      }
      this.disconnect();
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ namePrefix: "Muse" }, { namePrefix: "MUSE" }, { services: [MUSE_SERVICE] }],
        optionalServices: [MUSE_SERVICE]
      });
      this._device = device;
      device.addEventListener("gattserverdisconnected", () => this._onLost());
      const gatt = await device.gatt.connect();
      this._gatt = gatt;
      const service = await gatt.getPrimaryService(MUSE_SERVICE);
      this._control = await service.getCharacteristic(CONTROL);
      await this._control.startNotifications();

      try {
        const tel = await service.getCharacteristic(TELEMETRY);
        await tel.startNotifications();
        const onTel = ev => {
          const v = ev.target.value;
          this.battery = Math.round(v.getUint16(2) / 512);
          this.onStatus();
        };
        tel.addEventListener("characteristicvaluechanged", onTel);
        this._unsub.push(() => tel.removeEventListener("characteristicvaluechanged", onTel));
      } catch (_) {}

      for (let ch = 0; ch < 4; ch++) {
        const c = await service.getCharacteristic(EEG_CHARS[ch]);
        await c.startNotifications();
        const onVal = ev => this._onEegChar(ch, ev.target.value);
        c.addEventListener("characteristicvaluechanged", onVal);
        this._unsub.push(() => c.removeEventListener("characteristicvaluechanged", onVal));
      }

      this.hasPpg = false;
      try {
        for (let ch = 0; ch < 3; ch++) {
          const c = await service.getCharacteristic(PPG_CHARS[ch]);
          await c.startNotifications();
          const onVal = ev => this._onPpgChar(ch, ev.target.value);
          c.addEventListener("characteristicvaluechanged", onVal);
          this._unsub.push(() => c.removeEventListener("characteristicvaluechanged", onVal));
        }
        this.hasPpg = true;
      } catch (_) {
        this.hasPpg = false;
      }

      this.hasImu = false;
      try {
        const acc = await service.getCharacteristic(ACC_CHAR);
        await acc.startNotifications();
        const onAcc = ev => this._onImu("acc", ev.target.value);
        acc.addEventListener("characteristicvaluechanged", onAcc);
        this._unsub.push(() => acc.removeEventListener("characteristicvaluechanged", onAcc));
        const gyro = await service.getCharacteristic(GYRO_CHAR);
        await gyro.startNotifications();
        const onGyro = ev => this._onImu("gyro", ev.target.value);
        gyro.addEventListener("characteristicvaluechanged", onGyro);
        this._unsub.push(() => gyro.removeEventListener("characteristicvaluechanged", onGyro));
        this.hasImu = true;
      } catch (_) {
        this.hasImu = false;
      }

      this.deviceName = device.name || "Muse 2";
      this.connected = true;
      this.streaming = false;
      this.onStatus();
      await this.startStream();
    }

    async startStream() {
      if (!this._control) return;
      await this._control.writeValue(encodeCommand("h"));
      await this._control.writeValue(encodeCommand(this.hasPpg ? "p50" : "p21"));
      await this._control.writeValue(encodeCommand("s"));
      await this._control.writeValue(encodeCommand("d"));
      this.streaming = true;
      this.onStatus();
    }

    startMock() {
      this.disconnect();
      this.mocking = true;
      this.connected = true;
      this.streaming = true;
      this.hasPpg = true;
      this.hasImu = true;
      this.deviceName = "Muse 2（模擬）";
      this.battery = 98;
      this.error = "";
      this._resetClocks();
      let eegIdx = 0, ppgIdx = 0, accIdx = 0;
      const dt = (1000 * N_SAMP) / FS;
      this._mockTimer = setInterval(() => {
        const t = performance.now();
        for (let ch = 0; ch < 4; ch++) {
          const samples = new Array(N_SAMP);
          for (let k = 0; k < N_SAMP; k++) {
            const i = eegIdx * N_SAMP + k;
            samples[k] =
              18 * Math.sin((2 * Math.PI * 10 * i) / FS + ch) +
              8 * Math.sin((2 * Math.PI * 20 * i) / FS) +
              (Math.random() - 0.5) * 6;
          }
          this._onEegPacket(ch, eegIdx, samples, t);
        }
        eegIdx = (eegIdx + 1) & 0xffff;

        if (eegIdx % 2 === 0) {
          const amb = [], ir = [], red = [];
          for (let k = 0; k < PPG_N; k++) {
            const i = ppgIdx * PPG_N + k;
            const pulse = Math.sin((2 * Math.PI * 1.2 * i) / PPG_FS);
            amb.push(800 + (Math.random() - 0.5) * 20);
            ir.push(140000 + 9000 * pulse + (Math.random() - 0.5) * 400);
            red.push(110000 + 5000 * pulse + (Math.random() - 0.5) * 300);
          }
          this._onPpgPacket(0, ppgIdx, amb, t);
          this._onPpgPacket(1, ppgIdx, ir, t);
          this._onPpgPacket(2, ppgIdx, red, t);
          ppgIdx = (ppgIdx + 1) & 0xffff;
        }

        const accSamples = [];
        for (let k = 0; k < IMU_N; k++) {
          const i = accIdx * IMU_N + k;
          const br = 0.018 * Math.sin((2 * Math.PI * 0.25 * i) / IMU_FS);
          accSamples.push({
            x: 0.02 + (Math.random() - 0.5) * 0.004,
            y: br + (Math.random() - 0.5) * 0.003,
            z: 1.0 + br * 0.4 + (Math.random() - 0.5) * 0.004
          });
        }
        this._emitAcc(accSamples, t);
        accIdx = (accIdx + 1) & 0xffff;
      }, dt);
      this.onStatus();
    }

    disconnect() {
      if (this._mockTimer) {
        clearInterval(this._mockTimer);
        this._mockTimer = null;
      }
      this._unsub.forEach(fn => { try { fn(); } catch (_) {} });
      this._unsub = [];
      try { if (this._gatt && this._gatt.connected) this._gatt.disconnect(); } catch (_) {}
      this._gatt = null;
      this._control = null;
      this._device = null;
      this.connected = false;
      this.streaming = false;
      this.mocking = false;
      this.hasPpg = false;
      this.hasImu = false;
      this.deviceName = "";
      this.hr = null;
      this.br = null;
      this.ibi = null;
      this._resetClocks();
      this.onStatus();
    }

    _resetClocks() {
      this._eegClock.reset();
      this._ppgClock.reset();
      this._accClock.reset();
      this._gyroClock.reset();
      this._pending.clear();
      this._ppgPending.clear();
      this._hr = new PeakRate(PPG_FS, 40, 140, 80);
      this._br = new PeakRate(IMU_FS, 6, 30, 0.0015);
    }

    _onLost() {
      if (this.mocking) return;
      this.connected = false;
      this.streaming = false;
      this.error = "藍牙已斷線。請確認頭帶有電，再按連接。";
      this.onStatus();
    }

    _onEegChar(ch, dataView) {
      const index = dataView.getUint16(0);
      const samples = decodeEEGSamples(new Uint8Array(dataView.buffer, dataView.byteOffset + 2, dataView.byteLength - 2));
      this._onEegPacket(ch, index, samples, this._eegClock.stamp(index));
    }

    _onEegPacket(ch, index, samples, tPacket) {
      let row = this._pending.get(index);
      if (!row) {
        row = { chs: [null, null, null, null], n: 0, t: tPacket };
        this._pending.set(index, row);
        if (this._pending.size > 64) this._pending.delete(this._pending.keys().next().value);
      }
      row.chs[ch] = samples;
      row.n++;
      if (row.n < 4) return;
      this._pending.delete(index);
      const dt = 1000 / FS;
      for (let k = 0; k < N_SAMP; k++) {
        const v = [row.chs[0][k], row.chs[1][k], row.chs[2][k], row.chs[3][k]];
        this.last = v;
        this.n++;
        this._hzCount++;
        if (this.onSample) this.onSample(this.n - 1, v, row.t + k * dt);
      }
      const now = performance.now();
      if (!this._hzT) this._hzT = now;
      if (now - this._hzT >= 1000) {
        this.hz = this._hzCount * 1000 / (now - this._hzT);
        this._hzCount = 0;
        this._hzT = now;
        this.onStatus();
      }
    }

    _onPpgChar(ch, dataView) {
      const index = dataView.getUint16(0);
      const samples = decodeUnsigned24Bit(new Uint8Array(dataView.buffer, dataView.byteOffset + 2, dataView.byteLength - 2));
      this._onPpgPacket(ch, index, samples, this._ppgClock.stamp(index));
    }

    _onPpgPacket(ch, index, samples, tPacket) {
      let row = this._ppgPending.get(index);
      if (!row) {
        row = { chs: [null, null, null], n: 0, t: tPacket };
        this._ppgPending.set(index, row);
        if (this._ppgPending.size > 64) this._ppgPending.delete(this._ppgPending.keys().next().value);
      }
      row.chs[ch] = samples;
      row.n++;
      if (row.n < 3) return;
      this._ppgPending.delete(index);
      const dt = 1000 / PPG_FS;
      for (let k = 0; k < PPG_N; k++) {
        const v = [row.chs[0][k], row.chs[1][k], row.chs[2][k]];
        const t = row.t + k * dt;
        this.lastPpg = v;
        this.nPpg++;
        this._hr.push(v[1], t);
        this.hr = this._hr.bpm;
        this.ibi = this._hr.ibi;
        this.ppgWave = this._hr.wave;
        if (this.onPpg) this.onPpg(this.nPpg - 1, v, t);
      }
    }

    _onImu(kind, dataView) {
      if (kind === "gyro") {
        parseImu(dataView, GYRO_SCALE);
        return;
      }
      const parsed = parseImu(dataView, ACC_SCALE);
      const t0 = this._accClock.stamp(parsed.seq);
      this._emitAcc(parsed.samples, t0);
    }

    _emitAcc(samples, t0) {
      const dt = 1000 / IMU_FS;
      for (let k = 0; k < samples.length; k++) {
        const s = samples[k];
        const t = t0 + k * dt;
        this.lastAcc = s;
        this.nAcc++;
        const mag = Math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z);
        this._br.push(mag, t);
        this.br = this._br.bpm;
        this.breathWave = this._br.wave;
        if (this.onAcc) this.onAcc(this.nAcc - 1, s, mag, t);
      }
    }
  }

  global.MuseMonitor = MuseMonitor;
  global.MUSE_CH = CH;
  global.MUSE_PPG_CH = PPG_CH;
  global.MUSE_FS = FS;
  global.MUSE_PPG_FS = PPG_FS;
  global.MUSE_IMU_FS = IMU_FS;
})(window);
