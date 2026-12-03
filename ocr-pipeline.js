/* Reste-Wecker – Datumserkennung aus Fotos (läuft komplett im Browser).
 *
 * Zwei Verfahren:
 *  - 'v02': bisheriges Verfahren (Kontrast strecken, ein Tesseract-Durchgang) – nur zum Vergleich.
 *  - 'v03': mehrstufig. Mehrere Bildvarianten (Hintergrund-Ausgleich gegen Glanz/Folie,
 *           Punkte-Verbinden für Punktmatrix-Druck, Invertierung bei heller Schrift),
 *           zusätzlich ein reiner Ziffern-Durchgang, danach Abstimmung über alle Funde
 *           mit Plausibilitätsprüfung. Bricht früh ab, sobald ein sicherer Fund vorliegt.
 * Abhängigkeiten: RW (logic.js), ein Tesseract-Worker (tesseract.js).
 */
(function (root) {
  'use strict';

  // ---------- Bildhilfen (Graustufen-Arrays) ----------
  function toGray(img, maxSide) {
    const scale = Math.min(2.5, maxSide / Math.max(img.width, img.height));
    const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
    const p = g.getImageData(0, 0, w, h).data; const gray = new Float32Array(w * h);
    for (let i = 0, j = 0; i < p.length; i += 4, j++) gray[j] = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
    return { w, h, gray };
  }
  function toCanvas({ w, h, gray }) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); const d = g.createImageData(w, h); const p = d.data;
    for (let i = 0, j = 0; j < gray.length; i += 4, j++) { const v = gray[j] < 0 ? 0 : gray[j] > 255 ? 255 : gray[j]; p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = 255; }
    g.putImageData(d, 0, 0); return c;
  }
  // Kastenfilter über Summenbild (schnell, Radius r)
  function boxBlur({ w, h, gray }, r) {
    const S = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += gray[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; } }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        out[y * w + x] = (S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0]) / ((y1 - y0) * (x1 - x0));
      }
    }
    return { w, h, gray: out };
  }
  function percentileStretch(im, lo = 0.02, hi = 0.98) {
    const hist = new Uint32Array(256); for (const v of im.gray) hist[Math.max(0, Math.min(255, v | 0))]++;
    const n = im.gray.length; let a = 0, b = 255, acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n * lo) { a = i; break; } }
    acc = 0; for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= n * (1 - hi)) { b = i; break; } }
    const span = Math.max(1, b - a); const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = ((im.gray[i] - a) / span) * 255;
    return { ...im, gray: out };
  }
  function median(im) { const s = Float32Array.from(im.gray).sort(); return s[s.length >> 1]; }
  function invert(im) { const out = new Float32Array(im.gray.length); for (let i = 0; i < out.length; i++) out[i] = 255 - im.gray[i]; return { ...im, gray: out }; }
  // Hintergrund-Ausgleich: Bild / großflächig weichgezeichnetes Bild -> entfernt Verläufe, Glanzlichter, Folie
  function flatten(im) {
    const bg = boxBlur(im, Math.max(15, Math.round(Math.min(im.w, im.h) / 12)));
    const sm = boxBlur(im, 1); // leichtes Entrauschen
    const out = new Float32Array(im.gray.length);
    // Verhältnis Pixel/Hintergrund: ≥ 0,93 (Rauschen, Struktur) wird weiß, Schrift (deutlich dunkler) wird dunkel
    for (let i = 0; i < out.length; i++) {
      const r = sm.gray[i] / Math.max(8, bg.gray[i]);
      out[i] = r >= 0.93 ? 255 : r <= 0.45 ? 0 : ((r - 0.45) / 0.48) * 255;
    }
    return { ...im, gray: out };
  }
  function otsu(im) {
    const hist = new Uint32Array(256); for (const v of im.gray) hist[Math.max(0, Math.min(255, v | 0))]++;
    const n = im.gray.length; let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, t = 127;
    for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += i * hist[i];
      const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; t = i; } }
    const out = new Float32Array(n); for (let i = 0; i < n; i++) out[i] = im.gray[i] > t ? 255 : 0;
    return { ...im, gray: out };
  }
  // Punktmatrix: Punkte zu Strichen verbinden (Weichzeichnen in Punktabstand, dann binarisieren)
  function joinDots(im, r) { return otsu(boxBlur(im, r)); }

  // ---------- Kandidaten sammeln und abstimmen ----------
  function plausible(date, today) { if (!date) return false; const d = RW.diffDays(date, today); return d >= -60 && d <= 3 * 365; }

  function collect(text, today, weight, tally, meta) {
    const r = RW.parseLabelText(text, today);
    if (r.dateType) meta.types[r.dateType] = (meta.types[r.dateType] || 0) + weight;
    if (r.openedDays && !meta.openedDays) meta.openedDays = r.openedDays;
    const seen = new Set();
    r.candidateInfo.forEach(({ date: c, repaired }) => {
      if (!plausible(c, today) || seen.has(c)) return; seen.add(c);
      const isChosen = c === r.date;
      const w = weight * (isChosen ? (r.dateType ? 3 : 2) : 1) * (repaired ? 0.5 : 1);
      const e = (tally[c] ||= { score: 0, hits: 0, precision: null, yearInferred: false });
      e.score += w; e.hits++;
      if (isChosen) { e.precision = e.precision || r.precision; e.yearInferred = e.yearInferred || r.yearInferred; }
    });
    return r;
  }
  function decide(tally, meta) {
    const best = Object.entries(tally).sort((a, b) => b[1].score - a[1].score)[0];
    const dateType = Object.entries(meta.types).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    if (!best) return { date: null, dateType, confidence: 'none', openedDays: meta.openedDays || null, alternatives: [] };
    const [date, e] = best;
    const second = Object.values(tally).map((x) => x.score).sort((a, b) => b - a)[1] || 0;
    const confidence = e.hits >= 3 && e.score >= 2 * second ? 'high' : e.hits >= 2 && e.score > second ? 'medium' : 'low';
    const alternatives = Object.entries(tally).sort((a, b) => b[1].score - a[1].score).slice(1, 3).map(([d]) => d);
    return { date, dateType, precision: e.precision || 'day', yearInferred: e.yearInferred, confidence, openedDays: meta.openedDays || null, alternatives };
  }

  // ---------- Lage erkennen (schräg / hochkant) ----------
  // Winkel der Textzeilen über Projektionsprofile: Bei der richtigen Drehung liegen die Schriftpixel
  // in wenigen schmalen Zeilen -> die Summe der quadrierten Zeilensummen ist maximal.
  function estimateAngle(img) {
    const g = toGray(img, 900);
    const up = median(g) > 110 ? g : invert(g);
    const bin = otsu(flatten(up));
    const pts = [];
    for (let y = 0; y < bin.h; y++) for (let x = 0; x < bin.w; x++) if (bin.gray[y * bin.w + x] === 0) pts.push(x, y);
    if (pts.length < 200) return 0;
    const step = Math.max(1, Math.floor(pts.length / 2 / 25000)) * 2; // höchstens ~25 000 Punkte
    const diag = Math.ceil(Math.hypot(bin.w, bin.h)); const bins = new Float64Array(2 * diag + 2);
    const score = (deg) => {
      const t = deg * Math.PI / 180, s = Math.sin(t), c = Math.cos(t); bins.fill(0);
      for (let i = 0; i < pts.length; i += step) bins[Math.round(-pts[i] * s + pts[i + 1] * c) + diag]++;
      let q = 0; for (let i = 0; i < bins.length; i++) q += bins[i] * bins[i]; return q;
    };
    let best = 0, bestS = -1;
    for (let d = -90; d < 90; d += 3) { const v = score(d); if (v > bestS) { bestS = v; best = d; } }
    for (let d = best - 3; d <= best + 3; d += 0.5) { const v = score(d); if (v > bestS) { bestS = v; best = d; } }
    return best;
  }
  // Bild um deg drehen (Text danach waagerecht), Hintergrund mit Randfarbe füllen
  function rotated(img, deg, maxSide) {
    const t = deg * Math.PI / 180, W = img.width, H = img.height;
    const scale = Math.min(2.5, maxSide / Math.max(W, H));
    const w = W * scale, h = H * scale;
    const cw = Math.ceil(Math.abs(w * Math.cos(t)) + Math.abs(h * Math.sin(t)));
    const ch = Math.ceil(Math.abs(w * Math.sin(t)) + Math.abs(h * Math.cos(t)));
    const c = document.createElement('canvas'); c.width = cw; c.height = ch; const g = c.getContext('2d');
    const probe = toGray(img, 200); const m = median(probe);
    g.fillStyle = `rgb(${m},${m},${m})`; g.fillRect(0, 0, cw, ch);
    g.translate(cw / 2, ch / 2); g.rotate(t); g.drawImage(img, -w / 2, -h / 2, w, h);
    return c;
  }

  async function setParams(worker, p) { try { await worker.setParameters(p); } catch (_) {} }

  /**
   * Erkennt Datum und Datumsart aus einem Bild.
   * @param {HTMLImageElement|HTMLCanvasElement} img
   * @param {object} worker  Tesseract-Worker
   * @param {object} opts    { today, method: 'v03'|'v02', onStep(text) }
   */
  async function recognizeDate(img, worker, opts = {}) {
    const today = opts.today || RW.todayLocal();
    const t0 = Date.now(), budget = opts.budgetMs || 20000; // Zeitbudget: danach mit dem besten bisherigen Ergebnis aufhören
    const overBudget = () => Date.now() - t0 > budget;
    const step = opts.onStep || (() => {});
    const texts = [];
    if (opts.method === 'v02') {
      await setParams(worker, { tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' });
      const im = percentileStretch(toGray(img, 1600), 0, 1);
      const { data } = await worker.recognize(toCanvas(im)); texts.push(data.text);
      const r = RW.parseLabelText(data.text, today);
      return { date: r.date, dateType: r.dateType, precision: r.precision, yearInferred: r.yearInferred, openedDays: r.openedDays, confidence: r.confidence, text: data.text, passes: 1 };
    }
    const v04 = opts.method !== 'v03';
    let angle = 0;
    if (v04) { step('Lage bestimmen'); angle = estimateAngle(img); }
    // Text waagerecht drehen; große Handyfotos in höherer Auflösung verarbeiten (schmale Aufdrucke)
    const rot = v04 ? rotated(img, -angle, 2400) : img;
    const tally = {}, meta = { types: {} }; let passes = 0;
    // Datum im Bild suchen: schneller Durchgang in mittlerer Auflösung, dann nur die Zeilen mit Datum/Schlüsselwort
    // in voller Auflösung weiterlesen (hilft bei schmalen Aufdrucken in großen Fotos und spart Zeit).
    let src = rot;
    if (v04 && opts.locate !== false) {
      step('Datum suchen');
      const g = toGray(rot, 1400); const u = median(g) > 110 ? g : invert(g); const fl = flatten(u);
      await setParams(worker, { tessedit_pageseg_mode: '11', tessedit_char_whitelist: '' });
      const { data } = await worker.recognize(toCanvas(fl), {}, { text: true, blocks: true }); passes++;
      texts.push(`[Suche] ${data.text}`); collect(data.text, today, 1, tally, meta);
      const lines = [];
      for (const b of data.blocks || []) for (const pg of b.paragraphs || []) for (const ln of pg.lines || []) lines.push(ln);
      const hits = lines.filter((l) => /\d\s?[.,\/-]\s?\d|haltbar|verbr|mhd|ende|bis/i.test(l.text) && /\d/.test(l.text + (lines[lines.indexOf(l) + 1]?.text || '')));
      if (hits.length) {
        const lh = Math.max(...hits.map((l) => l.bbox.y1 - l.bbox.y0));
        let x0 = Math.min(...hits.map((l) => l.bbox.x0)), x1 = Math.max(...hits.map((l) => l.bbox.x1));
        let y0 = Math.min(...hits.map((l) => l.bbox.y0)), y1 = Math.max(...hits.map((l) => l.bbox.y1));
        const k = rot.width / fl.w; // Faktor auf das gedrehte Bild
        x0 = Math.max(0, (x0 - 3 * lh) * k); x1 = Math.min(rot.width, (x1 + 6 * lh) * k);
        y0 = Math.max(0, (y0 - 2.5 * lh) * k); y1 = Math.min(rot.height, (y1 + 2.5 * lh) * k);
        if ((x1 - x0) * (y1 - y0) < 0.7 * rot.width * rot.height) {
          const c = document.createElement('canvas'); c.width = Math.round(x1 - x0); c.height = Math.round(y1 - y0);
          c.getContext('2d').drawImage(rot, x0, y0, c.width, c.height, 0, 0, c.width, c.height); src = c;
        }
      }
      const first = decide(tally, meta);
      if (first.confidence === 'high') return { ...first, angle, text: texts.join('\n'), passes };
    }
    const base = toGray(src, 1800);
    const darkText = median(base) > 110; // dunkle Schrift auf hellem Grund?
    const upright = darkText ? base : invert(base); // immer: dunkle Schrift, heller Grund
    const pos = flatten(upright);
    const unit = Math.min(Math.max(base.w, base.h), 1800) / 600; // grobe Größenordnung der Punktabstände
    const variants = [
      ['Ausgleich', () => pos],
      ['Punkte verbunden', () => joinDots(pos, Math.max(2, Math.round(unit * 1.2)))],
      ['Punkte stark verbunden', () => joinDots(pos, Math.max(3, Math.round(unit * 2)))],
      ['Original', () => percentileStretch(upright)],
    ];
    const run = async (name, im, psm, whitelist, weight) => {
      step(name); await setParams(worker, { tessedit_pageseg_mode: psm, tessedit_char_whitelist: whitelist });
      const { data } = await worker.recognize(toCanvas(im)); passes++; texts.push(`[${name}/psm${psm}${whitelist ? '/Ziffern' : ''}] ${data.text}`);
      collect(data.text, today, weight, tally, meta);
    };
    const done = (res) => ({ ...res, angle, text: texts.join('\n'), passes });
    for (const [name, make] of variants) {
      if (overBudget()) return done(decide(tally, meta));
      const im = make();
      await run(name, im, '11', '', 2);                 // ganzer Text, verstreute Blöcke
      let res = decide(tally, meta);
      if (res.confidence === 'high') return done(res);
      await run(name, im, '11', '0123456789./-:', 1); // nur Ziffern und Trenner
      res = decide(tally, meta);
      if (res.confidence === 'high') return done(res);
      if (overBudget()) return done(res);
    }
    // Lage könnte auf dem Kopf stehen: um 180° gedreht noch einmal versuchen
    if (v04 && decide(tally, meta).confidence !== 'medium' && !overBudget()) {
      const flipped = rotated(img, -angle + 180, 2400);
      const fb = toGray(flipped, 2400); const fu = median(fb) > 110 ? fb : invert(fb); const fp = flatten(fu);
      for (const [name, im] of [['gedreht: Ausgleich', fp], ['gedreht: Punkte verbunden', joinDots(fp, Math.max(2, Math.round(unit * 1.2)))]]) {
        await run(name, im, '11', '', 2);
        const res = decide(tally, meta); if (res.confidence === 'high') return done(res);
      }
    }
    await setParams(worker, { tessedit_char_whitelist: '' });
    return done(decide(tally, meta));
  }

  root.RWOCR = { recognizeDate, estimateAngle, _img: { toGray, toCanvas, flatten, joinDots, invert, percentileStretch } };
})(typeof self !== 'undefined' ? self : this);
