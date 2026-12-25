function score(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 0;
}
function shortText(value, fallback, max = 240) {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, max)
    : fallback;
}
export const DEFAULT_MIN_SCORE = 70;

export function minScoreFrom(value) {
  return [65, 70, 75, 80].includes(Number(value)) ? Number(value) : DEFAULT_MIN_SCORE;
}

export function normalizeAnalysis(value, minScore = DEFAULT_MIN_SCORE) {
  const validSignal = ["CALL", "PUT", "WAIT"].includes(value?.signal) ? value.signal : "WAIT";
  const quality = ["low", "medium", "high"].includes(value?.data_quality) ? value.data_quality : "low";
  const confidence = ["LOW", "MEDIUM", "HIGH"].includes(value?.confidence) ? value.confidence : "LOW";
  const bull = score(value?.bullish_score);
  const bear = score(value?.bearish_score);
  // CALL/PUT only when that side reaches minScore and beats the other side.
  const strong = (validSignal === "CALL" && bull >= minScore && bull > bear)
    || (validSignal === "PUT" && bear >= minScore && bear > bull);
  return {
    signal: quality !== "low" && strong ? validSignal : "WAIT",
    bullish_score: bull,
    bearish_score: bear,
    confidence: quality === "low" ? "LOW" : confidence,
    data_quality: quality,
    asset_detected: shortText(value?.asset_detected, "unknown", 40),
    timeframe_detected: shortText(value?.timeframe_detected, "unknown", 30),
    reason: shortText(value?.reason, "No reliable visual explanation was returned.", 700),
    caution: shortText(value?.caution, "Visual predictions are uncertain.")
  };
}
