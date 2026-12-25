import "dotenv/config";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import OpenAI from "openai";
import { normalizeAnalysis } from "./lib/normalize.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";
const MAX_IMAGE_CHARS = 6_000_000;

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 45_000, maxRetries: 1 })
  : null;

app.disable("x-powered-by");
// Render sits behind a proxy; without this express-rate-limit rejects
// requests carrying X-Forwarded-For in production.
app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "blob:"],
      mediaSrc: ["'self'", "blob:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: null
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: "7mb" }));
app.use(express.static(path.join(__dirname, "public"), {
  etag: true,
  maxAge: process.env.NODE_ENV === "production" ? "1h" : 0
}));

const limiter = rateLimit({
  windowMs: 60_000,
  limit: Number(process.env.MAX_REQUESTS_PER_MINUTE || 12),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many analysis requests. Please wait a moment and try again." }
});
app.use("/api/analyze", limiter);

app.get("/api/health", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    ok: true,
    visionReady: Boolean(openai),
    model: MODEL,
    maxImageBytes: 4_500_000,
    service: "Quotex Vision AI"
  });
});

app.post("/api/analyze", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    if (!openai) {
      return res.status(503).json({ error: "AI service is not configured. Add OPENAI_API_KEY to the server .env file." });
    }

    const { image, timeframe, asset } = req.body ?? {};
    if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp);base64,/i.test(image)) {
      return res.status(400).json({ error: "Upload or capture a JPEG, PNG, or WebP chart image." });
    }
    if (image.length > MAX_IMAGE_CHARS) {
      return res.status(413).json({ error: "Screenshot is too large. Reduce screen resolution and try again." });
    }
    if (typeof asset !== "string" || asset.length > 40 ||
        typeof timeframe !== "string" || timeframe.length > 30) {
      return res.status(400).json({ error: "Invalid asset or timeframe setting." });
    }

    const prompt = `You are a cautious visual chart-reading assistant. You are NOT a trading oracle.
Analyze only information visibly present in the supplied screenshot. Do not invent price values, indicators, asset labels, countdowns, candle colors or hidden market data.
Task: assess the possible direction of the NEXT candle from visible price action.
Consider the latest visible candles, candle body/wick proportions, momentum, visible support/resistance and only indicators that can actually be read.
If the chart is unclear, cropped, too small, obscured, or the candle sequence cannot be read, choose WAIT and set data_quality to "low".
Scores are subjective visual-evidence scores, NOT calibrated probabilities, win rates, or likelihood guarantees.
Avoid overconfidence. A CALL/PUT is only a tentative directional assessment; WAIT is preferred when evidence is mixed.
User-selected asset: ${asset} (if this says auto-detect, read the asset/pair label visibly shown in the screenshot and return it in asset_detected; never guess a label that is not visible)
User-selected timeframe: ${timeframe} (also return the timeframe visibly shown in the screenshot in timeframe_detected when readable)

Return one JSON object only, with exactly these fields:
{
  "signal": "CALL" | "PUT" | "WAIT",
  "bullish_score": integer 0-100,
  "bearish_score": integer 0-100,
  "confidence": "LOW" | "MEDIUM" | "HIGH",
  "data_quality": "low" | "medium" | "high",
  "asset_detected": "visible label or unknown",
  "timeframe_detected": "visible timeframe or unknown",
  "reason": "one or two concise sentences",
  "caution": "one concise limitation"
}
Rules: if data_quality is low, signal MUST be WAIT and confidence MUST be LOW. Never claim guaranteed profits or tell the user to invest a particular amount.`;

    const result = await openai.responses.create({
      model: MODEL,
      input: [{
        role: "user",
        content: [
          { type: "input_text", text: prompt },
          { type: "input_image", image_url: image, detail: "high" }
        ]
      }]
    });

    const textOutput = result.output_text || "";
    const jsonMatch = textOutput.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return res.status(502).json({ error: "The AI response could not be read. Capture the chart again." });

    let parsed;
    try { parsed = JSON.parse(jsonMatch[0]); }
    catch { return res.status(502).json({ error: "The AI returned invalid structured data. Please retry." }); }

    const data = normalizeAnalysis(parsed);
    return res.json(data);
  } catch (error) {
    // Log status/code/type only — never the API key or image data.
    console.error("Analysis request failed:", {
      status: error?.status ?? null,
      code: error?.code ?? null,
      type: error?.type ?? null,
      name: error?.name ?? null,
      message: error?.message || String(error)
    });
    const messages = {
      400: "OpenAI rejected the request (bad image or unsupported model setting). Try a clearer, smaller screenshot; if it repeats, check OPENAI_MODEL in Render > Environment.",
      401: "AI key was rejected by OpenAI (invalid or revoked key). Replace OPENAI_API_KEY in Render > Environment with a valid new key, then redeploy. Do not put the key in GitHub or chat.",
      403: "AI key was accepted but this key/project cannot use the configured model. Check the OpenAI project model access and billing, or change OPENAI_MODEL in Render > Environment.",
      404: `Configured AI model "${MODEL}" was not found for this key/project. Change OPENAI_MODEL in Render > Environment to a vision model your OpenAI project can use, then redeploy.`,
      408: "AI request timed out. Try again with a smaller screenshot.",
      429: "OpenAI quota/rate limit hit — usually no credit/billing on the OpenAI account, or too many requests. Check OpenAI billing and usage limits, then try again."
    };
    const isTimeout = error?.name === "APIConnectionTimeoutError";
    const status = messages[error?.status] || isTimeout ? 502 : 500;
    return res.status(status).json({
      error: messages[error?.status]
        || (isTimeout ? messages[408] : "Analysis failed. Check server logs, internet connection and AI service availability.")
    });
  }
});


app.use((error, _req, res, _next) => {
  if (error?.type === "entity.too.large") {
    return res.status(413).json({ error: "Request is too large. Use a smaller screenshot." });
  }
  console.error("Unhandled server error:", error?.message || error);
  res.status(500).json({ error: "Unexpected server error." });
});

app.listen(PORT, () => {
  console.log(`Quotex Vision AI listening on http://localhost:${PORT}`);
  if (!openai) console.warn("AI is disabled: configure OPENAI_API_KEY in .env");
});