#!/usr/bin/env node

/**
 * Production smoke test. Phase 6's gate.
 *
 * Deliberately needs no browser and no test account, so it can run against the
 * live domain from anywhere, including a CI job on a fork. What it cannot do is
 * sign in, so it checks the three things that are true without an account and
 * that are the ones that actually break on a first deploy:
 *
 *   1. The app answers at all.
 *   2. A protected route sends an anonymous visitor to sign in rather than
 *      returning a 500. A missing Clerk key looks exactly like this when it
 *      is right, and nothing like it when it is wrong.
 *   3. The API's health route reports that row-level security is in force for
 *      the connection the application is using. That is the misconfiguration
 *      no policy in the schema can defend against: with DATABASE_URL pointing
 *      at the migrate role, every policy is decoration and nothing says so.
 *
 * One secret is optional. While a deployment sits behind Vercel Authentication
 * every one of these requests is answered by Vercel's own login redirect
 * instead of by the app, and checks 1 and 2 stop meaning anything. Set
 * VERCEL_AUTOMATION_BYPASS_SECRET (Project Settings -> Deployment Protection ->
 * Protection Bypass for Automation) and the requests go through to the app. The
 * repo-root .env.local holds it for this project. Without it, against a
 * protected deployment, check 2 names what it saw rather than guessing.
 *
 * Usage:
 *   node scripts/smoke.mjs https://app.example.com https://api.example.com
 */

const [appUrl, apiUrl] = process.argv.slice(2);

if (!(appUrl && apiUrl)) {
  process.stderr.write(
    "Usage: node scripts/smoke.mjs <app base url> <api base url>\n"
  );
  process.exit(2);
}

// Hoisted: the lint rule objects to compiling a pattern inside a loop.
const SIGN_IN_LOCATION = /sign-in|clerk|accounts\./i;
const VERCEL_LOGIN = /vercel\.com\/sso-api|vercel\.com\/login/i;

// Sent on every request, so a protected deployment answers as the app rather
// than as Vercel's login page. `x-vercel-set-bypass-cookie` is not used: these
// are one-shot fetches with no session to carry it.
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
const headers = bypass ? { "x-vercel-protection-bypass": bypass } : {};

const checks = [];

function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  process.stdout.write(`${ok ? "pass" : "FAIL"}  ${name}\n`);

  if (!ok) {
    process.stdout.write(`      ${detail}\n`);
  }
}

async function main() {
  // 1. The app answers at all.
  try {
    const response = await fetch(appUrl, { headers, redirect: "manual" });
    record(
      "app responds",
      response.status < 500,
      `expected anything under 500, got ${response.status}`
    );
  } catch (error) {
    record("app responds", false, String(error));
  }

  // 2. A protected route is protected, and fails the right way.
  try {
    const response = await fetch(new URL("/focus", appUrl), {
      headers,
      redirect: "manual",
    });
    const redirected = response.status >= 300 && response.status < 400;
    const location = response.headers.get("location") ?? "";
    const toSignIn = redirected && SIGN_IN_LOCATION.test(location);

    const walled = VERCEL_LOGIN.test(location);

    record(
      "an anonymous visitor is sent to sign in",
      toSignIn,
      walled
        ? `Vercel Authentication answered this, not the app: ${response.status} to ${location}. Set VERCEL_AUTOMATION_BYPASS_SECRET, or turn Deployment Protection off, and run again — nothing about the app has been tested here.`
        : `got ${response.status}${location ? ` to ${location}` : ""} — a 500 here usually means the Clerk keys are missing rather than that auth is broken`
    );
  } catch (error) {
    record("an anonymous visitor is sent to sign in", false, String(error));
  }

  // 3. The database answers and the policies are in force for it.
  try {
    const response = await fetch(new URL("/health", apiUrl), {
      headers,
      redirect: "manual",
    });
    const body = (await response.text()).trim();
    const walled =
      VERCEL_LOGIN.test(response.headers.get("location") ?? "") ||
      VERCEL_LOGIN.test(body.slice(0, 4000));

    record(
      "row-level security is in force in production",
      response.status === 200 && body === "OK",
      walled
        ? `Vercel Authentication answered this, not the API: ${response.status}. Set VERCEL_AUTOMATION_BYPASS_SECRET and run again — the database was never reached.`
        : `got ${response.status} "${body.slice(0, 200)}" — "ISOLATION NOT ENFORCED" means DATABASE_URL names a table owner, a superuser or a BYPASSRLS role, and every policy in the schema is being skipped`
    );
  } catch (error) {
    record(
      "row-level security is in force in production",
      false,
      String(error)
    );
  }

  const failed = checks.filter((check) => !check.ok);

  process.stdout.write(
    `\n${checks.length - failed.length}/${checks.length} passed\n`
  );

  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main();
