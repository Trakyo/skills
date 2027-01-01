---
name: trakyo-conversions
description: "Report purchases, signups, bookings and webinar attendance to Trakyo from a backend (POST /v1/conversions: identity.trakyo_id, event.external_id, batch, reversals, the attribution block on every response) or from a thank-you page (the hosted conversion snippet), so revenue is credited to the video, ad or link that earned it. Use whenever the user wants to send sales, orders, subscriptions, signups, bookings or webinar attendance to Trakyo, integrate the Trakyo API, connect a Stripe, Whop, Shopify, CRM or payment webhook to Trakyo, or asks why Trakyo revenue shows under \"Other\", is unattributed, or API payments do not match leads. For installing or fixing the tracking tag itself use trakyo-install instead; for keeping an existing install safe through code changes use trakyo-tracking-guard."
license: MIT
metadata:
  author: trakyo
  version: "1.7.0"
  docs: https://trakyo.io/docs/conversions
---

# Send conversions to Trakyo

A conversion is a `purchase`, `paid`, `signup`, `booking` or `attendance`, or a SaaS
stage (`trial_started`, `activated`, `churned`), that your system knows about.
There are two ways to report it:

| Where the outcome is known | Use |
|---|---|
| Your backend (payment webhook, CRM, order service) | `POST /v1/conversions` ([references/server-side.md](references/server-side.md)) |
| A confirmation / thank-you page in the visitor's browser | The hosted conversion snippet ([references/thank-you-page.md](references/thank-you-page.md)) |

Both are attributed only if they carry the visitor's id. **That one rule decides
whether the revenue lands on a video, an ad, a link, or under "Other".**

No key yet? `npx trakyo init` makes a free test workspace and writes its key to `.env`. The npm SDK
sends a conversion in two lines: `npm install trakyo`, then `new Trakyo().conversions.create({…})`.
Check a sale end to end with `npx trakyo verify --visitor <trakyo_id>`: exit 0 only when the sale is
credited to the link that earned it.

## The one rule: send `identity.trakyo_id`

`trakyo.js` sets `trakyo_id` on every page it runs on: `window.trakyo_id`, a 90-day
apex-scoped cookie named `trakyo_id`, and `localStorage`. It is the **visitor** id.

- `identity.trakyo_id` and `identity.click_id` **carry attribution**. They were
  present while the person browsed, so they link the conversion to the click.
- `identity.email` and `identity.phone` **identify the person** (they are the
  highest-precedence match keys) but carry no journey. An email-only conversion
  whose buyer was never a known lead opens a brand-new lead with no history and is
  reported under **Other**. The request still returns `201`; nothing fails.
- `identity.external_id` is **your app's user id** for this person (stable per
  person, never a team or company id). It is a match key: once it has been linked
  to a visitor (`POST /v1/identify` at signup, or an earlier conversion that also
  carried `trakyo_id`), a conversion keyed on it alone attributes. Until then it
  identifies the person but carries no journey. Placeholders (`0`, `guest`,
  `undefined`) are refused with `422 blocked_identifier`.

Send `trakyo_id` **and** the email together whenever you have both: email merges the
conversion into the person's history, `trakyo_id` supplies the attribution.

## Getting `trakyo_id` to the backend

1. **Capture** it in the browser at signup or checkout. Options, best first:
   - the backend reads the `trakyo_id` cookie from the request. It is apex-scoped,
     so `app.customer.com` receives a cookie set on `www.customer.com`;
   - a hidden input named `trakyo_id` on the form (trakyo.js fills it);
   - `window.trakyo_id` in the submit handler;
   - the `?trakyo_id=` query parameter the landing site forwarded to the app.
2. **Persist** it on the user / order row, so a payment webhook that fires minutes
   or days later can still find it. Keep the first non-empty value; do not
   overwrite with a later blank.
3. **Send** it as `identity.trakyo_id` on every conversion for that user: the
   signup *and* every later purchase, including repeat purchases.

If traffic arrives through Trakyo short links you may also send
`identity.click_id` (the `tclid` on the landing URL or the host-scoped
`trakyo_click_id` cookie). Most visitors have a `trakyo_id`; only short-link
traffic has a `click_id`. Reach for `trakyo_id` first.

## Read the attribution block on every response

Every response (and every batch item) carries:

```json
"attribution": { "status": "unattributed", "reason": "no_attribution_identifier", "content_item_id": null }
```

| `reason` | What happened | Whose problem |
|---|---|---|
| `no_attribution_identifier` | Neither `trakyo_id` nor `click_id` was sent. | Yours: capture and send one. |
| `visitor_not_recognised` | One was sent but matches no browsing history: stale, blank, or from another site. | Yours: check where you read it and that the tag is on the pages the buyer saw. |
| `no_tracked_touch` | The visitor is known and browsed, but never came through a tracked link, ad or video. | Not an integration bug. More traffic through tracked links, or connect the ad platform. |

Log `attribution.status` and `reason` in your integration from the first call. A
`201` with `unattributed` on every row is the failure mode this skill exists to
prevent, and nothing else will tell you.

## Shape, dedupe, reversals

- `event.external_id` is **required**: your order / invoice id. It dedupes (a second
  call with the same id returns the first with `200` and `Idempotent-Replayed: true`)
  and is the handle for refunds (`POST /v1/conversions/{external_id}/reversals`).
  Different from `identity.external_id`.
- Money is a **decimal string** (`"997.00"`) in an ISO-4217 currency. Crypto is
  rejected: convert at your settlement rate and send that.
- `occurred_at` must be within the last 30 days.
- Send an `Idempotency-Key` header on every request, and use
  `POST /v1/conversions/batch` (up to 1000 items, partial success) for backfills.
- `event.name` becomes the form name for signups and the conversion label for
  purchases. Send it.

Full request/response and the batch endpoint: [references/server-side.md](references/server-side.md).

## Attendance (webinars and events)

Send `kind: "attendance"` when someone who registered actually showed up, live or
on replay. The registration itself stays a `signup`; never report attendance as a
second `signup`, which would count the person as two opt-ins.

- **Same identity as the registration**: the same `trakyo_id` and email put the
  attendance on the same lead as the signup.
- **One event per person per session.** An event cannot be changed once recorded,
  so put the session in the id: `<registration id>:live:<session id>`, and a replay
  as its own event, `<registration id>:replay:<session id>`. Watch time and join /
  leave times go in `metadata`.
- **Do not send no-shows.** A no-show is a signup with no attendance event.
- It has no `value`, cannot be reversed, is not counted as an opt-in, booking or
  sale, and is not sent to Meta unless the account picks it as a conversion event.
  It shows on the lead's journey as "Attended" with the `name` you sent.

## Gotchas

Facts that defy reasonable assumptions. Each is a way an integration that looked
right reported every sale under "Other".

| Reasonable assumption | What actually happens |
|---|---|
| An email identifies the buyer, so the sale is attributed | Email identifies the *person*, not the *journey*. A buyer who was never a known lead opens a new lead with no history, and the sale lands under "Other". The response is still `201`. |
| `identity.external_id` is just stored | It is a match key (your app's user id): a company or team id shared by several buyers would join them. Send a per-person id. `event.external_id` is the one that dedupes. |
| A renewal can reuse the subscription id | `paid` is revenue and shares the revenue dedupe namespace: send each payment's own invoice id, or the renewal replays the first payment. The subscription id is for `trial_started`, `activated` and `churned`. |
| A `201` means it worked | A `201` means it was stored. Only `attribution.status` says whether it was credited; log it from the first call. |
| Numbers are numbers | Money is a decimal **string** (`"997.00"`). A float is rejected, and a crypto currency code is rejected (`unsupported_currency`); convert at your settlement rate first. |
| Old orders can be backfilled | `occurred_at` must be within the last 30 days. Older history is a data import, not a conversion. |
| Sending the same sale twice is harmless | Within this endpoint it is (`event.external_id` dedupes). Across a connected integration (Stripe, Whop, Kajabi, Commas, Teachable) it is not: the sale is counted twice. |
| Attendance is just another signup | A second `signup` double-counts the opt-in. Send `kind: "attendance"`: it is recorded on the lead's journey and changes no opt-in total. Attendance ids are deduplicated among themselves only, so one may reuse the signup's `external_id`. |
| The `trakyo_id` captured at signup is enough | Only if it was persisted. A payment webhook fires minutes or days later from a server that has no browser; it must read the id off the user or order row. |

## Done means

1. Every signup and purchase path sends `identity.trakyo_id` (plus email when known).
2. A test conversion from a browser that has visited a tagged page returns
   `attribution.status: "attributed"` or `reason: "no_tracked_touch"`; it never
   returns `no_attribution_identifier`.
3. Your logs record `attribution.reason` so a regression shows up the day it ships.
