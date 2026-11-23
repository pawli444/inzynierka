FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS node-runtime
# Remove ELF debug/symbol data in a build stage; keep the pinned Node executable.
RUN apk add --no-cache binutils && strip --strip-unneeded /usr/local/bin/node

FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/package.json
COPY libs/common/package.json ./libs/common/package.json
COPY libs/contracts/package.json ./libs/contracts/package.json
COPY libs/testing/package.json ./libs/testing/package.json
COPY services/api-gateway/package.json ./services/api-gateway/package.json
COPY services/users-service/package.json ./services/users-service/package.json
COPY services/menu-service/package.json ./services/menu-service/package.json
COPY services/orders-service/package.json ./services/orders-service/package.json
COPY services/recommendations-service/package.json ./services/recommendations-service/package.json
COPY services/payments-service/package.json ./services/payments-service/package.json
COPY services/notifications-service/package.json ./services/notifications-service/package.json
COPY services/delivery-service/package.json ./services/delivery-service/package.json

FROM manifests AS production-dependencies
RUN npm ci --ignore-scripts --omit=dev --legacy-peer-deps --no-fund --no-audit --workspace=@nutriplan/recommendations-service --include-workspace-root=false
COPY docker/runtime/trim-dependencies.ts /tmp/trim-dependencies.ts
RUN node /tmp/trim-dependencies.ts

FROM manifests AS dependencies
RUN npm ci --ignore-scripts
COPY services/recommendations-service/prisma ./services/recommendations-service/prisma
COPY services/recommendations-service/prisma.config.ts ./services/recommendations-service/prisma.config.ts
RUN npm run db:generate --workspace=@nutriplan/recommendations-service

FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS runtime
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=node-runtime /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/
COPY --from=node-runtime /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN addgroup -g 1000 node && adduser -D -u 1000 -G node node
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./package.json
COPY --chown=node:node libs/common/package.json ./libs/common/package.json
COPY --chown=node:node libs/common/src ./libs/common/src
COPY --chown=node:node docs/openapi ./docs/openapi
COPY --chown=node:node libs/contracts/package.json ./libs/contracts/package.json
COPY --chown=node:node libs/contracts/src ./libs/contracts/src
COPY --chown=node:node services/recommendations-service/package.json ./services/recommendations-service/package.json
COPY --chown=node:node services/recommendations-service/src ./services/recommendations-service/src
COPY --from=dependencies --chown=node:node /app/services/recommendations-service/src/generated ./services/recommendations-service/src/generated
COPY --chown=node:node services/recommendations-service/prisma ./services/recommendations-service/prisma
COPY --chown=node:node services/recommendations-service/prisma.config.ts ./services/recommendations-service/prisma.config.ts
USER node
EXPOSE 3004
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3004/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["./node_modules/.bin/tsx", "services/recommendations-service/src/server.ts"]
