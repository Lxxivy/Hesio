# Runtime image for the Hesio web client and API reverse proxy.
# Build the static assets on the host first: pnpm run build
FROM nginx:1.30.6-alpine3.24

LABEL org.opencontainers.image.title="Hesio Web" \
      org.opencontainers.image.version="1.0.0" \
      org.opencontainers.image.description="Hesio collaboration platform web client"

COPY nginx.docker.conf /etc/nginx/conf.d/default.conf
COPY dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=6 \
    CMD wget -q --spider http://127.0.0.1/ || exit 1

STOPSIGNAL SIGQUIT
