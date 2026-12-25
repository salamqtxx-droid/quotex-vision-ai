import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAnalysis } from "../lib/normalize.js";

test("keeps a valid clear CALL assessment", () => {
  const result = normalizeAnalysis({
    signal: "CALL", bullish_score: 84, bearish_score: 16,
    confidence: "HIGH", data_quality: "high",
    asset_detected: "EUR/USD", timeframe_detected: "1m",
    reason: "Higher lows are visible.", caution: "Direction is uncertain."
  });
  assert.equal(result.signal, "CALL");
  assert.equal(result.bullish_score, 84);
  assert.equal(result.data_quality, "high");
});

test("forces WAIT when visual quality is low", () => {
  const result = normalizeAnalysis({
    signal: "PUT", bullish_score: 20, bearish_score: 80,
    confidence: "HIGH", data_quality: "low"
  });
  assert.equal(result.signal, "WAIT");
  assert.equal(result.confidence, "LOW");
});

test("sanitizes invalid scores and enum values", () => {
  const result = normalizeAnalysis({
    signal: "BUY NOW", bullish_score: 500, bearish_score: -9,
    confidence: "CERTAIN", data_quality: "unknown"
  });
  assert.equal(result.signal, "WAIT");
  assert.equal(result.bullish_score, 100);
  assert.equal(result.bearish_score, 0);
  assert.equal(result.confidence, "LOW");
  assert.equal(result.data_quality, "low");
});

test("limits model-supplied text fields", () => {
  const result = normalizeAnalysis({
    signal: "WAIT", data_quality: "medium",
    reason: "x".repeat(500), asset_detected: "y".repeat(100)
  });
  assert.equal(result.reason.length, 240);
  assert.equal(result.asset_detected.length, 40);
});
test("applies the chosen score threshold", () => {
  const base = { confidence: "HIGH", data_quality: "high" };
  assert.equal(normalizeAnalysis({ ...base, signal: "CALL", bullish_score: 79, bearish_score: 20 }, 80).signal, "WAIT");
  assert.equal(normalizeAnalysis({ ...base, signal: "CALL", bullish_score: 72, bearish_score: 20 }).signal, "CALL");
  assert.equal(normalizeAnalysis({ ...base, signal: "PUT", bullish_score: 20, bearish_score: 80 }).signal, "PUT");
});
