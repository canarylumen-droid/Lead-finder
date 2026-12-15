const urls = ["https://www.falconplumber.co.uk/"];

(async () => {
  for (const u of urls) {
    const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 Chrome/120" } });
    const t = await r.text();
    const matches = [...t.matchAll(/data-cfemail="([0-9a-f]+)"/gi)];
    for (const m of matches) {
      const bytes = Buffer.from(m[1], "hex");
      const key = bytes[0];
      const email = [...bytes.slice(1)].map((b) => String.fromCharCode(b ^ key)).join("");
      console.log(m[1], "=>", email);
    }
  }
})();
