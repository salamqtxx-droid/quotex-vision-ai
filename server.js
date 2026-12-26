import "dotenv/config";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import OpenAI from "openai";
import { normalizeAnalysis, minScoreFrom } from "./lib/normalize.js";
import path from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-flash-latest";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
const CLOUDFLARE_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "";
const CLOUDFLARE_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || process.env.CLOUDFLARE_API_KEY || "";
const CLOUDFLARE_MODEL = process.env.CLOUDFLARE_MODEL || "@cf/meta/llama-3.2-11b-vision-instruct";
const cloudflareReady = Boolean(CLOUDFLARE_ACCOUNT_ID && CLOUDFLARE_API_TOKEN);
const ZAI_API_KEY = process.env.ZAI_API_KEY || process.env.Z_AI_API_KEY || "";
const ZAI_MODEL = process.env.ZAI_MODEL || "glm-4.6v-flash";
const zaiReady = Boolean(ZAI_API_KEY);
const MAX_IMAGE_CHARS = 6_000_000;

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 45_000, maxRetries: 1 })
  : null;

// AI_PROVIDER: auto (default, Gemini first when its key is set), gemini, openai, cloudflare.
// Cloudflare Workers AI is also an automatic fallback in auto mode when
// CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN are set and the primary fails.
const requestedProvider = (process.env.AI_PROVIDER || "auto").toLowerCase();
const provider = requestedProvider === "gemini" ? "gemini"
  : requestedProvider === "openai" ? "openai"
  : requestedProvider === "cloudflare" ? "cloudflare"
  : GEMINI_API_KEY ? "gemini" : openai ? "openai" : "cloudflare";
const MODEL = provider === "gemini" ? GEMINI_MODEL
  : provider === "cloudflare" ? CLOUDFLARE_MODEL : OPENAI_MODEL;
const visionReady = provider === "gemini" ? Boolean(GEMINI_API_KEY)
  : provider === "cloudflare" ? cloudflareReady : Boolean(openai);

async function geminiRequest(model, prompt, mimeType, base64Data, fast = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), fast ? 18_000 : 35_000);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{
            role: "user",
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: base64Data } }
            ]
          }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.2 }
        })
      }
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = payload?.error?.message || `Gemini request failed (${response.status})`;
      throw Object.assign(new Error(message), {
        status: response.status,
        code: payload?.error?.status || null
      });
    }
    const parts = payload?.candidates?.[0]?.content?.parts || [];
    return parts.map(part => part.text || "").join("");
  } catch (error) {
    if (error?.name === "AbortError") {
      throw Object.assign(new Error("Gemini request timed out"), { name: "APIConnectionTimeoutError" });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function analyzeWithGemini(prompt, imageDataUrl, fast = false) {
  const match = imageDataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/i);
  if (!match) throw Object.assign(new Error("Invalid image data"), { status: 400 });
  // gemini-flash-latest can return 503 "high demand"; fall back to pinned
  // flash models (separate capacity/quota) before giving up.
  const fallbackModels = (process.env.GEMINI_FALLBACK_MODELS || "gemini-3.5-flash-lite,gemini-2.5-flash")
    .split(",").map(m => m.trim()).filter(Boolean);
  const models = [...new Set([GEMINI_MODEL, ...fallbackModels])];
  let lastError = null;
  for (const model of models) {
    for (let attempt = 0; attempt < (fast ? 1 : 2); attempt++) {
      try {
        return await geminiRequest(model, prompt, match[1].toLowerCase(), match[2], fast);
      } catch (error) {
        lastError = error;
        const retryable = error?.name === "APIConnectionTimeoutError"
          || [429, 500, 502, 503, 504].includes(error?.status);
        console.warn(`Gemini model ${model} attempt ${attempt + 1} failed:`, error?.status || error?.name, error?.message);
        if (!retryable) throw error;
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, fast ? 500 : 1500));
      }
    }
  }
  throw lastError;
}

async function cloudflareRequest(model, prompt, imageDataUrl, fast = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), fast ? 15_000 : 45_000);
  try {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(CLOUDFLARE_ACCOUNT_ID)}/ai/run/${model}`,
      {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${CLOUDFLARE_API_TOKEN}`
        },
        body: JSON.stringify({
          messages: [{
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: imageDataUrl } }
            ]
          }],
          temperature: 0.2,
          max_tokens: 700
        })
      }
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.success === false) {
      const message = payload?.errors?.[0]?.message
        || payload?.error?.message
        || `Cloudflare request failed (${response.status})`;
      throw Object.assign(new Error(message), {
        status: response.status,
        code: payload?.errors?.[0]?.code || null
      });
    }
    const result = payload?.result ?? payload;
    if (typeof result?.response === "string") return result.response;
    const content = result?.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.map(part => part.text || "").join("");
    return "";
  } catch (error) {
    if (error?.name === "AbortError") {
      throw Object.assign(new Error("Cloudflare request timed out"), { name: "APIConnectionTimeoutError" });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function analyzeWithCloudflare(prompt, imageDataUrl, fast = false) {
  const fallbackModels = (process.env.CLOUDFLARE_FALLBACK_MODELS || "@cf/meta/llama-4-scout-17b-16e-instruct")
    .split(",").map(m => m.trim()).filter(Boolean);
  const models = [...new Set([CLOUDFLARE_MODEL, ...fallbackModels])];
  let lastError = null;
  for (const model of models) {
    try {
      const text = await cloudflareRequest(model, prompt, imageDataUrl, fast);
      if (text) return text;
      lastError = new Error("Cloudflare returned an empty response");
    } catch (error) {
      lastError = error;
      console.warn(`Cloudflare model ${model} failed:`, error?.status || error?.name, error?.message);
      // Meta Llama models need a one-time "agree" prompt per account.
      if (error?.status === 403 && /Model Agreement/i.test(error?.message || "")) {
        try {
          await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(CLOUDFLARE_ACCOUNT_ID)}/ai/run/${model}`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${CLOUDFLARE_API_TOKEN}`
              },
              body: JSON.stringify({ prompt: "agree" })
            }
          );
          console.log(`Cloudflare model agreement accepted for ${model}, retrying`);
          const text = await cloudflareRequest(model, prompt, imageDataUrl, fast);
          if (text) return text;
        } catch (retryError) {
          lastError = retryError;
          console.warn(`Cloudflare agreement retry failed for ${model}:`,
            retryError?.status || retryError?.name, retryError?.message);
        }
        continue;
      }
      if ([400, 401].includes(error?.status)) throw error;
    }
  }
  throw lastError;
}

// Z.ai GLM-4.6V-Flash: free vision model, OpenAI-compatible endpoint.
async function analyzeWithZai(prompt, imageDataUrl, fast = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), fast ? 20_000 : 40_000);
  try {
    const response = await fetch("https://api.z.ai/api/paas/v4/chat/completions", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${ZAI_API_KEY}`
      },
      body: JSON.stringify({
        model: ZAI_MODEL,
        temperature: 0.2,
        messages: [{
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: imageDataUrl } }
          ]
        }]
      })
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body?.error?.message || `Z.ai request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    const text = body?.choices?.[0]?.message?.content;
    if (!text) throw new Error("Z.ai returned an empty response");
    return typeof text === "string" ? text : JSON.stringify(text);
  } finally {
    clearTimeout(timer);
  }
}

async function askPrimary(prompt, image, fast = false) {
  if (provider === "gemini") return analyzeWithGemini(prompt, image, fast);
  if (provider === "cloudflare") return analyzeWithCloudflare(prompt, image, fast);
  const result = await openai.responses.create({
    model: OPENAI_MODEL,
    input: [{
      role: "user",
      content: [
        { type: "input_text", text: prompt },
        { type: "input_image", image_url: image, detail: "high" }
      ]
    }]
  });
  return result.output_text || "";
}

async function askModel(prompt, image, fast = false) {
  try {
    return await askPrimary(prompt, image, fast);
  } catch (error) {
    // Automatic Cloudflare fallback: Gemini/OpenAI busy, quota or down.
    if (provider !== "cloudflare" && cloudflareReady) {
      console.warn(`Primary provider ${provider} failed, trying Cloudflare fallback:`,
        error?.status || error?.name, error?.message);
      return analyzeWithCloudflare(prompt, image, fast);
    }
    throw error;
  }
}


// Ensemble: Gemini + Cloudflare analyze the same chart in parallel and the
// scores are averaged. Agreement = stronger signal, disagreement = WAIT.
async function askEnsemble(prompt, image, fast = false) {
  const jobs = [{ name: provider, run: () => askPrimary(prompt, image, fast) }];
  if (provider !== "cloudflare" && cloudflareReady) {
    jobs.push({ name: "cloudflare", run: () => analyzeWithCloudflare(prompt, image, fast) });
  }
  if (zaiReady) {
    jobs.push({ name: "zai", run: () => analyzeWithZai(prompt, image, fast) });
  }
  // Hard deadline: a slow member must not delay the signal. Members that
  // miss the deadline are dropped; the rest still vote.
  const deadlineMs = fast ? 24_000 : 45_000;
  const withDeadline = job => Promise.race([
    job.run(),
    new Promise((_, reject) => setTimeout(
      () => reject(Object.assign(new Error(`${job.name} missed ensemble deadline`), { name: "EnsembleTimeout" })),
      deadlineMs))
  ]);
  const settled = await Promise.allSettled(jobs.map(withDeadline));
  const results = [];
  settled.forEach((outcome, i) => {
    if (outcome.status === "fulfilled") {
      const match = String(outcome.value).match(/\{[\s\S]*\}/);
      let parsed = null;
      if (match) { try { parsed = JSON.parse(match[0]); } catch {} }
      if (!parsed) {
        // Some models (Cloudflare Llama) answer in markdown, not JSON.
        const text = String(outcome.value);
        const sig = text.match(/signal[^A-Z]*(CALL|PUT|WAIT)/i)?.[1]?.toUpperCase();
        const bull = text.match(/bullish[^0-9]*(\d{1,3})/i)?.[1];
        const bear = text.match(/bearish[^0-9]*(\d{1,3})/i)?.[1];
        if (sig) parsed = {
          signal: sig,
          bullish_score: bull ? Number(bull) : sig === "CALL" ? 70 : 40,
          bearish_score: bear ? Number(bear) : sig === "PUT" ? 70 : 40,
          confidence: "MEDIUM", data_quality: "medium",
          asset_detected: "unknown", timeframe_detected: "unknown",
          reason: text.replace(/[*#]/g, "").slice(0, 160),
          caution: "Visual analysis can be wrong."
        };
      }
      if (parsed) results.push({ name: jobs[i].name, data: parsed });
      else console.warn(`Ensemble member ${jobs[i].name} returned unparseable output:`,
        String(outcome.value).slice(0, 200));
    } else {
      console.warn(`Ensemble member ${jobs[i].name} failed:`,
        outcome.reason?.status || outcome.reason?.name, outcome.reason?.message);
    }
  });
  if (!results.length) throw settled[0].reason || new Error("All AI providers failed");
  if (results.length === 1) return JSON.stringify(results[0].data);

  const avg = (list, key) => Math.round(list.reduce((sum, r) => sum + (Number(r.data[key]) || 0), 0) / list.length);
  let bullish = avg(results, "bullish_score"), bearish = avg(results, "bearish_score");
  const signals = results.map(r => r.data.signal);
  const calls = signals.filter(x => x === "CALL").length;
  const puts = signals.filter(x => x === "PUT").length;
  // Majority wins: 2+ of 3 on one side. A 1-1 split (third WAIT/failed) = WAIT.
  const majority = calls >= 2 && calls > puts ? "CALL"
    : puts >= 2 && puts > calls ? "PUT" : null;
  const agree = Boolean(majority);
  const conflict = calls > 0 && puts > 0 && !majority;
  // Majority rule (Salam): if 2 of 3 agree, take that signal. The winning
  // side's score comes from the agreeing members only, so a dissenting
  // member cannot dilute it below the minimum and force WAIT.
  if (majority) {
    const winners = results.filter(r => r.data.signal === majority);
    if (majority === "CALL") bullish = Math.max(bullish, avg(winners, "bullish_score"));
    else bearish = Math.max(bearish, avg(winners, "bearish_score"));
  }
  const medianLevel = (rs, key) => {
    const ys = rs.map(r => r.data[key]?.y_percent).filter(x => Number.isFinite(x)).sort((a,b)=>a-b);
    const ps = rs.map(r => r.data[key]?.price).filter(x => Number.isFinite(x)).sort((a,b)=>a-b);
    return ys.length ? { price: ps.length ? ps[Math.floor(ps.length/2)] : null, y_percent: ys[Math.floor(ys.length/2)] } : null;
  };
  const primary = results[0].data;
  const noChartVotes = results.filter(r => r.data.chart_visible === false).length;
  const chartVisible = noChartVotes * 2 <= results.length;
  const prices = results.map(r => r.data.current_price).filter(x => Number.isFinite(x)).sort((a,b)=>a-b);
  const merged = {
    ...primary,
    current_price: prices.length ? prices[Math.floor(prices.length/2)] : null,
    support_level: medianLevel(results, "support_level"),
    resistance_level: medianLevel(results, "resistance_level"),
    trend_line: results.map(r => r.data.trend_line).find(t => t && Number.isFinite(t.x1_percent)) || null,
    hidden_support: medianLevel(results, "hidden_support"),
    hidden_resistance: medianLevel(results, "hidden_resistance"),
    trend_line_upper: results.map(r => r.data.trend_line_upper).find(t => t && Number.isFinite(t.x1_percent)) || null,
    chart_visible: chartVisible,
    bullish_score: bullish,
    bearish_score: bearish,
    // Both must not fight: CALL vs PUT disagreement means no trade.
    signal: !chartVisible ? "WAIT" : majority || (conflict ? "WAIT"
      : bullish > bearish ? "CALL" : bearish > bullish ? "PUT" : "WAIT"),
    confidence: agree ? "HIGH" : conflict ? "LOW" : "MEDIUM",
    data_quality: results.some(r => r.data.data_quality === "low") && !agree ? "low" : primary.data_quality,
    reason: !chartVisible ? "Ami chart dekhte pacchi na. Quotex chart kholo."
      : results.map(r => `${r.name}: ${r.data.reason || ""}`).join(" | ").slice(0, 700),
    caution: conflict
      ? "AI ra ulta signal diche, tai WAIT. " + (primary.caution || "")
      : (primary.caution || "Visual analysis can be wrong.")
  };
  console.log(`Ensemble: ${results.map(r => `${r.name}=${r.data.signal}(${r.data.bullish_score}/${r.data.bearish_score})`).join(" ")} -> ${merged.signal}(${bullish}/${bearish})`);
  return JSON.stringify(merged);
}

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
  limit: Number(process.env.MAX_REQUESTS_PER_MINUTE || 30),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many analysis requests. Please wait a moment and try again." }
});
app.use(["/api/analyze", "/api/result"], limiter);

// Optional app-token lock: set APP_ACCESS_TOKEN_SHA256 in Render to the
// SHA-256 hex of the token built into the APK. Without it the API is open
// (anyone with the URL can burn AI quota), so enabling it is recommended.
const APP_TOKEN_HASH = (process.env.APP_ACCESS_TOKEN_SHA256 || "").trim().toLowerCase();
function requireAppToken(req, res, next) {
  if (!APP_TOKEN_HASH) return next();
  const token = req.get("x-app-token") || "";
  const hash = createHash("sha256").update(token).digest("hex");
  const ok = hash.length === APP_TOKEN_HASH.length &&
    timingSafeEqual(Buffer.from(hash), Buffer.from(APP_TOKEN_HASH));
  if (!ok) return res.status(401).json({ error: "Unauthorized app. Update the APK." });
  return next();
}
app.use(["/api/analyze", "/api/result"], requireAppToken);

app.get("/api/config", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    ok: true,
    leadSeconds: Number(process.env.APP_LEAD_SECONDS || 15),
    minScore: Number(process.env.APP_MIN_SCORE || 65),
    timeframeSeconds: Number(process.env.APP_TIMEFRAME_SECONDS || 60),
    notice: process.env.APP_NOTICE || "",
    version: process.env.APP_VERSION_LABEL || "9.1",
    minVersionCode: Number(process.env.APP_MIN_VERSION_CODE || 67),
    latestVersionCode: Number(process.env.APP_LATEST_VERSION_CODE || 67)
  });
});

app.get("/api/health", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, visionReady, service: "Quotex Vision AI" });
});

// Reads the direction of one already-closed candle, used to mark WIN / LOSS.
function validImageDataUrl(image) {
  if (typeof image !== "string" || image.length > MAX_IMAGE_CHARS) return false;
  const match = image.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return false;
  try {
    const head = Buffer.from(match[2].slice(0, 24), "base64");
    if (match[1] === "jpeg") return head[0] === 0xff && head[1] === 0xd8;
    if (match[1] === "png") return head[0] === 0x89 && head[1] === 0x50;
    return head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WEBP";
  } catch { return false; }
}

app.post("/api/result", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    if (!visionReady) return res.status(503).json({ error: "AI service is not configured." });
    const { image, position } = req.body ?? {};
    if (!validImageDataUrl(image) ||
        !Number.isInteger(position) || position < 1 || position > 4) {
      return res.status(400).json({ error: "Invalid result check request." });
    }
    const prompt = `Read this candlestick chart screenshot. The rightmost candle is still forming: call it position 0.
Count leftwards. Report the candle at position ${position}.
Green/bullish body = "UP". Red/bearish body = "DOWN". No body (open equals close) = "FLAT".
If you cannot see that candle clearly, answer "UNKNOWN". Do not guess.
Return JSON only: {"direction": "UP" | "DOWN" | "FLAT" | "UNKNOWN"}`;
    const text = await askModel(prompt, image);
    let direction = "UNKNOWN";
    try { direction = JSON.parse(text.match(/\{[\s\S]*\}/)[0]).direction; } catch {}
    if (!["UP", "DOWN", "FLAT"].includes(direction)) direction = "UNKNOWN";
    return res.json({ direction });
  } catch (error) {
    console.error("Result check failed:", { status: error?.status ?? null, name: error?.name ?? null, message: error?.message });
    return res.status(502).json({ error: "Result check failed." });
  }
});

app.post("/api/analyze", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    if (!visionReady) {
      return res.status(503).json({ error: "AI service is not configured. Add GEMINI_API_KEY (free from Google AI Studio), CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN, or OPENAI_API_KEY in Render > Environment." });
    }

    const { image, timeframe, asset } = req.body ?? {};
    if (!validImageDataUrl(image)) {
      return res.status(400).json({ error: "Upload or capture a valid JPEG, PNG, or WebP chart image (max about 4.5 MB)." });
    }
    if (typeof asset !== "string" || asset.length > 40 ||
        typeof timeframe !== "string" || timeframe.length > 30 ||
        /[^\w\s\/().\-]/.test(asset) || /[^\w\s]/.test(timeframe)) {
      return res.status(400).json({ error: "Invalid asset or timeframe setting." });
    }

    const minScore = minScoreFrom(req.body.minScore);

    const prompt = `You are a cautious visual chart-reading assistant. You are NOT a trading oracle.
Analyze only information visibly present in the supplied screenshot. Do not invent price values, indicators, asset labels, countdowns, candle colors or hidden market data.
Task: assess the possible direction of the NEXT candle from visible price action.
Consider the latest visible candles, candle body/wick proportions, momentum, visible support/resistance and only indicators that can actually be read.

STRATEGY CHECKLIST (from the user's books — check each visibly, name any match in "reason"):
Price-action strategies:
1. Volume Oscillator opposite colour: if a Volume Oscillator panel is visible and its bars are consistently opposite colour to the candles (red candle/green bar, green candle/red bar) with no nearby support/resistance, next candle tends to continue the alternation pattern.
2. Doji in trend: doji inside a clear uptrend -> next candle green (CALL); doji in clear downtrend -> next red (PUT). Only in trend market, no nearby SNR level.
3. Gap up/down in trend: gap-up candle in uptrend -> CALL; gap-down in downtrend -> PUT. Trend market only.
4. SNR level: uptrend price reaching support and holding -> CALL; downtrend price reaching resistance and rejecting -> PUT.
5. Head vs tail: in continuing uptrend, previous green candle whose upper wick (head) is larger than lower wick (tail) supports CALL; mirror for red in downtrend -> PUT.
6. Complete V: a completed V (sharp down then sharp up back to start) or inverted V often reverses at completion.
7. SNR breakout: candle body mostly (60%+) beyond the level -> reversal next candle; body only ~30% beyond -> same direction continuation. Applies in ranging market.
8. Three White Soldiers: after 3 strong green candles and a pullback, a candle closing above the soldiers' high -> CALL.
9. Three Black Crows: after 3 strong red candles and a pullback, a candle closing below the crows' low -> PUT.
Reversal candlestick patterns (stronger at support/resistance or after extended trend):
Bullish: Abandoned Baby Bottom, Bullish Engulfing, Bullish Doji Star, Bullish Harami, Piercing Line, Morning Star, Hammer (small body, lower shadow 2x+ body, at bottom), Inverted Hammer, Dragonfly Doji, Tweezer Bottoms.
Bearish: Abandoned Baby Top, Bearish Engulfing, Bearish Doji Star, Bearish Harami, Dark Cloud Cover, Evening Star, Hanging Man (at top), Shooting Star, Gravestone Doji, Tweezer Tops.
Indecision: Doji, Spinning Top High Wave — these alone mean WAIT unless trend + level confirm direction (strategy 2).
ENTRY RULES (strict, from the user):
- NEVER signal an entry in the middle of a candle. Entry is only at candle opening (first seconds of the new candle), based on the just-closed candle.
- Safety margin required: CALL only if opening price still has room above (not already pushed into resistance/top); PUT only if room below (not already pushed into support/bottom). If price already moved strongly in the signal direction before opening, margin is gone -> WAIT.
- Mid-candle entry increases loss chance; when in doubt, WAIT for the next candle opening.
SCORING: when a checklist strategy or named pattern clearly matches AND trend/level agree, score that side 75-90. Pattern alone without trend/level agreement: 65-74. No pattern and mixed candles: both sides below 65 and WAIT. Do not default to WAIT when a clear pattern + trend alignment is visible.
FIRST CHECK — is a trading candlestick/line chart actually visible in this image? If the screen shows anything else (home screen, another app, chat, settings, browser page, video, blank screen, or no readable candles), set "chart_visible": false, signal WAIT, both scores 0, data_quality "low", reason exactly "Ami chart dekhte pacchi na. Quotex chart kholo." Do not invent a signal from a non-chart screen. If ANY green/red candlesticks or a price line with price axis labels are visible anywhere in the image, set "chart_visible": true even if banners, buttons or popups cover part of it. Only set false when no candles/price line exist at all.
If the chart is unclear, cropped, too small, obscured, or the candle sequence cannot be read, choose WAIT and set data_quality to "low".
Scores are subjective visual-evidence scores, NOT calibrated probabilities, win rates, or likelihood guarantees.
Avoid overconfidence. A CALL/PUT is only a tentative directional assessment. When one side is clearly stronger, say so; use WAIT when the two sides are close or the chart is unreadable.
User-selected asset: ${asset} (if this says auto-detect, read the asset/pair label visibly shown in the screenshot and return it in asset_detected; never guess a label that is not visible)
User-selected timeframe: ${timeframe} (also return the timeframe visibly shown in the screenshot in timeframe_detected when readable)

Return one JSON object only, with exactly these fields:
{
  "chart_visible": true | false,
  "signal": "CALL" | "PUT" | "WAIT",
  "bullish_score": integer 0-100,
  "bearish_score": integer 0-100,
  "confidence": "LOW" | "MEDIUM" | "HIGH",
  "data_quality": "low" | "medium" | "high",
  "asset_detected": "visible label or unknown",
  "current_price": number or null (read the visible current price label exactly; null if not readable, never guess),
  "support_level": {"price": number or null, "y_percent": number 0-100} (strongest support: price read from axis, y_percent = vertical position in the image from top; null price if none),
  "resistance_level": {"price": number or null, "y_percent": number 0-100} (strongest resistance, same format),
  "trend_line": {"x1_percent": number 0-100, "y1_percent": number 0-100, "x2_percent": number 0-100, "y2_percent": number 0-100, "direction": "up"|"down"|"sideway"} or null (LOWER trend line through swing lows; positions in image percent from left/top),
  "hidden_support": {"price": number or null, "y_percent": number 0-100} (hidden/minor support inside the range where price reacted before but is not obvious),
  "hidden_resistance": {"price": number or null, "y_percent": number 0-100} (hidden/minor resistance inside the range),
  "trend_line_upper": {"x1_percent": number 0-100, "y1_percent": number 0-100, "x2_percent": number 0-100, "y2_percent": number 0-100, "direction": "up"|"down"|"sideway"} or null (UPPER trend line through swing highs, parallel channel with lower),
  "timeframe_detected": "visible timeframe or unknown",
  "reason": "one or two concise sentences",
  "caution": "one concise limitation"
}
Rules: use CALL only if bullish_score is ${minScore} or more, PUT only if bearish_score is ${minScore} or more, otherwise WAIT. Score honestly; do not inflate to reach that number. If data_quality is low, signal MUST be WAIT and confidence MUST be LOW. Never claim guaranteed profits or tell the user to invest a particular amount.`;

    const textOutput = await askEnsemble(prompt, image, req.body?.fast === true);
    const jsonMatch = textOutput.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return res.status(502).json({ error: "The AI response could not be read. Capture the chart again." });

    let parsed;
    try { parsed = JSON.parse(jsonMatch[0]); }
    catch { return res.status(502).json({ error: "The AI returned invalid structured data. Please retry." }); }

    const data = normalizeAnalysis(parsed, minScore);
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
      400: `AI provider (${provider}) rejected the request (bad image, invalid key, or unsupported model setting). Try a clearer, smaller screenshot; if it repeats, check the API key and model in Render > Environment.`,
      401: `AI key was rejected by ${provider} (invalid or revoked key). Replace ${provider === "gemini" ? "GEMINI_API_KEY" : provider === "cloudflare" ? "CLOUDFLARE_API_TOKEN" : "OPENAI_API_KEY"} in Render > Environment with a valid new key, then redeploy. Do not put the key in GitHub or chat.`,
      403: `AI key was rejected or this key/project cannot use the configured ${provider} model. Check the key, project model access and billing/quota, or change the model in Render > Environment.`,
      404: `Configured AI model "${MODEL}" was not found for this key/project. Change the model in Render > Environment to a vision model your project can use, then redeploy.`,
      408: "AI request timed out. Try again with a smaller screenshot.",
      503: "AI model ekhn high demand e ache (503). Kichukhon por abar try koro.",
      429: provider === "gemini" ? "Gemini free quota/rate limit hit. Wait a minute or until the daily free limit resets, or use another Gemini key/project." : "OpenAI quota/rate limit hit — usually no credit/billing on the OpenAI account, or too many requests. Check OpenAI billing and usage limits, then try again."
    };
    if (/api key not valid|invalid api key/i.test(error?.message || "")) error.status = 401;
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
  console.log(`AI provider: ${provider}, model: ${MODEL}, ready: ${visionReady}`);
  if (!visionReady) console.warn("AI is disabled: configure GEMINI_API_KEY, CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN, or OPENAI_API_KEY");
});