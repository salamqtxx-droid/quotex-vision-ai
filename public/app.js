const $ = (id) => document.getElementById(id);
const state = {
  stream: null, uploadedDataUrl: null, busy: false, lastBoundary: null,
  verifying: false, shotAt: null, resultFor: null, timerId: null, countdownId: null, signals: [], speechQueue: [], speaking: false,
  lastDurationMs: 12000 // measured AI round-trip; scheduler starts this early so the signal lands before the candle
};

// Android/iOS phone browsers do not expose getDisplayMedia(), so screen
// sharing only works on desktop Chromium. Phones must upload screenshots.
const screenShareSupported = Boolean(navigator.mediaDevices?.getDisplayMedia);

const STORAGE_KEY = "qv-ai-signal-journal-v2";
const MAX_HISTORY = 50;

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toast.timeout);
  toast.timeout = setTimeout(() => node.classList.remove("show"), 3500);
}
function safeText(value, fallback = "—") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}
function loadJournal() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    state.signals = Array.isArray(stored) ? stored.slice(0, MAX_HISTORY) : [];
  } catch { state.signals = []; }
  renderJournal();
}
function persistJournal() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.signals)); }
  catch { toast("Browser storage is full; recent journal may not persist."); }
}
async function checkHealth() {
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    if (!response.ok) throw new Error("Server unavailable");
    const data = await response.json();
    $("healthText").textContent = data.visionReady ? `AI SERVICE READY · ${data.provider || "ai"} · ${data.model}` : "AI KEY NOT CONFIGURED";
    $("healthDot").style.background = data.visionReady ? "var(--green)" : "var(--red)";
    $("healthDot").style.color = data.visionReady ? "var(--green)" : "var(--red)";
  } catch {
    $("healthText").textContent = "SERVER CONNECTION ERROR";
    $("healthDot").style.background = "var(--red)";
  }
}

function applyScreenShareSupport() {
  if (screenShareSupported) return;
  $("shareBtn").disabled = true;
  $("shareBtn").innerHTML = "<span>▣</span> Screen share not supported on this phone";
  $("stopBtn").disabled = true;
  $("shareBadge").textContent = "USE SCREENSHOT UPLOAD";
  $("captureMeta").textContent = "Phone browser e screen share nai — chart er screenshot upload koro, tarpor Analyze chap daw";
  $("autoToggle").checked = false;
  $("autoToggle").disabled = true;
  $("scheduleTitle").textContent = "Automatic analysis is off";
  $("scheduleHint").textContent = "Auto mode needs desktop screen sharing. On phone, upload a fresh screenshot for each manual analysis.";
}

function setSharingUI(active) {
  $("shareBtn").disabled = active || !screenShareSupported;
  $("stopBtn").disabled = !active;
  $("shareBadge").textContent = active ? "SCREEN CONNECTED" : "NOT CONNECTED";
  $("shareBadge").style.color = active ? "var(--green)" : "";
  $("screenVideo").classList.toggle("active", active);
  if (active) $("shotPreview").classList.remove("show");
  $("previewPlaceholder").hidden = active;
  $("captureMeta").textContent = active ? "Live screen source connected · frames captured on demand" : "Waiting for chart input";
  updateScheduleLabels();
}
async function startShare() {
  if (!screenShareSupported) {
    toast("Phone browser e screen share hoy na vai. Chart er screenshot upload koro, na hole desktop Chrome use koro."); return;
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 5, max: 10 } }, audio: false
    });
    state.stream = stream;
    $("screenVideo").srcObject = stream;
    await $("screenVideo").play().catch(() => {});
    state.uploadedDataUrl = null;
    stream.getVideoTracks()[0].addEventListener("ended", stopShare, { once: true });
    setSharingUI(true);
    toast("Screen sharing started. Keep the chart visible.");
  } catch (error) {
    if (error?.name !== "NotAllowedError") toast(`Could not start screen share: ${error.message || "browser restriction"}`);
  }
}
function stopShare() {
  if (state.stream) state.stream.getTracks().forEach(track => track.stop());
  state.stream = null;
  $("screenVideo").srcObject = null;
  setSharingUI(false);
  updateScheduleLabels();
}
$("shareBtn").addEventListener("click", startShare);
$("stopBtn").addEventListener("click", stopShare);

function canvasToDataUrl(source) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { alpha: false });
  const width = source.videoWidth || source.naturalWidth;
  const height = source.videoHeight || source.naturalHeight;
  if (!width || !height) throw new Error("Chart image is not ready yet.");
  const scale = Math.min(1, 1200 / width, 1200 / height);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.78);
}
async function loadScreenshot(file) {
  if (state.busy) { toast("Aager analysis sesh hok, tarpor upload koro."); $("uploadInput").value = ""; return; }
  if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    toast("Choose a JPG, PNG or WebP screenshot."); return;
  }
  if (file.size > 8 * 1024 * 1024) { toast("Screenshot must be smaller than 8 MB."); return; }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    state.uploadedDataUrl = canvasToDataUrl(image);
    state.shotAt = Math.min(Date.now(), file.lastModified || Date.now());
    $("previewPlaceholder").hidden = true;
    const sp = $("shotPreview"); sp.src = state.uploadedDataUrl; sp.classList.add("show");
    $("screenVideo").classList.remove("active");
    $("captureMeta").textContent = `Screenshot ready · ${(file.size / 1024).toFixed(0)} KB · auto analyzing`;
    toast("Screenshot ready. Auto analysis starting…");
    // Auto-analyze as soon as a screenshot is uploaded (no button press needed).
    analyze();
  } catch { toast("Could not read that image. Try another screenshot."); }
  finally { URL.revokeObjectURL(url); $("uploadInput").value = ""; }
}
$("uploadInput").addEventListener("change", event => loadScreenshot(event.target.files?.[0]));

function captureFrame() {
  if (state.stream && $("screenVideo").readyState >= 2) return canvasToDataUrl($("screenVideo"));
  if (state.uploadedDataUrl) return state.uploadedDataUrl;
  throw new Error("Start screen sharing or upload a chart screenshot first.");
}
async function analyze({ automatic = false } = {}) {
  if (state.busy) return;
  if (automatic && !state.stream) return;
  state.busy = true;
  $("analyzeBtn").disabled = true;
  $("analyzeBtn").textContent = "Analyzing chart…";
  try {
    const image = captureFrame();
    const sp=$("shotPreview"); sp.src=image; sp.classList.add("show");
    $("screenVideo").classList.remove("active"); $("previewPlaceholder").hidden=true;
    const capturedAt = state.stream ? Date.now() : state.shotAt;
    const timeframe = Number($("timeframeSelect").value);
    const startedAt = Date.now();
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image,
        minScore: Number($("minScoreSelect").value),
        fast: true,
        asset: $("assetInput").value.trim().slice(0, 40) || "Auto-detect from screenshot",
        timeframe: $("timeframeSelect").selectedOptions[0].text
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Analysis failed (${response.status})`);
    // Remember how long the AI actually took so auto mode can start earlier.
    const tookMs = Date.now() - startedAt;
    state.lastDurationMs = Math.round(state.lastDurationMs * 0.5 + tookMs * 0.5);
    displaySignal(data, automatic, capturedAt, timeframe);
  } catch (error) {
    toast(error.message || "Analysis failed. Please retry.");
    announceError(error.message || "");
  } finally {
    state.busy = false;
    $("analyzeBtn").disabled = false;
    $("analyzeBtn").innerHTML = 'Analyze chart now <span>↗</span>';
  }
}
$("analyzeBtn").addEventListener("click", () => analyze());


function drawLevels(data) { const cv0=$("levelCanvas"); if(cv0){const c=cv0.getContext("2d"); c&&c.clearRect(0,0,cv0.width,cv0.height);} return; // levels removed, signal only
  const wrap = $("previewWrap"), cv = $("levelCanvas"); if (!wrap || !cv) return;
  cv.width = wrap.clientWidth; cv.height = wrap.clientHeight;
  const ctx = cv.getContext("2d"); ctx.clearRect(0,0,cv.width,cv.height);
  const line = (lv, color, label) => { if (!lv || lv.y_percent == null) return;
    const y = cv.height * lv.y_percent / 100; ctx.strokeStyle = color; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(cv.width,y); ctx.stroke();
    ctx.fillStyle = color; ctx.font = "bold 12px monospace";
    ctx.fillText(label + (lv.price != null ? " " + lv.price : ""), 6, Math.max(12, y - 4)); };
  line(data.support_level, "#2ecc71", "SUPPORT");
  line(data.resistance_level, "#ff4d4d", "RESISTANCE");
  line(data.hidden_support, "#7fdbca", "HIDDEN S");
  line(data.hidden_resistance, "#ffab91", "HIDDEN R");
  const trend = (tr) => { if (!tr) return;
    ctx.strokeStyle = tr.direction === "up" ? "#2ecc71" : tr.direction === "down" ? "#ff4d4d" : "#ffd166";
    ctx.lineWidth = 2; ctx.beginPath();
    ctx.moveTo(cv.width*tr.x1_percent/100, cv.height*tr.y1_percent/100);
    ctx.lineTo(cv.width*tr.x2_percent/100, cv.height*tr.y2_percent/100); ctx.stroke(); };
  trend(data.trend_line); trend(data.trend_line_upper);
}

function displaySignal(data, automatic, capturedAt, selectedTimeframe) {
  requestAnimationFrame(()=>drawLevels(data)); setTimeout(()=>drawLevels(data),300);
  const signal = ["CALL", "PUT", "WAIT"].includes(data.signal) ? data.signal : "WAIT";
  const quality = ["low", "medium", "high"].includes(data.data_quality) ? data.data_quality : "low";
  const normalized = { ...data, signal: quality === "low" ? "WAIT" : signal, data_quality: quality };
  const card = $("signalCard");
  card.className = `signal-card ${normalized.signal.toLowerCase()}`;
  $("signalValue").textContent = normalized.signal;
  $("signalIcon").textContent = normalized.signal === "CALL" ? "↗" : normalized.signal === "PUT" ? "↘" : "◌";
  $("signalSummary").textContent = normalized.signal === "WAIT"
    ? "Evidence is mixed or image quality is insufficient. No signal."
    : `Possible ${normalized.signal === "CALL" ? "upward" : "downward"} direction. Not a guaranteed outcome.`;
  $("signalSide").innerHTML = automatic ? "AUTO<br>ANALYSIS" : "MANUAL<br>ANALYSIS";
  const bull = clampScore(normalized.bullish_score), bear = clampScore(normalized.bearish_score);
  $("bullScore").textContent = `${bull}/100`; $("bearScore").textContent = `${bear}/100`;
  $("bullMeter").style.width = `${bull}%`; $("bearMeter").style.width = `${bear}%`;
  $("confidenceValue").textContent = safeText(normalized.confidence, "LOW");
  $("qualityValue").textContent = quality.toUpperCase();
  $("detectedAsset").textContent = safeText(normalized.asset_detected, "unknown");
  $("detectedTimeframe").textContent = safeText(normalized.timeframe_detected, "unknown");
  // Auto-select asset/pair (and timeframe) from what was detected in the chart.
  const detectedAsset = safeText(normalized.asset_detected, "");
  if (detectedAsset && detectedAsset.toLowerCase() !== "unknown") {
    $("assetInput").value = detectedAsset.slice(0, 40);
  }
  const detectedSeconds = parseTimeframeSeconds(normalized.timeframe_detected);
  if (detectedSeconds && [...$("timeframeSelect").options].some(option => Number(option.value) === detectedSeconds)) {
    $("timeframeSelect").value = String(detectedSeconds);
    state.lastBoundary = null;
    schedulerTick();
  }
  $("reasonText").textContent = safeText(normalized.reason, "No explanation returned.");
  $("cautionText").textContent = safeText(normalized.caution, "Visual analysis can be wrong.");
  const now = new Date();
  $("signalTimestamp").textContent = now.toLocaleTimeString();
  // The signal is for the candle that opens after the captured one.
  const seconds = detectedSeconds || selectedTimeframe;
  const tfMs = seconds * 1000;
  const openAt = (Math.floor(capturedAt / tfMs) + 1) * tfMs;
  const late = normalized.signal !== "WAIT" && Date.now() > openAt + Math.min(3000, tfMs / 4);
  if (late) {
    $("signalSummary").textContent = "LATE SIGNAL: candle already shuru hoye geche. Entry nio na (win rate e count hobe na).";
    toast("Late signal. Ei candle e entry nio na.");
  } else if (normalized.signal !== "WAIT") {
    const secsLeft = Math.max(0, Math.round((openAt - Date.now()) / 1000));
    $("signalSummary").textContent += ` Next candle shuru hote ${secsLeft}s baki.`;
  }
  const entry = {
    openAt, closeAt: openAt + tfMs, tfMs, late, result: null,
    id: makeId(), signal: normalized.signal, time: now.toISOString(),
    asset: $("assetInput").value.trim() || "Unknown",
    quality, confidence: safeText(normalized.confidence, "LOW"),
    source: automatic ? "AUTO" : "MANUAL"
  };
  state.signals.unshift(entry);
  state.signals = state.signals.slice(0, MAX_HISTORY);
  persistJournal();
  renderJournal();
  if ($("voiceToggle").checked && !late) announce(normalized);
}
function parseTimeframeSeconds(value) {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  const match = text.match(/(\d+)\s*(s|sec|second|m|min|minute|h|hour)/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2];
  if (unit.startsWith("h")) return amount * 3600;
  if (unit.startsWith("m")) return amount * 60;
  return amount;
}
function clampScore(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
}
function makeId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function resultFrom(signal, direction) {
  if (direction === "FLAT") return "DRAW";
  return (signal === "CALL") === (direction === "UP") ? "WIN" : "LOSS";
}
// Older journal entries stored only the observed direction.
function resultOf(item) {
  if (item.result) return item.result;
  if (item.signal !== "WAIT" && (item.outcome === "UP" || item.outcome === "DOWN")) return resultFrom(item.signal, item.outcome);
  return null;
}
function renderJournal() {
  const counted = state.signals.filter(item => !item.late).map(resultOf);
  const wins = counted.filter(r => r === "WIN").length;
  const losses = counted.filter(r => r === "LOSS").length;
  $("recordCount").textContent = state.signals.length;
  $("winCount").textContent = wins;
  $("lossCount").textContent = losses;
  $("winRate").textContent = wins + losses ? `${Math.round(wins * 100 / (wins + losses))}%` : "—";
  const host = $("historyList");
  if (!state.signals.length) {
    host.innerHTML = '<div class="empty-state">Your analyzed signals will appear here.</div>'; return;
  }
  host.innerHTML = state.signals.map(item => {
    const date = new Date(item.time);
    const time = Number.isNaN(date.getTime()) ? "Unknown time" : date.toLocaleString();
    const klass = item.signal === "CALL" ? "call-text" : item.signal === "PUT" ? "put-text" : "wait-text";
    const result = resultOf(item);
    const open = item.signal !== "WAIT" && !result;
    const badge = result
      ? `<b class="${result === "WIN" ? "call-text" : result === "LOSS" ? "put-text" : "wait-text"}">${escapeHtml(result)}</b>`
      : `<small>${item.signal === "WAIT" ? "No trade" : "Pending"}</small>`;
    const id = escapeHtml(item.id);
    return `<article class="history-item">
      <div><b class="${klass}">${escapeHtml(item.signal)}</b> <small>· ${escapeHtml(item.asset)} · ${escapeHtml(item.source)}${item.late ? " · LATE" : ""}</small><br><small>${escapeHtml(time)}</small></div>
      <div>${badge}</div>
      <div class="history-actions">${open ? `<button class="mini-button" data-shot="${id}">Result screenshot</button><button class="mini-button" data-verify="${id}">Manual</button>` : ""}</div>
    </article>`;
  }).join("");
}
function candlePosition(item, at) {
  if (!item.closeAt || at < item.closeAt) return 0;
  return 1 + Math.floor((at - item.closeAt) / item.tfMs);
}
async function checkResult(item, image, position) {
  state.verifying = true;
  try {
    const response = await fetch("/api/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image, position })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !["UP", "DOWN", "FLAT"].includes(data.direction)) throw new Error("unreadable");
    item.result = resultFrom(item.signal, data.direction);
    persistJournal(); renderJournal();
    toast(`${item.asset} ${item.signal}: ${item.result}`);
    if ($("voiceToggle").checked) speak(`Result: ${item.result}`, "en-US");
  } catch {
    toast("Result pora gelo na. Journal theke Manual chap daw.");
  } finally { state.verifying = false; }
}
// Screen-share mode: check each pending signal once its candle has closed.
function verifyPending() {
  if (!state.stream || state.verifying || $("screenVideo").readyState < 2) return;
  const now = Date.now();
  const item = state.signals.find(entry => entry.signal !== "WAIT" && !resultOf(entry)
    && !entry.checked && entry.closeAt && now >= entry.closeAt + 2000);
  if (!item) return;
  item.checked = true; // one automatic attempt only
  const position = candlePosition(item, now);
  if (position > 4) { persistJournal(); return; }
  checkResult(item, canvasToDataUrl($("screenVideo")), position);
}
// Phone mode: upload a screenshot taken after the predicted candle closed.
$("resultInput").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  const item = state.signals.find(entry => entry.id === state.resultFor);
  event.target.value = "";
  if (!file || !item || state.verifying) return;
  const position = candlePosition(item, Math.min(Date.now(), file.lastModified || Date.now()));
  if (position < 1) { toast("Ei screenshot candle close hobar aager. Close hole notun screenshot nao."); return; }
  if (position > 4) { toast("Onek deri hoye geche. Manual e result daw."); return; }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    await checkResult(item, canvasToDataUrl(image), position);
  } catch { toast("Could not read that image."); }
  finally { URL.revokeObjectURL(url); }
});
$("historyList").addEventListener("click", event => {
  const shot = event.target.closest("[data-shot]");
  if (shot) { state.resultFor = shot.dataset.shot; $("resultInput").click(); return; }
  const button = event.target.closest("[data-verify]");
  if (!button) return;
  $("outcomeSignalId").value = button.dataset.verify;
  $("outcomeDialog").showModal();
});
$("outcomeDialog").addEventListener("click", event => {
  const button = event.target.closest("[data-outcome]");
  if (!button) return;
  const item = state.signals.find(entry => entry.id === $("outcomeSignalId").value);
  if (item && button.dataset.outcome !== "UNCLEAR") {
    item.result = resultFrom(item.signal, button.dataset.outcome);
    persistJournal(); renderJournal();
  }
  $("outcomeDialog").close();
});
$("clearHistoryBtn").addEventListener("click", () => {
  if (!state.signals.length || !confirm("Clear the saved signal journal on this browser?")) return;
  state.signals = []; persistJournal(); renderJournal();
});

function findVoice(lang) {
  if (!("speechSynthesis" in window)) return null;
  const voices = speechSynthesis.getVoices();
  return voices.find(item => item.lang.toLowerCase() === lang.toLowerCase())
    || voices.find(item => item.lang.toLowerCase().replace("_", "-").startsWith(lang.split("-")[0]))
    || null;
}
function unlockVoice() {
  // Android Chrome often keeps speechSynthesis paused until a user tap.
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.getVoices();
  if (speechSynthesis.paused) speechSynthesis.resume();
}
function announce(data) {
  if (!("speechSynthesis" in window)) { toast("Speech output is not supported by this browser."); return; }
  unlockVoice();
  const asset = $("assetInput").value.trim() || "Selected asset";
  const signal = data.signal;
  const english = signal === "WAIT"
    ? `${asset}. No trade signal. Market conditions are unclear. Please wait.`
    : `${asset}. Next candle possible direction: ${signal}. Bullish evidence ${clampScore(data.bullish_score)}. Bearish evidence ${clampScore(data.bearish_score)}.`;
  const bangla = signal === "WAIT"
    ? `${asset}। বাজারের অবস্থা পরিষ্কার নয়। অপেক্ষা করুন। কোনো ট্রেড সিগন্যাল নেই।`
    : `${asset}। পরবর্তী ক্যান্ডেলের সম্ভাব্য দিক ${signal === "CALL" ? "উপরের দিকে, কল" : "নিচের দিকে, পুট"}। বুলিশ স্কোর ${clampScore(data.bullish_score)} এবং বেয়ারিশ স্কোর ${clampScore(data.bearish_score)}।`;
  const language = $("languageSelect").value;
  const hasBanglaVoice = Boolean(findVoice("bn-BD"));
  let queue = language === "en" ? [[english, "en-US"]]
    : language === "bn" ? [[bangla, "bn-BD"]]
    : [[english, "en-US"], [bangla, "bn-BD"]];
  if (!hasBanglaVoice && language !== "en") {
    // No Bangla voice on this phone: English voice reading Bangla script is
    // usually silent, so speak the English version instead of nothing.
    queue = [[english, "en-US"]];
    toast("Phone e Bangla voice nai, English voice e bolbe. Settings theke Bangla TTS install korle Bangla shunba.");
  }
  speechSynthesis.cancel();
  queue.forEach(([text, lang]) => speak(text, lang));
}
function speak(text, lang) {
  if (!("speechSynthesis" in window)) return;
  unlockVoice();
  const doSpeak = () => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    utterance.rate = 0.94;
    utterance.volume = 1;
    const voice = findVoice(lang);
    if (voice) utterance.voice = voice;
    utterance.onerror = () => toast("Voice cholche na. Phone er media volume baraw, tarpor Voice toggle off/on kore test koro.");
    speechSynthesis.speak(utterance);
    if (speechSynthesis.paused) speechSynthesis.resume();
  };
  // Voices often load async on Android; wait briefly if none are ready yet.
  if (!speechSynthesis.getVoices().length) {
    let done = false;
    const once = () => { if (!done) { done = true; doSpeak(); } };
    speechSynthesis.addEventListener?.("voiceschanged", once, { once: true });
    setTimeout(once, 600);
  } else {
    doSpeak();
  }
}
function announceError(message) {
  if (!$("voiceToggle").checked || !("speechSynthesis" in window)) return;
  const short = /quota|credits/i.test(message)
    ? "Analysis failed. AI credits ba free quota sesh. Credit add koro ba Gemini key bosao."
    : /key was rejected/i.test(message)
      ? "Analysis failed. AI key rejected. Render e notun key bosao."
      : "Analysis failed. Screen e error ta dekho.";
  speechSynthesis.cancel();
  speak(short, "en-US");
}
$("voiceToggle").addEventListener("change", () => {
  unlockVoice();
  if ($("voiceToggle").checked) {
    speechSynthesis?.cancel?.();
    speak("Voice announcements on. Screenshot upload korlei auto analysis hobe.", "en-US");
  }
});
document.addEventListener("pointerdown", unlockVoice, { passive: true });

function updateScheduleLabels() {
  if (!screenShareSupported) { applyScreenShareSupport(); return; }
  const enabled = $("autoToggle").checked;
  const sharing = Boolean(state.stream);
  $("scheduleTitle").textContent = !enabled ? "Automatic analysis is off"
    : sharing ? "Automatic analysis is armed" : "Waiting for screen sharing";
  $("scheduleHint").textContent = sharing
    ? "Analysis starts early so the signal arrives before the next candle opens."
    : "Auto mode requires an active screen share. Uploaded screenshots are manual-only.";
}
function schedulerTick() {
  const timeframe = Number($("timeframeSelect").value);
  const requestedLead = Number($("leadSelect").value);
  const lead = Math.max(1, Math.min(requestedLead, timeframe - 1));
  const now = Date.now();
  const remainingMs = timeframe * 1000 - (now % (timeframe * 1000));
  $("countdown").textContent = `${Math.ceil(remainingMs / 1000)}s`;
  verifyPending();
  if (!$("autoToggle").checked || !state.stream || state.busy) return;
  const boundary = Math.floor(now / (timeframe * 1000)) + 1;
  // Start early enough that the RESULT arrives `lead` seconds before the
  // next candle opens: lead + measured AI time + 3s safety margin.
  const bufferMs = Math.min(state.lastDurationMs + 3000, Math.max(5000, timeframe * 1000 - lead * 1000 - 5000));
  const targetMs = boundary * timeframe * 1000 - lead * 1000 - bufferMs;
  if (now >= targetMs && now < targetMs + 1500 && state.lastBoundary !== boundary) {
    state.lastBoundary = boundary;
    analyze({ automatic: true });
  }
}
function startScheduler() {
  clearInterval(state.timerId);
  state.timerId = setInterval(schedulerTick, 200);
  schedulerTick();
}
$("autoToggle").addEventListener("change", updateScheduleLabels);
$("timeframeSelect").addEventListener("change", () => { state.lastBoundary = null; schedulerTick(); });
$("leadSelect").addEventListener("change", () => { state.lastBoundary = null; schedulerTick(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) schedulerTick(); });
window.addEventListener("beforeunload", () => {
  if (state.stream) state.stream.getTracks().forEach(track => track.stop());
  clearInterval(state.timerId);
});

loadJournal();
applyScreenShareSupport();
checkHealth();
startScheduler();
updateScheduleLabels();