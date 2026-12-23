// CBB model dashboard. Reads data.json (written each morning by cbb_model.py).
const WIN = 1, LOSS = -1.1;                      // -110 pricing: risk 1.1 to win 1
const TIERS = ["STRONG", "MEDIUM", "LEAN"];

// ---------- pure logic (also used by tests) ----------
function iso(d) { return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`; }

function filterGames(games, f) {
  const t = (f.team || "").toLowerCase();
  return games.filter(g => {
    const d = iso(g.date);
    if (f.from && d < f.from) return false;
    if (f.to && d > f.to) return false;
    if (f.status === "Upcoming" && g.final) return false;
    if (f.status === "Final" && !g.final) return false;
    if (t && !(g.home.toLowerCase().includes(t) || g.away.toLowerCase().includes(t))) return false;
    if (f.conf && g.hc !== f.conf && g.ac !== f.conf) return false;
    if (f.flagged && !g.st && !g.tt) return false;
    if (f.tier && g.st !== f.tier && g.tt !== f.tier) return false;
    if (f.rule && !rulesFor(g, f.rulesStart || "20261223").includes(f.rule)) return false;
    return true;
  });
}

function tierRecord(games) {
  const rows = [];
  for (const [kind, tk, rk] of [["Spread", "st", "sr"], ["Total", "tt", "tr"]]) {
    for (const tier of TIERS) {
      const r = games.filter(g => g[tk] === tier && g[rk]);
      const w = r.filter(g => g[rk] === "W").length, l = r.filter(g => g[rk] === "L").length;
      const p = r.length - w - l;
      rows.push({ kind, tier, w, l, p, pct: w + l ? 100 * w / (w + l) : null,
                  units: w * WIN + l * LOSS });
    }
  }
  return rows;
}

function accuracy(games, sameGames) {
  let f = games.filter(g => g.final && g.hp != null);
  if (sameGames) f = f.filter(g => g.ps != null && g.tvs != null && g.vs != null);
  return [["Our model", "ps", "pt"], ["Torvik", "tvs", "tvt"], ["Vegas", "vs", "vt"]].map(([label, s, t]) => {
    const sp = f.filter(g => g[s] != null).map(g => Math.abs(g.hp - g.ap + g[s]));
    const tt = f.filter(g => g[t] != null).map(g => Math.abs(g.hp + g.ap - g[t]));
    const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
    return { label, n: sp.length, spread: avg(sp), total: avg(tt) };
  });
}

function unitsOverTime(games) {
  // cumulative units by date, one series per bet type + tier
  const dates = [...new Set(games.filter(g => g.sr || g.tr).map(g => g.date))].sort();
  const series = {};
  for (const [kind, tk, rk] of [["Spread", "st", "sr"], ["Total", "tt", "tr"]])
    for (const tier of TIERS) {
      let run = 0;
      series[`${kind} ${tier}`] = dates.map(d => {
        for (const g of games) if (g.date === d && g[tk] === tier && g[rk])
          run += g[rk] === "W" ? WIN : g[rk] === "L" ? LOSS : 0;
        return run;
      });
    }
  return { dates, series };
}

// Candidate rules (decided Dec 22, 2026; tracked only on games from RULES_START on)
const RULES = [
  { id: "A", name: "Total LEAN", desc: "Every total pick with a 3-5 point edge vs Vegas", kind: "tr",
    test: g => g.tt === "LEAN" },
  { id: "B", name: "Spread MEDIUM", desc: "Every spread pick with a 4-6 point edge vs Vegas", kind: "sr",
    test: g => g.st === "MEDIUM" },
  { id: "C", name: "Spread underdog 2-6", desc: "Spread picks with a 2-6 point edge where the model takes the underdog", kind: "sr",
    test: g => (g.st === "LEAN" || g.st === "MEDIUM") && g.vs != null &&
               ((g.sp === g.home && g.vs > 0) || (g.sp === g.away && g.vs < 0)) },
];
const RULE_TARGET = 150;                         // picks before judging a rule
function rulesFor(g, start) { return g.date >= start ? RULES.filter(r => r.test(g)).map(r => r.id) : []; }
function ruleRecord(games, start) {
  return RULES.map(r => {
    const picks = games.filter(g => g.date >= start && r.test(g));
    const done = picks.filter(g => g[r.kind]);
    const w = done.filter(g => g[r.kind] === "W").length, l = done.filter(g => g[r.kind] === "L").length;
    return { ...r, open: picks.length - done.length, w, l, p: done.length - w - l,
             pct: w + l ? 100 * w / (w + l) : null, units: w * WIN + l * LOSS };
  });
}

function weeklyAccuracy(games) {
  // average spread miss per week, only games all three predicted
  const f = games.filter(g => g.final && g.hp != null && g.ps != null && g.tvs != null);
  const wk = d => { const t = new Date(iso(d) + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  const by = {};
  for (const g of f) (by[wk(g.date)] ||= []).push(g);
  return Object.keys(by).sort().map(w => {
    const r = by[w], m = k => r.reduce((a, g) => a + Math.abs(g.hp - g.ap + g[k]), 0) / r.length;
    const v = r.filter(g => g.vs != null);
    return { week: w, n: r.length, model: m("ps"), torvik: m("tvs"),
             vegas: v.length ? v.reduce((a, g) => a + Math.abs(g.hp - g.ap + g.vs), 0) / v.length : null };
  });
}

if (typeof module !== "undefined") module.exports = { filterGames, tierRecord, accuracy, unitsOverTime, weeklyAccuracy, ruleRecord, rulesFor, RULES };

// ---------- page ----------
if (typeof document !== "undefined") (async function () {
  const $ = id => document.getElementById(id);
  const fmt = (x, sign) => x == null ? "" : (sign && x > 0 ? "+" : "") + x.toFixed(1);
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const tierTag = t => t ? `<span class="tier ${t}">${t}</span>` : "";
  const ruleTags = g => rulesFor(g, START).map(r => `<span class="rule" title="Candidate rule ${r}">${r}</span>`).join("");
  let data, tab = "games", sortKey = null, sortDir = 1, START = "20261223";

  try { data = await (await fetch("data.json", { cache: "no-store" })).json(); }
  catch (e) { $("updated").textContent = "Couldn't load data.json yet. It appears after the first morning run."; return; }

  START = (data.model && data.model.rules_start) || START;
  $("updated").textContent = `Updated ${data.updated} · ${data.games.length} games this season`;
  const dates = data.games.map(g => iso(g.date)).sort();
  const last = dates[dates.length - 1], first = dates[0];
  const weekAgo = new Date(last); weekAgo.setDate(weekAgo.getDate() - 7);
  $("from").value = [weekAgo.toISOString().slice(0, 10), first].sort().reverse()[0];
  $("to").value = last;
  const confs = [...new Set(data.games.flatMap(g => [g.hc, g.ac]).filter(Boolean))].sort();
  $("conf").innerHTML += confs.map(c => `<option>${esc(c)}</option>`).join("");

  const filters = () => ({ from: $("from").value, to: $("to").value, status: $("status").value,
                           team: $("team").value, conf: $("conf").value, tier: $("tier").value,
                           flagged: $("flagged").checked, rule: $("rule").value, rulesStart: START });

  const phone = () => window.matchMedia("(max-width: 700px)").matches;

  function gameCards(rows) {
    if (!rows.length) return '<div class="muted">No games match these filters.</div>';
    const cell = x => `<div>${x}</div>`;
    return `<div class="cards">${rows.map(g => `<div class="card">
      <div class="top"><div class="teams">${esc(g.away)} ${g.n ? "vs" : "@"} ${esc(g.home)} ${ruleTags(g)}</div>
        <div class="meta">${iso(g.date).slice(5)}${g.n ? " · N" : ""}${g.final ? ` · Final ${g.ap}-${g.hp}` : ""}</div></div>
      ${g.st || g.tt ? `<div class="flags">
        ${g.st ? `<span>${tierTag(g.st)} ${esc(g.sp)} <b class="${g.sr || ""}">${g.sr || ""}</b></span>` : ""}
        ${g.tt ? `<span>${tierTag(g.tt)} ${esc(g.tp)} <b class="${g.tr || ""}">${g.tr || ""}</b></span>` : ""}</div>` : ""}
      <div class="grid">
        <div class="h"></div><div class="h">Torvik</div><div class="h">Vegas</div><div class="h">Model</div>
        <div class="l">Spread</div>${cell(fmt(g.tvs, 1))}${cell(fmt(g.vs, 1))}${cell(fmt(g.ps, 1))}
        <div class="l">Total</div>${cell(fmt(g.tvt))}${cell(fmt(g.vt))}${cell(fmt(g.pt))}
        <div class="l">Score</div><div></div><div></div>${cell(g.ph == null ? "" : `${g.pa.toFixed(0)}-${g.ph.toFixed(0)}`)}
      </div></div>`).join("")}</div>`;
  }

  function gamesTab() {
    let rows = filterGames(data.games, filters());
    const keys = { date: g => g.date, game: g => g.away, ms: g => g.ps, ss: g => g.st || "", ts: g => g.tt || "" };
    rows = rows.slice().sort((a, b) => {
      if (sortKey) { const x = keys[sortKey](a), y = keys[sortKey](b); return (x > y ? 1 : x < y ? -1 : 0) * sortDir; }
      return b.date.localeCompare(a.date) || TIERS.indexOf(a.st) - TIERS.indexOf(b.st);
    });
    const f = filters();
    if (!rows.length && f.flagged) {
      const lined = data.games.some(g => g.vs != null || g.vt != null);
      return `<div class="note">No flagged games in this range.</div><div class="muted">${lined
        ? "Try widening the dates or changing the tier, or uncheck <b>Flagged games only</b>."
        : "Flags need a Vegas line to compare against. ESPN removes lines once a game is over, so flags only appear on games predicted before tip-off, starting with the next morning run. Uncheck <b>Flagged games only</b> to see every game."}</div>`;
    }
    if (phone()) return `<div class="note">${rows.length} games · spreads from the home team's view (negative = home favored) · scores away-home</div>` + gameCards(rows);
    const body = rows.map(g => `<tr>
      <td class="l">${iso(g.date).slice(5)}</td>
      <td class="l">${esc(g.away)} ${g.n ? "vs" : "@"} ${esc(g.home)}${g.n ? ' <span class="muted">(N)</span>' : ""} ${ruleTags(g)}</td>
      <td>${g.ph == null ? "" : `${g.pa.toFixed(0)}-${g.ph.toFixed(0)}`}</td>
      <td class="grp">${fmt(g.tvs, 1)}</td><td>${fmt(g.vs, 1)}</td><td>${fmt(g.ps, 1)}</td>
      <td class="l">${tierTag(g.st)} ${esc(g.sp || "")}</td><td class="${g.sr || ""}">${g.sr || ""}</td>
      <td class="grp">${fmt(g.tvt)}</td><td>${fmt(g.vt)}</td><td>${fmt(g.pt)}</td>
      <td class="l">${tierTag(g.tt)} ${esc(g.tp || "")}</td><td class="${g.tr || ""}">${g.tr || ""}</td>
      <td class="grp">${g.final ? `${g.ap}-${g.hp}` : ""}</td></tr>`).join("");
    return `<div class="note">${rows.length} games. Spreads are from the home team's view (negative = home favored). Scores are away-home. Click a column header to sort.</div>
      <table><thead><tr>
        <th class="l" data-k="date">Date</th><th class="l" data-k="game">Game</th><th data-k="ms">Model</th>
        <th class="grp">Torvik sprd</th><th>Vegas sprd</th><th>Model sprd</th><th class="l" data-k="ss">Spread flag</th><th>ATS</th>
        <th class="grp">Torvik tot</th><th>Vegas tot</th><th>Model tot</th><th class="l" data-k="ts">Total flag</th><th>O/U</th>
        <th class="grp">Final</th></tr></thead><tbody>${body || '<tr><td colspan="14" class="l muted">No games match these filters.</td></tr>'}</tbody></table>`;
  }

  function chart({ dates, series }) {
    if (!dates.length) return '<div class="muted">No graded picks in this range yet.</div>';
    const W = phone() ? 380 : 760, H = phone() ? 200 : 220, P = 36, all = Object.values(series).flat().concat([0]);
    const lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || 1;
    const x = i => P + (dates.length > 1 ? i * (W - 2 * P) / (dates.length - 1) : (W - 2 * P) / 2);
    const y = v => H - P + 10 - (v - lo) * (H - 2 * P) / span;
    const colors = { "Spread STRONG": "#1f5fae", "Spread MEDIUM": "#5d8fd0", "Spread LEAN": "#a9c4e8",
                     "Total STRONG": "#c2541a", "Total MEDIUM": "#e08a52", "Total LEAN": "#f2c29c" };
    const lines = Object.entries(series).filter(([, v]) => v.some(n => n !== 0)).map(([k, v]) =>
      `<polyline fill="none" stroke="${colors[k]}" stroke-width="2" points="${v.map((n, i) => `${x(i)},${y(n)}`).join(" ")}"/>`);
    const legend = Object.keys(series).filter(k => series[k].some(n => n !== 0))
      .map(k => `<span style="--c:${colors[k]}">${k}</span>`).join("");
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:${W}px">
      <line x1="${P}" x2="${W - P}" y1="${y(0)}" y2="${y(0)}" stroke="currentColor" opacity=".25"/>
      <text x="${P - 6}" y="${y(hi) + 4}" text-anchor="end">${hi.toFixed(1)}</text>
      <text x="${P - 6}" y="${y(lo) + 4}" text-anchor="end">${lo.toFixed(1)}</text>
      <text x="${x(0)}" y="${H - 4}">${iso(dates[0]).slice(5)}</text>
      <text x="${x(dates.length - 1)}" y="${H - 4}" text-anchor="end">${iso(dates[dates.length - 1]).slice(5)}</text>
      ${lines.join("")}</svg><div class="legend">${legend}</div>`;
  }

  function perfTab() {
    const f = filters(); f.flagged = false; f.tier = ""; f.status = "Final";
    const games = filterGames(data.games, f);
    const rec = tierRecord(games).map(r => `<tr><td class="l">${r.kind}</td><td class="l">${tierTag(r.tier)}</td>
      <td>${r.w}-${r.l}${r.p ? `-${r.p}` : ""}</td><td>${r.pct == null ? "" : r.pct.toFixed(1) + "%"}</td>
      <td class="${r.units > 0 ? "W" : r.units < 0 ? "L" : ""}">${fmt(r.units, 1)}</td></tr>`).join("");
    const same = $("same") ? $("same").checked : true;
    const acc = accuracy(games, same).map(a => `<tr><td class="l">${a.label}</td><td>${a.n}</td>
      <td>${a.spread == null ? "" : a.spread.toFixed(2)}</td><td>${a.total == null ? "" : a.total.toFixed(2)}</td></tr>`).join("");
    const rr = ruleRecord(filterGames(data.games, { ...f, from: "", to: "" }), START).map(r => {
      const n = r.w + r.l, prog = Math.min(100, 100 * n / RULE_TARGET);
      const verdict = n < RULE_TARGET ? `${n} of ${RULE_TARGET} picks` :
        (r.pct > 52.4 ? '<span class="W">Above breakeven</span>' : '<span class="L">Below breakeven</span>');
      return `<tr><td class="l wrapcell"><span class="rule">${r.id}</span> ${r.name}<span class="muted small">${r.desc}</span><span class="muted small show-sm">${verdict.replace(/<[^>]+>/g, "")}${r.open ? ` · ${r.open} pending` : ""}</span></td>
        <td>${r.w}-${r.l}${r.p ? `-${r.p}` : ""}</td><td>${r.pct == null ? "" : r.pct.toFixed(1) + "%"}</td>
        <td class="${r.units > 0 ? "W" : r.units < 0 ? "L" : ""}">${n ? fmt(r.units, 1) : ""}</td>
        <td class="l hide-sm"><div class="bar"><i style="width:${prog}%"></i></div><div class="muted small">${verdict}${r.open ? ` · ${r.open} pending` : ""}</div></td></tr>`;
    }).join("");
    return `<h2>Candidate rules</h2>
      <div class="note">Three rules locked in on Dec 22 and tracked only on games from ${iso(START).slice(5)} on, with no changes after the fact.
        Each gets judged after ${RULE_TARGET} graded picks: above 52.4% means worth keeping. Uses the team and conference filters, all dates.</div>
      <div class="wrap"><table style="max-width:720px"><thead><tr><th class="l">Rule</th><th>Record</th><th>Win %</th><th>Units</th><th class="l hide-sm">Progress</th></tr></thead><tbody>${rr}</tbody></table></div>
      <h2>Record by edge tier vs Vegas</h2>
      <div class="note">Uses the date, team and conference filters. Breakeven at -110 is 52.4%. Units assume risking 1.1 to win 1.</div>
      <table style="max-width:520px"><thead><tr><th class="l">Bet</th><th class="l">Tier</th><th>Record</th><th>Win %</th><th>Units</th></tr></thead><tbody>${rec}</tbody></table>
      <h2>Units over time</h2>${chart(unitsOverTime(games))}
      <h2>Prediction accuracy</h2>
      <div class="note">Average miss in points; lower is better.
        <label class="check" style="display:inline-flex;margin-left:10px"><input type="checkbox" id="same" ${same ? "checked" : ""}> Only games all three predicted</label></div>
      <table style="max-width:520px"><thead><tr><th class="l">Source</th><th>Games</th><th>Spread miss</th><th>Total miss</th></tr></thead><tbody>${acc}</tbody></table>`;
  }

  function teamsTab() {
    const t = ($("team").value || "").toLowerCase(), c = $("conf").value;
    const rows = data.teams.filter(r => (!t || r.name.toLowerCase().includes(t)) && (!c || r.conf === c))
      .map(r => ({ ...r, net: (r.off ?? 0) + (r.def ?? 0) })).sort((a, b) => b.net - a.net);
    return `<div class="note">Our ratings are points above/below an average team per game (higher is better for both). Uses the team and conference filters.</div>
      <table><thead><tr><th class="l">#</th><th class="l">Team</th><th class="l hide-sm">Conf</th><th>Our off</th><th>Our def</th><th>Our net</th><th class="hide-sm">Games</th>
      <th class="grp hide-sm">Torvik AdjO</th><th class="hide-sm">Torvik AdjD</th><th class="hide-sm">Torvik tempo</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr><td class="l muted">${i + 1}</td><td class="l">${esc(r.name)}</td><td class="l hide-sm">${esc(r.conf || "")}</td>
        <td>${fmt(r.off, 1)}</td><td>${fmt(r.def, 1)}</td><td>${fmt(r.net, 1)}</td><td class="hide-sm">${r.g}</td>
        <td class="grp hide-sm">${fmt(r.tvo)}</td><td class="hide-sm">${fmt(r.tvd)}</td><td class="hide-sm">${fmt(r.tvt)}</td></tr>`).join("")}</tbody></table>`;
  }

  function howTab() {
    const m = data.model || {};
    const acc = accuracy(data.games, true), wk = weeklyAccuracy(data.games);
    const by = l => acc.find(a => a.label === l) || {};
    const gap = by("Our model").spread != null && by("Torvik").spread != null ? by("Our model").spread - by("Torvik").spread : null;
    const tiers = (t, u) => (t || []).map(([lo, n]) => `${n} ${lo}+ ${u}`).join(", ");
    const wrows = wk.map(w => `<tr><td class="l">${w.week.slice(5)}</td><td>${w.n}</td><td>${w.model.toFixed(2)}</td>
      <td>${w.torvik.toFixed(2)}</td><td class="${w.model < w.torvik ? "W" : "L"}">${(w.model - w.torvik > 0 ? "+" : "") + (w.model - w.torvik).toFixed(2)}</td>
      <td>${w.vegas == null ? "" : w.vegas.toFixed(2)}</td></tr>`).join("");
    return `<div class="how">
      <h2>Where it stands</h2>
      <div class="stat">
        <div><span>Our spread miss</span><b>${by("Our model").spread?.toFixed(2) ?? "–"}</b></div>
        <div><span>Torvik spread miss</span><b>${by("Torvik").spread?.toFixed(2) ?? "–"}</b></div>
        <div><span>Gap (negative = we're better)</span><b class="${gap == null ? "" : gap < 0 ? "W" : "L"}">${gap == null ? "–" : (gap > 0 ? "+" : "") + gap.toFixed(2)}</b></div>
        <div><span>Games compared</span><b>${by("Our model").n ?? 0}</b></div>
      </div>
      <div class="note">Average miss = how far the predicted margin was from the real margin, in points. Only games both models predicted are counted.</div>
      ${wk.length ? `<h3>Week by week</h3>
      <div class="wrap"><table style="max-width:560px"><thead><tr><th class="l">Week of</th><th>Games</th><th>Ours</th><th>Torvik</th><th>Gap</th><th>Vegas</th></tr></thead><tbody>${wrows}</tbody></table></div>
      <div class="note">If the model is learning, the Gap column should shrink (move toward zero or below) as the season goes on.</div>` : ""}

      <h2>1. Every team gets two numbers</h2>
      <p><b>Offense</b>: how many more (or fewer) points the team scores than an average team would against the same opponent.
      <b>Defense</b>: how many fewer points it allows. Both are in points per game, so higher is better for both.</p>
      <p>Teams start the season from Barttorvik's ratings, converted to points per game. Teams Barttorvik doesn't rate (non-Division I schools)
      start at ${m.non_d1 ?? -10} on both. Starting ratings count as if the team had already played ${m.seeded_games ?? 4} games, so one fluky early result can't erase them.</p>

      <h2>2. Predicting a game</h2>
      <div class="formula">Home score = league average + home offense − away defense + ${(m.home_court ?? 3) / 2} (home court)
Away score = league average + away offense − home defense − ${(m.home_court ?? 3) / 2}
Spread = −(home score − away score)      Total = home score + away score</div>
      <p>League average is currently <b>${m.league_avg ?? "–"}</b> points per team. Home court is worth <b>${m.home_court ?? 3}</b> points in total (zero at neutral sites).
      ${m.total_bias != null ? `Published totals then get a <b>${fmt(m.total_bias, 1)}</b> point correction, because through December the model's totals ran about a point high while Vegas's were almost exact (the correction isn't used when the ratings learn).` : ""}
      Every morning the model predicts the day's games <i>before</i> tip-off and saves the prediction, so it can be graded honestly afterwards.</p>

      <h2>3. Learning from results</h2>
      <p>After each final, the model compares what each team scored with what it predicted, and moves the ratings part of the way toward what happened:</p>
      <div class="formula">Home offense += step × (home points − predicted home points)
Away defense −= step × (home points − predicted home points)
(and the same for the other side of the game)</div>
      <p>The <b>step</b> starts at ${m.k_start ?? 0.4} and shrinks as a team plays more games (step = ${m.k_start ?? 0.4} ÷ (1 + games ÷ ${m.k_decay ?? 8}), never below ${m.k_min ?? 0.1}).
      Early in the season one game moves a team a lot; by February each game only nudges it. That's how the ratings get steadier as data comes in.</p>

      <h2>4. Flags vs Vegas</h2>
      <p>The model's spread and total are compared with the Vegas line saved that morning. The bigger the disagreement, the higher the tier:</p>
      <ul><li>Spread: ${tiers(m.spread_tiers, "pts")}</li><li>Total: ${tiers(m.total_tiers, "pts")}</li></ul>
      ${m.spread_max != null ? `<p>No flag is given above <b>${m.spread_max}</b> points on a spread or <b>${m.total_max}</b> on a total. At disagreements that large, the model was usually the one that was wrong: in STRONG spread games through December it missed the real margin by 12.3 points on average, against 9.3 for Vegas.</p>` : ""}
      <p>The pick is whichever side the model likes more than Vegas does. The Performance tab tracks each tier against the 52.4% you need to break even at −110.
      A tier only means something once it has a few hundred graded picks.</p>

      <h2>5. Candidate rules</h2>
      <p>An analysis of every graded pick through Dec 22 found Total LEAN and Spread MEDIUM picks winning well above the rest,
      and found that the model loses consistently when it likes the favorite more than Vegas does. Those findings became three rules
      (A, B and C, tagged on each game) that are tracked only on games from ${iso(m.rules_start || "20261223").slice(5)} on, so the test isn't graded on the same games that suggested it.
      The Performance tab shows each rule's record and how close it is to the ${RULE_TARGET} picks needed to judge it.</p>

      <h2>6. The Torvik benchmark</h2>
      <p>Barttorvik's prediction is rebuilt from his published team ratings (adjusted offense, adjusted defense and tempo per 100 possessions),
      with a ${((m.torvik_home ?? 0.014) * 100).toFixed(1)}% home edge. It's here as the bar to clear: if our model can't beat it on the same games, its flags shouldn't be trusted over his.</p>

      <h2>Why Torvik is ahead, and the plan to catch up</h2>
      <p>More games alone won't close the gap, because Torvik learns from the same games we do. His method is stronger in two ways:
      he measures everything <b>per possession</b> (so a slow 60–55 game and a fast 85–80 game are compared fairly), and he
      <b>recalculates every team from all games at once</b>, adjusting each result for opponent strength, instead of nudging two teams after each game.</p>
      <ol>
        <li><b>Blend:</b> predict with a weighted mix of our model and Torvik, and let the results choose the weight. A blend of two decent models usually beats either one.</li>
        <li><b>Pace:</b> track possessions so the totals account for how fast each team plays.</li>
        <li><b>Recency and margin limits:</b> weight recent games more, and cap blowouts so garbage time against weak opponents doesn't distort ratings.</li>
        <li><b>Tune the settings above</b> (home court, step sizes, tier cutoffs) using the season's results, one change at a time, keeping only changes that lower the miss.</li>
      </ol>
      <div class="note">Settings shown on this page are read from the model each morning, so this tab stays accurate when they change.</div>
    </div>`;
  }

  function render() {
    $("panel").innerHTML = tab === "games" ? gamesTab() : tab === "perf" ? perfTab() : tab === "how" ? howTab() : teamsTab();
    if ($("same")) $("same").onchange = render;
    document.querySelectorAll("th[data-k]").forEach(th => th.onclick = () => {
      sortDir = sortKey === th.dataset.k ? -sortDir : 1; sortKey = th.dataset.k; render();
    });
  }
  document.querySelectorAll(".filters input, .filters select").forEach(el => el.addEventListener("input", render));
  document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => {
    document.querySelectorAll(".tabs button").forEach(x => x.classList.toggle("on", x === b));
    tab = b.dataset.tab; render();
  });
  $("ftoggle").onclick = () => {
    const open = $("filterbox").classList.toggle("open");
    $("ftoggle").setAttribute("aria-expanded", open);
    $("ftoggle").textContent = open ? "Hide filters ▴" : "Filters ▾";
  };
  window.matchMedia("(max-width: 700px)").addEventListener("change", render);   // rotate phone
  render();
})();
