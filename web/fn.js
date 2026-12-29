async function boot() {
  const body = $("#fn-body");
  try {
    await loadData();
  } catch (e) {
    body.innerHTML = LOAD_ERROR;
    return;
  }
  footer();
  const id = new URLSearchParams(location.search).get("id");
  const f = DATA.functions.find((x) => x.key === id);
  if (!f) {
    body.innerHTML = `<div class="notice"><h1 class="title">Function not found</h1>
      <p>${id ? `This run has no function called <code>${esc(id)}</code>.` : "The link is missing a function name."}</p></div>`;
    return;
  }
  document.title = `${f.qualname} - Rashomon`;
  body.innerHTML = detailHTML(f, "h1");
  bindGuesses(body, f);
}

boot();
