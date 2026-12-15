(async () => {
  const r = await fetch("https://bmph.co.uk/", { headers: { "user-agent": "Mozilla/5.0 Chrome/120" } });
  const t = await r.text();
  console.log("status", r.status, "len", t.length);
  for (const key of ["2026", "ld+json", "founding", "dateFounded", "foundingDate"]) {
    let idx = t.indexOf(key);
    const hits = [];
    while (idx >= 0 && hits.length < 5) {
      hits.push(t.slice(Math.max(0, idx - 140), idx + 160).replace(/\s+/g, " "));
      idx = t.indexOf(key, idx + 1);
    }
    console.log("\n==", key, hits.length);
    for (const h of hits) console.log("  ", h);
  }
})();
