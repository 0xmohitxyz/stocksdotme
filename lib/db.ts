/**
 * The Prisma client, as one instance per process.
 *
 * Next.js dev reloads modules on every edit, and a fresh PrismaClient per
 * reload exhausts connections within a minute or two. The global stash is the
 * documented workaround and is confined to this file.
 */
import { PrismaClient } from "@prisma/client";
import { optionalEnv } from "./env.js";

const globalForPrisma = globalThis as unknown as { __stocksmePrisma?: PrismaClient };

export const db: PrismaClient =
  globalForPrisma.__stocksmePrisma ??
  new PrismaClient({
    // A relative SQLite path resolves against the SCHEMA's directory, not the
    // working directory — so `file:./dev.db` means `prisma/dev.db`. Getting
    // this wrong once put the database at prisma/prisma/dev.db, outside the
    // gitignore rule and one `git add -A` away from being committed.
    datasources: { db: { url: optionalEnv("DATABASE_URL", "file:./dev.db")! } },
    log: optionalEnv("PRISMA_LOG") === "1" ? ["query", "warn", "error"] : ["warn", "error"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.__stocksmePrisma = db;

/**
 * SQLite serialises writers, so a second writer gets SQLITE_BUSY rather than
 * waiting. WAL plus a busy timeout turns that into a short block, which is the
 * behaviour every caller here already assumes.
 *
 * Call once at startup. Safe to call more than once.
 */
let pragmasApplied = false;
export async function applyPragmas(): Promise<void> {
  if (pragmasApplied) return;
  pragmasApplied = true;
  const url = optionalEnv("DATABASE_URL", "");
  if (url && !url.startsWith("file:")) return; // not SQLite

  // All three go through the QUERY path. Several pragmas return their
  // resulting value as a row, and Prisma refuses a $executeRaw that produces
  // one — with an error ("Execute returned results") that does not name the
  // offending statement. $queryRaw handles both kinds, so there is nothing to
  // get wrong here.
  for (const pragma of [
    "PRAGMA journal_mode = WAL",
    "PRAGMA busy_timeout = 5000",
    "PRAGMA foreign_keys = ON",
  ]) {
    await db.$queryRawUnsafe(pragma);
  }
}
