package proxypreamble

import (
	"fmt"
	"net"
	"time"

	"github.com/pires/go-proxyproto"
	"go.uber.org/zap"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/caddyconfig/caddyfile"
)

func init() {
	caddy.RegisterModule(ProxyProtocolV2TLVListener{})
}

// ProxyProtocolV2TLVListener wraps a TCP listener with an HAProxy PROXY protocol v2
// reader via go-proxyproto so TLV extensions (standard types such as PP2_TYPE_UNIQUE_ID, etc.)
// are available alongside addresses and ports—not only proxied tuples.
//
// Addresses in Allow ACCEPT the preamble; other sources default to SKIP (upstream policy).
type ProxyProtocolV2TLVListener struct {
	Allow []string `json:"allow,omitempty"`
	// Timeout for reading the preamble; zero uses upstream go-proxyproto default (~10s).
	Timeout caddy.Duration `json:"timeout,omitempty"`

	policy     proxyproto.PolicyFunc
	hdrTimeout time.Duration
	logger     *zap.Logger
}

func (ProxyProtocolV2TLVListener) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{
		ID:  "caddy.listeners.proxy_protocol_v2_tlv",
		New: func() caddy.Module { return new(ProxyProtocolV2TLVListener) },
	}
}

func (z *ProxyProtocolV2TLVListener) Provision(ctx caddy.Context) error {
	z.logger = ctx.Logger(z)
	pf, err := proxyproto.LaxWhiteListPolicy(z.Allow)
	if err != nil {
		return fmt.Errorf("proxy_protocol_v2_tlv listener: invalid allow subnets: %w", err)
	}
	z.policy = pf
	z.hdrTimeout = time.Duration(z.Timeout)
	return nil
}

// WrapListener implements caddy.ListenerWrapper.
func (z *ProxyProtocolV2TLVListener) WrapListener(l net.Listener) net.Listener {
	if l != nil {
		z.logger.Info("wrapped listener with PROXY protocol v2 (TLV-capable) parser",
			zap.String("listen", l.Addr().String()),
			zap.Strings("allow_subnet", z.Allow))
	}
	return &proxyproto.Listener{
		Listener:          l,
		Policy:            z.policy,
		ReadHeaderTimeout: z.hdrTimeout,
	}
}

// UnmarshalCaddyfile populates:
//
//	proxy_protocol_v2_tlv {
//	    allow <cidr...>
//	    timeout <duration>
//	}
func (z *ProxyProtocolV2TLVListener) UnmarshalCaddyfile(d *caddyfile.Dispenser) error {
	for d.Next() {
		if d.NextArg() {
			return d.ArgErr()
		}
		for d.NextBlock(0) {
			switch d.Val() {
			case "allow":
				z.Allow = append(z.Allow, d.RemainingArgs()...)
			case "timeout":
				if !d.NextArg() {
					return d.ArgErr()
				}
				dur, err := caddy.ParseDuration(d.Val())
				if err != nil {
					return d.Errf("proxy_protocol_v2_tlv: parsing timeout duration: %v", err)
				}
				z.Timeout = caddy.Duration(dur)
			default:
				return d.Errf("unrecognized subdirective %q", d.Val())
			}
		}
	}
	return nil
}

var (
	_ caddy.Provisioner     = (*ProxyProtocolV2TLVListener)(nil)
	_ caddy.Module          = (*ProxyProtocolV2TLVListener)(nil)
	_ caddy.ListenerWrapper = (*ProxyProtocolV2TLVListener)(nil)
	_ caddyfile.Unmarshaler = (*ProxyProtocolV2TLVListener)(nil)
)
