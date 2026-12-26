function trend(v){ if(!v) return null; const n=k=>Number(v[k]); const x1=n("x1_percent"),y1=n("y1_percent"),x2=n("x2_percent"),y2=n("y2_percent"); if(![x1,y1,x2,y2].every(x=>Number.isFinite(x)&&x>=0&&x<=100)) return null; return {x1_percent:x1,y1_percent:y1,x2_percent:x2,y2_percent:y2,direction:["up","down","sideway"].includes(v.direction)?v.direction:"sideway"}; }
function level(v){ const y=Number(v?.y_percent); if(!Number.isFinite(y)||y<0||y>100) return null; const pr=Number(v?.price); return {price:Number.isFinite(pr)&&v?.price!==null?pr:null,y_percent:y}; }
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
  const chartVisible = value?.chart_visible !== false;
  const bull = chartVisible ? score(value?.bullish_score) : 0;
  const bear = chartVisible ? score(value?.bearish_score) : 0;
  // CALL/PUT only when that side reaches minScore and beats the other side.
  const strong = (validSignal === "CALL" && bull >= minScore && bull > bear)
    || (validSignal === "PUT" && bear >= minScore && bear > bull);
  return {
    chart_visible: chartVisible,
    signal: chartVisible && quality !== "low" && strong ? validSignal : "WAIT",
    bullish_score: bull,
    bearish_score: bear,
    confidence: quality === "low" ? "LOW" : confidence,
    data_quality: quality,
    asset_detected: shortText(value?.asset_detected, "unknown", 40),
    current_price: Number.isFinite(Number(value?.current_price)) && value?.current_price !== null ? Number(value.current_price) : null,
    support_level: level(value?.support_level),
    resistance_level: level(value?.resistance_level),
    hidden_support: level(value?.hidden_support),
    hidden_resistance: level(value?.hidden_resistance),
    trend_line: trend(value?.trend_line),
    trend_line_upper: trend(value?.trend_line_upper),
    timeframe_detected: shortText(value?.timeframe_detected, "unknown", 30),
    reason: chartVisible
      ? shortText(value?.reason, "No reliable visual explanation was returned.", 700)
      : "Ami chart dekhte pacchi na. Quotex chart kholo.",
    caution: shortText(value?.caution, "Visual predictions are uncertain.")
  };
}
