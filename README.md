# LeadCatcher for HVAC shops

A small web app that gives each HVAC shop a phone service that catches missed calls. Website chat is an add-on.

1. **Phone service (main):**
   - **Missed-call text back (free).** Install the **LeadCatcher Phone** app (in `android-phone/`) on the shop's Android phone. It watches for missed calls and reports them to the app. The caller gets a friendly text back in under a minute, sent from the shop phone's own SIM. Replies go to the AI assistant, which collects the lead details and alerts the owner on the shop phone. No Twilio account is needed.
   - **AI voice pickup (optional, Twilio).** When the shop misses a call, the assistant answers the phone. It talks to the caller, answers questions, takes the problem, name, and address, and sends the lead to the shop. It uses Twilio speech recognition and text-to-speech. Replies to the text back go to the AI assistant too.
2. **Website chat add-on.** Turn it on per shop. One line of code adds a chat bubble to every page of the shop website. The assistant answers visitors, collects name, phone, address, and the problem, then sends the owner a text alert.
3. **A dashboard** with all leads, full conversations, urgent flags, status (new / contacted / booked / lost), and an install guide for each shop.

It has **zero npm dependencies**. It runs on Node.js 18 or newer.

## Run it locally

```bash
cd leadcatcher-hvac
cp .env.example .env   # optional: edit .env to add your keys
node server.js
```

The app reads `.env` from its own folder on start. You can also set the same variables in your shell or on your host. Real environment variables win over `.env`.

Open `http://localhost:3000`.

- **Leads tab:** every lead and conversation.
- **Live demo tab:** the phone service demo (missed-call text back and AI voice pickup) and the website chat add-on demo. Use it on sales calls. The public phone demo is also at `/phone`.
- **Shops tab:** add each HVAC company. Each shop gets its own phone service, and the website chat add-on can be switched on per shop.
- **Install tab:** setup status, the free Phone Bridge app download, Shop ID and Bridge key, the Twilio webhook URLs, and, when the add-on is on, the website chat snippet.
- **Control app (`/control`):** a phone-friendly dashboard. The **Testing** tab can test text back, AI voice pickup, and the chat add-on against the demo shop with no Twilio number needed.

Without an AI key, the assistant uses built-in guided questions. It still collects every lead, on calls, texts, and chat.

If the AI model does not answer within 15 seconds (8 seconds on phone calls), the app switches to guided questions for that reply. The lead is still saved. The **Install** tab shows the wait limits and how many times the app used the guided questions since the last restart.

## Environment variables

Copy `.env.example` to `.env` for local runs, or set these on your host. The app loads `.env` from its own folder on start. Variables already set in the environment are not overwritten.

| Variable | What it does |
|---|---|
| `PORT` | Port to listen on. Default `3000`. Most hosts set this. |
| `BASE_URL` | Public HTTPS URL of the app, e.g. `https://your-app.onrender.com`. Used for links and Twilio signature checks. |
| `DASHBOARD_KEY` | Optional passcode for the dashboard and API. Set it in production. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Twilio credentials for optional AI voice pickup and Twilio-based text back. Not needed for the free Phone Bridge app. |
| `AI_API_KEY` | API key for an OpenAI-compatible chat model. Turns on AI replies for calls, texts, and chat. |
| `AI_BASE_URL` | API base URL. Default `https://api.openai.com/v1`. |
| `AI_MODEL` | Model name. Default `gpt-4o-mini`. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Free Upstash Redis REST credentials. Keeps lead data across Render free restarts. Optional locally. |
| `STORE_KEY` | Key name in the remote store. Default `leadcatcher:db`. |

Data is stored in `data/db.json` (or `DATA_DIR`). On Render, free instances sleep and lose local files on redeploy. Add the free Upstash store below to keep data safe.

## Host it for free on Render

The included `render.yaml` uses Render's free plan ($0 a month, no disk).

1. Push this folder to a GitHub repository.
2. Open `https://render.com/deploy?repo=https://github.com/OWNER/REPO` (replace OWNER and REPO).
3. Sign in to Render with GitHub and approve the Blueprint. Render creates the web service and starts the deploy.

Free plan limits you should know:
- The service sleeps after about 15 minutes with no visitors. The first visitor after that waits up to about 1 minute while it wakes.
- There is no persistent disk on the free plan. Without the free external store below, the lead file resets to the demo shop when the service restarts or you redeploy. Add the free Upstash Redis store below to keep all leads and shops.
- Optional keys (`AI_API_KEY`, Twilio keys, `DASHBOARD_KEY`) are added later in the Render dashboard: your service > Environment > Add Environment Variable.

## Keep lead data safe for free (Upstash Redis)

Render's free plan has no disk, but the app can keep its whole data file (shops, leads, messages) in a free Upstash Redis database. The free plan costs $0, needs no credit card, and includes 250 MB of data, 500K commands a month, and 10 GB of bandwidth.

Setup (about 3 minutes):

1. Go to `https://console.upstash.com/redis` and sign in (GitHub or Google).
2. Click **Create Database**. Pick a name (for example `leadcatcher`), choose a region near your Render region, and keep TLS on. Create it.
3. Open the database and find the **REST API** section (or **Connect** > **REST**). Copy the `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` values.
4. In Render: open your service > **Environment** > **Add Environment Variable**. Add `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. Save. Render redeploys the service.
5. Open the app, start a phone or chat test in **Control** > **Testing**, then check the Upstash **Data Browser**. You should see the key `leadcatcher:db` with your leads inside.

The app also accepts the names `KV_REST_API_URL` and `KV_REST_API_TOKEN`. You can change the key name with `STORE_KEY`.

How it works:

- On start, the app reads `leadcatcher:db` from Upstash. If the key is empty, it writes the starting data there.
- On every change, the app saves to its local file and then to Upstash. Writes run one at a time so the newest data is always the last one written.
- One save is 1 command. A restart reads 1 command. The 500K monthly command limit fits thousands of leads a month.
- If Upstash cannot be reached at start, the app logs the error and uses its local file for that run.

## Free phone service: LeadCatcher Phone (Phone Bridge)

The free Phone Bridge sends missed-call text back, AI text replies, and owner alerts from the shop phone's own SIM. No Twilio account is needed.

1. In **Shops**, check **Phone Bridge app (free)** for the shop.
2. Open **Install** and download **LeadCatcher-Phone.apk**, or build it from `android-phone/` with `android-phone/build.sh` (needs JDK 17, Android SDK platform 34, build-tools 34.0.0). The APK is also served at `/download/LeadCatcher-Phone.apk`.
3. Install the app on the shop's Android phone (Android 8 or newer). Enter the **Shop ID** and **Bridge key** from the Install tab. Tap **Save and start** and allow Phone, SMS, and Notifications.
4. The app keeps a foreground service that checks the call log for new missed calls every 10 seconds. It reports each one to `POST /api/gateway/missed-call`. It receives customer texts with an SMS receiver and forwards them to `POST /api/gateway/sms`. Both answers carry a list of `messages`; the app sends each SMS from the phone's SIM, or shows a notification for owner alerts.
5. `POST /api/gateway/ping` checks the Shop ID and key. `POST /api/gateway/sync` collects any waiting texts.

How the free flow works:

- A missed call goes to the server, which saves the lead and queues the text back. The app sends it from the shop phone.
- A text from a known lead goes to the AI (or guided questions). The reply is queued back to the app and sent from the shop phone.
- When the lead is complete, the owner gets a notification on the shop phone, and a text too if **Owner alert phone** is set.
- Texts from numbers that are not leads are ignored, so private texts on the shop phone stay private.
- Texts use `shop.phoneBridge` instead of Twilio. With `phoneBridge` off for a shop, the Twilio path works as before.

Limits of the free bridge:

- The shop phone must be on, online, and have a normal SMS plan. Android battery saving can stop the app; turn it off for LeadCatcher Phone.
- If the free Render server is asleep, the first text can wait up to one minute.
- An ordinary Android app cannot answer a cellular call and play AI speech, so AI voice pickup still needs Twilio.
- Keep the Bridge key private. It lets the app act for that shop; requests without it get 401.

## Optional: AI voice pickup with Twilio

Twilio is not free: a Canadian number is about $1–2 a month, plus small fees for texts, voice minutes, and speech recognition. Use it when a shop wants the assistant to answer missed calls by voice. If Phone Bridge is also on for the shop, texts still go out through the shop phone; otherwise set **Twilio number** and Twilio sends the texts.

1. Create a Twilio account and buy a Canadian number that supports SMS and voice.
2. On the number, set **Voice webhook** to `https://YOUR-APP/t/{shopId}/voice` and **SMS webhook** to `https://YOUR-APP/t/{shopId}/sms` (open the Install tab for exact URLs).
3. In the shop's phone system or carrier, forward missed or busy calls to the Twilio number. The shop keeps its own number.
4. Fill in the shop's **Business phone** (the real shop phone), **Owner alert phone**, and **Twilio number** in the Shops tab.
5. Leave **AI voice pickup** checked if the assistant should answer missed calls by voice. Uncheck it to send only the text back.
6. Complete Twilio's sender registration for Canadian SMS. Twilio shows the steps when you buy the number.
7. Keep `TWILIO_VALIDATE` at its default (on) in production. The app checks Twilio's request signature.

Caller flow with AI voice pickup on: the shop misses a call -> the carrier forwards it to the Twilio number -> the caller gets the shop's text-back message -> the assistant answers the call and talks with the caller -> it collects the problem, name, and address -> it says goodbye and hangs up -> the lead is saved and the owner gets a text alert. If the caller does not answer the voice questions, the call ends politely and the lead stays in the dashboard.

Caller flow with AI voice pickup off: the caller gets the text-back message and a short spoken message that says a text was sent -> the caller's text reply starts the assistant conversation -> the owner gets a text alert when details are collected.

Emergency rule: if a call or message mentions a gas smell, rotten egg or sulfur smell, carbon monoxide alarm, smoke, or fire, the assistant tells the person to leave and call 911 or the gas utility, flags the lead URGENT, and alerts the owner right away. This rule works with or without an AI key. If the caller has no heat and a baby, an infant, an older person, or someone sick at home, the lead is marked urgent, but the assistant does not tell them to call 911.

## Website chat add-on

Website chat is off for new shops by default. To sell it:

1. Open **Shops**, edit the shop, and check **Website chat add-on**. Save.
2. Open **Install**, find the shop, and copy the chat snippet:

```html
<script src="https://YOUR-APP-URL/widget.js" data-shop="SHOP_ID" async></script>
```

3. Paste it before the closing `</body>` tag on the shop's website:
   - **WordPress:** add a Custom HTML block in the footer or use an "insert headers and footers" plugin.
   - **Wix:** Settings > Custom Code > Add code to all pages, body end.
   - **Squarespace:** Settings > Advanced > Code Injection > Footer.
   - **Custom site:** give the line to the shop's web person.

When the add-on is off, the widget does not load and the chat API refuses messages for that shop. The widget loads in an isolated layer, so the shop's styles do not break it. The shop can change the widget color and greeting in the Shops tab.

## Host it

Render (or any Node.js host):

1. Put this folder in a Git repository.
2. In Render, create a **Web Service** from that repo.
3. Build command: none. Start command: `npm start`.
4. Add the environment variables above.
5. Open the app URL and copy the per-shop snippets from the Install tab.

## Limits

- The built-in JSON storage fits a small number of shops. Upstash Redis free plan holds 250 MB, which is far more than a small lead list needs.
- The public phone demo (`/phone`) uses the demo shop only and is rate limited. It saves demo leads in the dashboard.
- The website widget asks for a phone number during the chat. It has basic spam rate limiting.
- The AI can make mistakes. Check the conversation in the dashboard before you rely on the details.
- Free OpenRouter models have daily limits (50 requests a day) and can be slow. Each call turn, text turn, and chat turn is one request.
- The free Phone Bridge sends texts from one shop phone, using the shop's own SMS plan. It is built for missed-call replies, not bulk texting. A missed call is checked every 10 seconds.
