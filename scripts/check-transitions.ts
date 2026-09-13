/**
 * Check that every transition the code attempts is one the model allows.
 *
 * WHY THIS EXISTS. `transition()` throws on an undeclared edge, which is the
 * right behaviour — a job believing in a state change the model does not have
 * is a bug, and refusing it is better than corrupting an order. But throwing is
 * a RUNTIME discovery, and the runtime in question is a worker holding
 * somebody's money. Finding "illegal transition BURN_CONFIRMED →
 * MINT_SUBMITTING" for the first time on a live order is finding it too late.
 *
 * So this reads every `transition({...})` call site in lib/, app/ and worker/,
 * extracts the declared `from` and `to`, and checks them against TRANSITIONS.
 * Every gap surfaces at once, before anything runs.
 *
 * It is a static text scan, not a type-level proof, and it knows it: a call
 * site whose states come from a variable rather than a literal is reported as
 * unanalysable rather than passed over silently. That is the honest failure
 * mode — it tells you what it could not check.
 *
 *   npm run check:transitions
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { canTransition, isOrderState, ORDER_STATES, TRANSITIONS, type OrderState } from "../lib/states.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIRS = ["lib", "app", "worker", "scripts"];

interface Site {
  file: string;
  line: number;
  from: string[];
  to: string;
  /** True when a state could not be read as a literal. */
  dynamic: boolean;
}

/** This file's own regexes look like call sites to itself. */
const SELF = "check-transitions.ts";

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    for (const entry of readdirSync(p)) {
      if (entry === "node_modules" || entry === ".next" || entry === SELF) continue;
      const full = join(p, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry)) out.push(full);
    }
  };
  const base = join(ROOT, dir);
  try {
    walk(base);
  } catch {
    /* a directory that does not exist yet is not an error */
  }
  return out;
}

/** The text of a balanced `transition({ ... })` argument, from its opening. */
function balancedArg(text: string, openIndex: number): string | null {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const c = text[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(openIndex, i + 1);
    }
  }
  return null;
}

function extract(file: string): Site[] {
  const text = readFileSync(file, "utf8");
  const sites: Site[] = [];

  // Matches `transition({` — the only shape used in this codebase. A call
  // spelled differently would be missed, which is why the summary reports how
  // many sites were found: a sudden drop is the signal.
  const callRe = /\btransition\(\s*\{/g;
  let m: RegExpExecArray | null;

  while ((m = callRe.exec(text)) !== null) {
    const brace = text.indexOf("{", m.index);
    const arg = balancedArg(text, brace);
    if (!arg) continue;

    const line = text.slice(0, m.index).split("\n").length;

    const toMatch = /\bto:\s*"([A-Z_]+)"/.exec(arg);
    const fromMatch = /\bfrom:\s*(\[[\s\S]*?\]|"[A-Z_]+"|[A-Za-z0-9_.[\]()]+)/.exec(arg);

    if (!toMatch || !fromMatch) {
      sites.push({
        file,
        line,
        from: [],
        to: toMatch?.[1] ?? "?",
        dynamic: true,
      });
      continue;
    }

    const rawFrom = fromMatch[1]!;
    const literals = [...rawFrom.matchAll(/"([A-Z_]+)"/g)].map((x) => x[1]!);
    sites.push({
      file,
      line,
      from: literals,
      to: toMatch[1]!,
      // `from: someVariable` — the states are decided at runtime, so this call
      // cannot be checked here. Reported, not ignored.
      dynamic: literals.length === 0,
    });
  }

  return sites;
}

function main(): void {
  const sites = DIRS.flatMap(sourceFiles).flatMap(extract);

  const missing: { site: Site; edge: string }[] = [];
  const unanalysable: Site[] = [];
  const unknownStates: { site: Site; state: string }[] = [];

  for (const site of sites) {
    if (site.dynamic) {
      unanalysable.push(site);
      continue;
    }
    if (!isOrderState(site.to)) {
      unknownStates.push({ site, state: site.to });
      continue;
    }
    for (const f of site.from) {
      if (!isOrderState(f)) {
        unknownStates.push({ site, state: f });
        continue;
      }
      // A self-edge is how idempotence is expressed, not a transition.
      if (f === site.to) continue;
      if (!canTransition(f as OrderState, site.to as OrderState)) {
        missing.push({ site, edge: `${f} → ${site.to}` });
      }
    }
  }

  const where = (s: Site) => `${relative(ROOT, s.file)}:${s.line}`;

  console.log(`checked ${sites.length} transition() call sites across ${DIRS.join(", ")}`);

  if (unknownStates.length > 0) {
    console.log(`\n❌ ${unknownStates.length} reference(s) to states that do not exist:`);
    for (const u of unknownStates) console.log(`   ${where(u.site)}  ${u.state}`);
  }

  if (missing.length > 0) {
    console.log(`\n❌ ${missing.length} edge(s) the code attempts but the model forbids:`);
    // Grouped by edge: one missing edge is usually declared at several sites,
    // and the fix is one line in TRANSITIONS either way.
    const byEdge = new Map<string, string[]>();
    for (const x of missing) {
      byEdge.set(x.edge, [...(byEdge.get(x.edge) ?? []), where(x.site)]);
    }
    for (const [edge, places] of [...byEdge].sort()) {
      console.log(`   ${edge}`);
      for (const p of places) console.log(`       ${p}`);
    }
    console.log(
      `\n   Each of these will THROW at runtime, inside a worker holding somebody's\n` +
        `   money. Either add the edge to TRANSITIONS in lib/states.ts, or fix the\n` +
        `   call site — but decide now rather than during a delivery.`
    );
  }

  if (unanalysable.length > 0) {
    console.log(
      `\n⚠ ${unanalysable.length} call site(s) use a non-literal state and were NOT checked:`
    );
    for (const s of unanalysable) console.log(`   ${where(s)}  → ${s.to}`);
    console.log(`   These are guarded only by transition()'s own runtime check.`);
  }

  // Also worth knowing: states nothing can ever reach are either dead code or
  // a transition someone forgot to wire up.
  const reachable = new Set<string>(["DRAFT"]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const state of reachable) {
      for (const next of TRANSITIONS[state as OrderState]) {
        if (!reachable.has(next)) {
          reachable.add(next);
          grew = true;
        }
      }
    }
  }
  const orphans = ORDER_STATES.filter((s) => !reachable.has(s));
  if (orphans.length > 0) {
    console.log(`\n⚠ unreachable from DRAFT: ${orphans.join(", ")}`);
  }

  if (missing.length === 0 && unknownStates.length === 0) {
    console.log(`\n✅ Every literal transition in the codebase is declared legal.`);
  } else {
    process.exitCode = 1;
  }
}

main();
