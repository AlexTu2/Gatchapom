#!/usr/bin/env node

/**
 * Production smoke test. Phase 6's gate.
 *
 * Deliberately needs no browser, no test account and no secret, so it can run
 * against the live domain from anywhere, including a CI job on a fork. What it
 * cannot do is sign in, so it checks the three things that are true without
 * an account and that are the ones that actually break on a first deploy:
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
    const response = await fetch(appUrl, { redirect: "manual" });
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
      redirect: "manual",
    });
    const redirected = response.status >= 300 && response.status < 400;
    const location = response.headers.get("location") ?? "";
    const toSignIn = redirected && SIGN_IN_LOCATION.test(location);

    record(
      "an anonymous visitor is sent to sign in",
      toSignIn,
      `got ${response.status}${location ? ` to ${location}` : ""} — a 500 here usually means the Clerk keys are missing rather than that auth is broken`
    );
  } catch (error) {
    record("an anonymous visitor is sent to sign in", false, String(error));
  }

  // 3. The database answers and the policies are in force for it.
  try {
    const response = await fetch(new URL("/health", apiUrl));
    const body = (await response.text()).trim();

    record(
      "row-level security is in force in production",
      response.status === 200 && body === "OK",
      `got ${response.status} "${body}" — "ISOLATION NOT ENFORCED" means DATABASE_URL names a table owner, a superuser or a BYPASSRLS role, and every policy in the schema is being skipped`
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
