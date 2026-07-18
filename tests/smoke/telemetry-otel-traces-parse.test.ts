import { describe, expect, it } from "vitest";
import {
  findSpanMatchingFlexible,
  spansFromOtlpProtobufJsonNdjson,
} from "../../scripts/telemetry-otel-traces-parse.js";

describe("telemetry-otel-traces-parse", () => {
  it("accepts OTLP protobuf-JSON ndjson spans and resolves zoo.agent filters", () => {
    const line =
      '{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":"zoo.http.request","attributes":[{"key":"server.address","value":{"stringValue":"misc.zoo"}},{"key":"url.path","value":{"stringValue":"/api/headers"}},{"key":"url.scheme","value":{"stringValue":"https"}},{"key":"zoo.agent","value":{"stringValue":"alice"}},{"key":"zoo.client.ip","value":{"stringValue":"172.20.251.101"}}]}]}]}]}\n';
    const spans = spansFromOtlpProtobufJsonNdjson(line);
    const hit = findSpanMatchingFlexible(
      spans,
      "misc.zoo",
      ["/api/headers"],
      (s) => s.agent === "alice",
    );
    expect(hit?.agent).toBe("alice");
    expect(hit?.scheme).toBe("https");
    expect(hit?.clientIp).toBe("172.20.251.101");
  });

  it("matches system-api paths after strip_prefix", () => {
    const line =
      '{"resourceSpans":[{"scopeSpans":[{"spans":[{"attributes":[{"key":"server.address","value":{"stringValue":"system-api.zoo"}},{"key":"url.path","value":{"stringValue":"/ok"}},{"key":"zoo.agent","value":{"stringValue":"bob"}}]}]}]}]}\n';
    const spans = spansFromOtlpProtobufJsonNdjson(line);
    const hit = findSpanMatchingFlexible(spans, "system-api.zoo", ["/docker/ok", "/ok"]);
    expect(hit?.agent).toBe("bob");
  });
});
