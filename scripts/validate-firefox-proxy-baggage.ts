/**
 * End-to-end check: Playwright Firefox → Squid (with basic auth) → Caddy (PROXY v2 + Baggage) → misc.zoo /api/headers.
 *
 * Uses the same `.zoo` TLD whitelist pref as docs/firefox-profile/user.js (`browser.fixup.domainsuffixwhitelist.zoo`).
 * Playwright bundles a patched Firefox build; it does **not** support pointing at system Firefox / Firefox Nightly
 * (the process exits: no Juggler hook). To validate **Firefox Nightly** with the repo profile, use README “Setup
 * instructions for manual browsing”, set PROXY_USER/PROXY_PASS on Squid, then open:
 *   https://misc.zoo/api/headers
 * and confirm `headers.Baggage` is `proxy.pp2.unique_id=<your proxy user>`.
 *
 * Env:
 *   ZOO_PROXY_HOST (default 127.0.0.1), ZOO_PROXY_PORT (default 3128)
 *   ZOO_PROXY_USER / ZOO_PROXY_PASS — must match PROXY_USER / PROXY_PASS on the Squid container for PP2 UNIQUE_ID
 */

import { firefox } from "playwright";

const PROXY_HOST = process.env.ZOO_PROXY_HOST ?? "127.0.0.1";
const PROXY_PORT = Number.parseInt(process.env.ZOO_PROXY_PORT ?? "3128", 10);
const PROXY_USER = process.env.ZOO_PROXY_USER ?? "bagtest";
const PROXY_PASS = process.env.ZOO_PROXY_PASS ?? "bagsecret";
const EXPECT_BAGGAGE = `proxy.pp2.unique_id=${PROXY_USER}`;

const zooFirefoxPrefs: Record<string, string | number | boolean> = {
  "browser.fixup.domainsuffixwhitelist.zoo": true,
};

async function main(): Promise<void> {
  const browser = await firefox.launch({
    headless: true,
    proxy: {
      server: `http://${PROXY_HOST}:${PROXY_PORT}`,
      username: PROXY_USER,
      password: PROXY_PASS,
    },
    firefoxUserPrefs: zooFirefoxPrefs,
  });

  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();

  const res = await page.goto("https://misc.zoo/api/headers", { timeout: 120_000 });
  if (!res) {
    throw new Error("no response from misc.zoo");
  }

  const data = (await res.json()) as { headers?: Record<string, string> };
  const baggage = data.headers?.Baggage ?? "";
  console.log("Baggage received by misc.zoo:", JSON.stringify(baggage));

  if (baggage !== EXPECT_BAGGAGE) {
    throw new Error(
      `Expected Baggage ${JSON.stringify(EXPECT_BAGGAGE)}, got ${JSON.stringify(baggage)}`,
    );
  }

  await browser.close();
  console.log("OK: Baggage matches Squid basic-auth username through HTTPS CONNECT + PROXY v2.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
