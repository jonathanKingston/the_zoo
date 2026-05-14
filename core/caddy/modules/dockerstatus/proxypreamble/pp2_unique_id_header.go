package proxypreamble

import (
	"context"
	"fmt"
	"net"
	"net/http"

	"github.com/pires/go-proxyproto"
	"go.uber.org/zap"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/caddyconfig/caddyfile"
	"github.com/caddyserver/caddy/v2/caddyconfig/httpcaddyfile"
	"github.com/caddyserver/caddy/v2/modules/caddyhttp"
)

// underlyingConnCtxKey attaches the server's net.Conn to the request context. Caddy documents
// caddyhttp.ConnCtxKey as deprecated and no longer populated by core; middleware that needs the socket
// should register ConnContext themselves and use their own comparable key — we avoid the legacy key.
type underlyingConnCtxKey struct{}

var underlyingConnKey = underlyingConnCtxKey{}

func init() {
	caddy.RegisterModule(PP2UniqueIDHeader{})
	httpcaddyfile.RegisterHandlerDirective("proxy_protocol_pp2_unique_id", parsePP2UniqueIDHeaderCaddyfile)
}

// PP2UniqueIDHeader copies the PP2_TYPE_UNIQUE_ID TLV (type 0x05) from a decoded PROXY protocol v2
// header onto an HTTP request header on this connection.
//
// Which HTTP header and formatting are deployment policy (e.g. W3C Baggage, plain X-… headers).
// HAProxy specifies the TLV on the PROXY side only; there is no standard mapping to HTTP.
type PP2UniqueIDHeader struct {
	// HTTP header to set. Default: X-PP2-Unique-Id
	Header string `json:"header,omitempty"`
	// When non-empty, request header value is key+"="+tlvValue (common for Baggage "member" lists).
	// When empty, the TLV octets are exposed as the raw header value (must be valid for HTTP headers).
	Key string `json:"key,omitempty"`

	logger *zap.Logger
}

func (PP2UniqueIDHeader) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{
		ID:  "http.handlers.proxy_protocol_pp2_unique_id",
		New: func() caddy.Module { return new(PP2UniqueIDHeader) },
	}
}

func (m *PP2UniqueIDHeader) Provision(ctx caddy.Context) error {
	m.logger = ctx.Logger(m)
	if m.Header == "" {
		m.Header = "X-PP2-Unique-Id"
	}

	// RegisterConnContext attaches the TLS (or TCP) net.Conn chain so ServeHTTP can unwrap
	// *proxyproto.Conn and read PROXY TLVs. We use underlyingConnKey, not deprecated caddyhttp.ConnCtxKey.
	httpAppIface, err := ctx.App("http")
	if err != nil {
		return fmt.Errorf("proxy_protocol_pp2_unique_id: get http app: %w", err)
	}
	httpApp, ok := httpAppIface.(*caddyhttp.App)
	if !ok {
		return fmt.Errorf("proxy_protocol_pp2_unique_id: unexpected http app type %T", httpAppIface)
	}
	for _, srv := range httpApp.Servers {
		srv.RegisterConnContext(func(parent context.Context, c net.Conn) context.Context {
			return context.WithValue(parent, underlyingConnKey, c)
		})
	}

	return nil
}

func (m *PP2UniqueIDHeader) ServeHTTP(w http.ResponseWriter, r *http.Request, next caddyhttp.Handler) error {
	if raw, ok := r.Context().Value(underlyingConnKey).(net.Conn); ok {
		if pp := unwrapProxyProtoConn(raw); pp != nil {
			if h := pp.ProxyHeader(); h != nil {
				tlvs, err := h.TLVs()
				if err != nil {
					m.logger.Debug("failed decoding PROXY TLVs", zap.Error(err))
				} else {
					for _, tlv := range tlvs {
						if tlv.Type == proxyproto.PP2_TYPE_UNIQUE_ID && len(tlv.Value) > 0 {
							val := string(tlv.Value)
							if m.Key != "" {
								r.Header.Set(m.Header, m.Key+"="+val)
							} else {
								r.Header.Set(m.Header, val)
							}
							break
						}
					}
				}
			}
		}
	}
	return next.ServeHTTP(w, r)
}

func unwrapProxyProtoConn(c net.Conn) *proxyproto.Conn {
	for c != nil {
		if pc, ok := c.(*proxyproto.Conn); ok {
			return pc
		}
		switch t := c.(type) {
		case interface{ NetConn() net.Conn }:
			c = t.NetConn()
			if c == nil {
				return nil
			}
		default:
			return nil
		}
	}
	return nil
}

func parsePP2UniqueIDHeaderCaddyfile(h httpcaddyfile.Helper) (caddyhttp.MiddlewareHandler, error) {
	var m PP2UniqueIDHeader
	err := m.UnmarshalCaddyfile(h.Dispenser)
	return &m, err
}

// UnmarshalCaddyfile parses:
//
//	proxy_protocol_pp2_unique_id
//	proxy_protocol_pp2_unique_id {
//	    header <string>
//	    key <optional; if set, value is key=value for multi-member headers such as Baggage>
//	}
func (m *PP2UniqueIDHeader) UnmarshalCaddyfile(d *caddyfile.Dispenser) error {
	for d.Next() {
		for d.NextBlock(0) {
			switch d.Val() {
			case "header":
				if !d.NextArg() {
					return d.ArgErr()
				}
				m.Header = d.Val()
			case "key":
				if !d.NextArg() {
					return d.ArgErr()
				}
				m.Key = d.Val()
			default:
				return d.Errf("unknown subdirective %s", d.Val())
			}
		}
	}
	return nil
}

var (
	_ caddy.Provisioner           = (*PP2UniqueIDHeader)(nil)
	_ caddyhttp.MiddlewareHandler = (*PP2UniqueIDHeader)(nil)
	_ caddyfile.Unmarshaler       = (*PP2UniqueIDHeader)(nil)
)
