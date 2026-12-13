// Zápis ligového zápasu: pravidla legu 501 s double out, průměry a křížky. Bez závislosti na Firebase.
//
// Datový model legu (obyčejný objekt, ukládá se do Firestore):
//   { starter: "our"|"opp", visits: [...], cur: [...], winner: null|"our"|"opp", end: null|"checkout"|"bull" }
// visit (jedno kolo = nejvýš 3 šipky jednoho hráče):
//   { by: "our"|"opp", darts?: [{n,m}], score, rem, used, bust?, out?, beton? }
//   beton (jen naše kolo): počet betonů v kole, nebo null = čeká se na odpověď, jestli to bylo zavírání.
//   bdef = betony, které se počítají tak či tak, bmaybe = betony navíc, pokud to nebylo zavírání.
//   score = body za kolo (u přehozeného kola 0), rem = kolik zbývá po kole, used = počet hozených šipek.
// Naše šipky se zapisují jednotlivě, u soupeře se zadává jen to, kolik mu zbývá, a body za kolo se dopočítají.

export const START = 501;
export const MAX_ROUNDS = 15;
// Betony (každý stojí BETON_FINE korun), mimo zavírání:
//   1 beton za kolo (3 šipky) s méně než 20 body,
//   1 beton za každou šipku vedle,
//   1 beton za nezavřený leg (hod na středy).
// Obojí se sčítá: kolo vedle, 8, 8 jsou 2 betony (pod 20 a jedno vedle).
export const BETON_LIMIT = 20;
export const BETON_FINE = 5;

// 3 šipkami nejdou hodit tyto součty
const IMPOSSIBLE_SCORES = new Set([163, 166, 169, 172, 173, 175, 176, 178, 179]);
// ze zbytku 159, 162, 163, 165, 166, 168 a 169 se třemi šipkami zavřít nedá
const BOGEY = new Set([159, 162, 163, 165, 166, 168, 169]);

export const MISS = { n: 0, m: 1 };
export const BULL = { n: 25, m: 1 };
export const BULLSEYE = { n: 25, m: 2 };

export const other = (s) => (s === "our" ? "opp" : "our");
export const dartValue = (d) => d.n * d.m;
export function dartLabel(d) {
  if (!d.n) return "0";
  if (d.n === 25) return d.m === 2 ? "50" : "25";
  return (d.m === 3 ? "T" : d.m === 2 ? "D" : "") + d.n;
}
export const canFinish = (r) => r >= 2 && r <= 170 && !BOGEY.has(r);

// Jde zbytek zavřít nejvýš n šipkami? (poslední šipka double nebo střed)
const FINISHERS = new Set([...Array.from({ length: 20 }, (_, i) => 2 * (i + 1)), 50]);
const ALL_DARTS = (() => {
  const v = new Set([0, 25, 50]);
  for (let n = 1; n <= 20; n++) { v.add(n); v.add(2 * n); v.add(3 * n); }
  return [...v];
})();
const FIN = (() => {
  const f1 = new Set(FINISHERS);
  const f2 = new Set(f1);
  for (const a of ALL_DARTS) for (const d of FINISHERS) f2.add(a + d);
  const f3 = new Set(f2);
  for (const a of ALL_DARTS) for (const r of f2) f3.add(a + r);
  return [null, f1, f2, f3];
})();
export const canFinishWith = (r, n) => n >= 1 && FIN[Math.min(n, 3)].has(r);

// Betony za normální kolo. def = jisté, maybe = jen pokud to nebylo zavírání.
export function betonsOfVisit(remBefore, darts, total) {
  let def = 0, maybe = 0;
  let r = remBefore;
  darts.forEach((d, i) => {
    if (d.n === 0) { if (canFinishWith(r, 3 - i)) maybe++; else def++; }
    r -= d.n * d.m;
  });
  if (total < BETON_LIMIT) { if (canFinishWith(remBefore, 3)) maybe++; else def++; }
  return { def, maybe };
}
export const visitBetons = (v) => (typeof v.beton === "number" ? v.beton : v.beton === true ? 1 : 0);

const clone = (x) => JSON.parse(JSON.stringify(x));

export function newLeg(starter) {
  return { starter, visits: [], cur: [], winner: null, end: null };
}

export function remaining(leg, side) {
  for (let i = leg.visits.length - 1; i >= 0; i--) if (leg.visits[i].by === side) return leg.visits[i].rem;
  return START;
}
// Kdo je na tahu. Kola se střídají od hráče, který leg začal.
export function turnOf(leg) {
  if (leg.winner) return null;
  return leg.visits.length % 2 === 0 ? leg.starter : other(leg.starter);
}
export const needsBull = (leg) => !leg.winner && leg.visits.length >= 2 * MAX_ROUNDS;
export const curTotal = (leg) => leg.cur.reduce((s, d) => s + dartValue(d), 0);
export const curRemaining = (leg) => remaining(leg, "our") - curTotal(leg);

// Naše šipka. Vrací nový leg (původní se nemění).
export function addDart(leg, dart) {
  if (leg.winner || turnOf(leg) !== "our" || needsBull(leg)) return leg;
  const L = clone(leg);
  const before = remaining(L, "our");
  const cur = [...L.cur, { n: dart.n, m: dart.m }];
  const total = cur.reduce((s, d) => s + dartValue(d), 0);
  const after = before - total;
  const bust = after < 0 || after === 1 || (after === 0 && dart.m !== 2);
  if (bust) {
    // přehozeno: kolo se nepočítá a zbytek zůstává, počítáme všechny tři šipky
    L.visits.push({ by: "our", darts: cur, score: 0, rem: before, used: 3, bust: true, beton: 0 });
    L.cur = [];
  } else if (after === 0) {
    L.visits.push({ by: "our", darts: cur, score: before, rem: 0, used: cur.length, out: true, beton: 0 });
    L.cur = [];
    L.winner = "our";
    L.end = "checkout";
  } else if (cur.length === 3) {
    // betony: jisté se počítají hned, ty, které by neplatily při zavírání, rozhodne odpověď (beton = null)
    const { def, maybe } = betonsOfVisit(before, cur, total);
    const visit = { by: "our", darts: cur, score: total, rem: after, used: 3, beton: maybe ? null : def };
    if (maybe) { visit.bdef = def; visit.bmaybe = maybe; }
    L.visits.push(visit);
    L.cur = [];
  } else {
    L.cur = cur;
  }
  return L;
}

// Kolo, u kterého se čeká na odpověď „bylo to zavírání?“. Vrací ho jen těsně po našem kole.
export function pendingBeton(leg) {
  const last = leg.visits[leg.visits.length - 1];
  return last && last.by === "our" && last.beton === null && !leg.winner ? last : null;
}
export function answerBeton(leg, isBeton) {
  if (!pendingBeton(leg)) return leg;
  const L = clone(leg);
  const v = L.visits[L.visits.length - 1];
  v.beton = (v.bdef || 0) + (isBeton ? v.bmaybe || 0 : 0);
  return L;
}

// Kontrola zadaného zbytku soupeře. Vrací { ok, score } nebo { ok:false, error }.
export function checkOpp(leg, rem) {
  if (leg.winner || turnOf(leg) !== "opp" || needsBull(leg) || pendingBeton(leg)) return { ok: false, error: "Teď nehraje soupeř." };
  const prev = remaining(leg, "opp");
  if (!Number.isInteger(rem) || rem < 0) return { ok: false, error: "Zadej, kolik soupeři zbývá." };
  if (rem > prev) return { ok: false, error: `Soupeři zbývalo ${prev}, víc být nemůže.` };
  if (rem === 1) return { ok: false, error: "Zbytek 1 nejde (double out)." };
  const score = prev - rem;
  if (score > 180 || IMPOSSIBLE_SCORES.has(score)) return { ok: false, error: `Hod ${score} se třemi šipkami nedá hodit.` };
  if (rem === 0 && !canFinish(prev)) return { ok: false, error: `Ze zbytku ${prev} se zavřít nedá.` };
  return { ok: true, score, prev };
}

// Kolo soupeře: zadáváme, kolik mu zbývá. used = počet šipek, jen když zavřel.
export function addOpp(leg, rem, used = 3) {
  const chk = checkEntry(leg, "opp", rem);
  if (!chk.ok) return leg;
  const L = clone(leg);
  const out = rem === 0;
  L.visits.push({ by: "opp", score: chk.score, rem, used: out ? Math.min(3, Math.max(1, used)) : 3, ...(out ? { out: true } : {}) });
  if (out) { L.winner = "opp"; L.end = "checkout"; }
  return L;
}

// Rozhodnutí legu mimo hru (hod na střed po 15. kole, oprava).
export function endLeg(leg, winner, end = "bull") {
  if (leg.winner) return leg;
  const L = clone(leg);
  L.cur = [];
  L.winner = winner;
  L.end = end;
  return L;
}

// Vrátit poslední krok: šipku, nebo celé kolo soupeře.
export function undo(leg) {
  const L = clone(leg);
  if (L.cur.length) { L.cur.pop(); return L; }
  if (!L.visits.length) return L;
  const last = L.visits.pop();
  L.winner = null;
  L.end = null;
  if (last.by === "our" && last.darts) {
    L.cur = last.darts.slice(0, -1);
  }
  return L;
}
// Leg bez jediného kroku (jen vybraný začínající) lze celý zrušit.
export const isEmptyLeg = (leg) => !leg.visits.length && !leg.cur.length && !leg.winner;

/* ---------- statistiky ---------- */

export function crossOf(score) {
  return score >= 170 ? 3 : score >= 133 ? 2 : score >= 95 ? 1 : 0;
}

export function sideStats(legs, side) {
  const s = { points: 0, darts: 0, visits: 0, avg: 0, c95: 0, c133: 0, c170: 0, n180: 0, highest: 0, highOut: 0, legsWon: 0, bestLeg: null, beton: 0, betonLegs: 0, betonTotal: 0, fine: 0 };
  for (const leg of legs) {
    let legDarts = 0;
    for (const v of leg.visits) {
      if (v.by !== side) continue;
      s.points += v.score; s.darts += v.used; s.visits++; legDarts += v.used;
      if (v.score > s.highest) s.highest = v.score;
      if (v.score === 180) s.n180++;
      const c = crossOf(v.score);
      if (c === 1) s.c95++; else if (c === 2) s.c133++; else if (c === 3) s.c170++;
      if (v.out && v.score > s.highOut) s.highOut = v.score;
      if (side === "our") s.beton += visitBetons(v);
    }
    // za každý nezavřený leg (hod na středy) dostává náš hráč jeden beton navíc
    if (side === "our" && leg.end === "bull") s.betonLegs++;
    if (leg.winner === side) {
      s.legsWon++;
      if (s.bestLeg === null || legDarts < s.bestLeg) s.bestLeg = legDarts;
    }
  }
  s.avg = s.darts ? (s.points / s.darts) * 3 : 0;
  s.betonTotal = s.beton + s.betonLegs;
  s.fine = s.betonTotal * BETON_FINE;
  return s;
}

export function tally(legs) {
  return { our: legs.filter((l) => l.winner === "our").length, opp: legs.filter((l) => l.winner === "opp").length };
}
export function matchState(m) {
  const t = tally(m.legs || []);
  const need = m.legsToWin || 1;
  const decided = t.our >= need || t.opp >= need;
  return { ...t, need, decided, winner: decided ? (t.our > t.opp ? "our" : "opp") : null };
}

// Souhrn kola: kolik zápasů vyhráli naši a kolik soupeř. Týmovka a kriket se počítají také.
export function roundSummary(matches) {
  let ourWins = 0, oppWins = 0, played = 0;
  for (const m of matches) {
    if (m.status !== "done") continue;
    played++;
    const r = m.result || { our: 0, opp: 0 };
    if (r.our > r.opp) ourWins++; else if (r.opp > r.our) oppWins++;
  }
  return { ourWins, oppWins, played };
}

// Statistika jedné strany v zápase včetně ručních oprav křížků (m.adj = { our: {c95,c133,c170}, opp: {...} }).
export function matchSide(m, side) {
  const st = sideStats(m.legs || [], side);
  const a = m.adj && m.adj[side];
  if (a) for (const k of ["c95", "c133", "c170"]) st[k] = Math.max(0, st[k] + (Number.isInteger(a[k]) ? a[k] : 0));
  return st;
}

// Legy celého kola: jednotlivci podle zapsaných legů, týmovka a kriket podle výsledku.
export function roundLegs(matches) {
  const z = () => ({ our: 0, opp: 0 });
  const out = { our: 0, opp: 0, single: z(), team501: z(), cricket: z() };
  for (const m of matches) {
    let a;
    if (m.kind === "single") { if (!(m.legs || []).length) continue; a = tally(m.legs); }
    else if (m.kind === "team501" || m.kind === "cricket") { a = { our: m.result?.our || 0, opp: m.result?.opp || 0 }; }
    else continue;
    out[m.kind].our += a.our; out[m.kind].opp += a.opp;
    out.our += a.our; out.opp += a.opp;
  }
  return out;
}

// Součty našich hráčů přes všechny jejich zápasy v kole.
export function playerTotals(matches) {
  const map = new Map();
  for (const m of matches) {
    if (m.kind !== "single" || !(m.legs || []).length) continue;
    if (!map.has(m.ourId)) map.set(m.ourId, { id: m.ourId, name: m.ourName, matches: 0, won: 0, lost: 0, legsW: 0, legsL: 0, points: 0, darts: 0, c95: 0, c133: 0, c170: 0, n180: 0, beton: 0 });
    const p = map.get(m.ourId);
    const st = matchSide(m, "our");
    const t = tally(m.legs);
    p.matches++; p.legsW += t.our; p.legsL += t.opp;
    p.points += st.points; p.darts += st.darts;
    p.c95 += st.c95; p.c133 += st.c133; p.c170 += st.c170; p.n180 += st.n180; p.beton += st.betonTotal;
    if (m.status === "done") { if ((m.result?.our ?? 0) > (m.result?.opp ?? 0)) p.won++; else if ((m.result?.opp ?? 0) > (m.result?.our ?? 0)) p.lost++; }
  }
  return [...map.values()].map((p) => ({ ...p, avg: p.darts ? (p.points / p.darts) * 3 : 0, fine: p.beton * BETON_FINE }))
    .sort((a, b) => a.name.localeCompare(b.name, "cs"));
}

/* ---------- výsledek kola, soupeři a součty přes všechna kola ---------- */

export const ROUND_MATCHES = 18;

// Jak kolo dopadlo. Kolo je rozhodnuté, když se odehrálo všech 18 zápasů, nebo když jedna strana vyhrála
// aspoň 10 (víc než polovinu, soupeř už to nemůže dohnat). Jinak se ještě hraje (vrací null).
export function roundOutcome(r) {
  const w = r?.ourWins || 0;
  const l = r?.oppWins || 0;
  if ((r?.played || 0) >= ROUND_MATCHES) return w > l ? "win" : l > w ? "loss" : "draw";
  if (w >= ROUND_MATCHES / 2 + 1) return "win";
  if (l >= ROUND_MATCHES / 2 + 1) return "loss";
  return null;
}

// Hráči soupeře: u soupeře sledujeme jen výsledky a křížky.
export function opponentTotals(matches) {
  const map = new Map();
  for (const m of matches) {
    if (m.kind !== "single" || !(m.legs || []).length) continue;
    if (!map.has(m.oppId)) map.set(m.oppId, { id: m.oppId, name: m.oppName, matches: 0, won: 0, lost: 0, legsW: 0, legsL: 0, c95: 0, c133: 0, c170: 0 });
    const p = map.get(m.oppId);
    const st = matchSide(m, "opp");
    const t = tally(m.legs);
    p.matches++; p.legsW += t.opp; p.legsL += t.our;
    p.c95 += st.c95; p.c133 += st.c133; p.c170 += st.c170;
    if (m.status === "done") {
      const r = m.result || { our: 0, opp: 0 };
      if (r.opp > r.our) p.won++; else if (r.our > r.opp) p.lost++;
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "cs", { numeric: true }));
}

// Součty celého týmu (naši hráči i soupeři) z libovolného seznamu zápasů.
export function teamTotals(matches) {
  const ours = playerTotals(matches);
  const sum = (arr, k) => arr.reduce((s, p) => s + p[k], 0);
  const points = sum(ours, "points");
  const darts = sum(ours, "darts");
  const opp = opponentTotals(matches);
  return {
    played: sum(ours, "matches"), won: sum(ours, "won"), lost: sum(ours, "lost"),
    legsW: sum(ours, "legsW"), legsL: sum(ours, "legsL"),
    avg: darts ? (points / darts) * 3 : 0,
    c95: sum(ours, "c95"), c133: sum(ours, "c133"), c170: sum(ours, "c170"), n180: sum(ours, "n180"),
    beton: sum(ours, "beton"), fine: sum(ours, "fine"),
    opp: { won: sum(opp, "won"), lost: sum(opp, "lost"), legsW: sum(opp, "legsW"), legsL: sum(opp, "legsL"), c95: sum(opp, "c95"), c133: sum(opp, "c133"), c170: sum(opp, "c170") }
  };
}

/* ---------- zápis našeho hráče stejně jako soupeře: jen kolik zbývá ---------- */

export const MAX_VISIT_BETON = 4; // v jednom kole nejvýš 3x vedle a kolo pod 20

// Kontrola zadaného zbytku pro libovolnou stranu (naši i soupeře).
export function checkEntry(leg, side, rem) {
  if (leg.winner || turnOf(leg) !== side || needsBull(leg)) return { ok: false, error: "Teď nehraje tenhle hráč." };
  const prev = remaining(leg, side);
  if (!Number.isInteger(rem) || rem < 0) return { ok: false, error: "Zadej, kolik zbývá." };
  if (rem > prev) return { ok: false, error: `Zbývalo ${prev}, víc být nemůže.` };
  if (rem === 1) return { ok: false, error: "Zbytek 1 nejde (double out)." };
  const score = prev - rem;
  if (score > 180 || IMPOSSIBLE_SCORES.has(score)) return { ok: false, error: `Hod ${score} se třemi šipkami nedá hodit.` };
  if (rem === 0 && !canFinish(prev)) return { ok: false, error: `Ze zbytku ${prev} se zavřít nedá.` };
  return { ok: true, score, prev };
}

// Beton za kolo pod 20 bodů, který se započítá sám. Když mohl hráč zavírat (zbývalo hodit se dalo na 3 šipky),
// neví se, jestli šlo o pokus o zavření, takže se nepočítá a rozhodne zapisovatel.
export function autoBeton(remBefore, score) {
  if (score >= BETON_LIMIT) return 0;
  return canFinishWith(remBefore, 3) ? 0 : 1;
}

// Kolo našeho hráče zadané jako zbytek. Šipky se nezapisují. used = šipek na zavření (jinak 3),
// beton = počet betonů v kole, který zadal zapisovatel ručně (při zavření se nepočítá).
export function addOur(leg, rem, used = 3, beton = 0) {
  const chk = checkEntry(leg, "our", rem);
  if (!chk.ok) return leg;
  const L = clone(leg);
  L.cur = []; // zbytek po dřívějším zápisu šipek se zahodí
  const out = rem === 0;
  const manual = Number.isInteger(beton) ? Math.min(MAX_VISIT_BETON, Math.max(0, beton)) : 0;
  // kolo pod 20 bodů je beton samo od sebe, pokud to nebyl pokus o zavření (to se z hodu poznat nedá)
  const auto = autoBeton(remaining(leg, "our"), chk.score) ;
  const b = Math.max(manual, auto);
  L.visits.push({
    by: "our", score: chk.score, rem,
    used: out ? Math.min(3, Math.max(1, Number.isInteger(used) ? used : 3)) : 3,
    beton: out ? 0 : b,
    ...(out ? { out: true } : {})
  });
  if (out) { L.winner = "our"; L.end = "checkout"; }
  return L;
}

// Vrátit poslední kolo (našeho hráče i soupeře) a vyčistit případné rozepsané šipky ze starého zápisu.
export function undoVisit(leg) {
  const L = clone(leg);
  L.cur = [];
  if (L.visits.length) {
    L.visits.pop();
    L.winner = null;
    L.end = null;
  }
  return L;
}

/* ---------- pevný rozpis jednotlivců z ligového zápisového archu ---------- */

// Číslo zápasu -> [pozice domácího D, pozice hostů H]. Každý z 4 domácích hraje s každým ze 4 hostů právě jednou.
// Zápasy 9 (týmovka) a 10 (kriket) v rozpisu nejsou, tam se dvojice losují.
export const SLOT_PAIRS = {
  1: [1, 3], 2: [2, 4], 3: [3, 1], 4: [4, 2], 5: [1, 4], 6: [2, 3], 7: [3, 2], 8: [4, 1],
  11: [1, 2], 12: [2, 1], 13: [3, 4], 14: [4, 3], 15: [1, 1], 16: [2, 2], 17: [3, 3], 18: [4, 4]
};

// Dvojice zápasu tak, jak je na archu, třeba D1–H3. U týmovky a kriketu prázdné.
export const slotPairText = (slot) => (SLOT_PAIRS[slot] ? `D${SLOT_PAIRS[slot][0]}–H${SLOT_PAIRS[slot][1]}` : "");

// Pozice soupeře v zápase (1 až 4). Doma jsme D a soupeř je H, venku jsme H a soupeř je D.
// Když se neví, jestli hrajeme doma, nebo je to týmovka, vrací null.
export function opponentPosition(slot, home) {
  const p = SLOT_PAIRS[slot];
  if (!p || typeof home !== "boolean") return null;
  return home ? p[1] : p[0];
}

// Pozice našeho hráče v zápase (1 až 4). Doma jsme D, venku jsme H.
export function ourPosition(slot, home) {
  const p = SLOT_PAIRS[slot];
  if (!p || typeof home !== "boolean") return null;
  return home ? p[0] : p[1];
}

// Sestava podle archu vždy o čtyřech pozicích, prázdná pozice je "".
export const padLineup = (list) => [0, 1, 2, 3].map((i) => (Array.isArray(list) && typeof list[i] === "string" ? list[i] : ""));

// Přesune hráče na pozici. Je-li už na jiné pozici, obě se prohodí, takže nikdo není na dvou místech.
export function setLineupPosition(list, index, id) {
  const l = padLineup(list);
  if (index < 0 || index > 3) return l;
  const prev = l[index];
  if (id) {
    const at = l.indexOf(id);
    if (at >= 0 && at !== index) l[at] = prev;
  }
  l[index] = id || "";
  return l;
}

/* ---------- oprava omylem zadaného vítěze legu ---------- */

// Změní, kdo leg vyhrál, a všechny zapsané hody zůstanou. Zavírací kolo původního vítěze se zahodí,
// protože se ve skutečnosti nestalo (jinak by se zkreslil jeho průměr). Středy zůstávají středy.
export function setLegWinner(leg, who) {
  if (!leg.winner || leg.winner === who) return leg;
  const L = clone(leg);
  L.cur = [];
  const last = L.visits[L.visits.length - 1];
  if (last?.out && last.by === leg.winner) L.visits.pop();
  L.winner = who;
  if (L.end !== "bull") L.end = "checkout";
  return L;
}

// Jakmile je zápas rozhodnutý, prázdné legy za rozhodujícím legem už nemají smysl (třeba rozehraný třetí leg).
// Legy se zapsanými hody se nikdy nemažou.
export function trimAfterDecision(legs, legsToWin) {
  let our = 0;
  let opp = 0;
  for (let i = 0; i < legs.length; i++) {
    if (legs[i].winner === "our") our++; else if (legs[i].winner === "opp") opp++;
    if (our >= legsToWin || opp >= legsToWin) {
      return legs.filter((l, j) => j <= i || l.winner || l.visits.length || (l.cur && l.cur.length));
    }
  }
  return legs;
}
