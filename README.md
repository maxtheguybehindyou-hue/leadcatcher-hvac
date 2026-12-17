# LeadCatcher for HVAC shops

A small web app that gives each HVAC shop:

1. **A chat assistant on their website.** One line of code adds a chat bubble to every page. The assistant answers visitors, collects name, phone, address, and the problem, then sends the owner a text alert. Leads show up in the dashboard.
2. **Missed-call text-back.** When the shop misses a call, the caller gets a text back in under a minute. Replies go to the AI assistant, which collects the same lead details and alerts the owner.
3. **A dashboard** with all leads, full conversations, urgent flags, status (new / contacted / booked / lost), and a one-page install guide for each shop.

It has **zero npm dependencies**. It runs on Node.js 18 or newer.

## Run it locally

```bash
cd files/hvac-ai-tool
node server.js
```

Open `http://localhost:3000`.

- **Leads tab:** every lead and conversation.
- **Live demo tab:** a sample HVAC website with the chat widget installed. Use it on sales calls.
- **Shops tab:** add each HVAC company. Each shop gets its own widget, messages, and phone number.
- **Install tab:** copy the website snippet and Twilio webhook URLs for each shop.

Without an AI key, the assistant uses a built-in scripted flow. It still collects every lead. Add an AI key for natural replies.

## Environment variables

Copy `.env.example` to `.env` (or set these on your host):

| Variable | What it does |
|---|---|
| `PORT` | Port to listen on. Default `3000`. Most hosts set this. |
| `BASE_URL` | Public HTTPS URL of the app, e.g. `https://your-app.onrender.com`. Used for links and Twilio signature checks. |
| `DASHBOARD_KEY` | Optional passcode for the dashboard and API. Set it in production. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Twilio credentials. Needed for missed-call text-back and SMS replies. |
| `AI_API_KEY` | API key for an OpenAI-compatible chat model. Turns on AI replies. |
| `AI_BASE_URL` | API base URL. Default `https://api.openai.com/v1`. |
| `AI_MODEL` | Model name. Default `gpt-4o-mini`. |

Data is stored in `data/db.json` (or `DATA_DIR`). On Render, free instances sleep and lose local files on redeploy. Attach a persistent disk (mount it and set `DATA_DIR` to the mount path) for production use.


## Host it for free on Render

The included `render.yaml` uses Render's free plan ($0 a month, no disk).

1. Push this folder to a GitHub repository.
2. Open `https://render.com/deploy?repo=https://github.com/OWNER/REPO` (replace OWNER and REPO).
3. Sign in to Render with GitHub and approve the Blueprint. Render creates the web service and starts the deploy.

Free plan limits you should know:
- The service sleeps after about 15 minutes with no visitors. The first visitor after that waits up to about 1 minute while it wakes.
- There is no persistent disk on the free plan. Leads and shops are saved in a file inside the service. If the service restarts or you redeploy, the file resets to the demo shop. For a paying customer, either add a free external database or upgrade the service to Starter (about $7 a month) and add a disk (`DATA_DIR=/var/data`).
- Optional keys (`AI_API_KEY`, Twilio keys, `DASHBOARD_KEY`) are added later in the Render dashboard: your service > Environment > Add Environment Variable.

## Connect a shop website

In the dashboard **Install** tab, copy the shop's chat snippet:

```html
<script src="https://YOUR-APP-URL/widget.js" data-shop="SHOP_ID" async></script>
```

Paste it before the closing `</body>` tag on the shop's website:

- **WordPress:** add a Custom HTML block in the footer or use a "insert headers and footers" plugin.
- **Wix:** Settings > Custom Code > Add code to all pages, body end.
- **Squarespace:** Settings > Advanced > Code Injection > Footer.
- **Custom site:** give the line to the shop's web person.

The widget loads in an isolated layer, so the shop's styles do not break it. The shop can change the widget color in the Shops tab.

## Connect phone text-back (Twilio)

1. Create a Twilio account and buy a Canadian number that supports SMS and voice.
2. On the number, set **Voice webhook** to `https://YOUR-APP/t/{shopId}/voice` and **SMS webhook** to `https://YOUR-APP/t/{shopId}/sms` (open the Install tab for exact URLs).
3. In the shop's phone system or carrier, forward calls to the Twilio number when busy or not answered (or forward all calls and let the app ring the shop's real phone first for 20 seconds).
4. Fill in the shop's **Business phone** (the real phone to ring) and **Owner alert phone** in the Shops tab.
5. Complete Twilio's sender registration for Canadian SMS. Twilio shows the steps when you buy the number.
6. Keep `TWILIO_VALIDATE` at its default (on) in production. The app checks Twilio's request signature.

Caller flow: caller dials the shop -> Twilio rings the shop's real phone for 20 seconds -> if nobody answers, the caller gets the shop's text-back message -> the caller's reply starts the assistant conversation -> the owner gets a text alert when details are collected.

Emergency rule: if a message mentions a gas smell, carbon monoxide alarm, smoke, or fire, the assistant tells the person to leave and call 911 or the gas utility, flags the lead URGENT, and alerts the owner right away. This rule works with or without an AI key.

## Host it

Render (or any Node.js host):

1. Put the `hvac-ai-tool` folder in a Git repository.
2. In Render, create a **Web Service** from that repo.
3. Build command: none. Start command: `npm start`.
4. Add the environment variables above.
5. Open the app URL and copy the per-shop snippets from the Install tab.

## Limits

- The built-in JSON storage fits a small number of shops. For many shops or teams, move to a database.
- The website widget asks for a phone number during the chat. It has basic spam rate limiting.
- The AI can make mistakes. Check the conversation in the dashboard before you rely on the details.
