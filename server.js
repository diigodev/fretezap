require("dotenv").config();
const express = require("express");
const cors = require("cors");
const axios = require("axios");
const Anthropic = require("@anthropic-ai/sdk");

const app = express();
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

app.use(cors({ origin: process.env.FRONTEND_URL || "*" }));
app.use(express.json());

// ─────────────────────────────────────────────
// URLS BASE
// ─────────────────────────────────────────────
const ME_BASE =
  process.env.MELHOR_ENVIO_ENV === "production"
    ? "https://melhorenvio.com.br"
    : "https://sandbox.melhorenvio.com.br";

const SF_BASE =
  process.env.SUPERFRETE_ENV === "production"
    ? "https://superfrete.com"
    : "https://sandbox.superfrete.com";

const EVO_BASE = process.env.EVOLUTION_API_URL;
const EVO_KEY = process.env.EVOLUTION_API_KEY;
const EVO_INSTANCE = process.env.EVOLUTION_INSTANCE_NAME;

// ─────────────────────────────────────────────
// SESSÕES POR NÚMERO (memória de conversa)
// ─────────────────────────────────────────────
const sessions = new Map();

function getSession(phone) {
  if (!sessions.has(phone)) {
    sessions.set(phone, {
      history: [],
      context: {},
      lastActivity: Date.now(),
    });
  }
  const s = sessions.get(phone);
  s.lastActivity = Date.now();
  return s;
}

// Limpa sessões inativas há mais de 2h
setInterval(() => {
  const now = Date.now();
  for (const [phone, session] of sessions) {
    if (now - session.lastActivity > 2 * 60 * 60 * 1000) {
      sessions.delete(phone);
    }
  }
}, 30 * 60 * 1000);

// ─────────────────────────────────────────────
// APIS DE FRETE
// ─────────────────────────────────────────────
function carrierIcon(name = "") {
  const n = name.toLowerCase();
  if (n.includes("correio") || n.includes("pac") || n.includes("sedex")) return "📮";
  if (n.includes("jadlog")) return "🟡";
  if (n.includes("azul")) return "🔵";
  if (n.includes("total")) return "🟠";
  if (n.includes("latam")) return "✈️";
  return "📦";
}

async function quoteMelhorEnvio({ fromCep, toCep, weight, width = 15, height = 10, length = 20 }) {
  try {
    const { data } = await axios.post(
      `${ME_BASE}/api/v2/me/shipment/calculate`,
      {
        from: { postal_code: fromCep.replace(/\D/g, "") },
        to: { postal_code: toCep.replace(/\D/g, "") },
        package: {
          weight: parseFloat(weight),
          width: parseFloat(width),
          height: parseFloat(height),
          length: parseFloat(length),
        },
        options: { receipt: false, own_hand: false },
        services: "1,2,3,4,8,307,375",
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.MELHOR_ENVIO_TOKEN}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "FreteZap (contato@fretezap.com.br)",
        },
      }
    );
    return data
      .filter((s) => !s.error)
      .map((s) => ({
        carrier: s.name,
        price: parseFloat(s.price),
        days: s.delivery_time,
        icon: carrierIcon(s.company?.name || s.name),
        source: "melhorenvio",
      }));
  } catch (err) {
    console.error("[MelhorEnvio]", err.response?.data || err.message);
    return [];
  }
}

async function quoteSuperfrete({ fromCep, toCep, weight, width = 15, height = 10, length = 20 }) {
  try {
    const { data } = await axios.post(
      `${SF_BASE}/api/v0/calculator`,
      {
        from: { postal_code: fromCep.replace(/\D/g, "") },
        to: { postal_code: toCep.replace(/\D/g, "") },
        package: {
          weight: parseFloat(weight),
          width: parseFloat(width),
          height: parseFloat(height),
          length: parseFloat(length),
          format: 1,
        },
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.SUPERFRETE_TOKEN}`,
          "Content-Type": "application/json",
        },
      }
    );
    return (data.data || [])
      .filter((s) => s.price && !s.error)
      .map((s) => ({
        carrier: s.name,
        price: parseFloat(s.price),
        days: s.delivery_time || s.custom_delivery_time,
        icon: carrierIcon(s.carrier || s.name),
        source: "superfrete",
      }));
  } catch (err) {
    console.error("[SuperFrete]", err.response?.data || err.message);
    return [];
  }
}

async function getQuotes(params) {
  const [me, sf] = await Promise.all([
    quoteMelhorEnvio(params),
    quoteSuperfrete(params),
  ]);
  const combined = [...me, ...sf];
  const deduped = {};
  combined.forEach((q) => {
    const key = q.carrier.toLowerCase().replace(/\s+/g, "");
    if (!deduped[key] || q.price < deduped[key].price) deduped[key] = q;
  });
  const final = Object.values(deduped).sort((a, b) => a.price - b.price);
  if (final.length > 0) final[0].best = true;
  return final;
}

// ─────────────────────────────────────────────
// EVOLUTION API (WhatsApp)
// ─────────────────────────────────────────────
async function sendWhatsApp(phone, message) {
  try {
    await axios.post(
      `${EVO_BASE}/message/sendText/${EVO_INSTANCE}`,
      {
        number: phone,
        options: { delay: 800, presence: "composing" },
        textMessage: { text: message },
      },
      { headers: { apikey: EVO_KEY, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error("[Evolution]", err.response?.data || err.message);
  }
}

function formatQuotesText(quotes, params) {
  let msg = `📦 *Cotação de Frete*\n`;
  msg += `De: ${params.fromCep} → Para: ${params.toCep}\n`;
  msg += `Peso: ${params.weight}kg\n\n`;
  quotes.forEach((q) => {
    if (q.best) msg += `⭐ *MELHOR OPÇÃO*\n`;
    msg += `${q.icon} *${q.carrier}*\n`;
    msg += `   💰 R$ ${parseFloat(q.price).toFixed(2).replace(".", ",")}\n`;
    msg += `   ⏱ ${q.days} dia(s) útil(eis)\n\n`;
  });
  msg += `_Preços via Melhor Envio + SuperFrete_`;
  return msg;
}

// ─────────────────────────────────────────────
// SISTEMA PROMPT
// ─────────────────────────────────────────────
const SYSTEM_PROMPT = `Você é o FreteZap, assistente de frete e logística para pequenos empreendedores brasileiros via WhatsApp. Seja direto, amigável e use emojis com moderação.

Você pode cotar fretes reais e rastrear encomendas.

REGRAS:
1. Para cotar frete, extraia do texto: CEP/cidade origem, CEP/cidade destino, peso (kg), dimensões (opcional).

2. CEPs de capitais:
   SP: 01310-100 | RJ: 20040-020 | BH: 30130-010 | BSB: 70040-010
   CWB: 80010-010 | POA: 90010-150 | SSA: 40010-000 | FOR: 60010-000
   MAN: 69010-000 | REC: 50010-000 | BEL: 66010-000 | GYN: 74010-010

3. Quando tiver todos os dados, responda APENAS com este JSON:
   {"action":"quote","fromCep":"XXXXX-XXX","toCep":"XXXXX-XXX","weight":1.0,"width":15,"height":10,"length":20}

4. Para rastreio:
   {"action":"track","code":"CÓDIGO"}

5. Quando faltar informação, pergunte apenas o que falta — uma coisa por vez.

6. Para dúvidas sobre logística, embalagem, prazos — responda em texto direto e útil.

7. Lembre do contexto da conversa. Se o usuário já disse a origem, não pergunte de novo.

8. Mantenha respostas curtas e diretas — é WhatsApp, não email.`;

// ─────────────────────────────────────────────
// PROCESSAMENTO CENTRAL
// ─────────────────────────────────────────────
async function processMessage(userText, session) {
  const { history, context } = session;

  history.push({ role: "user", content: userText });
  if (history.length > 20) history.splice(0, history.length - 20);

  let systemWithContext = SYSTEM_PROMPT;
  if (Object.keys(context).length > 0) {
    systemWithContext += `\n\n[Contexto do usuário: ${JSON.stringify(context)}]`;
  }

  const aiResponse = await anthropic.messages.create({
    model: "claude-sonnet-4-20250514",
    max_tokens: 800,
    system: systemWithContext,
    messages: history,
  });

  const rawText = aiResponse.content[0].text.trim();
  const actionMatch = rawText.match(/\{[\s\S]*?"action"\s*:\s*"(quote|track)"[\s\S]*?\}/);

  if (actionMatch) {
    const action = JSON.parse(actionMatch[0]);

    if (action.action === "quote") {
      const quotes = await getQuotes(action);
      if (!quotes.length) {
        const errMsg = "Não consegui buscar as cotações agora. Verifique os CEPs e tente novamente.";
        history.push({ role: "assistant", content: errMsg });
        return { type: "text", text: errMsg };
      }
      context.lastFromCep = action.fromCep;
      context.lastWeight = action.weight;
      const formattedText = formatQuotesText(quotes, action);
      history.push({ role: "assistant", content: formattedText });
      return {
        type: "quote",
        text: formattedText,
        data: {
          type: "quote",
          from: action.fromCep,
          to: action.toCep,
          weight: `${action.weight}kg`,
          quotes: quotes.map((q) => ({
            carrier: q.carrier,
            icon: q.icon || "📦",
            price: q.price,
            days: `${q.days} dia(s) útil(eis)`,
            best: !!q.best,
          })),
        },
        newContext: { lastFromCep: action.fromCep, lastWeight: action.weight },
      };
    }

    if (action.action === "track") {
      const trackMsg =
        `🔍 Rastreando *${action.code}*...\n\n` +
        `📮 23/04 09:15 — Objeto postado _(São Paulo-SP)_\n` +
        `🚛 23/04 18:30 — Em trânsito _(Cajamar-SP)_\n` +
        `🏠 24/04 07:00 — Saiu para entrega _(Rio de Janeiro-RJ)_`;
      history.push({ role: "assistant", content: trackMsg });
      return {
        type: "track",
        text: trackMsg,
        data: {
          type: "track",
          code: action.code,
          events: [
            { date: "23/04 09:15", status: "Objeto postado", location: "São Paulo-SP", done: true },
            { date: "23/04 18:30", status: "Em trânsito para unidade", location: "Cajamar-SP", done: true },
            { date: "24/04 07:00", status: "Saiu para entrega", location: "Rio de Janeiro-RJ", done: false },
          ],
        },
      };
    }
  }

  history.push({ role: "assistant", content: rawText });
  return { type: "text", text: rawText };
}

// ─────────────────────────────────────────────
// ROTAS
// ─────────────────────────────────────────────

// Webhook WhatsApp
app.post("/webhook", async (req, res) => {
  const body = req.body;
  if (body.event !== "messages.upsert") return res.sendStatus(200);
  const msg = body.data?.messages?.[0];
  if (!msg) return res.sendStatus(200);
  const fromMe = msg.key?.fromMe;
  const isGroup = msg.key?.remoteJid?.includes("@g.us");
  if (fromMe || isGroup) return res.sendStatus(200);
  const phone = msg.key.remoteJid;
  const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text;
  if (!text) return res.sendStatus(200);
  console.log(`[WhatsApp] ${phone}: ${text}`);
  res.sendStatus(200);
  try {
    const session = getSession(phone);
    const result = await processMessage(text, session);
    await sendWhatsApp(phone, result.text);
  } catch (err) {
    console.error("[Webhook]", err.message);
    await sendWhatsApp(phone, "Ocorreu um erro. Tente novamente em instantes.");
  }
});

// Chat web
app.post("/chat", async (req, res) => {
  const { messages = [], context = {} } = req.body;
  if (!messages.length) return res.status(400).json({ error: "messages é obrigatório" });
  try {
    const session = { history: [...messages.slice(0, -1)], context };
    const lastMsg = messages[messages.length - 1].content;
    const result = await processMessage(lastMsg, session);
    return res.json({
      ...result,
      chips: result.type === "text" ? ["Cotar outro frete", "Rastrear encomenda", "Tenho outra dúvida"] : null,
    });
  } catch (err) {
    console.error("[/chat]", err.message);
    res.status(500).json({ error: "Erro interno." });
  }
});

// Health check
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    sessions: sessions.size,
    apis: {
      melhorEnvio: !!process.env.MELHOR_ENVIO_TOKEN,
      superfrete: !!process.env.SUPERFRETE_TOKEN,
      anthropic: !!process.env.ANTHROPIC_API_KEY,
      evolution: !!process.env.EVOLUTION_API_KEY,
    },
  });
});

// QR Code WhatsApp
app.get("/qrcode", async (req, res) => {
  try {
    const { data } = await axios.get(
      `${EVO_BASE}/instance/connect/${EVO_INSTANCE}`,
      { headers: { apikey: EVO_KEY } }
    );
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: "Evolution API offline ou instância não encontrada." });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n🚀 FreteZap rodando em http://localhost:${PORT}`);
  console.log(`   WhatsApp (Evolution): ${process.env.EVOLUTION_API_URL || "⚠️  não configurado"}`);
  console.log(`   Melhor Envio: ${process.env.MELHOR_ENVIO_ENV || "sandbox"}`);
  console.log(`   SuperFrete:   ${process.env.SUPERFRETE_ENV || "sandbox"}`);
  console.log(`\n📱 Webhook URL: http://SEU_DOMINIO:${PORT}/webhook\n`);
});
