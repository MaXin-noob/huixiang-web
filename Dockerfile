# 一键镜像：node 编前端 → JDK 编后端 → JRE 只跑。
# 构建上下文是仓库根目录（huixiang-web/）：
#
#   docker build -t huixiang-web .
#   docker run -d -p 127.0.0.1:8080:8080 -e ACCESS_TOKEN=... -e ALLOWED_ORIGINS=https://你的域名 huixiang-web

FROM node:22-alpine AS client
WORKDIR /c
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client ./
RUN npm run build

# 网关是独立构建（gateway/settings.gradle.kts），只要有 gradle wrapper 和 tsproto 源码，不需要 Android SDK。
FROM eclipse-temurin:21-jdk AS gateway
WORKDIR /src
COPY gradle ./gradle
COPY gradlew ./
COPY tsproto ./tsproto
COPY gateway ./gateway
RUN chmod +x /src/gradlew \
 && cd /src/gateway \
 && /src/gradlew installDist --no-daemon --console=plain

FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=gateway /src/gateway/build/install/webgateway/ ./
COPY --from=client /c/dist ./static

ENV PORT=8080
# 容器内必须监听所有接口，否则 -p 映射不进来；对外仍然只绑 127.0.0.1
ENV HOST=0.0.0.0
ENV WEB_DIST=/app/static
ENV LOG_LEVEL=INFO

EXPOSE 8080
# 健康检查：连本机 /ws 走一遍鉴权握手（收到 {"t":"ready"} 才算健康）。
# 纯端口探活会被「进程没崩但会话卡死」的假死状态骗过，这里用真实业务链路判断。
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD ["java", "-cp", "/app/lib/*", "web.HealthCheckKt"]

ENTRYPOINT ["/app/bin/webgateway"]
