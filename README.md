# LeadCatcher for HVAC shops

A small web app that gives each HVAC shop a phone service that catches missed calls. Website chat is an add-on.

1. **Phone service (main):** one operator runs every shop from the dashboard. You add each shop and its phone number, then click **Get LeadCatcher number**. The app buys a Canadian number from your Twilio account and connects its voice and text webhooks. The shop does nothing: no app, no signup, no settings. Any phone works (iPhone, Android, or landline).
   - **Ring the shop phone first.** A call to the LeadCatcher number rings the shop's own phone. If the shop answers, the call ends normally and nothing else happens.
   - **Missed-call text back + AI voice pickup.** If nobody answers within 15 seconds (Twilio adds about 5 more seconds), the caller gets a friendly text back in under a minute and the assistant answers by voice. It talks to the caller, takes the problem, name, and address, and texts the owner the lead. If AI voice pickup is off for the shop, the caller hears a short message that a text was sent. Replies to the text go to the AI assistant too. Turn **Ring the shop phone first** off to have the assistant answer every call directly.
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
- **Live demo tab:** the phone service demo (missed-call text back and AI voice pickup) and the website chat add-on demo. Use it on sales calls. In **AI voice pickup**, click **▶ Play voice demo** with the sound on: the assistant answers out loud in the browser, and each reply has a **▶ Play** button. The public phone demo is also at `/phone`.
- **Sales leads tab:** the 39 HVAC shops from `prospects.csv` (plus any you add or import from CSV), ranked by fit score with the best fit on top. Each lead shows the contact name, phone, email, city, website, and fit notes. Click a lead to see and edit its details, copy a call script made for that lead, and use a ready outreach email plus follow-up emails. **Automatic sending settings** controls the worker: send first emails automatically (on by default), a hold-for-review switch that pauses all worker sends, the daily send limit (default 25), the optional third follow-up, the bounce-rate pause, and the call booking link. **Import leads from CSV** adds up to 200 leads at once. The **Replies** tab holds reply drafts (including **Queue reply**) and the do-not-email list.
- **Shops tab:** add each HVAC company with its full profile: owner name, email, address, notes, phone numbers, hours, services, add-ons, setup fee, monthly fee, and billing start date. Tick the add-ons this shop gets. Each shop also has **Use existing number**: a guided way to keep the number customers already call (forward missed calls, forward all calls, or move the number to LeadCatcher).
- **Billing tab:** the recurring bill overview: monthly recurring total, setup fees due, each shop's bill (plan fee plus its add-ons), next bill date, overdue status, and payment history. Click **Record payment** to log a payment and move the next bill date one month forward. The add-ons you sell are created here and assigned to shops one by one.
- **Install tab:** setup status, each shop's LeadCatcher number (or the **Get LeadCatcher number** button), and the website chat snippet when the add-on is on.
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
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Twilio credentials for the phone service (LeadCatcher numbers, text back, AI voice, alerts). One operator account serves all shops. Not free: about $1–2 per shop a month plus small use fees. |
| `AI_API_KEY` | API key for an OpenAI-compatible chat model. Turns on AI replies for calls, texts, and chat. |
| `AI_BASE_URL` | API base URL. Default `https://api.openai.com/v1`. |
| `AI_MODEL` | Model name. Default `gpt-4o-mini`. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Free Upstash Redis REST credentials. Keeps lead data across Render free restarts. Optional locally. |
| `STORE_KEY` | Key name in the remote store. Default `leadcatcher:db`. |
| `GMAIL_USER` | Gmail address the automatic follow-ups send from, and where reply alerts go by default. Default `bigspider235@gmail.com`. |
| `ALERT_EMAIL` | Optional. Address for the short "lead replied" alert, the weekly report, and the worker check alert. Default `SALES_EMAIL` or `GMAIL_USER`. Also read from a GitHub repo variable `ALERT_EMAIL`. |
| `BOOKING_URL` | Optional fallback call booking link (for example Calendly). The booking link in **Sales leads** > **Automatic sending settings** is used first; the worker reads `BOOKING_URL` (or GitHub repo variable `BOOKING_URL`) when the dashboard field is empty. Added to first emails, follow-ups, wake-ups, and reply drafts when set. |
| `GMAIL_APP_PASSWORD` | Gmail App Password (16 letters, no spaces) for the automatic follow-ups and the reply check. Turns on the automatic worker. |
| `OUTREACH_CRON_KEY` | Long random secret for `/api/outreach/cron` (optional; only for a paid Render plan that can send SMTP, see Automatic follow-ups). Without it, the endpoint is off. |
| `SALES_NAME`, `SALES_EMAIL`, `SALES_PHONE`, `SALES_ADDRESS` | Sign-off for automatic follow-ups. Defaults are the current sign-off. |

Data is stored in `data/db.json` (or `DATA_DIR`). On Render, free instances sleep and lose local files on redeploy. Add the free Upstash store below to keep data safe.

## Automatic follow-ups (no one at the keyboard)

A GitHub Actions workflow runs the follow-up worker every hour. Render's free web plan blocks outbound SMTP ports (25, 465, and 587), so the app on Render cannot send Gmail messages itself. The GitHub runner does the Gmail inbox check (IMAP) and the sending (SMTP), then saves each change to the app through its API.

- **Automatic sending settings (Sales leads tab):** the worker reads these from the app on each run.
  - **Send first emails automatically** (on by default): the worker sends the first email to leads whose Status is **Not called** and that have a valid email. It then sets Status to **Emailed**, **Emailed on** to today, **Follow up** to 2 days later, and picks the subject version for the test. Turn it off to keep first emails manual (**Copy email** or **Open in email app**, then **Mark as emailed**).
  - **Pause all automatic sends (hold for review)** (off by default): the worker still checks the inbox and saves replies, opt-outs, bounces, and alerts, but sends no first emails, follow-ups, wake-ups, or queued replies. The **Sales leads** tab shows **Sends on hold**.
  - **Daily send limit** (default 25, from 1 to 100): the most worker sales emails in one Pacific day. Each run still sends at most 12.
  - **Send a third follow-up** (off by default): adds one last "Should I close the file?" email a week after follow-up 2.
  - **Pause sends when bounce rate is high** (on by default): the worker pauses outbound sends when the last 14 days have at least 2 bounces and bounces are 5% or more of sends. Fix the addresses, then turn this off to resume.
  - **Booking link:** stored in the app and added to sales emails and reply drafts. The `BOOKING_URL` env var (or GitHub repo variable) is the fallback when this field is empty.
- **What it sends:** first emails (when **Send first emails automatically** is on), follow-ups 1 and 2, the optional follow-up 3, approved replies queued in the **Replies** tab, and "not now" wake-ups. Every sales email has the sign-off from `SALES_NAME`, `SALES_EMAIL`, `SALES_PHONE`, and `SALES_ADDRESS`, plus a `List-Unsubscribe` mailto header. It sends from `GMAIL_USER` (default `bigspider235@gmail.com`).
- **When it sends:** only on weekdays between 8:00 and 17:00 Pacific time. Follow-ups go when the lead is still **Emailed**, its **Follow up** date is today or earlier, and the Gmail inbox has no message from the lead's address since two days before **Emailed on**. First emails go to **Not called** leads with a valid email. The worker sends at most 12 emails in one run and stops at the daily limit. A queued reply is sent on the next weekday run inside the window.
- **Reply alert (every hour):** each run, also on weekends and outside the send window, the worker checks the Gmail inbox for every lead it emailed (one inbox sign-in for all of them), including leads after follow-up 2. Out-of-office and auto-reply messages (for example `Auto-Submitted: auto-replied`, or a subject like "Automatic reply" or "Out of office") are ignored and do not count as replies. When it finds a real message from a lead, it sends nothing to the lead, stops the automatic follow-ups for that lead, clears **Follow up**, saves the reply, and sends a short alert email to `ALERT_EMAIL` (default `GMAIL_USER`, so your own Gmail inbox). The alert tags the reply (Interested, Question, Not now, Opt out, or Reply), shows a short piece of the reply, the phone, a ready-to-edit answer, and a Gmail link. Warm leads come first. When `AI_API_KEY` is set, the AI writes the tag and draft; otherwise a built-in template does. The booking link adds a call booking link to the draft. If the alert cannot be sent, the run reports an error.
- **Replies tab and queued replies:** the **Replies** tab lists leads that replied, warm leads first, with the reply, its tag, and a ready-to-edit answer. Copy it or open it in your email app, or click **Queue reply**. The worker sends the queued text on the next weekday run inside the window (or click **Cancel queue** to stop it). For a **Not now** reply, set a **Wake-up date**. On that date the worker sends a short "just checking back" email, and a reply to it alerts you again.
- **Opt-out stop list:** the worker reads each reply and looks for words like "stop", "unsubscribe", and "remove me" (quoted text from your own email is ignored). An opt-out sets the lead to **Do not call**, stops its follow-ups, puts the address on a permanent do-not-email list, and sends an alert. The dashboard will not email a listed address. Setting Status to **Do not call** in the dashboard also adds the address to the list.
- **Bad email (bounces):** the worker reads Gmail delivery failure notices from the last 14 days. When a notice names a lead's address, it sets the lead to **Bad email**, stops follow-ups, puts the address on the do-not-email list, and counts it in the weekly report.
- **Subject line test:** leads emailed before this update use subject A ("Missed calls at ..."). New sends get A or B ("Question about missed calls at ..."), balanced by the number of emails already sent with each version. The worker picks the version right before it sends a first email. Follow-ups use `Re:` with the lead's version subject. Once each version has at least 5 sends, the version with more replies (opt-outs do not count) is the leader, and new sends get the leader. The **Sales leads** tab shows the test and the worker's last run.
- **Weekly report:** on the first weekday run from 8:00 Pacific time that is at least 7 days after the last report, the worker emails a short report to `ALERT_EMAIL`: first emails and follow-ups sent this week, replies with tags, opt-outs, bounces, errors, demos booked and customers (YES) this week and in total, the all-time reply rate by step (including follow-up 3), and the subject test.
- **After a send:** it adds a note to the lead. After follow-up 1 it sets **Follow up** to 7 days later. After follow-up 2 it clears **Follow up** (or sets it 7 days later when the third follow-up is on). After follow-up 3, a queued reply, or a wake-up, it adds a note.
- **How it starts:** `.github/workflows/outreach-cron.yml` runs `node outreach-cron.js` on the GitHub runner every hour. Add two GitHub repo secrets (repo **Settings** > **Secrets and variables** > **Actions**): `DASHBOARD_KEY` (same value as on Render) and `GMAIL_APP_PASSWORD` (the Gmail App Password). Optional repo variables `ALERT_EMAIL` and `BOOKING_URL` set the alert address and fallback booking link. Then run the workflow once by hand (**Actions** > **LeadCatcher outreach worker** > **Run workflow**) to check it.
- **Worker check:** `.github/workflows/outreach-watchdog.yml` runs `node outreach-watchdog.js` every two hours. It emails `ALERT_EMAIL` in three cases: the last worker run is more than 150 minutes old or the app does not answer (subject "LeadCatcher worker did not run"); the last run had errors (subject "LeadCatcher worker run had errors"); or the worker paused sends because of a high bounce rate (subject "LeadCatcher worker paused (bounce rate)"). It sends at most one alert every 12 hours, and reports each failing run once.
- **Keep the schedules on:** `.github/workflows/keepalive.yml` checks the repo on the 1st and 15th of each month. When the last commit is 30 days old or more, it adds a small date stamp commit, so GitHub does not turn the scheduled workflows off after 60 days with no repo activity.
- **Where to see the last run:** at the top of the **Sales leads** tab (time since the last run, sent, replies, errors, pause or hold, last alert), in `/api/state` under `config.outreach` (including `settings`), in the Upstash data under `outreach`, and in the workflow log on GitHub.
- **Paid Render plan (optional):** on a paid Render instance, SMTP ports are open. Set `OUTREACH_CRON_KEY` on Render and call `POST /api/outreach/cron` with the header `x-cron-key: <OUTREACH_CRON_KEY>`; the app then sends without the GitHub job. `POST /api/outreach/cron?dry=1` (with the header) lists what would be sent and changes nothing.

### Make a Gmail App Password (about 2 minutes)

1. Open `https://myaccount.google.com/security`. Turn on **2-Step Verification** when it is off.
2. Open `https://myaccount.google.com/apppasswords`. Type a name, for example `LeadCatcher`, and click **Create**.
3. Copy the 16-letter password (Google may show spaces; spaces are ignored).
4. Add the password in two places: on Render (your service > **Environment** > **Add Environment Variable**, key `GMAIL_APP_PASSWORD`) and as a GitHub repo secret named `GMAIL_APP_PASSWORD` (repo **Settings** > **Secrets and variables** > **Actions**). Also add the repo secret `DASHBOARD_KEY` with the same value as on Render.
5. In Gmail: **Settings** > **See all settings** > **Forwarding and POP/IMAP** > **Enable IMAP** > **Save Changes**. The worker reads the inbox through IMAP to check for replies before it sends. If IMAP is off, the worker sends nothing and reports the error.

The repo is public, so the workflow file holds no secret; the keys live only in the repo secrets and on Render.

## Host it for free on Render

The included `render.yaml` uses Render's free plan ($0 a month, no disk).

1. Push this folder to a GitHub repository.
2. Open `https://render.com/deploy?repo=https://github.com/OWNER/REPO` (replace OWNER and REPO).
3. Sign in to Render with GitHub and approve the Blueprint. Render creates the web service and starts the deploy.

Free plan limits you should know:
- The service sleeps after about 15 minutes with no visitors. The first visitor after that waits up to about 1 minute while it wakes.
- There is no persistent disk on the free plan. Without the free external store below, the lead file resets to the demo shop when the service restarts or you redeploy. Add the free Upstash Redis store below to keep all leads and shops.
- Keys (`AI_API_KEY`, `DASHBOARD_KEY`, and `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` for the phone service) are added later in the Render dashboard: your service > Environment > Add Environment Variable.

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

## Managed LeadCatcher numbers (phone service)

One Twilio account, owned by the operator, gives every shop its own LeadCatcher number. The operator never sets webhooks by hand.

Setup:

1. Set `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` in the environment (Render > Environment). Twilio is not free: a Canadian number is about $1–2 a month, plus small fees for texts, voice minutes, and speech recognition. Pay it from the setup and monthly fee.
2. In the dashboard, add the shop in **Shops** with its real phone number, then click **Get LeadCatcher number**.
3. The app searches Twilio for a Canadian local number with SMS and voice, using the shop's area code first and falling back to any Canadian number. It buys it and sets the Voice webhook to `https://YOUR-APP/t/{shopId}/voice` and the SMS webhook to `https://YOUR-APP/t/{shopId}/sms`.
4. The number shows on the shop card. The shop does nothing: no app, no signup, no settings. Any phone works (iPhone, Android, or landline).
5. To keep the shop's current public number, click **Use existing number** on the shop card. The app guides you through three ways (see below).

Caller flow with **Ring the shop phone first** on (default): the caller dials the LeadCatcher number -> Twilio rings the shop's real phone for about 20 seconds (a 15-second timeout plus Twilio's buffer) -> if the shop answers, the call ends normally and no text or lead is made -> if nobody answers, the caller gets the text back and (with AI voice pickup on) the assistant answers by voice, collects the problem, name, and address, says goodbye, hangs up, saves the lead, and texts the owner an alert. With AI voice pickup off, the caller hears a short spoken message that a text was sent, the lead is saved, and the customer's text reply starts the assistant conversation. If the shop's carrier voicemail answers before the timeout, Twilio counts the call as answered and no text back goes out; use a shorter timeout or turn off carrier voicemail for the shop.

Caller flow with **Ring the shop phone first** off: every call is answered right away by the assistant (or the short message when voice pickup is off) and the caller gets the text back at once.

Texts to the LeadCatcher number go to the assistant (or guided questions). STOP and START opt-out rules apply. When the lead is complete, the owner gets a text alert if **Owner alert phone** is set; otherwise the alert stays in the dashboard transcript.

### Keep the shop's current number (Use existing number)

Open **Shops**, find the shop, and click **Use existing number**. The number customers call today is filled in. **Drag the number chip onto one of the three ways** below it, or click a way. The app saves the number and the way in one step. The shop installs nothing. The app shows the steps and saves the status on the shop card.

1. **Forward missed calls (best for most shops, works today).** The shop keeps its phone and its number. The shop phone rings as it does now. If the shop is busy or does not answer, the carrier forwards the call to a LeadCatcher number. When you mark forwarding as on, the app turns **Ring the shop phone first** off for that shop so the AI answers the forwarded call at once. Pick the phone company in the guide to see the dial codes (Rogers, Fido, TELUS, Koodo, Freedom Mobile) or the menu steps (Bell, Virgin Plus, Vidéotron, SaskTel, home phone lines, office systems). Turn carrier voicemail off, or make the phone ring longer, if voicemail answers before forwarding. Rogers and Fido cell phones do not forward missed calls while voicemail is on.
2. **Forward all calls (works today).** Every call on the old number goes to a LeadCatcher number. If the shop has a second phone, LeadCatcher rings it first, like a normal LeadCatcher number. If the saved shop phone is the same phone that forwards calls, the app turns **Ring the shop phone first** off (calling it would loop) and the AI answers every call. The guide shows the dial codes and carrier steps. Click **Copy steps for the shop owner** to copy a short message with the number and codes; you send it to the shop.
3. **Move the number to LeadCatcher (port, 5–15 days).** This is the only way to keep calls and texts on the same number. The guide has four steps:
   - **Add the shop's papers (drag and drop):** drag the newest phone bill (or a Customer Service Record) and the signed Canadian Letter of Authorization into the two boxes, or click a box to choose a file. PDF or photo, up to 5 MB each; large photos are shrunk in the browser. Each box shows the file name and size, with Download and Remove. Fill in the phone company, the name on the bill, the service address on the bill, and the account number. Each box saves when you leave it (no Save button). The carrier PIN goes to Twilio directly and is never saved in the dashboard. Picking this way asks Twilio if the number can move.
   - **Send the move request:** Canadian local and mobile numbers move by hand. Twilio's one-click porting API is US-only, and the portability check answers "manual porting available" (code 22133) for Canadian numbers; the app treats that as "can move" and tells you to use the manual form. Open the Twilio international port form, attach the bill and LOA (the **Download** buttons are in step 2), and use **Copy port details** to paste the number, name, address, and account line. Toll-free numbers use Twilio Console (**Communications → Numbers & senders → Port and host**). Twilio checks the request in about 1 business day, then asks the old carrier. Mark it sent.
   - **Switch day:** the old carrier sends the shop a text. The shop must reply to approve within 90 minutes. Keep the old phone service on until the move is done.
   - **Connect the number:** after Twilio finishes the move, click **Connect <number> to LeadCatcher**. The app finds the number on your Twilio account, points its Voice and SMS webhooks at this shop, and makes it the shop's number. The old phone line stops working after the move, so the shop needs a second phone to ring first. If the saved shop phone is the moved number or empty, the app keeps **Ring the shop phone first** off and the AI answers every call. Add the moved number to your Twilio A2P campaign so texts work. If the shop had a temporary LeadCatcher number, release it in Twilio after the move.

Notes:

- Saved port papers live with the shop in a separate store key (plus a local copy), not in the main data. The app deletes them when the old number changes, when the move is connected, or when the shop is deleted.
- Forwarding moves calls only. Texts sent to the old number stay on the old phone, and a text back comes from the LeadCatcher number. Move the number to LeadCatcher if the shop needs texts on the same number.
- Carrier forwarding can cost extra or need an add-on. Ask the shop to check its plan.
- The app blocks or turns off **Ring the shop phone first** when it would call the LeadCatcher number itself or a phone that forwards every call to LeadCatcher. That stops call loops.

Before you rely on shop texts, open Twilio Console > **Trust Hub** > **Registrations** > **Canadian A2P 10DLC** and finish the registration for your business. Twilio says Canadian local numbers need this approval to send business texts, and Canadian carriers filter business texts on local numbers. Twilio recommends verified toll-free numbers or short codes for the best delivery in Canada.

Limits:

- Twilio trial accounts can only text verified numbers and add a trial message. Upgrade the Twilio account before a shop goes live.
- Canadian local long-code texts can be filtered by carriers. Test a real Canadian cell phone after the Trust Hub approval. Plan B: a verified toll-free number for texting (about $2.15 USD a month per shop). Short codes cost about $1,000 a month.
- The caller sees the LeadCatcher number as the caller ID on the shop phone when Twilio rings it.
- If nobody is there to answer the voice questions, the call ends politely and the lead stays in the dashboard.
- Keep `TWILIO_VALIDATE` at its default (on) in production. The app checks Twilio's request signature.
- Creating a number costs money. The app blocks a second purchase for a shop and blocks double clicks.

Emergency rule: the assistant sends the 911 reply only for a real danger now: a gas leak or gas smell, a rotten egg or sulfur smell, a carbon monoxide alarm going off, visible smoke, fire, or trouble breathing. It tells the person to leave and call 911 or the gas utility, flags the lead URGENT, and alerts the owner right away. This rule works with or without an AI key. A negated phrase ("no gas smell", "I don't smell gas", "the furnace won't fire") or a question about the shop ("Do you fix gas leaks?") is not an emergency. If the caller has no heat and a baby, an infant, an older person, or someone sick at home, the lead is marked urgent, but the assistant does not tell them to call 911. The AI assistant answers the caller's question first, reacts to the exact problem, gives simple safe tips, and asks only for details the lead still needs.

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
- The public phone demo (`/phone`) uses the demo shop only and is rate limited. It saves demo leads in the dashboard. In AI voice pickup, the assistant's voice is played by the browser (speechSynthesis) on the demo device; real calls use Twilio's voice, and the caller's spoken words are typed in the demo.
- The website widget asks for a phone number during the chat. It has basic spam rate limiting.
- The AI can make mistakes. Check the conversation in the dashboard before you rely on the details.
- Free OpenRouter models have daily limits (50 requests a day) and can be slow. Each call turn, text turn, and chat turn is one request.
- The phone service needs Twilio and costs money: about $1–2 per shop a month for the number plus small use fees. There is no free cloud phone service.
- The dashboard and the public phone demo do not need Twilio. Only real calls and texts need it.
- The Billing tab does not charge cards. It records payments you receive yourself and moves the next bill date.
- Sales leads use the public business names, phone numbers, and email addresses from `prospects.csv` (seeded from `prospects-seed.json`). Call business lines only. First emails and follow-ups can go out by themselves through the GitHub Actions workflow when automatic sending is on (see Automatic follow-ups). Turn off **Send first emails automatically** or turn on **Pause all automatic sends (hold for review)** to keep first emails manual. Reply drafts are sent by hand from your own email account, or queued in the **Replies** tab for the worker.

## Billing, add-ons, and sales leads

- **Add-ons:** the built-in add-on is the website chat bot ($49 a month by default; change the price or add new add-ons in **Billing**). Each shop gets only the add-ons you tick for it, in the shop form or in the add-on card.
- **Bills:** each shop has a one-time setup fee (default $199), a monthly fee (default $249), and a billing start date. The monthly bill is the monthly fee plus that shop's add-ons. **Record monthly payment** stores an invoice with the period and moves the next bill date one month forward. **Undo last payment** removes the newest payment and moves the date back. Setup payments are recorded once. Payments are recorded by hand; the app does not charge cards.
- **Sales leads:** the 39 shops from `prospects.csv` are seeded from `prospects-seed.json`. Each has a fit score (priority, owner contact, 24/7 or emergency service, owner-run or family-owned, phone, website; "No" and "Do not call" lower it). The list sorts by score, so the best-fit shops are on top. The call script is built from the selected lead's name, city, priority, and fit note. Add your own leads with **Add a sales lead**, or import up to 200 at once with **Import leads from CSV** (header row: `company, contact, phone, email, city, province, priority, website, fitNote`). The import checks each row and skips rows with no company, a bad email, an address on the do-not-email list, or the same email, phone, or company as an existing lead or an earlier row. New leads start as **Not called**.
- **Sales lead emails:** 34 of the 39 seeded leads have a public business email found on the company's own website. Email addresses fill in once for leads saved before emails were added; a typed or cleared email is kept. Click a lead to see a ready email built from its name, city, fit note, and your sign-off. Open **Your sign-off for scripts and emails** at the top of the tab and fill in your name, phone, email, and mailing address. Canadian anti-spam law needs your name, mailing address, and a way to opt out in the email; the ready email includes a reply "stop" line. With **Send first emails automatically** on (default), the worker sends the first email to **Not called** leads that have a valid email. To send it yourself instead, turn that setting off, use **Copy email** or **Open in email app**, send it from your own email account, then click **Mark as emailed**. That sets Status to Emailed, adds today as **Emailed on**, and sets a follow-up date 2 days out when none is set. A lead marked No, Do not call, or Bad email, or with an address on the do-not-email list, cannot be emailed from the app. If a lead replies "stop", the worker sets Status to Do not call and adds the address to the do-not-email list. The **Replies** tab lists leads that replied, warm leads first, with the reply, its tag, and a ready-to-edit answer. Copy or open it in your email app, or click **Queue reply** and the worker sends it on the next weekday run. For **Not now** replies, set a **Wake-up date**. Leads without a public email show a note; type an email in the lead form to add one. After a lead is marked Emailed, **Follow-up emails** opens below the first email with two more drafts (a short nudge for 2-3 days later, then a last note for about a week later) and, when the third follow-up is on, a final "Should I close the file?" draft. Each has **Copy follow-up** and **Open in email app**. No reply after the final follow-up? Set Status to No. If a lead replies "stop", set Status to Do not call and do not email again. The GitHub Actions workflow sends first emails, follow-ups, queued replies, and wake-ups by itself when the settings allow (see Automatic follow-ups).
