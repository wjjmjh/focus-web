FROM golang:1.23-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY *.go ./
# go.sum is committed: the build verifies pinned modules instead of
# resolving whatever is latest at image-build time.
RUN go mod download && CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w" -o /focus-server .

FROM alpine:3.20
RUN adduser -D -H app
USER app
COPY --from=build /focus-server /usr/local/bin/focus-server
EXPOSE 3001
CMD ["focus-server"]
