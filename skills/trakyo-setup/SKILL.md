---
name: trakyo-setup
description: "Set up attribution from nothing, end to end, for a website or app: find out which social posts, videos, ads and links bring signups and paying customers, and prove it with a test sale before you stop. Use whenever someone asks to set up attribution or marketing tracking, wants to know which posts, videos, ads or links bring signups and revenue, wants sales or signups tracked back to a campaign, or wants a new app's marketing measured, even without naming a tool. It creates a free test workspace (npx trakyo init), installs the tag, reports conversions, runs npx trakyo verify until one sale is credited to the right source, then gives the person a claim link. For a tag that is already installed and misbehaving use trakyo-install; to keep an installed site safe through deploys use trakyo-tracking-guard; for the server-side conversion details use trakyo-conversions."
license: MIT
compatibility: Needs Node.js 20+ and npm to run npx trakyo, and network access to api.trakyo.io. Works with any agent that can read files and run commands.
metadata:
  author: trakyo
  version: "1.6.0"
  docs: https://trakyo.io/docs/sdk
---

# Set up attribution from nothing

Attribution answers one question: which post, video, ad or link earned this signup
or this sale. You set it up in six steps. The last one is a test sale that the tool
credits to the right source, checked by the tool, not by you.

**Never conclude from a `201`.** A conversion request that returns `201` is stored,
not necessarily credited. Only `npx trakyo verify` reporting `attributed` (exit 0)
means it works.

## 1. Look at the app

- Read the stack: `package.json`, the framework, the routes or pages.
- Find the **signup** handler (the route that creates a user) and the **paid** outcome
  (a payment webhook, a checkout success handler, an order service). List each as a
  conversion kind: `signup`, `purchase`, `paid`, `booking`.
- Find where the site's `<head>` is (`app/layout.tsx`, `index.html`, a base template).

## 2. Get a key without an account

If `TRAKYO_API_KEY` is not set in the environment, `.env` or `.env.local`:

```bash
npx trakyo init
```

It makes a free test workspace, writes `TRAKYO_API_KEY` to `.env` (mode 600) and
prints the **tracking host** and a claim link. Do not print or paste the key anywhere
else. If the command warns that the file is not in `.gitignore`, add it before you
commit. The test workspace works on localhost right away.

## 3. Install the tag

Follow [trakyo-install](../trakyo-install/SKILL.md). The tag is one script in `<head>`
of every page, from the tracking host `init` printed:

```html
<script src="https://HOST/api/js/latest.js"></script>
```

In a React, Next.js or other JavaScript app, `npm install @trakyo/analytics` injects the
same tag and exposes the visitor id. The npm SDK for the server is `npm install trakyo`
(`new Trakyo()` reads `TRAKYO_API_KEY`).

## 4. Report the conversions

Follow [trakyo-conversions](../trakyo-conversions/SKILL.md). The rule that decides
whether revenue lands on a source:

- Send `identity.trakyo_id` with every conversion. The browser has it as
  `window.trakyo_id`, and as a cookie named `trakyo_id` that the server can read from the
  request. Carry it from the signup form or checkout request to the server handler, and
  from the checkout session's metadata to the payment webhook.
- At signup also call `POST /v1/identify` with the visitor id and your user id, so later
  payments on that user still attribute.
- Use a stable `event.external_id` (the order or signup id) so retries do not count twice.

## 5. Prove it with a test sale

```bash
npx trakyo verify --url http://localhost:3000
```

The command runs three steps and prints what to do next:

1. The page check (skipped for localhost; the server cannot fetch it). For a public URL
   it reports missing or broken tags with the exact fix.
2. A test link to the page. Open it in a browser, read `window.trakyo_id` in the browser
   console, then do a test signup or purchase in the app in that same browser.
3. `npx trakyo verify --url http://localhost:3000 --visitor <that id>` reports where the
   visitor stands. Run it again after each change until it exits `0`.

If Playwright is installed in the project, `verify` opens the link itself and reads the id.
The test sale still has to happen, because only a real conversion can be credited.

Exit codes, and what to do:

| Exit | Status | Next |
|---|---|---|
| 0 | `attributed` | Done. Go to step 6. |
| 10 | `no_visit` | The tag is not loading or the link was not opened. Fix the tag ([trakyo-install](../trakyo-install/SKILL.md)). |
| 11 | `visit_not_from_link` | The visit came without the link. Check redirects keep the query string. |
| 12 | `visit_from_link` | The visit is tracked; the sale is not sent yet. Wire the conversion ([trakyo-conversions](../trakyo-conversions/SKILL.md)). |
| 13 | `converted_unattributed` | The sale arrived but is credited to nothing: it lacks `identity.trakyo_id`, or the visitor never came through the link. `next_step` says which. |
| 14 | unknown | A newer API. Read `--json` and the `next_step` text. |
| 20 | waiting | No visitor id yet. Follow the printed steps. |

Read `next_step` from the output: it says what to change for the status it reports.

## 6. Hand the person the claim link

```bash
npx trakyo claim
```

Give the person the link and say plainly what it does:

- Opening it keeps the workspace, free, with their email (developer plan: 25 new links and
  1,000 events a month, no card). Unclaimed, it is deleted after 7 days.
- **Real short links for posts and ads need the claimed workspace.** Until then only the
  localhost test link works. Claim it before you make the links they will publish.
- Connecting ad accounts (Meta, Google, LinkedIn, TikTok) and Stripe is **their**
  approval, in their browser. You cannot do those steps for them; list them as the
  remaining steps.

## 7. Afterwards: links and reports

Once claimed, use the same key:

- Make links: `npx trakyo api POST /v1/links --data '{"url":"…","content_item_id":"ci_…"}'`
  (or `trakyo.links.create` in code). List the content ids with `GET /v1/content`.
- Read results: `GET /v1/links/performance`, `GET /v1/leads`, `GET /v1/metrics`. The API
  reference is at https://trakyo.io/docs/api.
- Or connect an AI client to the MCP server at `https://mcp.trakyo.io/mcp` (it has the same
  tools: links, leads, conversions, `check_setup_journey`). Use it if the client supports
  MCP; the CLI is the fallback.

Send skill-driven API calls with the header `X-Trakyo-Skill: trakyo-setup@1.6.0`.

## Done means

1. `npx trakyo verify` exited `0` with `attributed` for a test sale you made.
2. The person has the claim link, and knows which connections are theirs to approve.
3. You say which conversions are wired and which are not yet (for example, a payment
   provider the code does not reach).

Tell the person in plain words: what you installed, the test sale that was credited and
to which link, and what is still theirs to do.
