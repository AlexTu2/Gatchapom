import { authMiddleware } from "@repo/auth/proxy";
import {
  noseconeOptions,
  noseconeOptionsWithToolbar,
  securityMiddleware,
} from "@repo/security/proxy";
import type { NextProxy } from "next/server";
import { env } from "./env";

// Cross-Origin-Embedder-Policy is off for this app, and only that header.
// The default, `require-corp`, refuses any cross-origin frame that does not
// opt in, and YouTube's player does not — so with it on, the music player of a
// theme that has one is an empty box. What the header buys is cross-origin
// isolation (SharedArrayBuffer and precise timers), which nothing here uses.
// The other headers nosecone sets, X-Frame-Options included, are unchanged.
const embeddable = <T extends typeof noseconeOptions>(options: T) => ({
  ...options,
  crossOriginEmbedderPolicy: false as const,
});

const securityHeaders = env.FLAGS_SECRET
  ? securityMiddleware(embeddable(noseconeOptionsWithToolbar))
  : securityMiddleware(embeddable(noseconeOptions));

// Clerk middleware wraps other middleware in its callback
// For apps using Clerk, compose middleware inside authMiddleware callback
// For apps without Clerk, use createNEMO for composition (see apps/web)
export default authMiddleware(() => securityHeaders()) as unknown as NextProxy;

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|ogg|wav|mp3)).*)",
    // Always run for API routes
    "/(api|trpc)(.*)",
  ],
};
