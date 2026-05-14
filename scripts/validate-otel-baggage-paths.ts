/**
 * Validates Squid PROXY PP2-derived Baggage is present on OTLP spans for Zoo ingress classes:
 * on-demand reverse_proxy (misc.zoo), static file_server (status.zoo), and system-api.docker_status.
 *
 * Prerequisites: Zoo stack running; Squid authenticated with PP2 UNIQUE_ID aligned to Squid credentials
 * (defaults bagtest/bagsecret); trace export under core/otel-collector/export/traces.json.
 *
 * Example:
 *   PROXY_USER=bagtest PROXY_PASS=bagsecret docker compose up -d --force-recreate proxy
 *   npm run validate:otel-baggage-paths
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  findSpanMatchingFlexible,
  spansFromOtlpProtobufJsonNdjson,
} from "./telemetry-otel-traces-parse.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const PROXY_HOST = process.env.ZOO_PROXY_HOST ?? "127.0.0.1";
const PROXY_PORT = process.env.ZOO_PROXY_PORT ?? "3128";
const PROXY_USER = process.env.ZOO_PROXY_USER ?? "bagtest";
const PROXY_PASS = process.env.ZOO_PROXY_PASS ?? "bagsecret";
const EXPECT_BAGGAGE = `proxy.pp2.unique_id=${PROXY_USER}`;

interface Check {
  label: string;
  serverAddress: string;
  acceptablePathsInOtlp: readonly string[];
}

const CHECKS: Check[] = [
  {
    label: "on-demand reverse_proxy",
    serverAddress: "misc.zoo",
    acceptablePathsInOtlp: ["/api/headers"],
  },
  {
    label: "static file_server",
    serverAddress: "status.zoo",
    acceptablePathsInOtlp: ["/"],
  },
  /** After `uri strip_prefix /docker`, `url.path` may be `/ok` or `/docker/ok`. */
  {
    label: "system-api.docker_status",
    serverAddress: "system-api.zoo",
    acceptablePathsInOtlp: ["/docker/ok", "/ok"],
  },
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** HTTPS GET URL through CONNECT proxy (Squid credentials + PP2 to Caddy). */
function curlThroughProxy(httpsUrl: string): void {
  const proxyUri = `http://${encodeURIComponent(PROXY_USER)}:${encodeURIComponent(PROXY_PASS)}@${PROXY_HOST}:${PROXY_PORT}`;
  const code = execFileSync(
    "curl",
    [
      "-sk",
      "--proxy",
      proxyUri,
      "--max-time",
      "45",
      "-o",
      "/dev/null",
      "-w",
      "%{http_code}",
      httpsUrl,
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();
  if (!(code.startsWith("2") || code === "308")) {
    throw new Error(`curl ${httpsUrl} through proxy returned HTTP ${code}`);
  }
}

function readTracesFile(): string {
  const tracesPath = path.join(ROOT, "core", "otel-collector", "export", "traces.json");
  return fs.readFileSync(tracesPath, "utf8");
}

async function waitForSpansWithBaggage(predicateList: readonly Check[]): Promise<void> {
  const deadline = Date.now() + 25000;
  let lastLen = -1;

  while (Date.now() < deadline) {
    let content = "";
    try {
      content = readTracesFile();
    } catch {
      content = "";
    }
    const spans = spansFromOtlpProtobufJsonNdjson(content);
    lastLen = spans.length;

    const okEvery = predicateList.every((p) => {
      const hit = findSpanMatchingFlexible(spans, p.serverAddress, p.acceptablePathsInOtlp);
      return !!(hit?.baggage && hit.baggage === EXPECT_BAGGAGE);
    });
    if (okEvery && spans.length > 0) {
      return;
    }
    await delay(1500);
  }

  console.error(`Last parsed OTLP trace span count snapshot: ${lastLen}`);
  throw new Error(
    `Timed out waiting for OTLP spans with baggage ${JSON.stringify(EXPECT_BAGGAGE)} covering: ${predicateList.map((p) => p.label).join(", ")}.`,
  );
}

async function main(): Promise<void> {
  for (const c of CHECKS) {
    const canonicalRequestPath = c.acceptablePathsInOtlp[0] ?? "/";
    const url = `https://${c.serverAddress}${canonicalRequestPath === "/" ? "/" : canonicalRequestPath}`;
    curlThroughProxy(url);
    console.log("Requested via proxy:", url);
  }

  console.log(`Waiting for OTEL collector batch export (baggage="${EXPECT_BAGGAGE}")...`);

  await waitForSpansWithBaggage(CHECKS);

  const spans = spansFromOtlpProtobufJsonNdjson(readTracesFile());
  const failures: string[] = [];

  for (const c of CHECKS) {
    const hit = findSpanMatchingFlexible(spans, c.serverAddress, c.acceptablePathsInOtlp);
    if (!hit) {
      failures.push(
        `${c.label}: no span matching host/path candidates ${JSON.stringify(c.acceptablePathsInOtlp)}`,
      );
      continue;
    }
    if ((hit.baggage ?? "") !== EXPECT_BAGGAGE) {
      failures.push(
        `${c.label}: baggage ${JSON.stringify(hit.baggage)} !== ${JSON.stringify(EXPECT_BAGGAGE)}`,
      );
    } else {
      console.log(`OK (${c.label}): ${hit.server}${hit.path} baggage=${hit.baggage}`);
    }
  }

  if (failures.length > 0) {
    throw new Error(`OTLP baggage check failed:\n${failures.join("\n")}`);
  }

  console.log(
    "OK: Baggage propagated to OTLP spans (with matching server.address/url.path attributes) across proxy, static, and system-api routes.",
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
