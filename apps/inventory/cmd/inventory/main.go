package main

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"flag"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/Rahmannugar/incident-system/apps/inventory/internal/config"
	"github.com/Rahmannugar/incident-system/apps/inventory/internal/inventory"
	inventoryv1 "github.com/Rahmannugar/incident-system/packages/contracts/gen/go/incident/inventory/v1"
	"github.com/Rahmannugar/incident-system/packages/telemetry"
	"github.com/redis/go-redis/v9"
	"google.golang.org/grpc"
)

type commandFailure struct {
	operation string
	code      string
	message   string
}

func (e *commandFailure) Error() string { return e.message }

// Classify dependency failures without putting Redis addresses or raw replies in logs.
func stockFailure(operation string, err error) error {
	failure := &commandFailure{operation: "inventory." + operation, code: "inventory_operation_failed", message: "Inventory stock operation failed"}
	var dns *net.DNSError
	var network *net.OpError
	var certificate x509.UnknownAuthorityError
	var hostname x509.HostnameError
	var invalidCertificate x509.CertificateInvalidError
	var reply redis.Error
	switch {
	case errors.As(err, &dns):
		failure.code, failure.message = "redis_dns_failed", "Inventory Redis hostname lookup failed"
	case errors.Is(err, context.DeadlineExceeded):
		failure.code, failure.message = "redis_timeout", "Inventory Redis operation exceeded its deadline"
	case errors.As(err, &certificate), errors.As(err, &hostname), errors.As(err, &invalidCertificate):
		failure.code, failure.message = "redis_tls_failed", "Inventory Redis certificate verification failed"
	case errors.As(err, &network):
		failure.code, failure.message = "redis_network_failed", "Inventory Redis connection failed"
		if network.Timeout() {
			failure.code, failure.message = "redis_timeout", "Inventory Redis connection timed out"
		}
	case errors.As(err, &reply):
		failure.code, failure.message = "redis_command_rejected", "Inventory Redis rejected the stock command"
		if strings.HasPrefix(reply.Error(), "NOAUTH") || strings.HasPrefix(reply.Error(), "WRONGPASS") {
			failure.code, failure.message = "redis_auth_failed", "Inventory Redis authentication failed"
		}
	}
	return failure
}

func run(logger *slog.Logger) error {
	shutdown, telemetryErr := telemetry.Init("inventory", logger)
	if telemetryErr != nil {
		return &commandFailure{operation: "telemetry.init", code: "telemetry_configuration_failed", message: telemetryErr.Error()}
	}
	defer shutdown()
	cfg, err := config.Load()
	if err != nil {
		return &commandFailure{operation: "config.load", code: "inventory_configuration_failed", message: err.Error()}
	}
	client := redis.NewClient(cfg.Redis)
	defer client.Close()
	store := inventory.NewStore(client, cfg.Prefix, cfg.HoldTTL)
	if len(os.Args) > 1 {
		op := os.Args[1]
		if op != "seed" && op != "reset" {
			return errors.New("expected seed or reset command")
		}
		flags := flag.NewFlagSet(op, flag.ContinueOnError)
		sku := flags.String("sku", "demo-item", "Inventory SKU")
		stock := flags.Int("stock", 10, "Unsold stock quantity")
		remove := flags.Bool("remove", false, "Remove the SKU during reset")
		if err := flags.Parse(os.Args[2:]); err != nil {
			return err
		}
		if *stock < 0 || *stock > 1000000 {
			return errors.New("stock must be between 0 and 1000000")
		}
		ctx, cancel := context.WithTimeout(context.Background(), cfg.RPCTimeout)
		defer cancel()
		if *remove {
			if op != "reset" {
				return errors.New("remove is only valid during reset")
			}
			op = "remove"
		}
		result, err := store.Execute(ctx, op, *sku, "", 0, int32(*stock))
		if err != nil {
			return stockFailure(op, err)
		}
		return json.NewEncoder(os.Stdout).Encode(result)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	startup, cancel := context.WithTimeout(ctx, cfg.RPCTimeout)
	err = store.Health(startup)
	cancel()
	if err != nil {
		return errors.New("Inventory Redis is unavailable")
	}
	implementation := inventory.NewServer(store, cfg.ServiceToken, cfg.RPCTimeout, logger)
	server := grpc.NewServer(grpc.ChainUnaryInterceptor(telemetry.ServerInterceptor, implementation.Intercept), grpc.MaxRecvMsgSize(4096), grpc.MaxHeaderListSize(8192), grpc.MaxConcurrentStreams(64))
	inventoryv1.RegisterInventoryServiceServer(server, implementation)
	listener, err := net.Listen("tcp", cfg.Address)
	if err != nil {
		return errors.New("bind Inventory listener")
	}
	stopped := make(chan error, 1)
	go func() { stopped <- server.Serve(listener) }()
	logger.Info("inventory.started", "service", "inventory", "address", listener.Addr().String())
	select {
	case err := <-stopped:
		if err != nil && !errors.Is(err, grpc.ErrServerStopped) {
			return errors.New("Inventory listener failed")
		}
		return nil
	case <-ctx.Done():
	}
	done := make(chan struct{})
	go func() { server.GracefulStop(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		server.Stop()
		<-done
	}
	logger.Info("inventory.stopped", "service", "inventory")
	return nil
}
func main() {
	logger := slog.New(telemetry.Handler{Inner: slog.NewJSONHandler(os.Stdout, nil)})
	if err := run(logger); err != nil {
		fields := []any{"service", "inventory"}
		var failure *commandFailure
		if errors.As(err, &failure) {
			fields = append(fields, "operation", failure.operation, "error_code", failure.code, "error_message", failure.message)
		} else {
			fields = append(fields, "error_code", "inventory_start_failed", "error_message", "Inventory could not start")
		}
		logger.Error("inventory.failed", fields...)
		os.Exit(1)
	}
}
