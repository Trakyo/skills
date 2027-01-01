# Changelog

All four skills move together: one version number, one tag on
[github.com/Trakyo/skills](https://github.com/Trakyo/skills) (`v<version>`), one
release carrying a tarball and a SHA-256 digest per skill. `metadata.version` in
every `SKILL.md` equals the newest version here, and CI refuses a merge where they
differ. A change to any published file (a skill, a plugin manifest, `mcp.json` or
the icon; anything but README, LICENSE and this file) needs a new version; the
publish workflow refuses to sync it under an existing tag.

The format is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions
follow [SemVer](https://semver.org/): a change that makes an agent do something
different on the same prompt is minor, a wording or reference fix is patch, a
removed skill or renamed script flag is major.

## [1.7.0] - 2027-01-01

### Changed
- `trakyo-setup` step 5: the agent does the whole test itself. It starts the app, opens the test link in a
  browser it drives (Playwright through `npx trakyo verify`, as an ordinary Chrome: Trakyo treats a browser that
  says HeadlessChrome as a bot), makes the test signup or purchase through the app's own route with the visitor
  id as the browser would send it, then runs `verify --visitor` until it exits 0. A person is asked only when
  a step cannot run. Only against the local dev server and a test workspace key (a live key: ask first); a
  signup with `trakyo-test@example.com` (a purchase only with test payment keys), no check switched off, at most
  three tries. Before posting it reads `.env` for live services (checking key prefixes only, never printing a
  value) and asks first when it finds one; it tells you it added `playwright`, and stops the dev server at the
  end. Found by the agent eval: both agents stopped and handed the test to a person.
- `trakyo-conversions` server reference: the API address is `process.env.TRAKYO_BASE_URL ?? "https://api.trakyo.io"`
  in the example and in the base-URL note, so the same code reaches a test environment when one is set.

## [1.6.0] - 2027-01-01

### Added
- Plugin manifests for Cursor and Codex/ChatGPT beside the Claude Code ones: `.cursor-plugin/` (Cursor's plugin and
  marketplace schema), a root `plugin.json` in the Agent Plugins format with the `extensions.com.openai` listing
  fields, and `.agents/plugins/marketplace.json`.
- `mcp.json`: Trakyo's remote MCP server (`https://mcp.trakyo.io/mcp`, sign in with your Trakyo account) for
  plugin hosts that connect MCP servers.
- `assets/icon.png`: the square Trakyo mark for those listings.

### Changed
- Version 1.6.0 everywhere the number appears: the four `SKILL.md` files, the `check-install.mjs` `VERSION`
  constant and its `X-Trakyo-Skill` examples, and the Claude Code manifests. The skills' content is otherwise
  unchanged.

## [1.5.0] - 2026-12-30

### Added
- `trakyo-setup` (new): the orchestrator for attribution from nothing. Finds the signup and paid events, makes a
  free test workspace with `npx trakyo init`, installs the tag, reports conversions with `identity.trakyo_id`, runs
  `npx trakyo verify` until a test sale is credited to its link, then hands over the claim link. It names the
  siblings for the detail and says which approvals (ad accounts, Stripe) are the person's own.
- `trakyo-install`, `trakyo-conversions`, `trakyo-tracking-guard`: the no-account path (`npx trakyo init`), the npm
  SDK (`trakyo`), `@trakyo/analytics` for React and Next.js, and `npx trakyo verify`.
- `trakyo-setup/evals/agent/`: a headless eval (`run.mjs`) with two fixture apps and a rubric. It runs against
  staging only.

## [1.4.0] - 2026-12-24

### Changed
- `trakyo-conversions`: `identity.external_id` is now a match key: your app's user id
  for the person, linked to a visitor by `POST /v1/identify` or an earlier conversion
  with `trakyo_id`. Send a per-person id, never a team or company id. When it already
  names a person the other keys do not match, the conversion goes on that person and
  nothing is merged (`identity.result: kept`).

### Added
- `trakyo-conversions`: the SaaS kinds `paid`, `trial_started`, `activated` and
  `churned`, and the optional `reason`. Each `paid` needs its own invoice id; the
  subscription id is only for the three stages.

## [1.3.1] - 2026-12-23

### Changed
- The app's API & MCP page is now **Your AI**, with API keys under **For developers**: every
  pointer to where an API key is made says so (`trakyo-install`, `trakyo-tracking-guard`'s
  check script, `trakyo-conversions`).

## [1.3.0] - 2026-11-25

### Added
- `trakyo-conversions`: the `attendance` conversion kind (a webinar or event
  attended, live or on replay). When to send it instead of a second `signup`, the
  `external_id` shape for sessions and replays, and what it does not do (no value,
  no reversal, no opt-in count).

## [1.2.0] - 2026-10-20

### Added
- The Agent Skills discovery index: `index.json` on every release, served at
  `https://trakyo.io/.well-known/agent-skills/index.json`, so
  `npx skills add https://trakyo.io` installs from the domain and verifies each
  tarball's SHA-256 digest.
- A Claude Code plugin: `.claude-plugin/plugin.json` and `marketplace.json`, so
  `claude plugin marketplace add Trakyo/skills` then `claude plugin install
  trakyo@trakyo` installs all three skills.
- A `Gotchas` section in every skill: the environment facts that defy reasonable
  assumptions (a probe URL records no visit, `unknown` is not "broken", an
  email-only conversion is stored with a `201` and credited to nobody, and so on),
  collected in one place instead of scattered through the steps.
- A table of contents in `trakyo-conversions/references/server-side.md`.
- Adoption telemetry you can see: `check-install.mjs` identifies itself as
  `trakyo-skill/check-install@<version>` and sends `X-Trakyo-Skill` on its API
  call; the documented `curl` and fetch examples send
  `X-Trakyo-Skill: <skill>@<version>`. The header carries no identity (the bearer
  token does) and only counts skill-driven requests in Trakyo's API log.
- Eval results for Claude Haiku 4.5 and Claude Opus alongside Sonnet 4.5 in each
  skill's `evals/README.md`.
- The install guide is also a resource of the Trakyo MCP server
  (`trakyo://install-guide`, the body of `trakyo-install/SKILL.md`) and a page on
  the docs site (`trakyo.io/docs/install`, with `/docs/install/agents` for the
  agent install paths).

### Fixed
- `check-install.mjs --probe` built the probe URL from the page it landed on
  after following redirects, not from the URL you passed, so it never travelled
  the redirect chain it exists to test: a redirect that dropped the query string
  passed unless the input URL already carried one. Found by the Opus eval run.

### Fixed
- Release tarballs unpack to the skill's files with `SKILL.md` at the root, which is
  what the discovery clients require; v1.1.0's were nested one directory down and
  the `npx skills` CLI rejected them. They are now reproducible byte for byte
  (`gzip -n`) and in ustar format.

## [1.1.0] - 2026-10-19

### Added
- `evals/` in every skill: three realistic tasks each, with fixture projects and
  graded assertions, plus the with-skill versus baseline benchmark in
  `evals/README.md`.
- `scripts/check-install.mjs` now ships in `trakyo-install` as well as
  `trakyo-tracking-guard` (identical copies), with `--help`, `--json`,
  `--timeout`, `--version` and a documented exit-code table.
- `compatibility` on the two skills that run the script (Node 18+, network to the
  site under test and `api.trakyo.io`).
- A "Security and network behaviour" section in the README.

### Changed
- Every description now says what the skill does, when to reach for it, and which
  sibling skill to use instead, measured against a 20-query trigger set per skill.
- The probe in `--probe` mode uses a random id per run instead of a fixed one.
- `trakyo-install` verifies with the script first and the raw `curl` second.

## [1.0.0] - 2026-10-19

### Added
- `trakyo-install`, `trakyo-conversions`, `trakyo-tracking-guard`.
