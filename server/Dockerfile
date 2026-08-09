FROM golang:1.23-alpine AS build
WORKDIR /src
COPY go.mod main.go ./
# Resolves modules and writes go.sum inside the build (no host Go needed).
RUN go mod tidy && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /focus-server .

FROM alpine:3.20
RUN adduser -D -H app
USER app
COPY --from=build /focus-server /usr/local/bin/focus-server
EXPOSE 3001
CMD ["focus-server"]
