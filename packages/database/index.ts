import "server-only";

import { neonConfig } from "@neondatabase/serverless";
import { PrismaNeon } from "@prisma/adapter-neon";
import ws from "ws";
import { PrismaClient } from "./generated/client";
import { keys } from "./keys";

const globalForPrisma = global as unknown as { prisma: PrismaClient };

/**
 * The platform's own WebSocket where there is one, and the `ws` package only
 * where there is not.
 *
 * Neon's driver needs a WebSocket for transactions, and its documentation says
 * to install `ws` "only in Node v21 and below". This used to assign `ws`
 * unconditionally, which is fine locally and broke in production: Vercel runs
 * these functions on `bun1.x`, where `ws` talking to
 * `wss://…neon.tech/v2` failed every time with "Unexpected server response:
 * 101" — a status that is the successful upgrade. The route caught it and
 * answered "DATABASE UNREACHABLE".
 *
 * Bun, Node 22 and up, and the edge all define `WebSocket` globally, so the
 * fallback is now only for an older Node.
 */
neonConfig.webSocketConstructor = globalThis.WebSocket ?? ws;

const adapter = new PrismaNeon({ connectionString: keys().DATABASE_URL });

export const database = globalForPrisma.prisma || new PrismaClient({ adapter });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = database;
}

export * from "./generated/client";
