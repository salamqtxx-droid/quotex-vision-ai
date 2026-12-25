# Trading strategies used by Quotex Vision AI

Source: user's books — Price Action Strategy Book (9 strategies) and Bangla
Candlestick Book (22 patterns). The PDF files themselves are not committed to
this public repo; the usable strategy/pattern content lives here and in the
analysis prompt in `server.js`, which is what the AI actually reads.

## Price-action strategies
1. Volume Oscillator opposite colour: bars consistently opposite colour to
   candles, no nearby support/resistance -> alternation tends to continue.
2. Doji in trend: doji in clear uptrend -> CALL; in clear downtrend -> PUT.
   Trend market only, no nearby SNR level.
3. Gap up/down in trend: gap-up in uptrend -> CALL; gap-down in downtrend -> PUT.
4. SNR level: uptrend price reaching support and holding -> CALL; downtrend
   price reaching resistance and rejecting -> PUT.
5. Head vs tail: continuing uptrend, previous green candle with upper wick
   larger than lower wick supports CALL; mirror for red in downtrend -> PUT.
6. Complete V / inverted V: often reverses at completion.
7. SNR breakout: candle body 60%+ beyond level -> reversal next candle;
   body ~30% beyond -> same-direction continuation. Ranging market.
8. Three White Soldiers: after 3 strong green candles and a pullback, a
   candle closing above the soldiers' high -> CALL.
9. Three Black Crows: after 3 strong red candles and a pullback, a candle
   closing below the crows' low -> PUT.

## Candlestick patterns
Bullish: Abandoned Baby Bottom, Bullish Engulfing, Bullish Doji Star,
Bullish Harami, Piercing Line, Morning Star, Hammer, Inverted Hammer,
Dragonfly Doji, Tweezer Bottoms.

Bearish: Abandoned Baby Top, Bearish Engulfing, Bearish Doji Star,
Bearish Harami, Dark Cloud Cover, Evening Star, Hanging Man, Shooting Star,
Gravestone Doji, Tweezer Tops.

Indecision: Doji, Spinning Top High Wave — alone they mean WAIT unless
trend + level confirm direction.

Patterns are stronger at support/resistance or after an extended trend.

## Entry rules (strict)
- Never enter in the middle of a candle. Entry only at candle opening,
  based on the just-closed candle.
- Safety margin required: no CALL into resistance/top, no PUT into
  support/bottom. Margin gone -> WAIT.
- Mid-candle entry increases loss chance; when in doubt, WAIT.

## Scoring
- Checklist strategy/pattern + trend/level agree: 75-90.
- Pattern alone without trend/level agreement: 65-74.
- No pattern, mixed candles: below 65, WAIT.
- Scores are subjective evidence ratings, not win-rate guarantees.
