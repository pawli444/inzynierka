FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/package.json
COPY libs/common/package.json ./libs/common/package.json
COPY libs/contracts/package.json ./libs/contracts/package.json
COPY libs/testing/package.json ./libs/testing/package.json
COPY services/api-gateway/package.json ./services/api-gateway/package.json
COPY services/users-service/package.json ./services/users-service/package.json
COPY services/notifications-service/package.json ./services/notifications-service/package.json
COPY services/menu-service/package.json ./services/menu-service/package.json
COPY services/recommendations-service/package.json ./services/recommendations-service/package.json
COPY services/orders-service/package.json ./services/orders-service/package.json
COPY services/payments-service/package.json ./services/payments-service/package.json
COPY services/delivery-service/package.json ./services/delivery-service/package.json
COPY services/{{SERVICE_DIRECTORY}}/package.json ./services/{{SERVICE_DIRECTORY}}/package.json
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund

COPY tsconfig.json ./tsconfig.json
COPY libs ./libs
COPY services/{{SERVICE_DIRECTORY}} ./services/{{SERVICE_DIRECTORY}}
RUN npm run build --workspace={{SERVICE_PACKAGE}} \
  && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS runtime
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./package.json
COPY --chown=node:node frontend/package.json ./frontend/package.json
COPY --chown=node:node libs ./libs
COPY --chown=node:node services/{{SERVICE_DIRECTORY}}/package.json ./services/{{SERVICE_DIRECTORY}}/package.json
COPY --from=build --chown=node:node /app/services/{{SERVICE_DIRECTORY}}/dist ./services/{{SERVICE_DIRECTORY}}/dist
USER node
EXPOSE {{SERVICE_PORT}}
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:{{SERVICE_PORT}}/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "services/{{SERVICE_DIRECTORY}}/dist/index.js"]
