const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "store.json");

app.use(cors());
app.use(express.json({ limit: "1mb" }));

const initialDB = {
  whatsbot: {
    botActive: true,
    storeName: "براند ستايل",
    waNumber: "01012345678",
    tone: "friendly",
    deliveryInfo: "الشحن متاح لجميع المحافظات خلال 24-48 ساعة",
    stats: { msgs: 0, auto: 0, leads: 0, alerts: 0 },
    products: [
      {
        id: 1,
        title: "بنطلون جينز كحلي",
        price: 550,
        keywords: "بنطلون جينز كحلي مقاسات 30 32 34 36 38 بوست"
      }
    ],
    leads: [],
    alerts: []
  },
  // مساحة جاهزة لإضافة أي مشروع مستقبلي بنفس السيرفر
  projects: []
};

function ensureDB() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(initialDB, null, 2), "utf8");
  }
}

function readDB() {
  ensureDB();
  try {
    const raw = fs.readFileSync(DB_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      ...initialDB,
      ...parsed,
      whatsbot: {
        ...initialDB.whatsbot,
        ...(parsed.whatsbot || {}),
        stats: {
          ...initialDB.whatsbot.stats,
          ...((parsed.whatsbot && parsed.whatsbot.stats) || {})
        }
      },
      projects: Array.isArray(parsed.projects) ? parsed.projects : []
    };
  } catch (err) {
    console.error("DB read error, resetting to initial state:", err.message);
    return JSON.parse(JSON.stringify(initialDB));
  }
}

function writeDB(data) {
  ensureDB();
  const tempFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tempFile, DB_FILE);
}

function normalizeArabic(text) {
  return (text || "")
    .toLowerCase()
    .replace(/[إأآا]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[^\u0621-\u064Aa-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findMatchingProduct(query, products = []) {
  const normQ = normalizeArabic(query);
  const tokens = normQ.split(" ").filter((w) => w.length >= 2);
  let best = null;
  let bestScore = 0;

  for (const item of products) {
    const hay = normalizeArabic(`${item.title} ${item.keywords || ""}`);
    let score = 0;
    if (hay.includes(normQ) && normQ.length > 2) score += 10;
    for (const t of tokens) {
      if (hay.includes(t)) score += 3;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return bestScore >= 3 ? best : null;
}

function getGreeting(tone) {
  if (tone === "formal") return "أهلاً بحضرتك،";
  if (tone === "sales") return "أهلاً بك يا فندم! اختيار ممتاز ✨";
  return "أهلاً بحضرتك يا فندم 🌸";
}

// فحص حالة السيرفر
app.get("/health", (req, res) => {
  res.json({
    status: "online",
    service: "smart-projects-hub",
    timestamp: new Date().toISOString()
  });
});

// ================= مسارات مشروع الواتس بوت =================

app.get("/api/whatsbot/data", (req, res) => {
  const db = readDB();
  res.json({ ok: true, data: db.whatsbot });
});

app.post("/api/whatsbot/settings", (req, res) => {
  const db = readDB();
  const w = db.whatsbot;

  if (typeof req.body.botActive === "boolean") w.botActive = req.body.botActive;
  if (req.body.storeName) w.storeName = String(req.body.storeName).trim();
  if (req.body.waNumber) w.waNumber = String(req.body.waNumber).trim();
  if (req.body.tone) w.tone = String(req.body.tone).trim();
  if (typeof req.body.deliveryInfo === "string") w.deliveryInfo = req.body.deliveryInfo.trim();

  writeDB(db);
  res.json({ ok: true, data: w });
});

app.post("/api/whatsbot/products", (req, res) => {
  const { title, price, keywords } = req.body || {};
  if (!title || Number(price) <= 0) {
    return res.status(400).json({ ok: false, error: "اسم المنتج والسعر الصحيح مطلوبان" });
  }

  const db = readDB();
  db.whatsbot.products.unshift({
    id: Date.now(),
    title: String(title).trim(),
    price: Number(price),
    keywords: String(keywords || "").trim()
  });

  writeDB(db);
  res.json({ ok: true, data: db.whatsbot });
});

app.delete("/api/whatsbot/products/:id", (req, res) => {
  const db = readDB();
  db.whatsbot.products = db.whatsbot.products.filter(
    (p) => String(p.id) !== String(req.params.id)
  );
  writeDB(db);
  res.json({ ok: true, data: db.whatsbot });
});

app.post("/api/whatsbot/clear-inbox", (req, res) => {
  const { target } = req.body || {};
  const db = readDB();
  if (target === "leads") db.whatsbot.leads = [];
  if (target === "alerts") db.whatsbot.alerts = [];
  if (!target || target === "all") {
    db.whatsbot.leads = [];
    db.whatsbot.alerts = [];
  }
  writeDB(db);
  res.json({ ok: true, data: db.whatsbot });
});

// استقبال رسالة واردة وإرجاع الرد المناسب
app.post("/api/whatsbot/message", (req, res) => {
  const { sender = "زبون", message = "" } = req.body || {};
  const text = String(message).trim();

  if (!text) {
    return res.status(400).json({ ok: false, error: "الرسالة فارغة" });
  }

  const db = readDB();
  const w = db.whatsbot;
  const time = new Date().toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
  w.stats.msgs += 1;

  if (!w.botActive) {
    writeDB(db);
    return res.json({
      ok: true,
      action: "paused",
      reply: "البوت متوقف مؤقتاً لأن صاحب الرقم يتولى الرد بنفسه الآن."
    });
  }

  const norm = normalizeArabic(text);
  const matched = findMatchingProduct(text, w.products);
  const greeting = getGreeting(w.tone);

  const wantsOrder =
    norm.includes("اطلب") ||
    norm.includes("طلب") ||
    norm.includes("احجز") ||
    norm.includes("عايز منه") ||
    norm.includes("عايز واحد") ||
    norm.includes("عايز واحده");

  const wantsCatalog =
    norm.includes("عندكم ايه") ||
    norm.includes("ايه المنتجات") ||
    norm.includes("الاسعار") ||
    norm.includes("منيو") ||
    norm.includes("كتالوج");

  const wantsShipping =
    norm.includes("شحن") ||
    norm.includes("توصيل") ||
    norm.includes("مواعيد") ||
    norm.includes("يوصل");

  if (wantsOrder) {
    w.stats.leads += 1;
    w.stats.auto += 1;
    w.leads.unshift({
      id: Date.now(),
      sender,
      product: matched ? matched.title : "غير محدد",
      price: matched ? `${matched.price} جنيه` : "-",
      message: text,
      time
    });
    writeDB(db);

    const itemLine = matched ? `المنتج: ${matched.title} (${matched.price} جنيه)\n` : "";
    return res.json({
      ok: true,
      action: "lead",
      reply: `${greeting}\nتم تسجيل اهتمام طلبك بنجاح ✅\n${itemLine}من فضلك ابعت (الاسم + المحافظة + المقاس/الكمية) لتأكيد الطلب.`
    });
  }

  if (matched) {
    w.stats.auto += 1;
    writeDB(db);
    const shipLine = w.deliveryInfo ? `\n${w.deliveryInfo}` : "";
    return res.json({
      ok: true,
      action: "product_reply",
      reply: `${greeting}\nبخصوص (${matched.title}):\nالسعر: ${matched.price} جنيه\nالتفاصيل: ${matched.keywords || "-"}${shipLine}\nتحب نأكد الحجز لحضرتك؟`
    });
  }

  if (wantsCatalog) {
    w.stats.auto += 1;
    writeDB(db);
    if (!w.products.length) {
      return res.json({
        ok: true,
        action: "empty_catalog",
        reply: `${greeting}\nيتم حالياً تحديث قائمة المنتجات، برجاء الانتظار لحظات وسيرد عليك المسؤول المختص.`
      });
    }
    const list = w.products.map((p) => `• ${p.title}: ${p.price} جنيه`).join("\n");
    return res.json({
      ok: true,
      action: "catalog",
      reply: `${greeting}\nالأصناف المتوفرة حالياً:\n${list}\n\nاكتب اسم أي صنف لتفاصيل أكتر أو للطلب.`
    });
  }

  if (wantsShipping) {
    w.stats.auto += 1;
    writeDB(db);
    return res.json({
      ok: true,
      action: "shipping",
      reply: `${greeting}\n${w.deliveryInfo || "يرجى إرسال المحافظة لتحديد موعد ومصاريف الشحن."}`
    });
  }

  // استفسار غير مغطى -> تنبيه لصاحب الرقم + رد محترم بالانتظار
  w.stats.alerts += 1;
  w.alerts.unshift({
    id: Date.now(),
    sender,
    query: text,
    time
  });
  writeDB(db);

  return res.json({
    ok: true,
    action: "escalation",
    reply: `${greeting}\nوصلتنا رسالتك بخصوص: "${text}"، وبما إن التفاصيل دي مش متاحة حالياً في منشوراتنا، برجاء الانتظار لحظات وهيرد عليك المسؤول المختص مباشرة.`
  });
});

// ================= مسارات المشاريع المستقبلية =================

app.get("/api/projects", (req, res) => {
  const db = readDB();
  res.json({ ok: true, projects: db.projects });
});

app.post("/api/projects", (req, res) => {
  const { name, type, notes } = req.body || {};
  if (!name) {
    return res.status(400).json({ ok: false, error: "اسم المشروع مطلوب" });
  }
  const db = readDB();
  const item = {
    id: Date.now(),
    name: String(name).trim(),
    type: String(type || "general").trim(),
    notes: String(notes || "").trim(),
    createdAt: new Date().toISOString()
  };
  db.projects.unshift(item);
  writeDB(db);
  res.json({ ok: true, project: item, projects: db.projects });
});


app.post("/api/reply", async (req, res) => {
  try {
    const msg = String((req.body && req.body.message) || "").trim();
    const sender = String((req.body && req.body.sender) || "guest").trim();
    if (!msg) return res.status(400).json({ ok: false, error: "message is required" });

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.json({ ok: true, sender, reply: "Auto-reply (no GEMINI_API_KEY set): " + msg });
    }

    const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=" + encodeURIComponent(apiKey);
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: msg }] }]
      })
    });
    const data = await r.json();
    const aiText =
      (data &&
        data.candidates &&
        data.candidates[0] &&
        data.candidates[0].content &&
        data.candidates[0].content.parts &&
        data.candidates[0].content.parts[0] &&
        data.candidates[0].content.parts[0].text) ||
      "لم أتمكن من توليد رد الآن";

    res.json({ ok: true, sender, reply: aiText.trim() });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
  }
});

app.listen(PORT, () => {
  ensureDB();
  console.log(`✅ Hub Server running on http://localhost:${PORT}`);
});

const VERIFY_TOKEN = process.env.VERIFY_TOKEN || "x_ai_webhook_verify_123";
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || "EAAVFEwXJbKwBTAupmCfzAW3BadbIsUZA4PUTFUaOxuUBQPOPngyX3TWDbx0DaEixLWjQVZCqGaoCauRZBZA47cS6K4YYswVqZB9pZBzUHTp4e78coLtLygmMcyfHb2UU9JhA1jCTah0j4GVHCb2ld0kWZCGRamTpu800zJsu3zVGIDDZBKdpZCiXDsBowgB7NJ38783vAK7W3jvrhF9pwcpAqb4ay79fZC0vUtlECXEMIvWglDtZAm45ZAjAZAgfd6ZCZByNDUMqLPzUZBgXTW5ROuv9hjCa";
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || "1492764910588685";

app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("Webhook verified successfully!");
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post("/webhook", async (req, res) => {
  res.sendStatus(200);

  try {
    const entry = req.body?.entry?.[0];
    const change = entry?.changes?.[0];
    const value = change?.value;
    const message = value?.messages?.[0];

    if (!message || message.type !== "text") return;

    const from = message.from;
    const userText = message.text.body;

    const baseUrl = `${req.protocol}://${req.get("host")}`;
    const aiResponse = await fetch(`${baseUrl}/api/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: userText })
    });

    const aiData = await aiResponse.json();
    const replyText =
      aiData.reply || aiData.response || aiData.text || "تم استلام رسالتك.";

    await fetch(
      `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${WHATSAPP_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: from,
          type: "text",
          text: { body: replyText }
        })
      }
    );
  } catch (err) {
    console.error("Webhook error:", err);
  }
});
