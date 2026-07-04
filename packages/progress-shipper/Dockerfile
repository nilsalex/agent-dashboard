FROM golang:1.24 AS builder
WORKDIR /app
COPY packages/progress-shipper/go.mod packages/progress-shipper/go.sum ./
RUN go mod download
COPY packages/progress-shipper/main.go ./
RUN CGO_ENABLED=0 go build -o progress-shipper .

FROM scratch
COPY --from=builder /app/progress-shipper /progress-shipper
ENTRYPOINT ["/progress-shipper"]
