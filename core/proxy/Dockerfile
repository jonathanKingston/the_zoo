# Squid forward proxy: optional prepend HAProxy PROXY v2 with PP2_TYPE_UNIQUE_ID (TLV 0x05,
# unique-identifier blob) sourced from CONNECT basic-auth username on direct-origin hops.

ARG SQUID_TAG=SQUID_7_5

FROM ubuntu:noble AS squid-build

ARG SQUID_TAG

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    build-essential \
    pkg-config \
    libtool-bin \
    libltdl-dev \
    automake \
    autoconf \
    autoconf-archive \
    gettext \
    libssl-dev \
    libpam0g-dev \
    libsasl2-dev \
    libxml2-dev \
    libldap2-dev \
    libcppunit-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src

COPY patches/squid-SQUID_7_5-connect-proxy-preamble.patch /patches/

RUN curl -fsSL "https://github.com/squid-cache/squid/archive/refs/tags/${SQUID_TAG}.tar.gz" \
    | tar xz --strip-components=1

COPY squid-preamble/ProxiedConnectPreamble.cc squid-preamble/ProxiedConnectPreamble.h src/

RUN patch -p1 -i /patches/squid-SQUID_7_5-connect-proxy-preamble.patch

RUN ./bootstrap.sh \
    && ./configure \
    --prefix=/usr/local/squid \
    --sysconfdir=/etc/squid \
    --localstatedir=/var/run/squid \
    --with-openssl \
    --disable-arch-native \
    --enable-auth-basic="NCSA" \
    && make -j "$(nproc)" \
    && make install

FROM ubuntu:noble

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    dnsutils \
    iputils-ping \
    apache2-utils \
    openssl \
    libssl3 \
    libxml2 \
    libsasl2-2 \
    libldap-common \
    libltdl7 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=squid-build /usr/local/squid /usr/local/squid
COPY --from=squid-build /etc/squid/mime.conf /etc/squid/mime.conf

RUN useradd --system --no-create-home --shell /usr/sbin/nologin proxy || true \
    && mkdir -p /var/log/squid /var/run/squid/run \
    && chown -R proxy:proxy /var/log/squid /var/run/squid

COPY squid.conf /etc/squid/squid.conf
COPY startup.sh /startup.sh
RUN chmod +x /startup.sh

ENV PATH="/usr/local/squid/sbin:${PATH}"

EXPOSE 3128

ENTRYPOINT ["/startup.sh"]
