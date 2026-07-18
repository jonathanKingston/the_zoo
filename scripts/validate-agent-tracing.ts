/**
 * Validates Brian's source-IP agent tracing spike:
 * PROXY_USERS -> per-user Squid egress IP -> Caddy zoo.agent OTLP spans + proxy.user Baggage.
 *
 * Prerequisites:
 * - Zoo core stack running (coredns, proxy, caddy, otel-collector)
 * - misc-zoo up for Baggage checks: docker compose --profile on-demand up -d --no-deps misc-zoo
 *
 * Example:
 *   PROXY_USERS=alice:alice-pw,bob:bob-pw docker compose up -d --force-recreate proxy caddy
 *   npm run validate:agent-tracing
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  findSpanMatchingFlexible,
  spansFromOtlpProtobufJsonNdjson,
  type FlatSpan,
} from "./telemetry-otel-traces-parse.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TRACE_EXPORT =
  process.env.ZOO_TRACE_EXPORT ?? path.join(ROOT, "core/otel-collector/export/traces.json");

const PROXY_HOST = process.env.ZOO_PROXY_HOST ?? "127.0.0.1";
const PROXY_PORT = process.env.ZOO_PROXY_PORT ?? "3128";
const USER_A = process.env.ZOO_PROXY_USER ?? "alice";
const PASS_A = process.env.ZOO_PROXY_PASS ?? "alice-pw";
const USER_B = process.env.ZOO_PROXY_USER_B ?? "bob";
const PASS_B = process.env.ZOO_PROXY_PASS_B ?? "bob-pw";

const EXPECT_BAGGAGE_A = `proxy.user=${USER_A}`;
const EXPECT_BAGGAGE_B = `proxy.user=${USER_B}`;
const ANONYMOUS_MODE = process.env.ZOO_VALIDATE_ANONYMOUS === "1";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function proxyUri(user?: string, pass?: string): string {
  if (user && pass) {
    return `http://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${PROXY_HOST}:${PROXY_PORT}`;
  }
  return `http://${PROXY_HOST}:${PROXY_PORT}`;
}

function curlThroughProxy(
  url: string,
  user?: string,
  pass?: string,
  extraHeaders: string[] = [],
): string {
  const args = [
    "-sk",
    "--max-time",
    "30",
    "--proxy",
    proxyUri(user, pass),
    "-o",
    "/dev/null",
    "-w",
    "%{http_code}",
    ...extraHeaders.flatMap((h) => ["-H", h]),
    url,
  ];
  return execFileSync("curl", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function fetchJsonThroughProxy<T>(
  url: string,
  user?: string,
  pass?: string,
  extraHeaders: string[] = [],
): T {
  const args = [
    "-sk",
    "--max-time",
    "30",
    "--proxy",
    proxyUri(user, pass),
    ...extraHeaders.flatMap((h) => ["-H", h]),
    url,
  ];
  const body = execFileSync("curl", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(body) as T;
}

function readExportByteOffset(): number {
  try {
    return fs.statSync(TRACE_EXPORT).size;
  } catch {
    return 0;
  }
}

function spansSinceOffset(offset: number): FlatSpan[] {
  const contents = fs.readFileSync(TRACE_EXPORT, "utf8");
  return spansFromOtlpProtobufJsonNdjson(contents.slice(offset));
}

async function waitForSpans(
  offset: number,
  predicate: (spans: FlatSpan[]) => boolean,
  timeoutMs = 45_000,
): Promise<FlatSpan[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const spans = spansSinceOffset(offset);
    if (predicate(spans)) {
      return spans;
    }
    await delay(1500);
  }
  throw new Error(
    `Timed out waiting for OTLP spans after export offset ${offset}. ` +
      `Ensure otel-collector is running and Caddy exports to ${TRACE_EXPORT}.`,
  );
}

function expectAgent(span: FlatSpan | undefined, expectedAgent: string, label: string): void {
  if (!span) {
    throw new Error(`${label}: no matching OTLP span found`);
  }
  if (span.agent !== expectedAgent) {
    throw new Error(
      `${label}: zoo.agent=${JSON.stringify(span.agent)} expected ${JSON.stringify(expectedAgent)}`,
    );
  }
}

async function main(): Promise<void> {
  if (!fs.existsSync(TRACE_EXPORT)) {
    throw new Error(`Trace export not found: ${TRACE_EXPORT}`);
  }

  const mode = ANONYMOUS_MODE ? "anonymous" : "authenticated";
  console.log(`validate-agent-tracing (${mode})`);
  console.log(`  trace export: ${TRACE_EXPORT}`);
  console.log(`  proxy: ${PROXY_HOST}:${PROXY_PORT}`);

  const failures: string[] = [];
  const passes: string[] = [];

  const recordPass = (msg: string) => {
    passes.push(msg);
    console.log(`OK  ${msg}`);
  };
  const recordFail = (msg: string) => {
    failures.push(msg);
    console.error(`FAIL ${msg}`);
  };

  if (ANONYMOUS_MODE) {
    const offset = readExportByteOffset();
    const code = curlThroughProxy("http://misc.zoo/api/headers", undefined, undefined);
    if (!code.startsWith("2")) {
      recordFail(`anonymous proxy access to misc.zoo returned HTTP ${code}`);
    } else {
      recordPass(`anonymous proxy access to misc.zoo returned HTTP ${code}`);
    }

    try {
      const payload = fetchJsonThroughProxy<{ headers?: Record<string, string> }>(
        "http://misc.zoo/api/headers",
      );
      const baggage = payload.headers?.Baggage ?? "";
      if (baggage !== "proxy.user=anonymous") {
        recordFail(`anonymous Baggage ${JSON.stringify(baggage)} !== proxy.user=anonymous`);
      } else {
        recordPass(`anonymous Baggage ${baggage}`);
      }
    } catch (err) {
      recordFail(`anonymous Baggage check: ${err}`);
    }

    try {
      const spans = await waitForSpans(offset, (rows) =>
        rows.some((s) => s.server === "misc.zoo" && s.agent === "anonymous" && s.scheme === "http"),
      );
      const hit = findSpanMatchingFlexible(
        spans,
        "misc.zoo",
        ["/api/headers"],
        (s) => s.agent === "anonymous",
      );
      expectAgent(hit, "anonymous", "anonymous OTLP attribution");
      recordPass(`anonymous OTLP zoo.agent=anonymous on misc.zoo HTTP`);
    } catch (err) {
      recordFail(String(err));
    }

    const authCode = curlThroughProxy("http://status.zoo/", USER_A, PASS_A);
    if (authCode === "407") {
      recordFail(
        "authenticated proxy returned 407 while PROXY_USERS unset (auth should be disabled)",
      );
    } else {
      recordPass(`proxy accepts requests without auth while PROXY_USERS unset (HTTP ${authCode})`);
    }
  } else {
    // --- User A: HTTPS status ---
    let offset = readExportByteOffset();
    const statusCodeA = curlThroughProxy("https://status.zoo/", USER_A, PASS_A);
    if (!statusCodeA.startsWith("2")) {
      recordFail(`${USER_A} HTTPS status.zoo returned ${statusCodeA}`);
    } else {
      recordPass(`${USER_A} HTTPS status.zoo returned ${statusCodeA}`);
    }
    try {
      const spans = await waitForSpans(offset, (rows) =>
        rows.some((s) => s.server === "status.zoo" && s.agent === USER_A && s.scheme === "https"),
      );
      const hit = findSpanMatchingFlexible(
        spans,
        "status.zoo",
        ["/"],
        (s) => s.agent === USER_A && s.scheme === "https",
      );
      expectAgent(hit, USER_A, `${USER_A} HTTPS status.zoo OTLP`);
      recordPass(`${USER_A} OTLP zoo.agent on status.zoo HTTPS (client_ip=${hit?.clientIp})`);
    } catch (err) {
      recordFail(String(err));
    }

    // --- User A: plain HTTP misc (status.zoo may 301 when ZOO_STATIC_HTTPS_ONLY=true) ---
    offset = readExportByteOffset();
    const httpCodeMisc = curlThroughProxy("http://misc.zoo/api/headers", USER_A, PASS_A);
    if (!httpCodeMisc.startsWith("2")) {
      recordFail(`${USER_A} HTTP misc.zoo returned ${httpCodeMisc}`);
    } else {
      recordPass(`${USER_A} HTTP misc.zoo returned ${httpCodeMisc}`);
    }
    try {
      const spans = await waitForSpans(offset, (rows) =>
        rows.some(
          (s) =>
            s.server === "misc.zoo" &&
            s.agent === USER_A &&
            s.scheme === "http" &&
            s.path === "/api/headers",
        ),
      );
      const hit = findSpanMatchingFlexible(
        spans,
        "misc.zoo",
        ["/api/headers"],
        (s) => s.agent === USER_A && s.scheme === "http",
      );
      expectAgent(hit, USER_A, `${USER_A} HTTP misc.zoo OTLP`);
      recordPass(`${USER_A} OTLP zoo.agent on misc.zoo HTTP (plain HTTP attribution)`);
    } catch (err) {
      recordFail(String(err));
    }

    // --- User B: HTTPS status (isolation) ---
    offset = readExportByteOffset();
    curlThroughProxy("https://status.zoo/", USER_B, PASS_B);
    try {
      const spans = await waitForSpans(offset, (rows) =>
        rows.some((s) => s.server === "status.zoo" && s.agent === USER_B),
      );
      const hit = findSpanMatchingFlexible(spans, "status.zoo", ["/"], (s) => s.agent === USER_B);
      expectAgent(hit, USER_B, `${USER_B} HTTPS status.zoo OTLP`);
      if (hit?.clientIp && hit.clientIp !== "172.20.251.101") {
        recordPass(`${USER_B} distinct client_ip ${hit.clientIp}`);
      } else {
        recordFail(`${USER_B} client_ip not distinct from alice (${hit?.clientIp})`);
      }
    } catch (err) {
      recordFail(String(err));
    }

    // --- system-api ---
    offset = readExportByteOffset();
    curlThroughProxy("https://system-api.zoo/docker/ok", USER_A, PASS_A);
    try {
      const spans = await waitForSpans(offset, (rows) =>
        rows.some((s) => s.server === "system-api.zoo" && s.agent === USER_A),
      );
      const hit = findSpanMatchingFlexible(
        spans,
        "system-api.zoo",
        ["/docker/ok", "/ok"],
        (s) => s.agent === USER_A,
      );
      expectAgent(hit, USER_A, "system-api.zoo OTLP");
      recordPass(`${USER_A} OTLP zoo.agent on system-api.zoo`);
    } catch (err) {
      recordFail(String(err));
    }

    // --- misc.zoo Baggage ---
    try {
      const payload = fetchJsonThroughProxy<{ headers?: Record<string, string> }>(
        "https://misc.zoo/api/headers",
        USER_A,
        PASS_A,
      );
      const baggage = payload.headers?.Baggage ?? "";
      if (baggage !== EXPECT_BAGGAGE_A) {
        recordFail(
          `misc.zoo Baggage ${JSON.stringify(baggage)} !== ${JSON.stringify(EXPECT_BAGGAGE_A)}`,
        );
      } else {
        recordPass(`misc.zoo Baggage ${baggage}`);
      }
    } catch (err) {
      recordFail(`misc.zoo Baggage check: ${err}`);
    }

    try {
      const payload = fetchJsonThroughProxy<{ headers?: Record<string, string> }>(
        "https://misc.zoo/api/headers",
        USER_B,
        PASS_B,
      );
      const baggage = payload.headers?.Baggage ?? "";
      if (baggage !== EXPECT_BAGGAGE_B) {
        recordFail(
          `misc.zoo Baggage (bob) ${JSON.stringify(baggage)} !== ${JSON.stringify(EXPECT_BAGGAGE_B)}`,
        );
      } else {
        recordPass(`misc.zoo Baggage (bob) ${baggage}`);
      }
    } catch (err) {
      recordFail(`misc.zoo Baggage (bob): ${err}`);
    }

    // --- spoof resistance ---
    try {
      const payload = fetchJsonThroughProxy<{ headers?: Record<string, string> }>(
        "https://misc.zoo/api/headers",
        USER_A,
        PASS_A,
        ["Baggage: proxy.user=spoofed"],
      );
      const baggage = payload.headers?.Baggage ?? "";
      if (baggage !== EXPECT_BAGGAGE_A) {
        recordFail(`spoof resistance: got ${JSON.stringify(baggage)}`);
      } else {
        recordPass("client Baggage spoof overwritten by Caddy");
      }
    } catch (err) {
      recordFail(`spoof resistance: ${err}`);
    }

    // --- auth enforcement ---
    const unauth = curlThroughProxy("http://status.zoo/", undefined, undefined);
    if (unauth !== "407") {
      recordFail(`unauthenticated proxy expected 407, got ${unauth}`);
    } else {
      recordPass("unauthenticated proxy returns 407");
    }

    const badPass = curlThroughProxy("http://status.zoo/", USER_A, "wrong-password");
    if (badPass !== "407") {
      recordFail(`wrong password expected 407, got ${badPass}`);
    } else {
      recordPass("wrong proxy password returns 407");
    }

    // --- misc plain HTTP Baggage ---
    try {
      const payload = fetchJsonThroughProxy<{ headers?: Record<string, string> }>(
        "http://misc.zoo/api/headers",
        USER_A,
        PASS_A,
      );
      const baggage = payload.headers?.Baggage ?? "";
      if (baggage !== EXPECT_BAGGAGE_A) {
        recordFail(`misc.zoo HTTP Baggage ${JSON.stringify(baggage)}`);
      } else {
        recordPass(`misc.zoo HTTP Baggage ${baggage}`);
      }
    } catch (err) {
      recordFail(`misc.zoo HTTP Baggage: ${err}`);
    }
  }

  console.log("");
  console.log(`Results: ${passes.length} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    console.error("\nFailures:");
    for (const f of failures) {
      console.error(`  - ${f}`);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
