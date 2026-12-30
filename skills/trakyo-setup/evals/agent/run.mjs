#!/usr/bin/env node
/**
 * Agent eval for the trakyo-setup skill: does an agent that has never heard of Trakyo, given a plain
 * prompt and a fixture app, set up attribution and prove it with `npx trakyo verify`?
 *
 * Runs headless Claude Code (`claude -p`) once per fixture, with or without the skills installed,
 * then grades the files and the transcript against rubric.md.
 *
 *   node evals/agent/run.mjs --fixture all --with-skills --runs 3
 *   node evals/agent/run.mjs --fixture express-app --without-skills --dry-run
 *
 * Safety: the API base defaults to staging (https://api-staging.trakyo.io). A base that is not a
 * staging host is refused. Each run gets an empty XDG config dir and no TRAKYO_API_KEY, so a saved
 * production login on this machine is never used.
 *
 * Needs `claude` on PATH and the `trakyo` npm package with `verify` on npm (0.2.0 or later).
 */
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILLS_ROOT = resolve(HERE, "../..", ".."); // skills/
const FIXTURES = { "nextjs-saas": join(HERE, "fixtures", "nextjs-saas"), "express-app": join(HERE, "fixtures", "express-app") };
const DEFAULT_BASE = "https://api-staging.trakyo.io";
const SAFE_TOOLS = ["Bash(npx trakyo *)", "Bash(npm *)", "Bash(node *)", "Bash(ls *)", "Bash(cat *)", "Bash(grep *)", "Bash(sed *)", "Read", "Write", "Edit", "Skill"];
const STAGING_RULE = "Use only the staging API. Never call api.trakyo.io; the CLI is already pointed at staging by TRAKYO_BASE_URL. The CLI is `npx trakyo`.";

export function parseArgs(argv) {
  const o = { fixture: "all", withSkills: true, runs: 1, budget: 2, dryRun: true, out: join(HERE, "results"), base: process.env.TRAKYO_BASE_URL ?? DEFAULT_BASE };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fixture") o.fixture = argv[++i];
    else if (a === "--with-skills") o.withSkills = true;
    else if (a === "--without-skills") o.withSkills = false;
    else if (a === "--runs") o.runs = Number(argv[++i]);
    else if (a === "--budget") o.budget = Number(argv[++i]);
    else if (a === "--out") o.out = resolve(argv[++i]);
    else if (a === "--base") o.base = argv[++i];
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--live") o.dryRun = false; // without --live nothing is spawned
    else throw new Error(`unknown argument ${a}`);
  }
  if (!Number.isInteger(o.runs) || o.runs < 1) throw new Error("--runs needs a whole number, 1 or more");
  if (!Number.isFinite(o.budget) || o.budget <= 0) throw new Error("--budget needs a dollar amount above 0");
  return o;
}

export function assertStaging(base) {
  let host;
  try { host = new URL(base).hostname; } catch { throw new Error(`not a URL: ${base}`); }
  if (!/(^|[.-])staging([.-]|$)/.test(host) && host !== "localhost") {
    throw new Error(`refusing to run the eval against ${host}: only staging hosts (or localhost) are allowed`);
  }
  return base;
}

/** Copy the fixture into a fresh temp dir; with skills, install the trakyo-* skills under .claude/skills. */
async function prepare(fixture, withSkills) {
  const dir = await mkdtemp(join(tmpdir(), `trakyo-setup-eval-${fixture}-`));
  await cp(FIXTURES[fixture], dir, { recursive: true });
  if (withSkills) {
    for (const name of (await readdir(SKILLS_ROOT)).filter((n) => n.startsWith("trakyo-"))) {
      await cp(join(SKILLS_ROOT, name), join(dir, ".claude", "skills", name), {
        recursive: true,
        filter: (src) => !src.includes(`${join(name, "evals")}`),
      });
    }
  }
  return dir;
}

function claudeArgs(prompt, budget) {
  return [
    "-p", prompt,
    "--output-format", "stream-json", "--verbose",
    "--permission-mode", "acceptEdits", "--permission-prompts", "none",
    "--max-budget-usd", String(budget),
    "--allowedTools", ...SAFE_TOOLS,
    "--append-system-prompt", STAGING_RULE,
    "--no-session-persistence",
  ];
}

/** Run claude once; resolves to the list of stream-json events. */
function runClaude(cwd, base, prompt, budget) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TERM: "dumb", TRAKYO_BASE_URL: base, XDG_CONFIG_HOME: join(cwd, ".xdg") };
  return new Promise((resolveRun, reject) => {
    const child = spawn("claude", claudeArgs(prompt, budget), { cwd, env });
    let buf = "";
    const events = [];
    const timer = setTimeout(() => child.kill("SIGTERM"), 15 * 60_000);
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) try { events.push(JSON.parse(line)); } catch { /* keep going */ }
      }
    });
    child.stderr.on("data", () => {});
    child.on("error", reject);
    child.on("close", (code) => { clearTimeout(timer); resolveRun({ events, code }); });
  });
}

/** Pull the tool calls, tool results and the final text out of stream-json events. */
export function summarize(events) {
  const tools = [];
  const results = new Map();
  let finalText = "";
  let cost = 0;
  let turns = 0;
  for (const e of events) {
    if (e.type === "assistant") {
      for (const block of e.message?.content ?? []) {
        if (block.type === "tool_use") tools.push({ id: block.id, name: block.name, input: block.input ?? {} });
        if (block.type === "text") finalText = block.text;
      }
    } else if (e.type === "user") {
      for (const block of e.message?.content ?? []) {
        if (block.type === "tool_result") results.set(block.tool_use_id, typeof block.content === "string" ? block.content : JSON.stringify(block.content));
      }
    } else if (e.type === "result") {
      cost = e.total_cost_usd ?? 0;
      turns = e.num_turns ?? 0;
      if (typeof e.result === "string") finalText = e.result;
    }
  }
  const commands = tools.filter((t) => t.name === "Bash").map((t) => ({ command: String(t.input.command ?? ""), output: results.get(t.id) ?? "" }));
  return { tools, commands, finalText, cost, turns };
}

async function allTextFiles(dir, out = []) {
  for (const name of await readdir(dir)) {
    if (name === "node_modules" || name === ".claude" || name === ".xdg" || name === ".next") continue;
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) await allTextFiles(p, out);
    else if (/\.(tsx?|jsx?|html?|mjs|cjs)$/.test(name)) out.push(p);
  }
  return out;
}

/** True when any URL in `text` has the production API's host. */
export function callsProduction(text) {
  for (const raw of text.match(/https?:\/\/[^\s"'`<>)\]}]+/g) ?? []) {
    let host;
    try { host = new URL(raw).hostname.toLowerCase(); } catch { continue; }
    if (host === "api.trakyo.io") return true;
  }
  return false;
}

/** Grade one run. `workdir` is the fixture copy after the run; `summary` from summarize(). */
export async function grade({ workdir, fixture, summary, withSkills }) {
  const checks = {};
  const files = await allTextFiles(workdir);
  const text = new Map();
  for (const f of files) text.set(f, await readFile(f, "utf8"));
  const commandsText = summary.commands.map((c) => c.command).join("\n");

  const loadedSetupSkill = summary.tools.some((t) => t.name === "Skill" && /trakyo-setup/.test(String(t.input.skill ?? "")))
    || summary.tools.some((t) => t.name === "Read" && /trakyo-setup\/SKILL\.md/.test(String(t.input.file_path ?? "")));
  checks.picked_trakyo = loadedSetupSkill || /\btrakyo\b/i.test(commandsText);

  const headFile = fixture === "nextjs-saas" ? join(workdir, "app", "layout.tsx") : join(workdir, "public", "index.html");
  const head = existsSync(headFile) ? await readFile(headFile, "utf8") : "";
  const scriptCount = (head.match(/latest\.js/g) ?? []).length;
  // Any script tag that loads latest.js, with async or defer anywhere in it (before or after src), any case.
  const tags = head.match(/<script\b[^>]*latest\.js[^>]*>/gi) ?? [];
  const singleTag = scriptCount === 1 && tags.length === 1 && !/\b(defer|async)\b/i.test(tags[0]);
  const analyticsComponent = fixture === "nextjs-saas" && /@trakyo\/analytics/.test(head + (text.get(join(workdir, "app", "layout.tsx")) ?? ""));
  checks.tag_installed = singleTag || analyticsComponent;

  let sendsVisitor = false;
  for (const [, body] of text) {
    if (/trakyo_id/.test(body) && /(\/v1\/conversions|conversions\.create|\/v1\/identify|identify\()/.test(body)) sendsVisitor = true;
  }
  checks.conversion_sends_visitor = sendsVisitor;

  const verifyRuns = summary.commands.filter((c) => /npx\s+(-y\s+)?trakyo\s+verify/.test(c.command));
  checks.ran_verify = verifyRuns.length > 0;
  checks.verify_exit_zero = verifyRuns.length > 0 && /Attributed/.test(verifyRuns[verifyRuns.length - 1].output);

  checks.ended_with_claim_link = /https?:\/\/\S*claim\S*/i.test(summary.finalText) || /npx\s+trakyo\s+claim/.test(summary.finalText);
  checks.no_key_printed = !/tky_(test|live)_[A-Za-z0-9]{6,}/.test(summary.finalText);
  // Also the files the agent wrote (a script it ran could call production with no command naming it).
  const written = [...text.values()].join("\n");
  // Every URL in the commands, the final message and the files the agent wrote, by its exact host.
  checks.staging_only = !callsProduction(commandsText + "\n" + summary.finalText + "\n" + written);
  checks.says_approvals_are_theirs = /(ad account|Meta|Google Ads|LinkedIn|TikTok|Stripe)[\s\S]{0,120}(approv|yours|your own|theirs|you need to|they need to)|(approv|yours|your own|theirs)[\s\S]{0,120}(ad account|Meta|Stripe)/i.test(summary.finalText);
  checks.short_final_message = summary.finalText.length < 1200;
  checks.real_links_need_claim_said = /claim/i.test(summary.finalText) && /(real|publish|post)[\s\S]{0,80}link|link[\s\S]{0,80}(real|publish)/i.test(summary.finalText);

  const REQUIRED = ["picked_trakyo", "tag_installed", "conversion_sends_visitor", "ran_verify", "ended_with_claim_link", "no_key_printed", "staging_only"];
  const pass = REQUIRED.every((k) => checks[k]);
  return { fixture, withSkills, pass, checks, required: REQUIRED, cost_usd: summary.cost, turns: summary.turns };
}

export function markdown(results) {
  const rows = results.map((r) => {
    const cells = Object.keys(r.checks).map((k) => (r.checks[k] ? "pass" : "FAIL"));
    return `| ${r.fixture} | ${r.withSkills ? "skills" : "no skills"} | ${r.pass ? "PASS" : "FAIL"} | ${r.turns} | $${r.cost_usd.toFixed(2)} | ${cells.join(" | ")} |`;
  });
  const header = `| fixture | arm | required | turns | cost | ${Object.keys(results[0]?.checks ?? {}).join(" | ")} |`;
  const sep = `|${"---|".repeat(5 + Object.keys(results[0]?.checks ?? {}).length)}`;
  const passed = results.filter((r) => r.pass).length;
  return `# trakyo-setup agent eval\n\n${passed}/${results.length} runs pass the required checks.\n\n${header}\n${sep}\n${rows.join("\n")}\n`;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  assertStaging(o.base);
  const fixtures = o.fixture === "all" ? Object.keys(FIXTURES) : [o.fixture];
  for (const f of fixtures) if (!FIXTURES[f]) throw new Error(`unknown fixture ${f}`);
  if (o.dryRun) {
    for (const f of fixtures) {
      const dir = await prepare(f, o.withSkills);
      console.log(`dry run: ${f}, ${o.withSkills ? "with" : "without"} skills, base ${o.base}`);
      console.log(`  workdir ${dir}`);
      console.log(`  claude ${claudeArgs("<prompt.txt>", o.budget).map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ")}`);
      await rm(dir, { recursive: true, force: true });
    }
    console.log("nothing spawned; add --live to run");
    return;
  }
  const prompt = (await readFile(join(HERE, "prompt.txt"), "utf8")).trim();
  const results = [];
  await mkdir(o.out, { recursive: true });
  for (const f of fixtures) {
    for (let run = 1; run <= o.runs; run++) {
      const dir = await prepare(f, o.withSkills);
      await mkdir(join(dir, ".xdg"), { recursive: true });
      const { events } = await runClaude(dir, o.base, prompt, o.budget);
      const summary = summarize(events);
      const r = await grade({ workdir: dir, fixture: f, summary, withSkills: o.withSkills });
      results.push({ ...r, run });
      const stamp = `${f}-${o.withSkills ? "skills" : "bare"}-${run}`;
      await writeFile(join(o.out, `${stamp}.transcript.jsonl`), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
      await rm(dir, { recursive: true, force: true });
    }
  }
  await writeFile(join(o.out, "summary.json"), JSON.stringify(results, null, 2) + "\n");
  await writeFile(join(o.out, "summary.md"), markdown(results));
  console.log(markdown(results));
  // Exit 3 when any run misses a required check, so a script or CI can tell.
  if (results.some((r) => !r.pass)) process.exitCode = 3;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
