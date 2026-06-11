.PHONY: build install test fmt vet clean

VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo 0.0.1-dev)
LDFLAGS := -X github.com/eloquentanalytics/eloquent-pool/internal/cli.Version=$(VERSION)
BIN     := bin/eloquent-pool

build:
	@mkdir -p bin
	go build -ldflags "$(LDFLAGS)" -o $(BIN) ./cmd/eloquent-pool
	@echo "Built $(BIN) (version: $(VERSION))"

install: build
	install -m 0755 $(BIN) /usr/local/bin/eloquent-pool

test:
	go test ./...

fmt:
	go fmt ./...

vet:
	go vet ./...

clean:
	rm -rf bin dist
