# ⬡ Nexus Signals — Telegram Bot

Real-time Binance Futures signals with limit order levels, delivered straight to Telegram.

---

## ⚡ Quick Setup (5 minutes)

### Step 1 — Create your Telegram bot
1. Open Telegram and search for **@BotFather**
2. Send `/newbot`
3. Give it a name (e.g. `Nexus Signals`) and username (e.g. `NexusSignalsBot`)
4. BotFather will give you a **token** like `7123456789:AAF...` — copy it

### Step 2 — Configure the bot
```bash
cp .env.example .env
```
Open `.env` and paste your token:
```
TELEGRAM_BOT_TOKEN=7123456789:AAFxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

### Step 3 — Install & run
```bash
npm install
npm start
```

### Step 4 — Use it
Open Telegram, find your bot, and send `/start`

---

## 📱 Bot Commands

| Command | Description |
|---|---|
| `/start` | Welcome message + command list |
| `/scan` | Run a scan on all pairs right now |
| `/start_auto` | Auto-scan every 30 minutes |
| `/stop_auto` | Stop auto-scanning |
| `/tf 1h` | Set timeframe (`5m` `15m` `1h` `4h` `1d`) |
| `/pairs` | Show your active pairs |
| `/add SOLUSDT` | Add a pair to scan |
| `/remove SOLUSDT` | Remove a pair |
| `/help` | Show help menu |

---

## ☁️ Run 24/7 for Free (Railway — Recommended)

1. Push this folder to GitHub
2. Go to [railway.app](https://railway.app) and create a new project
3. Connect your GitHub repo
4. Add an environment variable: `TELEGRAM_BOT_TOKEN` = your token
5. Deploy — bot runs 24/7 for free

### Alternative: Render
1. Go to [render.com](https://render.com) → New → Web Service
2. Connect GitHub repo
3. Set **Start Command:** `node index.js`
4. Add env var `TELEGRAM_BOT_TOKEN`
5. Deploy

### Alternative: VPS / Local (always-on)
```bash
npm install -g pm2
pm2 start index.js --name nexus-signals
pm2 save
pm2 startup
```

---

## 🔧 How signals work

**Indicators:**
- RSI 14 — momentum
- MACD 12/26/9 — trend direction
- EMA 20/50/100 stack — macro trend
- Bollinger Bands 20×2 — volatility
- Stochastic RSI 14 — momentum extremes
- Volume Oscillator 5/20 — volume confirmation
- Swing S/R Pivots (60 candles) — key price levels

**Limit Order Logic:**
- Entry = nearest support/resistance pivot + ATR buffer
- Stop Loss = 1.5× ATR from entry
- TP1 = 1.5R (close 50%)
- TP2 = 2.5R (close 30%)
- TP3 = 4.0R (close 20%)

---

## ⚠️ Disclaimer

This bot is for educational and paper trading purposes only. Crypto futures trading involves substantial risk of total loss. Always use proper position sizing and risk management. Not financial advice.
