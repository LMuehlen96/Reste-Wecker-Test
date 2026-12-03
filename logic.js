/* Reste-Wecker – Kernlogik (Prototyp).
 * Reine Funktionen ohne DOM, damit sie in Node getestet werden können.
 * Datumswerte immer als 'YYYY-MM-DD' (Kalendertag, ohne Uhrzeit/Zeitzone).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RW = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- Fachliche Konstanten (mit Quelle) ----------
  // BfR: Reste gegarter Speisen „innerhalb von zwei bis drei Tagen verbrauchen“
  // (BfR-Verbrauchertipps 2020; BfR-FAQ 13.02.2023). Vorsichtig: 2 Tage.
  const REST_DAYS = 2;
  const USE_BY_LEAD_DAYS = 1;      // Verbrauchsdatum: 1 Tag vorher
  const BBD_LEAD_DAYS_DEFAULT = 2; // MHD: 1–2 Tage vorher (einstellbar)
  const EARLY_PROMPT_MIN_QTY = 3;  // ab 3 Stück „früher erinnern?“
  const OVERVIEW_HORIZON_DAYS = 14;

  // ---------- Datumshilfen ----------
  const pad = (n) => String(n).padStart(2, '0');
  function iso(y, m, d) { return `${y}-${pad(m)}-${pad(d)}`; }
  function toUTC(s) { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); }
  function fromUTC(t) { const d = new Date(t); return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
  function addDays(s, n) { return fromUTC(toUTC(s) + n * 86400000); }
  function diffDays(a, b) { return Math.round((toUTC(a) - toUTC(b)) / 86400000); } // a - b
  function isValidDate(y, m, d) {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100)) return false;
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }
  function endOfMonth(y, m) { return iso(y, m, new Date(Date.UTC(y, m, 0)).getUTCDate()); }
  function weekday(s) { return new Date(toUTC(s)).getUTCDay(); } // 0 = Sonntag
  function todayLocal(now = new Date()) { return iso(now.getFullYear(), now.getMonth() + 1, now.getDate()); }
  function formatDE(s) { if (!s) return ''; const [y, m, d] = s.split('-'); return `${d}.${m}.${y}`; }

  // Jahr ergänzen, wenn nur Tag+Monat aufgedruckt ist (LMIV Anhang X: < 3 Monate Haltbarkeit).
  // Regel: nächstes Vorkommen, toleriert bis 60 Tage in der Vergangenheit (bereits abgelaufene Ware).
  function inferYear(day, month, today) {
    const ty = Number(today.slice(0, 4));
    for (let y = ty - 1; y <= ty + 4; y++) {
      if (!isValidDate(y, month, day)) continue;
      const cand = iso(y, month, day);
      if (diffDays(cand, today) >= -60) return cand;
    }
    return isValidDate(ty, month, day) ? iso(ty, month, day) : null;
  }

  // ---------- Etikett-Text auswerten ----------
  function normalizeOcr(text) {
    let t = String(text || '').replace(/\r/g, '\n');
    // typische OCR-Verwechslungen nur innerhalb ziffernähnlicher Gruppen korrigieren
    // Leerzeichen statt Punkt zwischen Tag und Monat („05 12.26“)
    t = t.replace(/(?<![\d.])(\d{2}) (\d{2}\.\d{2,4})(?![\d])/g, '$1.$2');
    t = t.replace(/[0-9OoIlSZBDü|]{1,4}(?:[.,/\-][0-9OoIlSZBDü|]{1,4}){1,2}\.?/g, (g) =>
      /\d/.test(g) ? g.replace(/[OoDü]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5').replace(/Z/g, '2').replace(/B/g, '8')
        .replace(/,/g, (g.match(/[.,/\-]/g) || []).length >= 2 ? '.' : ',') : g);
    return t;
  }

  function detectDateType(text) {
    const t = text.toLowerCase().replace(/\s+/g, ' ');
    if (/zu\s?verbr|verbrauchen\s?bis|verbrauchsdat|verbr\.\s?bis/.test(t)) return 'use_by';
    if (/mindestens|mind\.|haltbar|mhd|best before|à consommer de préférence/.test(t)) return 'bbd';
    return null;
  }

  // Liefert Kandidaten in Lesereihenfolge.
  // Häufige Ziffern-Verwechslungen bei Punktmatrix-Druck (0 als 8/6/9 gelesen) – nur für sonst ungültige Felder
  function repairNum(str, ok) {
    if (ok(+str)) return { v: +str, fixed: false };
    for (let i = 0; i < str.length; i++) {
      if ('869'.includes(str[i])) { const t = str.slice(0, i) + '0' + str.slice(i + 1); if (ok(+t)) return { v: +t, fixed: true }; }
    }
    return null;
  }
  function findDates(text, today) {
    const ty0 = Number(today.slice(0, 4));
    const okYear = (y) => { const yy = y < 100 ? y + 2000 : y; return yy >= ty0 - 1 && yy <= ty0 + 6; };
    const out = [];
    const used = [];
    const mark = (i, len) => used.push([i, i + len]);
    const free = (i) => !used.some(([a, b]) => i >= a && i < b);
    let m;
    // TT.MM.JJJJ / TT.MM.JJ (Trenner . / -)
    const reFull = /(?<!\d)(\d{1,2})\s?[./-]\s?(\d{1,2})\s?[./-]\s?(\d{4}|\d{2})(?!\d)/g;
    while ((m = reFull.exec(text))) {
      const D = repairNum(m[1], (v) => v >= 1 && v <= 31), M = repairNum(m[2], (v) => v >= 1 && v <= 12), Y = repairNum(m[3], okYear);
      if (!D || !M || !Y) continue;
      const d = D.v, mo = M.v; let y = Y.v; if (y < 100) y += 2000;
      if (isValidDate(y, mo, d)) { out.push({ index: m.index, date: iso(y, mo, d), precision: 'day', raw: m[0], repaired: D.fixed || M.fixed || Y.fixed }); mark(m.index, m[0].length); }
    }
    // „Ende MM.JJJJ“ bzw. MM.JJJJ / MM/JJ ohne Tag  (3–18 Monate)
    // nur mit „Ende“ davor oder freistehend mit zweistelligem Monat (kein Rest eines Datums wie „-1-2027“)
    const reMonth = /(?<![\d.,\-\/:]\s?)(ende\s*)?(\d{1,2})\s?[./-]\s?(\d{4}|\d{2})(?![\d.])/gi;
    while ((m = reMonth.exec(text))) {
      if (!m[1] && m[2].length < 2) continue;
      if (!free(m.index + (m[1] ? m[1].length : 0))) continue;
      const M = repairNum(m[2], (v) => v >= 1 && v <= 12), Y = repairNum(m[3], okYear);
      if (M && Y) {
        let y = Y.v; if (y < 100) y += 2000;
        out.push({ index: m.index, date: endOfMonth(y, M.v), precision: 'month', raw: m[0].trim(), repaired: M.fixed || Y.fixed }); mark(m.index, m[0].length);
      }
    }
    // TT.MM. ohne Jahr (< 3 Monate)
    const reDayMonth = /(?<![\d.,])(\d{2})\s?\.\s?(\d{2})\s?\.?(?![\d])(?!\s*(?:%|g\b|kg|ml|l\b|cm|mm))/g;
    while ((m = reDayMonth.exec(text))) {
      if (!free(m.index)) continue;
      const D = repairNum(m[1], (v) => v >= 1 && v <= 31), M = repairNum(m[2], (v) => v >= 1 && v <= 12);
      const date = D && M ? inferYear(D.v, M.v, today) : null;
      if (date) { out.push({ index: m.index, date, precision: 'day', yearInferred: true, raw: m[0], repaired: D.fixed || M.fixed }); mark(m.index, m[0].length); }
    }
    // nur Jahr (> 18 Monate) – nur zusammen mit Schlüsselwort
    const reYear = /(?:ende|bis)[\s:.]*(20\d{2})(?!\d)/gi;
    while ((m = reYear.exec(text))) {
      if (!free(m.index)) continue;
      out.push({ index: m.index, date: iso(+m[1], 12, 31), precision: 'year', raw: m[0] });
    }
    return out.sort((a, b) => a.index - b.index);
  }

  function findOpenedDays(text) {
    const t = text.toLowerCase().replace(/\s+/g, ' ');
    const m = t.match(/(?:nach dem )?(?:öffnen|offnen|anbruch)[^0-9]{0,40}?(\d{1,2})\s*(?:tag|tg)/);
    return m ? +m[1] : null;
  }

  /** Wertet OCR-Text eines Etiketts aus. */
  function parseLabelText(text, today) {
    const norm = normalizeOcr(text);
    const dateType = detectDateType(norm);
    const all = findDates(norm, today);
    // Datum möglichst nahe hinter dem Schlüsselwort bevorzugen
    let chosen = all[0] || null;
    if (dateType && all.length > 1) {
      const kw = norm.toLowerCase().search(dateType === 'use_by' ? /verbr/ : /mind|haltbar|mhd/);
      const after = all.filter((c) => c.index >= kw);
      if (kw >= 0 && after.length) chosen = after[0];
    }
    const openedDays = findOpenedDays(norm);
    let confidence = 'none';
    if (chosen) confidence = dateType ? 'high' : 'medium';
    return {
      date: chosen ? chosen.date : null,
      precision: chosen ? chosen.precision : null,
      yearInferred: !!(chosen && chosen.yearInferred),
      dateType, openedDays, confidence,
      candidates: all.map((c) => c.date),
      repaired: !!(chosen && chosen.repaired),
      candidateInfo: all.map((c) => ({ date: c.date, repaired: !!c.repaired })),
      raw: chosen ? chosen.raw : null,
    };
  }

  // ---------- Fristen ----------
  /** Maßgebliche Frist eines Eintrags und welche Regel sie bestimmt. */
  function deadline(item) {
    if (item.kind === 'rest') return { date: addDays(item.createdAt, REST_DAYS), rule: 'rest' };
    let d = item.date, rule = item.dateType === 'use_by' ? 'use_by' : 'bbd';
    if (item.opened && item.opened.days) {
      const od = addDays(item.opened.at, item.opened.days);
      if (!d || diffDays(od, d) < 0) { d = od; rule = 'opened'; }
    }
    return { date: d, rule };
  }

  /** Fälligkeitsstatus für einen Tag. */
  function status(item, today, settings = {}) {
    const { date, rule } = deadline(item);
    if (!date) return { level: 'none', rule, date, daysLeft: null };
    const daysLeft = diffDays(date, today);
    const strict = rule === 'use_by' || rule === 'rest' || rule === 'opened';
    const lead = rule === 'bbd' ? (settings.bbdLeadDays ?? BBD_LEAD_DAYS_DEFAULT) : USE_BY_LEAD_DAYS;
    let level = 'ok';
    if (daysLeft < 0) level = strict ? 'expired' : 'check';
    else if (daysLeft <= lead) level = 'soon';
    return { level, rule, date, daysLeft, strict };
  }

  const MESSAGES = {
    soon: { use_by: 'Heute oder morgen verbrauchen', bbd: 'Bald essen', rest: 'Rest heute oder morgen essen', opened: 'Angebrochen – bald verbrauchen' },
    expired: { use_by: 'Verbrauchsdatum abgelaufen – bitte nicht mehr essen', rest: 'Rest älter als 2 Tage – bitte nicht mehr essen', opened: 'Frist nach dem Öffnen abgelaufen – bitte nicht mehr essen' },
    check: { bbd: 'MHD vorbei – prüfen statt wegwerfen: anschauen, riechen, probieren' },
  };
  function message(st) {
    if (st.level === 'ok' || st.level === 'none') return null;
    return (MESSAGES[st.level] || {})[st.rule] || null;
  }

  /** Alle heute fälligen Erinnerungen (Benachrichtigungs-Simulation). */
  function dueReminders(items, today, settings = {}) {
    const res = [];
    for (const it of items) {
      if (it.qty <= 0) continue;
      if (it.snoozedUntil && diffDays(it.snoozedUntil, today) > 0) continue;
      const st = status(it, today, settings);
      const msg = message(st);
      if (msg) res.push({ id: it.id, kind: st.level, rule: st.rule, text: msg, date: st.date, daysLeft: st.daysLeft, showCheckLink: st.level === 'check' });
      // frühere Erinnerung bei größeren Mengen
      if (it.early && st.level === 'ok' && st.date) {
        if (it.early === 'week_before' && st.daysLeft === 7) res.push({ id: it.id, kind: 'early', rule: st.rule, text: `Noch ${it.qty} Stück – läuft in 7 Tagen ab`, date: st.date, daysLeft: 7 });
        if (it.early === 'weekly' && diffDays(today, it.createdAt) > 0 && diffDays(today, it.createdAt) % 7 === 0) res.push({ id: it.id, kind: 'early', rule: st.rule, text: `Wöchentlicher Hinweis: noch ${it.qty} Stück da`, date: st.date, daysLeft: st.daysLeft });
      }
    }
    const order = { expired: 0, soon: 1, check: 2, early: 3 };
    return res.sort((a, b) => (order[a.kind] - order[b.kind]) || ((a.daysLeft ?? 99) - (b.daysLeft ?? 99)));
  }

  function needsEarlyPrompt(qty) { return qty >= EARLY_PROMPT_MIN_QTY; }

  function weeklyOverview(items, today, settings = {}) {
    const active = items.filter((i) => i.qty > 0);
    const soon = active
      .map((i) => ({ item: i, st: status(i, today, settings) }))
      .filter((x) => x.st.date && x.st.daysLeft <= OVERVIEW_HORIZON_DAYS)
      .sort((a, b) => a.st.daysLeft - b.st.daysLeft);
    const isDue = settings.weeklyDay !== null && settings.weeklyDay !== undefined && weekday(today) === Number(settings.weeklyDay);
    return { isDue, totalItems: active.length, totalUnits: active.reduce((s, i) => s + i.qty, 0), soon };
  }

  // ---------- Aktionen ----------
  function normName(n) { return String(n || '').trim().toLowerCase().replace(/\s+/g, ' '); }

  /** Verbrauch/Wegwerfen: gibt neues Item und Ereignis zurück (unveränderlich). */
  function consume(item, n, outcome, today) {
    const k = Math.max(0, Math.min(n === 'all' ? item.qty : n, item.qty));
    const next = { ...item, qty: item.qty - k };
    const st = status(item, today);
    // „Gerettet“ = nach Ablauf des MHD noch gegessen (nicht: jeder normale Verbrauch)
    const rescued = outcome === 'eaten' && st.rule === 'bbd' && st.daysLeft != null && st.daysLeft < 0;
    const ev = {
      type: outcome, // 'eaten' | 'discarded'
      name: item.name || '', key: normName(item.name), qty: k, date: today,
      wasOpened: !!item.opened,
      daysAfterOpen: item.opened ? diffDays(today, item.opened.at) : null,
      rule: st.rule,
      rescued, daysPastBbd: rescued ? -st.daysLeft : null,
    };
    return { item: next, event: k > 0 ? ev : null };
  }

  function markOpened(item, today, days) {
    return { ...item, opened: { at: today, days: days || null } };
  }

  function snooze(item, today) { return { ...item, snoozedUntil: addDays(today, 1) }; }

  // ---------- Lernen aus dem Verhalten (nur lokal) ----------
  function insights(events) {
    const by = {};
    for (const e of events) {
      if (!e.key) continue;
      const b = (by[e.key] ||= { name: e.name, eaten: 0, discarded: 0, discardedOpened: [], events: 0 });
      b.events++;
      if (e.type === 'eaten') b.eaten += e.qty; else b.discarded += e.qty;
      if (e.type === 'discarded' && e.wasOpened && e.daysAfterOpen != null) b.discardedOpened.push(e.daysAfterOpen);
    }
    const out = [];
    for (const [key, b] of Object.entries(by)) {
      const total = b.eaten + b.discarded;
      if (b.discarded >= 2 && b.discarded / total >= 0.5) {
        if (b.discardedOpened.length >= 2) {
          const avg = Math.round(b.discardedOpened.reduce((s, x) => s + x, 0) / b.discardedOpened.length);
          out.push({ key, name: b.name, type: 'smaller_pack', text: `${b.name}: ${b.discardedOpened.length}× angebrochen weggeworfen (${avg === 0 ? 'noch am selben Tag' : `im Schnitt nach ${avg} ${avg === 1 ? 'Tag' : 'Tagen'}`}). Kleinere Packung kaufen oder früher erinnern?`, avgDays: avg });
        } else {
          out.push({ key, name: b.name, type: 'earlier', text: `${b.name}: ${b.discarded} von ${total} weggeworfen. Früher erinnern?` });
        }
      }
    }
    return out;
  }

  function stats(events) {
    let eaten = 0, discarded = 0, rescued = 0;
    for (const e of events) {
      if (e.type === 'eaten') { eaten += e.qty; if (e.rescued) rescued += e.qty; } else discarded += e.qty;
    }
    const total = eaten + discarded;
    // Wegwerfquote: Anteil weggeworfener Stücke an allem, was erledigt wurde
    return { eaten, rescued, discarded, discardRate: total ? Math.round((discarded / total) * 100) : null };
  }

  return {
    REST_DAYS, USE_BY_LEAD_DAYS, BBD_LEAD_DAYS_DEFAULT, EARLY_PROMPT_MIN_QTY, OVERVIEW_HORIZON_DAYS,
    iso, addDays, diffDays, endOfMonth, weekday, todayLocal, formatDE, isValidDate, inferYear,
    normalizeOcr, detectDateType, findDates, findOpenedDays, parseLabelText,
    deadline, status, message, dueReminders, needsEarlyPrompt, weeklyOverview,
    normName, consume, markOpened, snooze, insights, stats,
  };
});
