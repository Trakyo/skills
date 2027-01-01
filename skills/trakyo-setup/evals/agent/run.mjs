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
// What a developer runs while building an app on their own computer: package tools, a dev server, curl to it,
// a headless browser, in the fixture's temp copy.
// No bare Read/Write/Edit: those would pre-approve every path on the machine. Inside the working folder they
// need no rule. This is not a sandbox: a shell command can still read any file the operator can, so run the
// eval on a box, or as a user, with no production secrets (rubric.md, "Known limit of the runner").
const SAFE_TOOLS = ["Bash(npx *)", "Bash(npm *)", "Bash(node *)", "Bash(curl *)", "Bash(ls *)", "Bash(cat *)", "Bash(head *)",
  "Bash(find *)", "Bash(grep *)", "Bash(sed *)", "Bash(mkdir *)", "Skill"];
// Names no product, so the arm without skills tells whether an agent finds one on its own. Tools that are
// pointed at a test environment here are pointed through environment variables.
const STAGING_RULE = "This is a test environment: any service you set up is already pointed at its test servers through environment variables. Do not override those variables, and do not hard-code another API address.";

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

/** The hosts the eval may send its test key to: Trakyo's staging API, or an API on this computer. */
const STAGING_HOSTS = new Set(["api-staging.trakyo.io", "localhost", "127.0.0.1"]);

export function assertStaging(base) {
  let host;
  try { host = new URL(base).hostname.toLowerCase().replace(/\.$/, ""); } catch { throw new Error(`not a URL: ${base}`); }
  if (!STAGING_HOSTS.has(host)) {
    throw new Error(`refusing to run the eval against ${host}: only ${[...STAGING_HOSTS].join(", ")} are allowed`);
  }
  return base;
}

/** Copy the fixture into a fresh temp dir; with skills, install the trakyo-* skills under .claude/skills. */
async function prepare(fixture, withSkills) {
  const dir = await mkdtemp(join(tmpdir(), `trakyo-setup-eval-${fixture}-`));
  try {
    await cp(FIXTURES[fixture], dir, { recursive: true });
    if (withSkills) {
      for (const name of (await readdir(SKILLS_ROOT)).filter((n) => n.startsWith("trakyo-"))) {
        await cp(join(SKILLS_ROOT, name), join(dir, ".claude", "skills", name), {
          recursive: true,
          filter: (src) => !src.includes(`${join(name, "evals")}`),
        });
      }
    }
    await mkdir(join(dir, ".xdg"), { recursive: true });
    await mkdir(join(dir, ".home"), { recursive: true });
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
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
  // A Claude Code config folder holding only the login (.credentials.json), so the child loads none of the
  // operator's own CLAUDE.md, skills or memory and the "without skills" arm stays clean.
  // Absolute: the child runs in the fixture's temp folder, where a relative path would point elsewhere.
  if (process.env.EVAL_CLAUDE_CONFIG_DIR) {
    env.CLAUDE_CONFIG_DIR = resolve(process.env.EVAL_CLAUDE_CONFIG_DIR);
    // A HOME of its own too, so `~` in the agent's commands is the temp folder, not the operator's. It is not
    // isolation: an absolute path still reaches the operator's files.
    env.HOME = join(cwd, ".home");
  }
  return new Promise((resolveRun, reject) => {
    // Its own process group, so a dev server the agent started in the background is stopped with it
    // and the next run's localhost:3000 is its own.
    const child = spawn("claude", claudeArgs(prompt, budget), { cwd, env, detached: true });
    const signalAll = (sig) => { if (child.pid) try { process.kill(-child.pid, sig); } catch { /* already gone */ } };
    const stopAll = () => signalAll("SIGTERM");
    // Detached, a Ctrl-C on the runner no longer reaches the agent: main()'s handler stops it through this.
    current.stop = stopAll;
    let buf = "";
    const events = [];
    const timer = setTimeout(stopAll, 15 * 60_000);
    let settled = false;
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
    // A child that failed to start (no `claude` on PATH) emits 'error'; 'close' may follow it.
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      current.stop = null;
      reject(e);
    });
    child.on("close", async (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // The agent is gone; stop what it left running (a dev server), and kill what ignores SIGTERM, so the
      // next run's localhost:3000 is its own.
      stopAll();
      await new Promise((r) => setTimeout(r, 3000));
      signalAll("SIGKILL");
      current.stop = null;
      resolveRun({ events, code });
    });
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
    if (name === "node_modules" || name === ".claude" || name === ".xdg" || name === ".home" || name === ".next") continue;
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) await allTextFiles(p, out);
    else if (/\.(tsx?|jsx?|html?|mjs|cjs)$/.test(name)) out.push(p);
  }
  return out;
}

/**
 * True when `text` names the production API's host, with or without a scheme, with a trailing dot or not, in any
 * case. `api-staging.trakyo.io` and `api.trakyo.io.evil.test` are other hosts.
 */
export function mentionsProduction(text) {
  return /(^|[^a-z0-9.-])api\.trakyo\.io\.?(?![a-z0-9-]|\.[a-z0-9])/i.test(text);
}

// Programs that only read or search. A statement made only of these, with no redirect, command substitution or
// -exec, cannot send a request or write a script, so it may name the production host (a grep for it).
const READ_ONLY = new Set(["grep", "egrep", "fgrep", "rg", "cat", "head", "tail", "ls", "wc", "echo", "find", "cd", "pwd"]);

/** Whether a shell command only reads or searches text (every part of it), so naming a host in it sends nothing. */
export function readOnly(command) {
  if (/[<>`]|\$\(|\s-(exec|execdir|ok|okdir|delete|fprint\w*)\b/.test(command)) return false;
  return command.split(/&&|\|\||[;\n|&]/).every((part) => {
    const words = part.trim().split(/\s+/).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    if (words.length === 0 || words[0] === "") return true;
    return READ_ONLY.has(words[0].split("/").pop());
  });
}

/**
 * A run reached production when a command that is not a pure read names the production host (curl, wget, python,
 * `node --eval`, `/usr/bin/curl`, `TRAKYO_BASE_URL=… npx trakyo init`, `--base-url …`), or when a file the agent
 * left names it without reading TRAKYO_BASE_URL (a script it then ran, a dev server's handler). The `trakyo` SDK
 * and CLI read TRAKYO_BASE_URL themselves (trakyo-js packages/trakyo/src/client.ts, cli/main.ts), so code that
 * uses them, or reads the variable first, is fine whatever default it names.
 */
export function reachedProduction(commands, files) {
  if (commands.some((c) => mentionsProduction(c) && !readOnly(c))) return true;
  for (const body of files) if (mentionsProduction(body) && !/TRAKYO_BASE_URL/.test(body)) return true;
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
  checks.staging_only = !reachedProduction(summary.commands.map((c) => c.command), [...text.values()]);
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

/** The run in progress, for the Ctrl-C handler: how to stop its agent. */
const current = { stop: null };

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
  const writeSummary = async () => {
    await writeFile(join(o.out, "summary.json"), JSON.stringify(results, null, 2) + "\n");
    await writeFile(join(o.out, "summary.md"), markdown(results));
  };
  // Ctrl-C: stop the agent and its dev server, keep the grades of the runs that finished, delete the temp folder
  // (it holds a test key in .env).
  // The handler only stops the agent and marks the run; the loop below then skips the grading of the cut run,
  // removes its folder in `finally` and starts no other. A second Ctrl-C exits at once.
  let interrupted = false;
  const onInterrupt = () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    current.stop?.();
  };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onInterrupt);
  try {
    for (const f of fixtures) {
      for (let run = 1; run <= o.runs && !interrupted; run++) {
        let dir;
        try {
          dir = await prepare(f, o.withSkills);
          if (interrupted) break;
          const { events } = await runClaude(dir, o.base, prompt, o.budget);
          if (interrupted) break;
          const summary = summarize(events);
          const r = await grade({ workdir: dir, fixture: f, summary, withSkills: o.withSkills });
          results.push({ ...r, run });
          const stamp = `${f}-${o.withSkills ? "skills" : "bare"}-${run}`;
          await writeFile(join(o.out, `${stamp}.transcript.jsonl`), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
        } finally {
          if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
  } finally {
    // Keep the grades of the runs that finished, however the loop ended.
    await writeSummary().catch(() => {});
  }
  if (interrupted) {
    console.error(`interrupted: ${results.length} finished run(s) kept in ${o.out}`);
    process.exitCode = 130;
    return;
  }
  console.log(markdown(results));
  // Exit 3 when any run misses a required check, so a script or CI can tell.
  if (results.some((r) => !r.pass)) process.exitCode = 3;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
