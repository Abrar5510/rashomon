/* Shared by index.html (app.js) and fn.html (fn.js): load, render, guess. */
"use strict";

let DATA = null;

const $ = (s) => document.querySelector(s);
const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ENTITIES[c]);
const pct = (x) => `${Math.round(x * 100)}%`;
const fixesOf = (f) => f.history?.bug_fixes || 0;

const LOAD_ERROR = `<div class="notice"><h1 class="title">The results could not load</h1>
  <p>Running this yourself? Build the data with <code>make demo</code>, then serve it with <code>make web</code>.</p></div>`;

function footer() {
  const recorded = DATA.session === "recorded" ? " This is a recorded demo session, not a live model run." : "";
  $("#foot").textContent = `Results from ${DATA.tool}, generated ${DATA.generated_at.slice(0, 10)}.${recorded}`;
}

async function loadData() {
  const res = await fetch("./data.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  DATA = await res.json();
  return DATA;
}

function argText(p) {
  const args = JSON.stringify(p.input?.args ?? []);
  const kw = p.input?.kwargs || {};
  return Object.keys(kw).length ? `${args} **${JSON.stringify(kw)}` : args;
}

/* ---- guessing: mirror rashomon.score.same in the browser ---- */

function pyParse(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { empty: true };
  let i = 0;
  const ws = () => {
    while (i < s.length && " \t\n\r".includes(s[i])) i++;
  };
  const peek = () => {
    ws();
    return s[i];
  };
  const fail = () => {
    throw new SyntaxError("not a python literal");
  };
  const word = (w) => {
    if (s.startsWith(w, i) && !/[\w]/.test(s[i + w.length] ?? "")) {
      i += w.length;
      return true;
    }
    return false;
  };
  const HEX = "0123456789abcdefABCDEF";

  function parseStr() {
    const q = s[i++];
    let out = "";
    while (i < s.length && s[i] !== q) {
      if (s[i] === "\\") {
        i++;
        const e = s[i++];
        if (e === "n") out += "\n";
        else if (e === "t") out += "\t";
        else if (e === "r") out += "\r";
        else if (e === "0") out += "\0";
        else if (e === "x") {
          const h = s.slice(i, i + 2);
          if (h.length < 2 || ![...h].every((c) => HEX.includes(c))) fail();
          out += String.fromCharCode(parseInt(h, 16));
          i += 2;
        } else if (e === "u") {
          const h = s.slice(i, i + 4);
          if (h.length < 4 || ![...h].every((c) => HEX.includes(c))) fail();
          out += String.fromCharCode(parseInt(h, 16));
          i += 4;
        } else if (e === "\n") {
        } else out += e;
      } else out += s[i++];
    }
    if (s[i] !== q) fail();
    i++;
    return { t: "str", v: out };
  }

  function parseNum() {
    const m = /^[-+]?(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][-+]?\d[\d_]*)?/.exec(s.slice(i));
    if (!m || !m[0]) fail();
    const t = m[0];
    i += t.length;
    const clean = t.replace(/_/g, "");
    return /[.eE]/.test(clean) ? { t: "float", v: parseFloat(clean) } : { t: "int", v: parseInt(clean, 10) };
  }

  function parseSeq(close, allowTuple) {
    const items = [];
    let sawComma = false;
    for (;;) {
      const c = peek();
      if (c === close) {
        i++;
        break;
      }
      if (c === undefined) fail();
      items.push(parseValue());
      if (peek() === ",") {
        i++;
        sawComma = true;
      } else if (peek() === close) {
        i++;
        break;
      } else fail();
    }
    if (!allowTuple) return { t: "list", v: items };
    if (items.length === 1 && !sawComma) return items[0];
    return { t: "tuple", v: items };
  }

  function parseBrace() {
    if (peek() === "}") {
      i++;
      return { t: "dict", v: [] };
    }
    const first = parseValue();
    if (peek() === ":") {
      i++;
      const pairs = [[first, parseValue()]];
      for (;;) {
        if (peek() === ",") i++;
        if (peek() === "}") {
          i++;
          break;
        }
        const k = parseValue();
        if (peek() !== ":") fail();
        i++;
        pairs.push([k, parseValue()]);
      }
      return { t: "dict", v: pairs };
    }
    const vals = [first];
    for (;;) {
      if (peek() === ",") i++;
      if (peek() === "}") {
        i++;
        break;
      }
      vals.push(parseValue());
    }
    return { t: "set", v: vals };
  }

  function parseValue() {
    const c = peek();
    if (c === undefined) fail();
    if (c === "'" || c === '"') return parseStr();
    if (c === "[") {
      i++;
      return parseSeq("]", false);
    }
    if (c === "(") {
      i++;
      return parseSeq(")", true);
    }
    if (c === "{") {
      i++;
      return parseBrace();
    }
    if (word("True")) return { t: "bool", v: true };
    if (word("False")) return { t: "bool", v: false };
    if (word("None")) return { t: "none" };
    return parseNum();
  }

  try {
    const v = parseValue();
    ws();
    if (i < s.length) return null;
    return { v };
  } catch (e) {
    return null;
  }
}

function litEq(a, b) {
  if (a.t === "bool" || b.t === "bool") return a.t === b.t && a.v === b.v;
  if ((a.t === "int" || a.t === "float") && (b.t === "int" || b.t === "float")) return a.v === b.v;
  if (a.t !== b.t) return false;
  if (a.t === "none") return true;
  if (a.t === "str") return a.v === b.v;
  if (a.t === "list" || a.t === "tuple")
    return a.v.length === b.v.length && a.v.every((x, j) => litEq(x, b.v[j]));
  if (a.t === "set") {
    if (a.v.length !== b.v.length) return false;
    const used = b.v.map(() => false);
    return a.v.every((x) => {
      const j = b.v.findIndex((y, idx) => !used[idx] && litEq(x, y));
      if (j < 0) return false;
      used[j] = true;
      return true;
    });
  }
  if (a.t === "dict") {
    if (a.v.length !== b.v.length) return false;
    const used = b.v.map(() => false);
    return a.v.every(([k, v]) => {
      const j = b.v.findIndex(([k2, v2], idx) => !used[idx] && litEq(k, k2) && litEq(v, v2));
      if (j < 0) return false;
      used[j] = true;
      return true;
    });
  }
  return false;
}

function pyRepr(x) {
  switch (x.t) {
    case "none":
      return "None";
    case "bool":
      return x.v ? "True" : "False";
    case "int":
      return String(x.v);
    case "float":
      return Number.isInteger(x.v) && Number.isFinite(x.v) ? `${x.v}.0` : String(x.v);
    case "str": {
      const q = x.v.includes("'") && !x.v.includes('"') ? '"' : "'";
      let out = "";
      for (const ch of x.v) {
        if (ch === "\\") out += "\\\\";
        else if (ch === q) out += "\\" + q;
        else if (ch === "\n") out += "\\n";
        else if (ch === "\t") out += "\\t";
        else if (ch === "\r") out += "\\r";
        else out += ch;
      }
      return q + out + q;
    }
    case "list":
      return `[${x.v.map(pyRepr).join(", ")}]`;
    case "set":
      return `{${x.v.map(pyRepr).join(", ")}}`;
    case "tuple":
      return x.v.length === 1 ? `(${pyRepr(x.v[0])},)` : `(${x.v.map(pyRepr).join(", ")})`;
    case "dict":
      return `{${x.v.map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`).join(", ")}}`;
    default:
      return String(x.v);
  }
}

function sameAnswer(guess, actual) {
  const g = String(guess ?? "").trim();
  const a = String(actual ?? "").trim();
  if (!g || !a) return false;
  const pa = pyParse(g);
  const pb = pyParse(a);
  if (pa?.empty || pb?.empty) return false;
  const aHas = pa && pa.v;
  const bHas = pb && pb.v;
  if (aHas && bHas) return litEq(pa.v, pb.v);
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  if (aHas) return pyRepr(pa.v) === norm(a);
  if (bHas) return pyRepr(pb.v) === norm(g);
  return norm(g) === norm(a);
}

/* ---- function detail: the panel on index.html, the whole page on fn.html ---- */

function probeHTML(f, p, i) {
  const cards = p.cards
    .map(
      (c, j) => `
      <li class="card ${c.correct ? "ok" : "no"}" style="--i:${j}">
        <span class="who">${esc(c.witness)}</span>
        <span class="answer"><span class="val mono">${esc(c.prediction || "(no answer)")}</span>
        <span class="verdict">${c.correct ? "Matches the run" : "Misread"}</span></span>
      </li>`
    )
    .join("");
  return `
  <div class="probe" data-probe="${i}">
    <code>${esc(f.qualname.split(".").pop())}(${esc(argText(p))})</code>
    <label for="guess-${i}">Your prediction, as a Python value</label>
    <div class="guess">
      <input id="guess-${i}" class="mono" type="text" spellcheck="false" autocomplete="off" />
      <button class="btn" type="button">Check</button>
    </div>
    <p class="outcome" role="status"></p>
    <ul class="cards" aria-label="Reader predictions, shown after you check">${cards}</ul>
  </div>`;
}

function detailHTML(f, heading) {
  const items = (rows, none) => `<ul>${rows.map((r) => `<li>${r}</li>`).join("") || `<li>${none}</li>`}</ul>`;
  const summaries = [...new Set(f.probes.flatMap((p) => p.cards.map((c) => c.summary).filter(Boolean)))].map(esc);
  const fixes = (f.history?.fix_commits || []).map((c) => `<code>${esc(c.sha)}</code> ${esc(c.subject)}`);
  return `
    <${heading} class="title">${esc(f.qualname)}</${heading}>
    <p class="facts">${esc(f.path)}. ${f.misreads} of ${f.predictions} predictions wrong (95% range ${pct(f.ci_lo)} to ${pct(f.ci_hi)}).
      ${f.witnesses_correct} of ${f.n_witnesses} readers clean.${f.label ? ` Label: ${esc(f.label)}.` : ""}</p>
    <pre tabindex="0">${esc(f.source)}</pre>
    <h3>Be the sixth reader</h3>
    <p>Predict what Python returns for each input. The readers' answers appear after you check. An empty guess counts as a misread.</p>
    ${f.probes.map((p, i) => probeHTML(f, p, i)).join("")}
    <p class="outcome" id="tally" role="status"></p>
    <h3>What the readers said it does</h3>
    ${items(summaries, "Nothing recorded.")}
    <h3>Bug fixes (${fixesOf(f)})</h3>
    ${items(fixes, "No fix commits touch this function.")}`;
}

function bindGuesses(root, f) {
  let checked = 0;
  let right = 0;
  root.querySelectorAll(".probe").forEach((box) => {
    const probe = f.probes[Number(box.dataset.probe)];
    const input = box.querySelector("input");
    const button = box.querySelector("button");
    const check = () => {
      if (button.disabled) return;
      button.disabled = input.readOnly = true;
      const matched = sameAnswer(input.value, probe.actual);
      checked += 1;
      right += matched ? 1 : 0;
      const verdict = matched ? "You matched the run." : input.value.trim() ? "You misread it." : "No guess, so this counts as a misread.";
      box.querySelector(".outcome").innerHTML = `${verdict} Python returned <code>${esc(probe.actual)}</code>`;
      box.classList.add("shown");
      root.querySelector("#tally").textContent = `You got ${right} of ${checked} right.`;
    };
    button.addEventListener("click", check);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") check();
    });
  });
}
