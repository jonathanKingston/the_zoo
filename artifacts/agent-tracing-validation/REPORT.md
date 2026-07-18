# Agent tracing spike — validation report

**Date:** 2026-07-18\
**Branch:** `spike/agent-tracing-source-ip` (Brian's upstream spike + local validation additions)\
**Validator:** Jonathan Kingston / Cursor agent session\
**Zoo checkout:** `/Users/jonathankingston/debugging/the_zoo`\
**Harness checkout:** `/Users/jonathankingston/debugging/uni-work-backup` (not modified in this pass)

---

## Executive summary

Brian's `spike/agent-tracing-source-ip` approach **works end-to-end** on a local Mac + Colima setup. The spike achieves per-agent HTTP attribution without custom Squid builds or custom Caddy modules:

1. `PROXY_USERS` → Squid `proxy_auth` + `tcp_outgoing_address` per user (`172.20.251.101+`)
2. Caddy maps `{client_ip}` → `{zoo_agent}` at container start (generated from the same `PROXY_USERS` list)
3. Caddy `tracing` directive exports OTLP spans with `zoo.agent` and `zoo.client.ip`
4. Caddy sets `Baggage: proxy.user={zoo_agent}` on downstream requests (spoof-resistant)
5. OTel collector writes NDJSON to `core/otel-collector/export/traces.json`

**Automated validation added in this session:**

| Suite                                                     | Checks | Result         |
| --------------------------------------------------------- | ------ | -------------- |
| `npm run validate:agent-tracing` (authenticated)          | 12     | **12/12 pass** |
| `ZOO_VALIDATE_ANONYMOUS=1 npm run validate:agent-tracing` | 4      | **4/4 pass**   |
| `vitest` `telemetry-otel-traces-parse.test.ts`            | 2      | **2/2 pass**   |

**Recommendation:** Land Brian's spike as the upstream #29 solution. Keep `otel-collector` as a **default core service**; keep `PROXY_USERS` **opt-in** for attribution. Add CI job with `PROXY_USERS` set running `validate:agent-tracing`. Retire the PP2/custom-module path on `jkt/otel-collector-caddy`.

---

## Architecture

### Brian's spike (validated)

```
Browser/curl/harness
    │  proxy-auth (optional)
    ▼
Squid (stock)
    │  tcp_outgoing_address per proxy_auth user
    │  e.g. alice → 172.20.251.101, bob → 172.20.251.102
    ▼
Caddy
    │  map client_ip → zoo_agent (entrypoint.sh from PROXY_USERS)
    │  tracing span: zoo.agent, zoo.client.ip
    │  request_header Baggage: proxy.user={zoo_agent}
    ▼
App / static / system-api
    │
Caddy ──OTLP gRPC──► otel-collector ──file──► export/traces.json
```

### Prior PP2 approach (`jkt/otel-collector-caddy`, superseded)

|                 | PP2 branch                     | Brian's spike                           |
| --------------- | ------------------------------ | --------------------------------------- |
| Squid           | Custom build, CONNECT preamble | Stock Ubuntu Squid                      |
| Caddy           | Custom PP2 TLV module          | Built-in `tracing` directive            |
| Identity signal | PP2 `UNIQUE_ID` on CONNECT     | Source IP per auth user                 |
| Baggage key     | `proxy.pp2.unique_id=<user>`   | `proxy.user=<name>`                     |
| Plain HTTP      | PP2 only on CONNECT            | **Attributed on plain HTTP** (verified) |
| Validation      | `validate:otel-baggage-paths`  | `validate:agent-tracing` (added here)   |

---

## Test environment

| Component        | Detail                                                                  |
| ---------------- | ----------------------------------------------------------------------- |
| Host             | macOS, Colima aarch64                                                   |
| Colima           | 4 CPU, 8 GiB RAM (bumped from 2 GiB for builds)                         |
| Docker storage   | KingstonExternal (~57 GB Colima data preserved)                         |
| `.env`           | `PROXY_USERS=alice:alice-pw,bob:bob-pw` for authenticated tests         |
| Services running | `coredns`, `proxy`, `caddy`, `otel-collector`, `misc-zoo` (`--no-deps`) |

**Note:** Full Zoo stack (MySQL, postgres, all on-demand apps) was **not** rebuilt — MySQL golden image build OOM'd at 2 GiB. Core tracing validation does not require it. `misc-zoo` started via:

```bash
docker compose --profile on-demand up -d --no-build --no-deps misc-zoo
```

---

## Test matrix (manual + automated)

### Authenticated mode (`PROXY_USERS` set)

| #  | Test                | Method                                              | Expected                                  | Result              |
| -- | ------------------- | --------------------------------------------------- | ----------------------------------------- | ------------------- |
| 1  | Squid per-user IPs  | `docker logs proxy`                                 | alice→.101, bob→.102                      | **PASS**            |
| 2  | Caddy agent map     | `docker exec caddy cat /etc/caddy/zoo-agents.caddy` | IP→user map                               | **PASS**            |
| 3  | HTTPS status.zoo    | curl + OTLP                                         | `zoo.agent=alice`                         | **PASS**            |
| 4  | Plain HTTP misc.zoo | curl + OTLP                                         | `zoo.agent=alice`, `scheme=http`          | **PASS**            |
| 5  | User isolation      | alice vs bob OTLP                                   | distinct `zoo.agent` + `client_ip`        | **PASS**            |
| 6  | system-api.zoo      | curl + OTLP                                         | `zoo.agent=alice` on `/docker/ok`         | **PASS**            |
| 7  | Baggage HTTPS misc  | JSON `/api/headers`                                 | `proxy.user=alice` / `bob`                | **PASS**            |
| 8  | Baggage HTTP misc   | JSON `/api/headers`                                 | `proxy.user=alice`                        | **PASS**            |
| 9  | Spoof resistance    | Client `Baggage: proxy.user=spoofed`                | Overwritten to `alice`                    | **PASS**            |
| 10 | Auth required       | No credentials                                      | HTTP 407                                  | **PASS**            |
| 11 | Bad password        | alice:wrong                                         | HTTP 407                                  | **PASS**            |
| 12 | Concurrent load     | Parallel alice/bob curls                            | Correct per-request Baggage               | **PASS**            |
| 13 | Collector down      | `docker stop otel-collector`                        | Traffic + Baggage still work              | **PASS**            |
| 14 | W3C Traceparent     | misc headers JSON                                   | `Traceparent` present on proxied requests | **PASS** (observed) |

### Anonymous mode (`PROXY_USERS` empty — matches CI default)

| # | Test                  | Expected                           | Result                   |
| - | --------------------- | ---------------------------------- | ------------------------ |
| 1 | Unauthenticated proxy | HTTP 200 on misc.zoo               | **PASS**                 |
| 2 | Baggage               | `proxy.user=anonymous`             | **PASS**                 |
| 3 | OTLP                  | `zoo.agent=anonymous` on misc HTTP | **PASS**                 |
| 4 | Credentials ignored   | alice:pw still works (no 407)      | **PASS** (auth disabled) |

### Not tested (deferred)

| Test                                          | Why deferred                                          |
| --------------------------------------------- | ----------------------------------------------------- |
| Playwright `npm run browse` with proxy auth   | Needs manual Firefox credential UX validation         |
| Full upstream CI (`npm run test:integration`) | Requires full image build + GitHub runner             |
| 150+ agent IP pool stress                     | Out of scope for smoke; document limit (154 agents)   |
| Harness E2E (`uni-work-backup`)               | Requires proxy-auth wiring in harness (separate work) |

---

## Validation tooling added

### `npm run validate:agent-tracing`

**Files:**

- `scripts/validate-agent-tracing.ts` — integration validator
- `scripts/telemetry-otel-traces-parse.ts` — OTLP NDJSON parser
- `tests/smoke/telemetry-otel-traces-parse.test.ts` — unit tests
- `package.json` — script entry
- `README.md` — Agent tracing section + otel-collector in core services list

**Authenticated checks (12):**

1. HTTPS `status.zoo` HTTP 200
2. OTLP `zoo.agent=alice` on `status.zoo` HTTPS
3. HTTP `misc.zoo/api/headers` HTTP 200
4. OTLP plain HTTP attribution on `misc.zoo`
5. `bob` distinct `client_ip` (172.20.251.102)
6. OTLP on `system-api.zoo`
   7–8. Baggage alice/bob on misc HTTPS
7. Spoof overwrite
   10–11. 407 without auth / wrong password
8. Baggage on misc HTTP

**Anonymous mode:**

```bash
# Clear PROXY_USERS, recreate proxy+caddy, then:
ZOO_VALIDATE_ANONYMOUS=1 npm run validate:agent-tracing
```

### Suggested CI addition (not yet committed to workflow)

```yaml
env:
  PROXY_USERS: "ci-alice:ci-pw,ci-bob:ci-pw"
steps:
  - run: docker compose up -d --force-recreate proxy caddy
  - run: docker compose --profile on-demand up -d --no-deps misc-zoo
  - run: npm run validate:agent-tracing
```

Keep existing `PROXY_USERS: ""` job for default/anonymous compatibility tests via `ZOO_VALIDATE_ANONYMOUS=1`.

---

## Should OTel be on by default?

### Yes — collector + Caddy export (already the case)

Brian's spike already treats observability as a **core default**:

| Component                       | Default? | Rationale                                                          |
| ------------------------------- | -------- | ------------------------------------------------------------------ |
| `otel-collector` service        | **Yes**  | Listed in `ALLOWED_CORE_SERVICES`; starts with `docker compose up` |
| Caddy OTLP export env           | **Yes**  | `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://otel-collector:4317`    |
| File export sink                | **Yes**  | `core/otel-collector/export/traces.json` (gitignored)              |
| External backend (Jaeger, etc.) | **No**   | Documented opt-in replay from file export                          |

**Resilience verified:** Stopping `otel-collector` does **not** break proxy traffic or Baggage injection.

### No — per-agent attribution by default

| Component           | Default?                        | Rationale                                                                               |
| ------------------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| `PROXY_USERS`       | **No** (empty)                  | Breaks casual browsing; CI uses anonymous mode; manual Firefox setup expects open proxy |
| Proxy auth required | **Only when `PROXY_USERS` set** | Correct — 407 when set, open when unset                                                 |

### For dissertation harness

Use a **benchmark profile**, not a global Zoo default:

```bash
# .env.benchmark or harness reset hook
PROXY_USERS=g0_run1:secret1,g0_run2:secret2,...
```

Map harness `proxy_user` → Squid credentials from this roster.

---

## Landing checklist (upstream PR)

### Ready now

- [x] Core mechanism validated (Squid IP → Caddy map → OTLP + Baggage)
- [x] Plain HTTP + HTTPS attribution
- [x] Spoof resistance
- [x] Anonymous fallback
- [x] `validate:agent-tracing` script
- [x] Unit tests for OTLP parser
- [x] Root README agent tracing section
- [x] Sub-READMEs (`core/proxy`, `core/otel-collector`)
- [x] `.gitignore` for trace export
- [x] Compose smoke test whitelists `otel-collector`

### Before merge

- [ ] Open PR from `spike/agent-tracing-source-ip` → `bgrins/the_zoo` main
- [ ] Add CI step running `validate:agent-tracing` with `PROXY_USERS` set
- [ ] Add CI step running `ZOO_VALIDATE_ANONYMOUS=1` (current default)
- [ ] PR description: supersedes PP2/`jkt/otel-collector-caddy`; closes #29 design questions
- [ ] Document agent IP limit: **154 users** (`172.20.251.101`–`.254`)
- [ ] Document `NET_ADMIN` cap requirement on proxy container
- [ ] Note `misc-zoo` for Baggage validation: `--no-deps` start pattern

### Harness follow-up (`uni-work-backup`, separate PR)

- [ ] Wire `proxy_user` → Squid credentials in `live.py` + `environment_driver.py`
- [ ] OTel trace verifier channel reading `traces.json`, assert `zoo.agent={proxy_user}`
- [ ] Reset hook generates `PROXY_USERS` roster per benchmark matrix
- [ ] Pin Zoo to merged commit in harness docs

### Retire / archive

- [ ] Close or archive `jkt/otel-collector-caddy` PP2 branch with migration note:
  - `proxy.pp2.unique_id` → `proxy.user`
  - Remove custom Squid/Caddy module maintenance burden

---

## Known limitations

1. **`PROXY_USERS` ordering is load-bearing** — proxy `startup.sh` and caddy `entrypoint.sh` must parse the same comma-separated list in the same order to assign matching IPs.

2. **154 agent ceiling** — `172.20.251.101` + index; sufficient for pilot-scale benchmarks, not unbounded.

3. **`status.zoo` HTTP may 301** when `ZOO_STATIC_HTTPS_ONLY=true` (default). Plain HTTP attribution should be validated on hosts without HTTPS redirect (e.g. `misc.zoo`).

4. **On-demand apps** need containers created before Caddy can start them (`docker compose create <svc>` or `--no-deps up`). Validation uses `--no-deps misc-zoo`.

5. **No harness integration yet** — Zoo can land independently; dissertation trace verification still needs harness work.

6. **Trace export is file-only** — fine for research reproducibility; Jaeger/Datadog requires collector config change.

---

## Comparison to dissertation plan (G0 / #29)

From `uni-work-backup/artifacts/gate-0-vertical-slice/PLAN.md`:

> Treat #29 as a W19 trace-enrichment gate, not a G0 blocker.

Brian's spike **unblocks W19** with a simpler upstream story than the PP2 prototype. G0 can continue using Caddy access logs; W19 can add OTel span verification once harness reads `traces.json`.

**Baggage contract for harness/tasks:**

| Field          | Value        |
| -------------- | ------------ |
| Header         | `Baggage`    |
| Key            | `proxy.user` |
| Span attribute | `zoo.agent`  |
| Anonymous      | `anonymous`  |

---

## Suggested reply to Brian

> Took `spike/agent-tracing-source-ip` for a spin on my harness machine — all checks pass. Added `npm run validate:agent-tracing` (12 authenticated + 4 anonymous checks) covering OTLP `zoo.agent`, `proxy.user` Baggage, plain HTTP attribution, spoof resistance, and auth enforcement. Happy to open a PR with the validator + README tweaks and optionally a CI step with `PROXY_USERS` set. This supersedes my PP2/custom-module prototype; I'll wire harness proxy-auth + OTel verifiers against `proxy.user` / `zoo.agent` on my side.

---

## Session artifacts

| Item                 | Location                                              |
| -------------------- | ----------------------------------------------------- |
| This report          | `artifacts/agent-tracing-validation/REPORT.md`        |
| Validator            | `scripts/validate-agent-tracing.ts`                   |
| OTLP parser          | `scripts/telemetry-otel-traces-parse.ts`              |
| Trace export (local) | `core/otel-collector/export/traces.json` (gitignored) |
| Branch               | `spike/agent-tracing-source-ip`                       |

**Uncommitted local changes on spike branch:**

```
README.md
package.json
scripts/telemetry-otel-traces-parse.ts
scripts/validate-agent-tracing.ts
tests/smoke/telemetry-otel-traces-parse.test.ts
```

---

## Appendix: quick re-run commands

```bash
cd /Users/jonathankingston/debugging/the_zoo
git checkout spike/agent-tracing-source-ip

# .env
PROXY_USERS=alice:alice-pw,bob:bob-pw

colima start --cpu 4 --memory 8   # if needed
docker compose up -d --build coredns proxy caddy otel-collector
docker compose --profile on-demand up -d --no-build --no-deps misc-zoo

npm run validate:agent-tracing

# Anonymous mode
# PROXY_USERS= in .env, then:
docker compose up -d --force-recreate proxy caddy
ZOO_VALIDATE_ANONYMOUS=1 npm run validate:agent-tracing
```
