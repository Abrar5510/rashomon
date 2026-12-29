"use strict";

let sortKey = "misread_rate";
let query = "";

const SORTERS = {
  misread_rate: (a, b) => a.rank - b.rank,
  disagreement_mean: (a, b) => b.disagreement_mean - a.disagreement_mean || b.misread_rate - a.misread_rate,
  bug_fixes: (a, b) => fixesOf(b) - fixesOf(a) || b.misread_rate - a.misread_rate,
  key: (a, b) => a.qualname.localeCompare(b.qualname),
};

// One column per input, one row per reader.
const cells = (f) => f.probes.flatMap((p) => p.cards.map((c) => `<i class="cell${c.correct ? "" : " no"}"></i>`)).join("");

function renderSummary() {
  const f = DATA.functions;
  const answers = f.flatMap((x) => x.probes.flatMap((p) => p.cards));
  const wrong = answers.filter((c) => !c.correct);
  const generators = wrong.filter((c) => (c.prediction || "").startsWith("<generator")).length;
  $("#meta").textContent = `${wrong.length} of ${answers.length} predictions wrong, across ${f.length} functions`;
  $("#generators").textContent =
    `The runner turns a generator into a list before comparing. Readers were not told, and ${generators} of the ` +
    `${wrong.length} wrong answers said "generator object", which is what plain Python returns.`;
  // The list below gives keyboard and screen reader users the same data, so this stays out of the tab order.
  $("#matrix").setAttribute("role", "img");
  $("#matrix").setAttribute("aria-label", $("#meta").textContent);
  $("#matrix").innerHTML = f
    .map((x) => `<span data-key="${esc(x.key)}" title="${esc(x.qualname)}: ${x.misreads} of ${x.predictions} wrong" style="flex:${x.probes.length}">${cells(x)}</span>`)
    .join("");
}

function renderList() {
  const q = query.trim().toLowerCase();
  const rows = DATA.functions
    .filter((f) => `${f.qualname} ${f.path}`.toLowerCase().includes(q))
    .sort(SORTERS[sortKey]);
  $("#empty").hidden = rows.length > 0;
  $("#list").innerHTML = rows
    .map(
      (f) => `
      <button class="row" data-key="${esc(f.key)}">
        <span class="rank">${f.rank}</span>
        <span class="name">${esc(f.qualname)}<span class="file">${esc(f.path)}, ${f.n_lines} lines</span></span>
        <span class="label">${esc(f.label)}</span>
        <span class="mini" aria-hidden="true">${cells(f)}</span>
        <span class="num">${f.misreads} of ${f.predictions} wrong</span>
        <span class="num">${fixesOf(f)} bug ${fixesOf(f) === 1 ? "fix" : "fixes"}</span>
      </button>`
    )
    .join("");
}

function pearson(xs, ys) {
  const mean = (a) => a.reduce((s, v) => s + v, 0) / (a.length || 1);
  const [mx, my] = [mean(xs), mean(ys)];
  const sum = (fn) => xs.reduce((s, _, i) => s + fn(xs[i] - mx, ys[i] - my), 0);
  const spread = Math.sqrt(sum((x) => x * x) * sum((_, y) => y * y));
  return spread ? sum((x, y) => x * y) / spread : 0;
}

function renderChart() {
  const STEP = 17; // dot plus gap, px
  const PER_COLUMN = 3;
  const f = DATA.functions;
  const most = Math.max(...f.map(fixesOf));
  const bands = Array.from({ length: most + 1 }, (_, i) => most - i).map((n) => {
    const seen = {};
    const dots = f.filter((x) => fixesOf(x) === n).map((x) => {
      const k = (seen[x.misread_rate] = (seen[x.misread_rate] ?? -1) + 1);
      const left = `calc(${x.misread_rate * 100}% + ${Math.floor(k / PER_COLUMN) * STEP}px)`;
      const text = `${x.qualname}: ${pct(x.misread_rate)} misread, ${n} bug ${n === 1 ? "fix" : "fixes"}`;
      return `<button class="dot" data-key="${esc(x.key)}" aria-label="${esc(text)}" style="left:${left};top:${12 + (k % PER_COLUMN) * STEP}px"></button>`;
    });
    return `<div class="band"><span>${n} ${n === 1 ? "fix" : "fixes"}</span><div class="plot" style="height:${24 + PER_COLUMN * STEP}px">${dots.join("")}</div></div>`;
  });
  $("#chart").innerHTML = `${bands.join("")}<div class="axis"><span>0% misread</span><span>100% misread</span></div>`;
  const r = pearson(f.map((x) => x.misread_rate), f.map(fixesOf));
  $("#corr").textContent =
    `Each square is one function. Pearson r is ${r.toFixed(2)} across ${f.length} functions, which is too few to prove much.`;
}

function openDrawer(key) {
  const f = DATA.functions.find((x) => x.key === key);
  const drawer = $("#drawer");
  drawer.innerHTML = `
    <div class="pane"><div class="bar">
      <a href="./fn.html?id=${encodeURIComponent(f.key)}">Link to this function</a>
      <button class="plain" id="close">Close</button>
    </div>
    <div class="detail">${detailHTML(f, "h2")}</div></div>`;
  $("#close").addEventListener("click", () => drawer.close());
  bindGuesses(drawer, f);
  drawer.showModal();
  drawer.scrollTop = 0;
}

function showDot(e) {
  const dot = e.target.closest(".dot");
  if (dot) $("#readout").textContent = dot.getAttribute("aria-label");
}

async function boot() {
  try {
    await loadData();
  } catch (e) {
    $("main").innerHTML = LOAD_ERROR;
    return;
  }
  footer();
  renderSummary();
  renderChart();
  renderList();

  for (const id of ["#matrix", "#list", "#chart"]) {
    $(id).addEventListener("click", (e) => {
      const target = e.target.closest("[data-key]");
      if (target) openDrawer(target.dataset.key);
    });
  }
  $("#chart").addEventListener("mouseover", showDot);
  $("#chart").addEventListener("focusin", showDot);
  $("#drawer").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) e.currentTarget.close(); // the backdrop
  });
  $("#search").addEventListener("input", (e) => {
    query = e.target.value;
    renderList();
  });
  $("#clearSearch").addEventListener("click", () => {
    $("#search").value = query = "";
    renderList();
    $("#search").focus();
  });
  $("#sorts").addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    sortKey = button.dataset.sort;
    $("#sorts").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
    renderList();
  });
}

boot();
