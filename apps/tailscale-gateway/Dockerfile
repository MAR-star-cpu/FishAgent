FROM node:24-bookworm-slim AS tailscale-bin
RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=20 update \
    && apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=20 install -y --no-install-recommends ca-certificates
COPY apps/tailscale-gateway/build/download.mjs /tmp/download.mjs
RUN node /tmp/download.mjs \
      https://pkgs.tailscale.com/stable/tailscale_1.104.7_amd64.tgz \
      e56693ff74a64f2591b7e819c280635a100aae1ddfb0ef058fcd052b7cd8d16c /tmp/tailscale.tgz \
    && tar -xzf /tmp/tailscale.tgz -C /tmp \
    && /tmp/tailscale_1.104.7_amd64/tailscale version

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV TZ=Asia/Shanghai
ENV TAILSCALE_GATEWAY_HOST=0.0.0.0
ENV TAILSCALE_GATEWAY_PORT=18090
ENV TAILSCALE_GATEWAY_SOCKS_PORT=18091
ENV TAILSCALE_STATE_ROOT=/var/lib/tailscale-gateway

COPY --from=tailscale-bin /tmp/tailscale_1.104.7_amd64/tailscale /usr/local/bin/tailscale
COPY --from=tailscale-bin /tmp/tailscale_1.104.7_amd64/tailscaled /usr/local/bin/tailscaled
COPY --from=tailscale-bin /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY apps/tailscale-gateway/src ./src

VOLUME ["/var/lib/tailscale-gateway"]
EXPOSE 18090 18091

HEALTHCHECK --interval=10s --timeout=3s --retries=10 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.TAILSCALE_GATEWAY_PORT || 18090) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.mjs"]
