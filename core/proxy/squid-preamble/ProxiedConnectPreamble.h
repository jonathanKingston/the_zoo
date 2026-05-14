#ifndef SQUID_SRC_PROXIED_CONNECT_PREAMBLE_H
#define SQUID_SRC_PROXIED_CONNECT_PREAMBLE_H

#if USE_AUTH

#include "HttpRequest.h"
#include "comm/forward.h"
#include "ip/forward.h"

class MemBuf;

/**
 * Optionally prepend HAProxy PROXY protocol v2 to the first-hop TCP payload for
 * an authenticated CONNECT tunnel to a directly connected origin (no cache_peer).
 * When enabled, emits PP2_TYPE_UNIQUE_ID (TLV type 0x05; HAProxy “unique identifier” extension)
 * carrying a unique-ID octet blob for this connection. Squid derives it from basic-auth credentials
 * (username); callers should satisfy uniqueness expectations upstream.
 */
bool ProxiedConnectShouldEmitProxyV2Preamble(const HttpRequest::Pointer &, const Comm::ConnectionPointer &);
bool ProxiedConnectBuildProxyV2Preamble(const HttpRequest::Pointer &, const Ip::Address &upstreamTcpRemoteAddr, MemBuf &out);

#endif /* USE_AUTH */

#endif /* SQUID_SRC_PROXIED_CONNECT_PREAMBLE_H */
