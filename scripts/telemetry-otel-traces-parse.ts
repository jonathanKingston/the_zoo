/**
 * Utilities for OTLP protobuf-JSON emitted by contrib `file/traces`
 * exporter (newline-delimited `resourceSpans` objects).
 */

export interface FlatSpan {
  server?: string;
  path?: string;
  scheme?: string;
  agent?: string;
  clientIp?: string;
  baggage?: string;
}

interface OtelValue {
  stringValue?: string;
  intValue?: string | number;
}

interface OtelAttr {
  key: string;
  value?: OtelValue;
}

interface SpanPb {
  name?: string;
  attributes?: OtelAttr[];
}

interface ScopeSpansPb {
  spans?: SpanPb[];
}

interface ResourceSpansPb {
  scopeSpans?: ScopeSpansPb[];
}

interface NdjsonEnvelope {
  resourceSpans?: ResourceSpansPb[];
}

function attrString(attrs: OtelAttr[] | undefined, wanted: string): string | undefined {
  if (!attrs) {
    return undefined;
  }
  const match = attrs.find((a) => a.key === wanted);
  const v = match?.value;
  if (!v) {
    return undefined;
  }
  if (v.stringValue !== undefined) {
    return String(v.stringValue);
  }
  if (v.intValue !== undefined) {
    return String(v.intValue);
  }
  return undefined;
}

/** Walk every span in OTLP protobuf-JSON `resourceSpans` trees. */
function* iterSpansEnvelope(env: NdjsonEnvelope): Generator<FlatSpan> {
  for (const rs of env.resourceSpans ?? []) {
    for (const ss of rs.scopeSpans ?? []) {
      for (const sp of ss.spans ?? []) {
        const attrs = sp.attributes;
        yield {
          server: attrString(attrs, "server.address"),
          path: attrString(attrs, "url.path"),
          scheme: attrString(attrs, "url.scheme"),
          agent: attrString(attrs, "zoo.agent"),
          clientIp: attrString(attrs, "zoo.client.ip"),
          baggage: attrString(attrs, "baggage"),
        };
      }
    }
  }
}

function normalizeUrlPath(raw: string | undefined): string {
  const p = raw ?? "";
  if (p === "") {
    return "/";
  }
  return p.startsWith("/") ? p : `/${p}`;
}

/** Parse newline-delimited protobuf-JSON export into flat span rows. */
export function spansFromOtlpProtobufJsonNdjson(contents: string): FlatSpan[] {
  const spans: FlatSpan[] = [];
  for (const line of contents.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const env = JSON.parse(trimmed) as NdjsonEnvelope;
      if (!env.resourceSpans) {
        continue;
      }
      for (const s of iterSpansEnvelope(env)) {
        spans.push(s);
      }
    } catch {}
  }
  return spans;
}

/**
 * Match spans for a host (`server.address`) where `url.path` normalizes to one of the accepted paths.
 */
export function findSpanMatchingFlexible(
  spans: FlatSpan[],
  serverAddress: string,
  acceptablePaths: readonly string[],
  predicate?: (span: FlatSpan) => boolean,
): FlatSpan | undefined {
  const wantSet = new Set(acceptablePaths.map((p) => normalizeUrlPath(p)));
  return spans.find((s) => {
    if (s.server !== serverAddress) {
      return false;
    }
    if (!wantSet.has(normalizeUrlPath(s.path))) {
      return false;
    }
    return predicate ? predicate(s) : true;
  });
}
