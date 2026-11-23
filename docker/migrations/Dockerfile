FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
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
# Cache the migration engine during the build, before switching to readonly runtime.
RUN npm ci --ignore-scripts
RUN node node_modules/prisma/build/index.js --version \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --chown=node:node libs ./libs
COPY --chown=node:node services ./services
COPY --chown=node:node scripts/migrate-production.ts ./scripts/migrate-production.ts
USER node
ENV NODE_ENV=production
CMD ["node", "--import", "tsx", "scripts/migrate-production.ts"]
