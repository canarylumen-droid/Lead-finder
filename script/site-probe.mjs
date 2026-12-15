const urls = [
  "https://www.falconplumber.co.uk/",
  "https://www.falconplumber.co.uk/about",
  "https://bmph.co.uk/",
];

(async () => {
  for (const u of urls) {
    try {
      const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 Chrome/120" }, redirect: "follow" });
      const t = await r.text();
      const text = t
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ");
      console.log("\n==", u, r.status);
      for (const key of ["quosim", "owner", "founder", "2026", "established", "founded"]) {
        const idx = text.toLowerCase().indexOf(key);
        console.log(key, idx >= 0 ? JSON.stringify(text.slice(Math.max(0, idx - 90), idx + 110)) : "-");
      }
    } catch (e) {
      console.log(u, "ERR", e.message);
    }
  }
})();
