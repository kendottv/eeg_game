/* 施測錄製：EEG / PPG / IMU / 心率呼吸 / 階段標記 */
(function (global) {
  const MATERIALS = {
    guai: {
      zh: "股癌 EP519",
      audio: "podcast_eeg/gooaye_EP519_mid10.mp3",
      script: "podcast_eeg/gooaye_EP519_mid10_閱讀稿.txt"
    },
    manbao: {
      zh: "曼報 EP59",
      audio: "podcast_eeg/manbao_EP59_mid10.mp3",
      script: "podcast_eeg/manbao_EP59_mid10_閱讀稿.txt"
    }
  };

  const FS = 256, PPG_FS = 64, IMU_FS = 52;
  const CAP = FS * 60 * 90, PPG_CAP = PPG_FS * 60 * 90, IMU_CAP = IMU_FS * 60 * 90, PHY_CAP = 2 * 60 * 90;

  const muse = new MuseMonitor();
  const Rec = {
    on: false, n: 0, nPpg: 0, nImu: 0, nPhy: 0, lastPhy: 0,
    tp9: new Float32Array(CAP), af7: new Float32Array(CAP),
    af8: new Float32Array(CAP), tp10: new Float32Array(CAP),
    t: new Float64Array(CAP),
    amb: new Float32Array(PPG_CAP), ir: new Float32Array(PPG_CAP), red: new Float32Array(PPG_CAP),
    tPpg: new Float64Array(PPG_CAP),
    ax: new Float32Array(IMU_CAP), ay: new Float32Array(IMU_CAP), az: new Float32Array(IMU_CAP),
    mag: new Float32Array(IMU_CAP), tImu: new Float64Array(IMU_CAP),
    phyT: new Float64Array(PHY_CAP), phyHr: new Float32Array(PHY_CAP),
    phyBr: new Float32Array(PHY_CAP), phyIbi: new Float32Array(PHY_CAP),
    iso0: 0, perf0: 0, markers: []
  };

  function maybePhy(t) {
    if (!Rec.on || Rec.nPhy >= PHY_CAP) return;
    if (t - Rec.lastPhy < 500 && Rec.nPhy) return;
    Rec.lastPhy = t;
    const k = Rec.nPhy++;
    Rec.phyT[k] = t;
    Rec.phyHr[k] = muse.hr == null ? NaN : muse.hr;
    Rec.phyBr[k] = muse.br == null ? NaN : muse.br;
    Rec.phyIbi[k] = muse.ibi == null ? NaN : muse.ibi;
  }

  muse.onSample = (i, v, t) => {
    if (Rec.on && Rec.n < CAP) {
      const k = Rec.n++;
      Rec.tp9[k] = v[0]; Rec.af7[k] = v[1]; Rec.af8[k] = v[2]; Rec.tp10[k] = v[3];
      Rec.t[k] = t;
    }
    maybePhy(t);
  };
  muse.onPpg = (i, v, t) => {
    if (Rec.on && Rec.nPpg < PPG_CAP) {
      const k = Rec.nPpg++;
      Rec.amb[k] = v[0]; Rec.ir[k] = v[1]; Rec.red[k] = v[2]; Rec.tPpg[k] = t;
    }
  };
  muse.onAcc = (i, s, mag, t) => {
    if (Rec.on && Rec.nImu < IMU_CAP) {
      const k = Rec.nImu++;
      Rec.ax[k] = s.x; Rec.ay[k] = s.y; Rec.az[k] = s.z; Rec.mag[k] = mag; Rec.tImu[k] = t;
    }
  };

  function resetRec() {
    Rec.on = false;
    Rec.n = Rec.nPpg = Rec.nImu = Rec.nPhy = 0;
    Rec.lastPhy = 0;
    Rec.markers = [];
    Rec.iso0 = Date.now();
    Rec.perf0 = performance.now();
  }
  function startRec() {
    if (!Rec.n && !Rec.nPpg) { Rec.iso0 = Date.now(); Rec.perf0 = performance.now(); }
    Rec.on = true;
    mark("record_start");
  }
  function stopRec() {
    if (Rec.on) mark("record_stop");
    Rec.on = false;
  }
  function mark(label, extra) {
    Rec.markers.push({
      label,
      extra: extra || "",
      t: performance.now(),
      iso: new Date().toISOString()
    });
  }

  function isoAt(t) { return new Date(Rec.iso0 + (t - Rec.perf0)).toISOString(); }
  function num(v) { return v == null || !isFinite(v) ? "" : (+v).toFixed(3); }
  function saveBlob(parts, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(Array.isArray(parts) ? parts : [parts], { type: "text/csv;charset=utf-8" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2500);
  }
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
  function fname(pid, round, paper, kind) {
    return `${pid}_${round}_${paper}_${kind}_${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
  }

  function csvEeg(pid, round, paper) {
    const chunks = ["\ufeffparticipant_id,round,paper,sample_i,timestamp_perf_ms,timestamp_iso,TP9,AF7,AF8,TP10\n"];
    let buf = "";
    for (let i = 0; i < Rec.n; i++) {
      buf += `${pid},${round},${paper},${i},${Rec.t[i].toFixed(2)},${isoAt(Rec.t[i])},${Rec.tp9[i].toFixed(3)},${Rec.af7[i].toFixed(3)},${Rec.af8[i].toFixed(3)},${Rec.tp10[i].toFixed(3)}\n`;
      if ((i & 8191) === 8191) { chunks.push(buf); buf = ""; }
    }
    if (buf) chunks.push(buf);
    return chunks;
  }
  function csvPpg(pid, round, paper) {
    const chunks = ["\ufeffparticipant_id,round,paper,sample_i,timestamp_perf_ms,timestamp_iso,ambient,infrared,red\n"];
    let buf = "";
    for (let i = 0; i < Rec.nPpg; i++) {
      buf += `${pid},${round},${paper},${i},${Rec.tPpg[i].toFixed(2)},${isoAt(Rec.tPpg[i])},${Rec.amb[i].toFixed(1)},${Rec.ir[i].toFixed(1)},${Rec.red[i].toFixed(1)}\n`;
      if ((i & 8191) === 8191) { chunks.push(buf); buf = ""; }
    }
    if (buf) chunks.push(buf);
    return chunks;
  }
  function csvImu(pid, round, paper) {
    const chunks = ["\ufeffparticipant_id,round,paper,sample_i,timestamp_perf_ms,timestamp_iso,acc_x,acc_y,acc_z,acc_mag\n"];
    let buf = "";
    for (let i = 0; i < Rec.nImu; i++) {
      buf += `${pid},${round},${paper},${i},${Rec.tImu[i].toFixed(2)},${isoAt(Rec.tImu[i])},${Rec.ax[i].toFixed(6)},${Rec.ay[i].toFixed(6)},${Rec.az[i].toFixed(6)},${Rec.mag[i].toFixed(6)}\n`;
      if ((i & 8191) === 8191) { chunks.push(buf); buf = ""; }
    }
    if (buf) chunks.push(buf);
    return chunks;
  }
  function csvPhy(pid, round, paper) {
    let t = "\ufeffparticipant_id,round,paper,sample_i,timestamp_perf_ms,timestamp_iso,hr_bpm,br_bpm,ibi_ms\n";
    for (let i = 0; i < Rec.nPhy; i++) {
      t += `${pid},${round},${paper},${i},${Rec.phyT[i].toFixed(2)},${isoAt(Rec.phyT[i])},${num(Rec.phyHr[i])},${num(Rec.phyBr[i])},${num(Rec.phyIbi[i])}\n`;
    }
    return t;
  }
  function csvMk(pid, round, paper) {
    let t = "\ufeffparticipant_id,round,paper,marker,extra,timestamp_perf_ms,timestamp_iso\n";
    Rec.markers.forEach(m => {
      t += `${pid},${round},${paper},${m.label},${m.extra},${m.t.toFixed(2)},${m.iso}\n`;
    });
    return t;
  }

  async function downloadPhysio(pid, round, paper) {
    if (Rec.n) { saveBlob(csvEeg(pid, round, paper), fname(pid, round, paper, "eeg")); await sleep(350); }
    if (Rec.nPpg) { saveBlob(csvPpg(pid, round, paper), fname(pid, round, paper, "ppg")); await sleep(350); }
    if (Rec.nImu) { saveBlob(csvImu(pid, round, paper), fname(pid, round, paper, "imu")); await sleep(350); }
    if (Rec.nPhy) { saveBlob(csvPhy(pid, round, paper), fname(pid, round, paper, "physio")); await sleep(350); }
    if (Rec.markers.length) saveBlob(csvMk(pid, round, paper), fname(pid, round, paper, "markers"));
  }

  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ":" + String(s).padStart(2, "0");
  }

  async function loadScript(paper) {
    const m = MATERIALS[paper];
    if (m.text != null) return m.text;
    const res = await fetch(m.script);
    if (!res.ok) throw new Error("讀不到閱讀稿：" + m.script);
    const raw = (await res.text()).replace(/\r/g, "");
    const lines = raw.split("\n");
    m.text = lines.slice(3).join("\n").trim();
    return m.text;
  }

  async function audioDuration(paper) {
    const m = MATERIALS[paper];
    if (m.duration) return m.duration;
    const a = new Audio();
    a.preload = "metadata";
    a.src = m.audio;
    await new Promise((res, rej) => {
      a.addEventListener("loadedmetadata", res, { once: true });
      a.addEventListener("error", () => rej(new Error("讀不到音檔：" + m.audio)), { once: true });
    });
    m.duration = a.duration;
    return m.duration;
  }

  function scriptHtml(text) {
    const esc = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    return text.split(/\n\s*\n/).map(p => `<p>${esc(p).replace(/\n/g, "")}</p>`).join("");
  }

  function hudHtml() {
    const on = muse.connected;
    const hr = muse.hr == null ? "--" : Math.round(muse.hr);
    const br = muse.br == null ? "--" : Math.round(muse.br);
    const rec = Rec.on ? "錄製中" : "未錄";
    const st = on
      ? `${muse.deviceName} · ${Math.round(muse.hz)} Hz · 心 ${hr} · 息 ${br} · ${rec}`
      : (muse.error || "Muse 未連線");
    return `<span class="dot${on ? " on" : ""}"></span><span>${st}</span>` +
      (on
        ? `<button class="btn sm" id="hudDisc">中斷</button>`
        : `<button class="btn sm g" id="hudConn">連接 Muse 2</button><button class="btn sm" id="hudMock">模擬</button>`);
  }

  function bindHud() {
    const conn = document.getElementById("hudConn");
    const mock = document.getElementById("hudMock");
    const disc = document.getElementById("hudDisc");
    if (conn) conn.onclick = async () => {
      try { await muse.connect(); } catch (e) {
        muse.error = (e && e.name === "NotFoundError") ? "沒選到裝置" : ((e && e.message) || String(e));
      }
      renderHud();
    };
    if (mock) mock.onclick = () => { muse.startMock(); renderHud(); };
    if (disc) disc.onclick = () => { muse.disconnect(); renderHud(); };
  }

  function renderHud() {
    const el = document.getElementById("hud");
    if (!el) return;
    el.innerHTML = hudHtml();
    bindHud();
  }
  muse.onStatus = renderHud;
  setInterval(renderHud, 1000);

  global.MATERIALS = MATERIALS;
  global.muse = muse;
  global.Rec = Rec;
  global.resetRec = resetRec;
  global.startRec = startRec;
  global.stopRec = stopRec;
  global.mark = mark;
  global.downloadPhysio = downloadPhysio;
  global.fmtClock = fmtClock;
  global.loadScript = loadScript;
  global.audioDuration = audioDuration;
  global.scriptHtml = scriptHtml;
  global.renderHud = renderHud;
})(window);
