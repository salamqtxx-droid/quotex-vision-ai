function score(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : 0;
}
function shortText(value, fallback, max = 240) {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, max)
    : fallback;
}
export function normalizeAnalysis(value) {
  const validSignal = ["CALL", "PUT", "WAIT"].includes(value?.signal) ? value.signal : "WAIT";
  const quality = ["low", "medium", "high"].includes(value?.data_quality) ? value.data_quality : "low";
  const confidence = ["LOW", "MEDIUM", "HIGH"].includes(value?.confidence) ? value.confidence : "LOW";
  return {
    signal: quality === "low" ? "WAIT" : validSignal,
    bullish_score: score(value?.bullish_score),
    bearish_score: score(value?.bearish_score),
    confidence: quality === "low" ? "LOW" : confidence,
    data_quality: quality,
    asset_detected: shortText(value?.asset_detected, "unknown", 40),
    timeframe_detected: shortText(value?.timeframe_detected, "unknown", 30),
    reason: shortText(value?.reason, "No reliable visual explanation was returned."),
    caution: shortText(value?.caution, "Visual predictions are uncertain.")
  };
}
