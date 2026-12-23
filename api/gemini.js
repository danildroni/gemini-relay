const ROTATABLE_RE = /quota|resource_exhausted|rate|limit|overloaded|unavailable|exhausted/i;
const SEARCH_TRIGGER_RE = /(новост|погод|курс|цен[аыу]|сколько стоит|сегодня|вчера|сейчас|текущ|актуальн|последн|вышел|вышла|релиз|кто (такой|сейчас|выиграл|стал)|какой (год|день|счет|счёт)|202[567]|бесплатн.*тариф|лимит.*модел)/i;

function shouldRotate(status, text) {
  if (status === 429 || status === 503 || status >= 500) return true;
  return ROTATABLE_RE.test(text || "");
}

function getLastUserText(contents) {
  if (!Array.isArray(contents)) return "";
  for (let i = contents.length - 1; i >= 0; i--) {
    const m = contents[i];
    if (m && m.role === "user" && Array.isArray(m.parts)) {
      return m.parts.map((p) => p.text || "").join(" ").trim();
    }
  }
  return "";
}

async function fetchTavilyContext(query) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey || !query) return "";
  try {
    const r = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + apiKey,
      },
      body: JSON.stringify({
        query: query.slice(0, 200),
        search_depth: "basic",
        max_results: 3,
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) {
      console.log("pupsik tavily status:", r.status);
      return "";
    }
    const data = await r.json();
    const items = Array.isArray(data.results) ? data.results.slice(0, 3) : [];
    if (!items.length) return "";
    return items
      .map((it, idx) => `${idx + 1}. ${it.title || ""}: ${String(it.content || "").slice(0, 260)}`)
      .join("\n");
  } catch (e) {
    console.log("pupsik tavily err:", String(e));
    return "";
  }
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

  // Подключаем веб-поиск через Tavily только по триггеру
  const lastUserText = getLastUserText(body.contents);
  let usedSearch = false;
  if (process.env.TAVILY_API_KEY && SEARCH_TRIGGER_RE.test(lastUserText)) {
    const snippets = await fetchTavilyContext(lastUserText);
    if (snippets) {
      usedSearch = true;
      const sysParts =
        body.systemInstruction && Array.isArray(body.systemInstruction.parts)
          ? [...body.systemInstruction.parts]
          : [];
      sysParts.push({
        text: "Актуальные данные из веб-поиска (опирайся на них при ответе, кратко и по делу):\n" + snippets,
      });
      body.systemInstruction = { parts: sysParts };
    }
  }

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

  console.log("pupsik keys loaded:", keys.length, "search:", usedSearch);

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
        .setHeader("x-pupsik-search", usedSearch ? "1" : "0")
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
    .setHeader("x-pupsik-search", usedSearch ? "1" : "0")
    .send(lastText);
}
