FROM golang:1.27.4-alpine3.24@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS gosu
# Keep the same helper version and rebuild its standard library with patched Go.
RUN CGO_ENABLED=0 GOBIN=/out go install github.com/tianon/gosu@1.19

FROM postgres:16-alpine@sha256:81e77a4833487b8132fe4b00bedd39dc3f74b8641e387f19312a48f7de218c2e
COPY --from=gosu /out/gosu /usr/local/bin/gosu
COPY init-multiple-dbs.sh /docker-entrypoint-initdb.d/10-init-multiple-dbs.sh
