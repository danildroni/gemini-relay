const ROTATABLE_RE = /quota|resource_exhausted|rate|limit|overloaded|unavailable|exhausted/i;

function shouldRotate(status, text) {
  if (status === 429 || status === 503 || status >= 500) return true;
  return ROTATABLE_RE.test(text || "");
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: { message: "Method not allowed" } });
    return;
  }

  const body = req.body && typeof req.body === "object" ? { ...req.body } : {};
  body.generationConfig = body.generationConfig || {};

  const model = body.model || "gemini-3.5-flash-lite";
  delete body.model;

  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(model) +
    ":generateContent";
  const payload = JSON.stringify(body);

  const keys = [
    process.env.GEMINI_KEY,
    process.env.GEMINI_KEY2,
    process.env.GEMINI_KEY3,
  ].filter(Boolean);

  console.log("pupsik keys loaded:", keys.length);

  if (keys.length === 0) {
    res
      .status(500)
      .setHeader("Content-Type", "application/json")
      .setHeader("x-pupsik-key", "none")
      .send(JSON.stringify({ error: { message: "No Gemini API keys configured" } }));
    return;
  }

  let lastStatus = 500;
  let lastText = JSON.stringify({ error: { message: "All Gemini keys failed" } });

  for (let i = 0; i < keys.length; i++) {
    let r;
    try {
      r = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": keys[i],
        },
        body: payload,
      });
    } catch (e) {
      console.log("pupsik key", i, "fetch threw:", String(e));
      lastStatus = 502;
      lastText = JSON.stringify({ error: { message: "fetch failed: " + String(e) } });
      continue;
    }

    const t = await r.text();
    lastStatus = r.status;
    lastText = t;

    if (r.ok || !shouldRotate(r.status, t) || i + 1 >= keys.length) {
      console.log("pupsik used key", i, "status", r.status);
      res
        .status(r.status)
        .setHeader("Content-Type", "application/json")
        .setHeader("x-pupsik-key", String(i))
        .send(t);
      return;
    }

    console.log("pupsik key", i, r.status, "-> rotating to", i + 1);
  }

  console.log("pupsik ALL KEYS EXHAUSTED, status", lastStatus);
  res
    .status(lastStatus)
    .setHeader("Content-Type", "application/json")
    .setHeader("x-pupsik-key", "exhausted")
    .send(lastText);
}
