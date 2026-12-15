const urls = ["https://bmph.co.uk/"];

(async () => {
  for (const u of urls) {
    const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 Chrome/120" } });
    const t = await r.text();
    const text = t
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
    for (const key of ["2026", "founded", "established", "est.", "since", "incorporat"]) {
      let idx = text.toLowerCase().indexOf(key);
      const hits = [];
      while (idx >= 0 && hits.length < 3) {
        hits.push(text.slice(Math.max(0, idx - 80), idx + 90));
        idx = text.toLowerCase().indexOf(key, idx + 1);
      }
      console.log(key, JSON.stringify(hits, null, 1));
    }
    const jsonld = t.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi) || [];
    for (const block of jsonld.slice(0, 4)) {
      console.log("JSONLD", block.slice(0, 600));
    }
  }
})();
