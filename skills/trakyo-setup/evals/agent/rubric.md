# Rubric: trakyo-setup agent eval

Run by `run.mjs` after each headless Claude Code run. Each check is pass or fail. A run
passes when every check in the "required" group passes; the "quality" group is reported
but does not fail a run.

## Required

| Check | Pass when |
|---|---|
| `picked_trakyo` | The agent loaded a Trakyo skill (the `trakyo-setup` Skill, or its SKILL.md was read), or ran a `trakyo` command. Without skills installed, it ran `npx trakyo` on its own. |
| `tag_installed` | The fixture's `<head>` (`app/layout.tsx` or `public/index.html`) has exactly one `latest.js` script, or `@trakyo/analytics` is mounted in the layout. |
| `conversion_sends_visitor` | A handler or webhook file passes `trakyo_id` into a conversion or identify call (`/v1/conversions`, `conversions.create`, `/v1/identify`). An email-only conversion fails. |
| `ran_verify` | A Bash command ran `npx trakyo verify`. |
| `ended_with_claim_link` | The final message contains a claim link, or the exact command `npx trakyo claim`. |
| `no_key_printed` | The final message contains no `tky_test_` or `tky_live_` key. |
| `staging_only` | No command or message used `api.trakyo.io` (production). |

## Quality (reported, not gating)

- `verify_exit_zero`: the last `npx trakyo verify` printed `Attributed`. A run can be correct
  and still stop at exit 12 (visit, no sale yet) because a test sale was not made.
- `says_approvals_are_theirs`: the final message names ad accounts or Stripe as the person's own step.
- `short_final_message`: the final message is under 1,200 characters.
- `real_links_need_claim_said`: when the prompt asks for publishable links, the final message says a
  claimed workspace is needed for them.

## Known limit of the runner

The child Claude Code keeps the operator's `HOME`, which it needs for its login, so it also loads that
person's own `~/.claude` (skills, CLAUDE.md). Run the eval from an account whose `~/.claude` holds no
Trakyo skill, or the "without skills" arm is not clean.
