#!/bin/sh
set -e

# Generate the agent-attribution map from PROXY_USERS ("name:pass,name:pass,...").
# Each user's outgoing IP is 172.20.251.(101 + index), assigned by
# core/proxy/startup.sh using the same ordering, so PROXY_USERS is the single
# source of truth for the roster. Without PROXY_USERS everything maps to
# "anonymous".
#
# The map keys on {remote_host} (the TCP peer = Squid's per-agent
# tcp_outgoing_address), NOT {client_ip}. {client_ip} honours X-Forwarded-For
# when the peer is a trusted_proxy, which would let a client spoof its agent
# identity; {remote_host} is the real connection source and cannot be forged.
{
    echo "# Generated at container start from PROXY_USERS - do not edit"
    echo "map {remote_host} {zoo_agent} {"
    if [ -n "$PROXY_USERS" ]; then
        i=0
        for entry in $(echo "$PROXY_USERS" | tr ',' ' '); do
            user="${entry%%:*}"
            echo "    172.20.251.$((101 + i)) ${user}"
            i=$((i + 1))
        done
    fi
    echo "    default anonymous"
    echo "}"
} > /etc/caddy/zoo-agents.caddy

exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
