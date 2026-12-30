# Runtime image for the Hesio API.
# Build the executable JAR on the host first: pnpm run build
FROM eclipse-temurin:21-jre-jammy

LABEL org.opencontainers.image.title="Hesio Server" \
      org.opencontainers.image.version="1.0.0" \
      org.opencontainers.image.description="Hesio collaboration platform API"

ENV TZ=Asia/Shanghai \
    HESIO_FILES_DIR=/opt/hesio/data/files \
    JAVA_OPTS="-XX:MaxRAMPercentage=75.0 -XX:+ExitOnOutOfMemoryError"

RUN groupadd --system --gid 10001 hesio \
    && useradd --system --uid 10001 --gid hesio --home-dir /opt/hesio --shell /usr/sbin/nologin hesio \
    && mkdir -p /opt/hesio/data/files \
    && chown -R hesio:hesio /opt/hesio

COPY --chown=hesio:hesio build/libs/hesio-server-1.0.0.jar /opt/hesio/app.jar

USER hesio
WORKDIR /opt/hesio
EXPOSE 3001
VOLUME ["/opt/hesio/data/files"]

HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=6 \
    CMD curl -fsS http://127.0.0.1:3001/api/health || exit 1

ENTRYPOINT ["/bin/sh", "-c", "exec java $JAVA_OPTS -jar /opt/hesio/app.jar"]
