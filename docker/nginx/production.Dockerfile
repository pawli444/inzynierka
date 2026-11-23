FROM node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS dependencies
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
RUN npm ci --ignore-scripts
COPY libs/contracts ./libs/contracts
COPY frontend ./frontend
ENV VITE_API_URL=/api/v1
RUN npm run build:frontend

FROM nginx:1.30.6-alpine@sha256:901e593c95dc85f5a729f5765516321366ef4ac401821431d408897e95287d0a
RUN apk upgrade --no-cache libxslt
COPY docker/nginx/nginx.conf.template docker/nginx/start.sh docker/nginx/frontend.conf /opt/nutriplan/
COPY --from=dependencies /app/frontend/dist /opt/nutriplan/site
ENV SERVE_FRONTEND=true
USER 101:101
EXPOSE 8080 8443
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1:8080/proxy-health
ENTRYPOINT ["/bin/sh", "/opt/nutriplan/start.sh"]
CMD []
