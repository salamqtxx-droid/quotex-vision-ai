# Quotex Vision AI Pro — v2.0

A responsive screen-based chart visual-analysis prototype for desktop and mobile browsers.

## What is included
- Responsive dashboard for mobile and desktop.
- Screen-share preview using `getDisplayMedia()`.
- JPG / PNG / WebP screenshot upload for manual analysis.
- Server-side multimodal AI image analysis.
- CALL / PUT / WAIT output with cautious evidence scores.
- English, Bangla, or bilingual speech announcements.
- Approximate pre-candle scheduler for active screen-share sessions.
- Local signal journal with manually recorded candle outcomes.
- API health status, request rate limiting, security headers and input validation.
- Automated unit tests for server-side result normalization.

## Requirements
- Node.js 20 or later.
- An API key with access to the configured vision-capable model.
- HTTPS for deployed screen capture. `localhost` is normally treated as a secure context.

## Setup
1. Extract the project.
2. Copy `.env.example` to `.env`.
3. Add your key to `OPENAI_API_KEY` in `.env`.
4. Install dependencies: `npm install`
5. Run tests and syntax checks: `npm run check`
6. Start the app: `npm start`
7. Open `http://localhost:3000`

Do not publish `.env`, your API key, or server logs containing secrets.

## Mobile and desktop support
- Desktop Chromium browsers generally provide the most reliable screen-sharing workflow.
- Android browser screen capture support varies by browser and OS. Some browsers do not expose `getDisplayMedia()` at all.
- For mobile, use HTTPS and test the target browser/device. If screen sharing is unavailable, upload a screenshot for a one-time manual analysis.
- This web app cannot capture another app's screen on every mobile OS. It cannot bypass OS screen-sharing permissions.

## Scheduling limitation
Automatic analysis is enabled only while a screen share is active. It captures a fresh screenshot shortly before the estimated candle boundary. The scheduler uses the device clock and selected timeframe; it is not synchronized to Quotex's server clock and can be offset from the platform's candle boundary. Verify the visible countdown yourself. The app cannot guarantee that its screenshot is the final pre-close state.

## Signal interpretation
- CALL / PUT / WAIT are visual assessments, not trade instructions.
- Scores are subjective evidence ratings, not calibrated probabilities, win rates, or expected returns.
- Low-quality images are forced to WAIT by the server.
- Journal outcomes are entered manually; the app does not pretend to know whether a trade won.
- The app does not connect to Quotex's internal feed, access hidden data, or place trades.

Binary options are high-risk. Test only in a demo environment and never treat this tool as a source of guaranteed returns.
