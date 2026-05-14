import { describe, expect, it } from "vitest";
import {
  findSpanMatchingFlexible,
  spansFromOtlpProtobufJsonNdjson,
} from "../../scripts/telemetry-otel-traces-parse";

describe("telemetry-otel-traces-parse", () => {
  it("accepts OTLP protobuf-JSON ndjson spans and resolves baggage filters", () => {
    const line =
      '{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":"zoo.http.request","attributes":[{"key":"server.address","value":{"stringValue":"misc.zoo"}},{"key":"url.path","value":{"stringValue":"/api/headers"}},{"key":"baggage","value":{"stringValue":"proxy.pp2.unique_id=testuser"}}]}]}]}]}\n';
    const spans = spansFromOtlpProtobufJsonNdjson(line);
    const hit = findSpanMatchingFlexible(spans, "misc.zoo", ["/api/headers"]);
    expect(hit?.baggage).toBe("proxy.pp2.unique_id=testuser");
  });

  it("matches path candidates for docker strip_prefix variants", () => {
    const raw =
      '{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":"zoo.http.request","attributes":[{"key":"server.address","value":{"stringValue":"system-api.zoo"}},{"key":"url.path","value":{"stringValue":"/ok"}},{"key":"baggage","value":{"stringValue":"proxy.pp2.unique_id=testuser"}}]}]}]}]}\n';
    const spans = spansFromOtlpProtobufJsonNdjson(raw);
    const hit = findSpanMatchingFlexible(spans, "system-api.zoo", ["/docker/ok", "/ok"]);
    expect(hit).toBeTruthy();
    expect(hit?.baggage).toContain("proxy.pp2.unique_id");
  });
});
