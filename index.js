// ⬡ NEXUS SIGNALS — Telegram Bot
// Real-time Binance Futures signals with limit order levels
// Uses: node-telegram-bot-api + axios

const TelegramBot = require("node-telegram-bot-api");
const axios = require("axios");

// ── CONFIG ──────────────────────────────────────────────────────────────────
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const BINANCE = "https://fapi.binance.com/fapi/v1";

const DEFAULT_PAIRS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"];
const TIMEFRAMES = ["5m", "15m", "1h", "4h", "1d"];

if (!TOKEN) {
  console.error("❌ Missing TELEGRAM_BOT_TOKEN in environment variables.");
  console.error("   Set it in your .env file or Railway/Render dashboard.");
  process.exit(1);
}

const bot = new TelegramBot(TOKEN, { polling: true });
console.log("⬡ Nexus Signals Bot started...");

// ── PER-CHAT STATE ──────────────────────────────────────────────────────────
// chatId → { pairs, tf, intervalId, scanning }
const chatState = new Map();

function getState(chatId) {
  if (!chatState.has(chatId)) {
    chatState.set(chatId, {
      pairs: [...DEFAULT_PAIRS],
      tf: "1h",
      intervalId: null,
      scanning: false,
    });
  }
  return chatState.get(chatId);
}

// ── BINANCE DATA ─────────────────────────────────────────────────────────────
async function fetchCandles(symbol, interval) {
  const { data } = await axios.get(`${BINANCE}/klines`, {
    params: { symbol, interval, limit: 200 },
    timeout: 10000,
  });
  return data.map((c) => ({
    open: parseFloat(c[1]),
    high: parseFloat(c[2]),
    low: parseFloat(c[3]),
    close: parseFloat(c[4]),
    volume: parseFloat(c[5]),
  }));
}

async function fetchPrice(symbol) {
  const { data } = await axios.get(`${BINANCE}/ticker/price`, {
    params: { symbol },
    timeout: 5000,
  });
  return parseFloat(data.price);
}

// ── INDICATORS ───────────────────────────────────────────────────────────────
function ema(arr, period) {
  const k = 2 / (period + 1);
  let e = arr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < arr.length; i++) e = arr[i] * k + e * (1 - k);
  return e;
}

function emaArr(arr, period) {
  const k = 2 / (period + 1);
  const out = new Array(arr.length).fill(null);
  out[period - 1] = arr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < arr.length; i++) out[i] = arr[i] * k + out[i - 1] * (1 - k);
  return out;
}

function rsi(closes, period = 14) {
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    d > 0 ? (gains += d) : (losses -= d);
  }
  let ag = gains / period, al = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

function macdCalc(closes) {
  const e12 = emaArr(closes, 12);
  const e26 = emaArr(closes, 26);
  const macdLine = e12
    .map((v, i) => (v !== null && e26[i] !== null ? v - e26[i] : null))
    .filter((v) => v !== null);
  const line = macdLine[macdLine.length - 1];
  const signal = ema(macdLine, 9);
  return { line, signal, hist: line - signal };
}

function bollingerBands(closes, period = 20) {
  const slice = closes.slice(-period);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const std = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
  return { upper: mean + 2 * std, middle: mean, lower: mean - 2 * std };
}

function atrCalc(candles, period = 14) {
  const trs = candles.slice(1).map((c, i) => {
    const prev = candles[i];
    return Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
  });
  return trs.slice(-period).reduce((a, b) => a + b, 0) / period;
}

function stochRSI(closes, rsiPeriod = 14, stochPeriod = 14) {
  const rsiVals = [];
  for (let i = rsiPeriod; i < closes.length; i++)
    rsiVals.push(rsi(closes.slice(0, i + 1), rsiPeriod));
  const slice = rsiVals.slice(-stochPeriod);
  const min = Math.min(...slice), max = Math.max(...slice);
  return max === min ? 50 : ((rsiVals[rsiVals.length - 1] - min) / (max - min)) * 100;
}

function volumeOsc(candles) {
  const vols = candles.map((c) => c.volume);
  const short = vols.slice(-5).reduce((a, b) => a + b, 0) / 5;
  const long_ = vols.slice(-20).reduce((a, b) => a + b, 0) / 20;
  return ((short - long_) / long_) * 100;
}

function findSR(candles, lookback = 60) {
  const recent = candles.slice(-lookback);
  const levels = [];
  for (let i = 2; i < recent.length - 2; i++) {
    if (
      recent[i].high > recent[i - 1].high && recent[i].high > recent[i - 2].high &&
      recent[i].high > recent[i + 1].high && recent[i].high > recent[i + 2].high
    ) levels.push({ price: recent[i].high, type: "resistance" });
    if (
      recent[i].low < recent[i - 1].low && recent[i].low < recent[i - 2].low &&
      recent[i].low < recent[i + 1].low && recent[i].low < recent[i + 2].low
    ) levels.push({ price: recent[i].low, type: "support" });
  }
  return levels;
}

function computeOrders(candles, direction, price) {
  const atrVal = atrCalc(candles, 14);
  const closes = candles.map((c) => c.close);
  const bb = bollingerBands(closes);
  const sr = findSR(candles, 80);

  if (direction === "LONG") {
    const supports = sr.filter((l) => l.type === "support" && l.price < price).sort((a, b) => b.price - a.price);
    const nearestS = supports[0]?.price;
    const bbEntry = bb.lower + atrVal * 0.1;
    const srEntry = nearestS ? nearestS + atrVal * 0.15 : null;
    let entry = srEntry && srEntry < price ? Math.max(srEntry, bbEntry) : bbEntry < price ? bbEntry : price - atrVal * 0.3;
    if (entry >= price) entry = price - atrVal * 0.3;
    const sl = entry - atrVal * 1.5;
    const risk = entry - sl;
    return { entry, sl, tp1: entry + risk * 1.5, tp2: entry + risk * 2.5, tp3: entry + risk * 4.0, atrVal };
  } else {
    const resistances = sr.filter((l) => l.type === "resistance" && l.price > price).sort((a, b) => a.price - b.price);
    const nearestR = resistances[0]?.price;
    const bbEntry = bb.upper - atrVal * 0.1;
    const srEntry = nearestR ? nearestR - atrVal * 0.15 : null;
    let entry = srEntry && srEntry > price ? Math.min(srEntry, bbEntry) : bbEntry > price ? bbEntry : price + atrVal * 0.3;
    if (entry <= price) entry = price + atrVal * 0.3;
    const sl = entry + atrVal * 1.5;
    const risk = sl - entry;
    return { entry, sl, tp1: entry - risk * 1.5, tp2: entry - risk * 2.5, tp3: entry - risk * 4.0, atrVal };
  }
}

function analyzeMarket(candles, price) {
  const closes = candles.map((c) => c.close);
  const rsiVal = rsi(closes, 14);
  const macd = macdCalc(closes);
  const bb = bollingerBands(closes);
  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const ema100 = ema(closes, 100);
  const atrVal = atrCalc(candles, 14);
  const stochK = stochRSI(closes);
  const volOscVal = volumeOsc(candles);
  const sr = findSR(candles, 60);
  const bbPos = (price - bb.lower) / (bb.upper - bb.lower);

  let longScore = 0, shortScore = 0;
  const reasons = { long: [], short: [] };

  if (rsiVal < 30) { longScore += 3; reasons.long.push(`RSI oversold (${rsiVal.toFixed(1)})`); }
  else if (rsiVal < 45) { longScore += 1.5; reasons.long.push(`RSI low (${rsiVal.toFixed(1)})`); }
  if (rsiVal > 70) { shortScore += 3; reasons.short.push(`RSI overbought (${rsiVal.toFixed(1)})`); }
  else if (rsiVal > 55) { shortScore += 1.5; reasons.short.push(`RSI high (${rsiVal.toFixed(1)})`); }

  if (macd.hist > 0) { longScore += 2; reasons.long.push("MACD bullish"); }
  else { shortScore += 2; reasons.short.push("MACD bearish"); }
  if (macd.line > 0) longScore += 0.5; else shortScore += 0.5;

  if (ema20 > ema50 && ema50 > ema100) { longScore += 2.5; reasons.long.push("EMA bullish stack"); }
  else if (ema20 < ema50 && ema50 < ema100) { shortScore += 2.5; reasons.short.push("EMA bearish stack"); }
  else if (ema20 > ema50) longScore += 1; else shortScore += 1;

  if (price < bb.lower) { longScore += 2.5; reasons.long.push("Below lower BB"); }
  else if (price > bb.upper) { shortScore += 2.5; reasons.short.push("Above upper BB"); }
  else if (bbPos < 0.3) longScore += 1; else if (bbPos > 0.7) shortScore += 1;

  if (stochK < 20) { longScore += 2; reasons.long.push(`StochRSI oversold (${stochK.toFixed(0)})`); }
  else if (stochK > 80) { shortScore += 2; reasons.short.push(`StochRSI overbought (${stochK.toFixed(0)})`); }

  if (volOscVal > 20) { longScore *= 1.1; shortScore *= 1.1; }

  const nearS = sr.some((l) => l.type === "support" && Math.abs(l.price - price) / price < 0.006);
  const nearR = sr.some((l) => l.type === "resistance" && Math.abs(l.price - price) / price < 0.006);
  if (nearS) { longScore += 1.5; reasons.long.push("Near key support"); }
  if (nearR) { shortScore += 1.5; reasons.short.push("Near key resistance"); }

  const total = longScore + shortScore || 1;
  const longPct = (longScore / total) * 100;
  const shortPct = (shortScore / total) * 100;

  let direction = "NEUTRAL", confidence = 50;
  if (longPct > 60) { direction = "LONG"; confidence = longPct; }
  else if (shortPct > 60) { direction = "SHORT"; confidence = shortPct; }
  else confidence = Math.max(longPct, shortPct);

  const strength = confidence >= 75 ? "STRONG" : confidence >= 65 ? "MODERATE" : "WEAK";
  const orders = direction !== "NEUTRAL" ? computeOrders(candles, direction, price) : null;

  return {
    direction, confidence: confidence.toFixed(1), strength,
    rsi: rsiVal.toFixed(1), macd,
    ema20, ema50, ema100, atr: atrVal,
    stochK: stochK.toFixed(1), volOsc: volOscVal.toFixed(1),
    orders, price,
    reasons: direction === "LONG" ? reasons.long : direction === "SHORT" ? reasons.short : [],
  };
}

// ── FORMATTING ───────────────────────────────────────────────────────────────
function pf(n) {
  if (n == null || isNaN(n)) return "—";
  const abs = Math.abs(n);
  const d = abs >= 10000 ? 1 : abs >= 100 ? 2 : abs >= 1 ? 3 : abs >= 0.01 ? 4 : 6;
  return n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function pctDiff(entry, target) {
  return (((target - entry) / Math.abs(entry)) * 100).toFixed(2);
}

function formatSignal(pair, tf, a) {
  const dir = a.direction;
  const emoji = dir === "LONG" ? "🟢" : dir === "SHORT" ? "🔴" : "⚪";
  const strengthEmoji = a.strength === "STRONG" ? "🔥" : a.strength === "MODERATE" ? "⚡" : "〰️";
  const o = a.orders;

  let msg = `${emoji} *${pair.replace("USDT", "/USDT")} ${dir}* ${strengthEmoji}\n`;
  msg += `┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄\n`;
  msg += `📊 *Timeframe:* ${tf}\n`;
  msg += `💰 *Live Price:* $${pf(a.price)}\n`;
  msg += `📈 *Confidence:* ${a.confidence}% | ${a.strength}\n`;
  msg += `\n`;

  msg += `📉 *Indicators*\n`;
  msg += `• RSI: ${a.rsi}${parseFloat(a.rsi) < 35 ? " 🟢" : parseFloat(a.rsi) > 65 ? " 🔴" : ""}\n`;
  msg += `• MACD: ${a.macd.line > 0 ? "+" : ""}${a.macd.line.toFixed(3)} | Hist: ${a.macd.hist > 0 ? "+" : ""}${a.macd.hist.toFixed(3)}\n`;
  msg += `• StochRSI: ${a.stochK}${parseFloat(a.stochK) < 20 ? " 🟢" : parseFloat(a.stochK) > 80 ? " 🔴" : ""}\n`;
  msg += `• EMA Stack: ${a.ema20 > a.ema50 && a.ema50 > a.ema100 ? "🟢 Bullish" : a.ema20 < a.ema50 && a.ema50 < a.ema100 ? "🔴 Bearish" : "⚪ Mixed"}\n`;
  msg += `• Vol Oscillator: ${parseFloat(a.volOsc) >= 0 ? "+" : ""}${a.volOsc}%\n`;
  msg += `• ATR: $${pf(a.atr)}\n`;
  msg += `\n`;

  if (o) {
    const distPct = Math.abs(((o.entry - a.price) / a.price) * 100).toFixed(2);
    const distDir = o.entry < a.price ? "↓ below" : "↑ above";
    msg += `🎯 *Limit Order Levels*\n`;
    msg += `┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄\n`;
    msg += `${dir === "LONG" ? "🔵 BUY LIMIT" : "🔵 SELL LIMIT"}: $${pf(o.entry)}\n`;
    msg += `   _(${distPct}% ${distDir} current price)_\n`;
    msg += `\n`;
    msg += `🛑 *Stop Loss:* $${pf(o.sl)} \\(${pctDiff(o.entry, o.sl)}%\\)\n`;
    msg += `✅ *Take Profit 1* \\(1\\.5R\\): $${pf(o.tp1)} \\(${pctDiff(o.entry, o.tp1)}%\\) — close 50%\n`;
    msg += `✅ *Take Profit 2* \\(2\\.5R\\): $${pf(o.tp2)} \\(${pctDiff(o.entry, o.tp2)}%\\) — close 30%\n`;
    msg += `🏆 *Take Profit 3* \\(4\\.0R\\): $${pf(o.tp3)} \\(${pctDiff(o.entry, o.tp3)}%\\) — close 20%\n`;
  } else {
    msg += `⚪ No clear limit order setup — market is neutral\\.\n`;
  }

  msg += `\n`;
  if (a.reasons.length > 0) {
    msg += `💡 *Reasons:* ${a.reasons.join(", ")}\n`;
  }

  msg += `\n⚠️ _Educational only\\. Not financial advice\\. Always use risk management\\._\n`;
  msg += `🕐 _${new Date().toUTCString()}_`;

  return msg;
}

function formatSummary(results) {
  const longs = results.filter((r) => r.direction === "LONG");
  const shorts = results.filter((r) => r.direction === "SHORT");
  const neutral = results.filter((r) => r.direction === "NEUTRAL");

  let msg = `⬡ *NEXUS SIGNALS — Scan Complete*\n`;
  msg += `┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄\n`;
  msg += `🟢 Longs: ${longs.length} | 🔴 Shorts: ${shorts.length} | ⚪ Neutral: ${neutral.length}\n`;
  msg += `🕐 ${new Date().toUTCString()}\n\n`;

  const strong = results.filter((r) => r.strength === "STRONG" && r.direction !== "NEUTRAL");
  if (strong.length > 0) {
    msg += `🔥 *Strong Signals:*\n`;
    strong.forEach((r) => {
      const emoji = r.direction === "LONG" ? "🟢" : "🔴";
      msg += `${emoji} ${r.pair.replace("USDT", "/USDT")} ${r.direction} \\(${r.confidence}%\\)\n`;
    });
  }

  return msg;
}

// ── SCAN LOGIC ───────────────────────────────────────────────────────────────
async function scanPair(pair, tf) {
  const [candles, price] = await Promise.all([fetchCandles(pair, tf), fetchPrice(pair)]);
  const analysis = analyzeMarket(candles, price);
  return { pair, tf, ...analysis };
}

async function runScan(chatId) {
  const state = getState(chatId);
  try {
    await bot.sendMessage(chatId, `🔍 Scanning ${state.pairs.length} pairs on ${state.tf}...`);
    const results = await Promise.all(state.pairs.map((p) => scanPair(p, state.tf)));

    // Send summary first
    await bot.sendMessage(chatId, formatSummary(results), { parse_mode: "MarkdownV2" });

    // Send individual signals (only non-neutral or strong)
    const toSend = results.filter((r) => r.direction !== "NEUTRAL" || r.strength === "STRONG");
    for (const r of toSend) {
      await bot.sendMessage(chatId, formatSignal(r.pair, r.tf, r), { parse_mode: "MarkdownV2" });
      await new Promise((res) => setTimeout(res, 300)); // small delay to avoid flood
    }

    if (toSend.length === 0) {
      await bot.sendMessage(chatId, "⚪ No strong signals found on this scan. Markets are neutral across all pairs.");
    }
  } catch (err) {
    console.error("Scan error:", err.message);
    await bot.sendMessage(chatId, `❌ Scan error: ${err.message}\n\nBinance API might be temporarily unavailable.`);
  }
}

// ── COMMANDS ─────────────────────────────────────────────────────────────────
bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  getState(chatId); // init state
  await bot.sendMessage(
    chatId,
    `⬡ *Welcome to Nexus Signals\\!*\n\nReal\\-time Binance Futures signals with limit order levels\\.\n\n` +
    `*Commands:*\n` +
    `📊 /scan — Run a manual scan now\n` +
    `▶️ /start\\_auto — Auto\\-scan every 30 min\n` +
    `⏹ /stop\\_auto — Stop auto\\-scanning\n` +
    `⏱ /tf 1h — Set timeframe \\(5m, 15m, 1h, 4h, 1d\\)\n` +
    `💱 /pairs — Show active pairs\n` +
    `➕ /add SOLUSDT — Add a pair\n` +
    `➖ /remove SOLUSDT — Remove a pair\n` +
    `❓ /help — Show this menu\n\n` +
    `_⚠️ Educational only\\. Not financial advice\\._`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.onText(/\/help/, async (msg) => {
  const chatId = msg.chat.id;
  await bot.sendMessage(
    chatId,
    `⬡ *Nexus Signals Help*\n\n` +
    `*Commands:*\n` +
    `📊 /scan — Scan all pairs now\n` +
    `▶️ /start\\_auto — Auto\\-scan every 30 min\n` +
    `⏹ /stop\\_auto — Stop auto\\-scan\n` +
    `⏱ /tf 1h — Set timeframe \\(5m 15m 1h 4h 1d\\)\n` +
    `💱 /pairs — View active pairs\n` +
    `➕ /add BTCUSDT — Add a pair\n` +
    `➖ /remove BTCUSDT — Remove a pair\n\n` +
    `*Indicators Used:*\n` +
    `• RSI 14 • MACD 12/26/9\n` +
    `• EMA 20/50/100 stack\n` +
    `• Bollinger Bands 20×2\n` +
    `• Stochastic RSI 14\n` +
    `• Volume Oscillator 5/20\n` +
    `• Swing S/R Pivots\n\n` +
    `*Order Logic:*\n` +
    `Entry = SR pivot \\+ ATR buffer\n` +
    `SL = 1\\.5× ATR from entry\n` +
    `TP = 1\\.5R / 2\\.5R / 4\\.0R`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.onText(/\/scan/, async (msg) => {
  await runScan(msg.chat.id);
});

bot.onText(/\/start_auto/, async (msg) => {
  const chatId = msg.chat.id;
  const state = getState(chatId);
  if (state.scanning) {
    await bot.sendMessage(chatId, "▶️ Auto-scan is already running. Use /stop_auto to stop it.");
    return;
  }
  state.scanning = true;
  await bot.sendMessage(chatId, `✅ Auto-scan started\\! Scanning every *30 minutes* on ${state.tf}\\.`, { parse_mode: "MarkdownV2" });
  await runScan(chatId);
  state.intervalId = setInterval(() => runScan(chatId), 30 * 60 * 1000);
});

bot.onText(/\/stop_auto/, async (msg) => {
  const chatId = msg.chat.id;
  const state = getState(chatId);
  if (!state.scanning) {
    await bot.sendMessage(chatId, "⏹ Auto-scan is not running. Use /start_auto to begin.");
    return;
  }
  clearInterval(state.intervalId);
  state.scanning = false;
  state.intervalId = null;
  await bot.sendMessage(chatId, "⏹ Auto-scan stopped.");
});

bot.onText(/\/tf (.+)/, async (msg, match) => {
  const chatId = msg.chat.id;
  const tf = match[1].trim().toLowerCase();
  if (!TIMEFRAMES.includes(tf)) {
    await bot.sendMessage(chatId, `❌ Invalid timeframe\\. Choose: ${TIMEFRAMES.join(", ")}`, { parse_mode: "MarkdownV2" });
    return;
  }
  getState(chatId).tf = tf;
  await bot.sendMessage(chatId, `✅ Timeframe set to *${tf}*`, { parse_mode: "MarkdownV2" });
});

bot.onText(/\/pairs/, async (msg) => {
  const chatId = msg.chat.id;
  const state = getState(chatId);
  await bot.sendMessage(
    chatId,
    `💱 *Active Pairs \\(${state.tf}\\):*\n${state.pairs.map((p) => `• ${p.replace("USDT", "/USDT")}`).join("\n")}\n\nUse /add SYMBOL or /remove SYMBOL`,
    { parse_mode: "MarkdownV2" }
  );
});

bot.onText(/\/add (.+)/, async (msg, match) => {
  const chatId = msg.chat.id;
  const symbol = match[1].trim().toUpperCase();
  const state = getState(chatId);
  if (state.pairs.includes(symbol)) {
    await bot.sendMessage(chatId, `⚠️ ${symbol} is already in your list.`);
    return;
  }
  // Quick verify it exists on Binance
  try {
    await fetchPrice(symbol);
    state.pairs.push(symbol);
    await bot.sendMessage(chatId, `✅ Added *${symbol.replace("USDT", "/USDT")}* to your scan list\\.`, { parse_mode: "MarkdownV2" });
  } catch {
    await bot.sendMessage(chatId, `❌ ${symbol} not found on Binance Futures. Make sure to use the full symbol e.g. SOLUSDT`);
  }
});

bot.onText(/\/remove (.+)/, async (msg, match) => {
  const chatId = msg.chat.id;
  const symbol = match[1].trim().toUpperCase();
  const state = getState(chatId);
  if (!state.pairs.includes(symbol)) {
    await bot.sendMessage(chatId, `⚠️ ${symbol} is not in your list.`);
    return;
  }
  if (state.pairs.length === 1) {
    await bot.sendMessage(chatId, "❌ You need at least one pair.");
    return;
  }
  state.pairs = state.pairs.filter((p) => p !== symbol);
  await bot.sendMessage(chatId, `✅ Removed ${symbol.replace("USDT", "/USDT")} from your scan list.`);
});

// ── ERROR HANDLING ───────────────────────────────────────────────────────────
bot.on("polling_error", (err) => console.error("Polling error:", err.message));
process.on("unhandledRejection", (err) => console.error("Unhandled rejection:", err.message));

console.log("✅ Bot is running. Press Ctrl+C to stop.");
