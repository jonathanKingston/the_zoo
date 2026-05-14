#include "squid.h"
#include "ProxiedConnectPreamble.h"

#if USE_AUTH

#include <arpa/inet.h>
#include <cstring>

#include "auth/User.h"
#include "auth/UserRequest.h"
#include "comm/Connection.h"
#include "MemBuf.h"

/// PP2_TYPE_UNIQUE_ID value ceiling (bytes); HAProxy-compatible bound for TLV 0x05 payload size.
constexpr uint16_t ProxyProtoV2MaxUniqueLen = 128;
constexpr uint16_t ProxyProtoV2Ipv4TcpAddressesLength = 12;
constexpr uint16_t ProxyProtoV2Ipv6TcpAddressesLength = 36;

bool
ProxiedConnectShouldEmitProxyV2Preamble(const HttpRequest::Pointer &request, const Comm::ConnectionPointer &serverConn)
{
    Must(serverConn);
    if (serverConn->getPeer())
        return false;
    if (!request || !request->auth_user_request)
        return false;
    if (!request->auth_user_request->authenticated())
        return false;
    Must(request->auth_user_request->_auth_user);
    const char *const name = request->auth_user_request->_auth_user->username();
    return name && *name;
}

bool
ProxiedConnectBuildProxyV2Preamble(const HttpRequest::Pointer &request, const Ip::Address &upstreamTcpRemoteAddr,
                                   MemBuf &out)
{
    if (!request)
        return false;

    const Ip::Address &clientAddr = request->client_addr;

    if (clientAddr.isNoAddr() || upstreamTcpRemoteAddr.isNoAddr())
        return false;

    Must(request->auth_user_request);
    Must(request->auth_user_request->_auth_user);

    const size_t uidLenRaw = strlen(request->auth_user_request->_auth_user->username());
    if (!uidLenRaw || uidLenRaw > ProxyProtoV2MaxUniqueLen)
        return false;

    const auto uidLen = static_cast<uint16_t>(uidLenRaw);

    // IPv4 framing when both endpoints are IPv4; otherwise IPv6 (::ffff:a.b.c.d for v4-mapped).
    const bool ipv4Endpoints = clientAddr.isIPv4() && upstreamTcpRemoteAddr.isIPv4();
    unsigned char addressFamilyTransport = 0;
    uint16_t addrBlockLen = 0;
    struct in_addr clientIn4 {};
    struct in_addr remoteIn4 {};
    struct in6_addr clientIn6 {};
    struct in6_addr remoteIn6 {};

    if (ipv4Endpoints) {
        if (!clientAddr.getInAddr(clientIn4) || !upstreamTcpRemoteAddr.getInAddr(remoteIn4))
            return false;
        addrBlockLen = ProxyProtoV2Ipv4TcpAddressesLength;
        addressFamilyTransport = static_cast<unsigned char>((1u << 4u) | 1u); // TCP over IPv4
    } else {
        clientAddr.getInAddr(clientIn6);
        upstreamTcpRemoteAddr.getInAddr(remoteIn6);
        addrBlockLen = ProxyProtoV2Ipv6TcpAddressesLength;
        addressFamilyTransport = static_cast<unsigned char>((2u << 4u) | 1u); // TCP over IPv6
    }

    if (addrBlockLen + 3ULL + uidLen > 0xffffU)
        return false;
    const auto payloadLen = static_cast<uint16_t>(addrBlockLen + 3 + uidLen);

    out.init();
    static constexpr unsigned char SigV2[12] = {
        0x0D, 0x0A, 0x0D, 0x0A,
        0x00, 0x0D, 0x0A, 0x51, 0x55, 0x49, 0x54, 0x0A,
    };

    constexpr auto ProtoVerCmd = static_cast<unsigned char>((2u << 4u) | 1u); // PROXY v2 PROXY command

    out.append(reinterpret_cast<const char *>(SigV2), sizeof(SigV2));

    char verCmd = static_cast<char>(ProtoVerCmd);
    out.append(&verCmd, 1);

    char famProto = static_cast<char>(addressFamilyTransport);
    out.append(&famProto, 1);

    auto networkLen = static_cast<uint16_t>(payloadLen);
    networkLen = htons(networkLen);
    out.append(reinterpret_cast<const char *>(&networkLen), sizeof(networkLen));

    if (ipv4Endpoints) {
        out.append(reinterpret_cast<const char *>(&clientIn4.s_addr), sizeof(clientIn4.s_addr));
        out.append(reinterpret_cast<const char *>(&remoteIn4.s_addr), sizeof(remoteIn4.s_addr));
    } else {
        out.append(reinterpret_cast<const char *>(&clientIn6), sizeof(clientIn6));
        out.append(reinterpret_cast<const char *>(&remoteIn6), sizeof(remoteIn6));
    }

    unsigned short ports[2] = {};
    ports[0] = htons(clientAddr.port());
    ports[1] = htons(upstreamTcpRemoteAddr.port());
    out.append(reinterpret_cast<const char *>(ports), sizeof(ports));

    constexpr unsigned char uniqueIdTlvType = 0x05; // HAProxy PP2_TYPE_UNIQUE_ID
    out.append(reinterpret_cast<const char *>(&uniqueIdTlvType), sizeof(uniqueIdTlvType));

    const auto tlvLen = htons(uidLen);
    out.append(reinterpret_cast<const char *>(&tlvLen), sizeof(tlvLen));

    out.append(request->auth_user_request->_auth_user->username(), uidLenRaw);
    return true;
}

#endif /* USE_AUTH */
