FROM nginx:1.30.6-alpine@sha256:901e593c95dc85f5a729f5765516321366ef4ac401821431d408897e95287d0a
RUN apk upgrade --no-cache libxslt
COPY nginx.conf.template start.sh /opt/nutriplan/
USER 101:101
ENTRYPOINT ["/bin/sh", "/opt/nutriplan/start.sh"]
CMD []
