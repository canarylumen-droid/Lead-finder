const urls = [
  "https://www.falconplumber.co.uk/",
  "https://www.falconplumber.co.uk/contact",
  "https://heatecoinstalls.co.uk/",
  "https://heatecoinstalls.co.uk/contact-us",
];

(async () => {
  for (const u of urls) {
    try {
      const r = await fetch(u, {
        headers: { "user-agent": "Mozilla/5.0 Chrome/120" },
        redirect: "follow",
      });
      const t = await r.text();
      const emails = t.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g) || [];
      const cf = t.match(/data-cfemail="[0-9a-f]+"/gi) || [];
      const mailto = t.match(/mailto:[^"'<> ]+/gi) || [];
      console.log(u, "status", r.status, "len", t.length);
      console.log("  emails", JSON.stringify([...new Set(emails)].slice(0, 12)));
      console.log("  cf", cf.length, "mailto", JSON.stringify([...new Set(mailto)].slice(0, 5)));
    } catch (e) {
      console.log(u, "ERR", e.message);
    }
  }
})();
