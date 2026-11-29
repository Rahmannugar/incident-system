package gateway

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	identityv1 "github.com/Rahmannugar/incident-system/packages/contracts/gen/go/incident/identity/v1"
	inventoryv1 "github.com/Rahmannugar/incident-system/packages/contracts/gen/go/incident/inventory/v1"
	orderv1 "github.com/Rahmannugar/incident-system/packages/contracts/gen/go/incident/order/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

type creationIdentity struct {
	identityv1.IdentityServiceClient
	denied bool
}

func (c creationIdentity) GetSession(context.Context, *identityv1.GetSessionRequest, ...grpc.CallOption) (*identityv1.GetSessionResponse, error) {
	if c.denied {
		return nil, status.Error(codes.Unauthenticated, "Invalid session")
	}
	return &identityv1.GetSessionResponse{User: &identityv1.User{Id: "5b74d96e-43da-4780-b19f-e978049441a8", Email: "customer@example.test"}}, nil
}

type creationInventory struct {
	inventoryv1.InventoryServiceClient
	t            *testing.T
	denied, held bool
	id           string
}

func (c *creationInventory) Reserve(ctx context.Context, r *inventoryv1.ReserveRequest, _ ...grpc.CallOption) (*inventoryv1.ReserveResponse, error) {
	md, _ := metadata.FromOutgoingContext(ctx)
	if len(md.Get("authorization")) != 0 || len(md.Get("x-service-token")) != 1 || md.Get("x-service-token")[0] != "inventory-credential" {
		c.t.Fatal("Inventory must receive only its service credential")
	}
	if c.denied {
		return nil, status.Error(codes.Aborted, "Insufficient stock")
	}
	c.id = r.OrderId
	c.held = true
	return &inventoryv1.ReserveResponse{Reservation: &inventoryv1.Reservation{OrderId: r.OrderId, Sku: r.Sku, Quantity: r.Quantity, State: "held", ExpiresAtUnixMs: time.Now().Add(time.Minute).UnixMilli()}}, nil
}
func (c *creationInventory) Release(_ context.Context, r *inventoryv1.ReleaseRequest, _ ...grpc.CallOption) (*inventoryv1.ReleaseResponse, error) {
	if r.OrderId != c.id {
		c.t.Fatal("Cleanup released a different hold")
	}
	c.held = false
	return &inventoryv1.ReleaseResponse{}, nil
}

type creationOrders struct {
	orderv1.OrderServiceClient
	t         *testing.T
	inventory *creationInventory
	mode      string
	saved     *orderv1.Order
	called    bool
}

func (c *creationOrders) CreateOrder(_ context.Context, r *orderv1.CreateOrderRequest, _ ...grpc.CallOption) (*orderv1.CreateOrderResponse, error) {
	c.called = true
	if !c.inventory.held || r.Id != c.inventory.id {
		c.t.Fatal("Order persisted without its matching hold")
	}
	if c.mode == "rejected" {
		return nil, status.Error(codes.Unauthenticated, "Session expired")
	}
	if c.mode == "unknown" {
		return nil, status.Error(codes.DeadlineExceeded, "Outcome unknown")
	}
	c.saved = &orderv1.Order{Id: r.Id, Sku: r.Sku, Quantity: r.Quantity, Status: "pending", CreatedAtUnix: time.Now().Unix()}
	if c.mode == "ack_lost" {
		return nil, status.Error(codes.Unavailable, "Response lost after commit")
	}
	return &orderv1.CreateOrderResponse{Order: c.saved}, nil
}
func (c *creationOrders) GetOrder(_ context.Context, r *orderv1.GetOrderRequest, _ ...grpc.CallOption) (*orderv1.GetOrderResponse, error) {
	if c.saved == nil {
		return nil, status.Error(codes.NotFound, "Not found")
	}
	if r.Id != c.saved.Id {
		c.t.Fatal("Recovery queried a different order")
	}
	return &orderv1.GetOrderResponse{Order: c.saved}, nil
}

func TestCreateOrderReservationBoundary(t *testing.T) {
	for _, tc := range []struct {
		name, mode                 string
		deniedSession, deniedStock bool
		status                     int
		held, created              bool
	}{
		{name: "created with a hold", status: 201, held: true, created: true},
		{name: "sold out persists no order", deniedStock: true, status: 409},
		{name: "unauthorized does not reserve", deniedSession: true, status: 401},
		{name: "definite rejection releases hold", mode: "rejected", status: 401, created: true},
		{name: "lost commit acknowledgement recovers order", mode: "ack_lost", status: 201, held: true, created: true},
		{name: "uncertain commit retains TTL hold", mode: "unknown", status: 504, held: true, created: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			inventory := &creationInventory{t: t, denied: tc.deniedStock}
			orders := &creationOrders{t: t, inventory: inventory, mode: tc.mode}
			api := New(creationIdentity{denied: tc.deniedSession}, orders, inventory, "inventory-credential", nil, time.Second, slog.New(slog.NewJSONHandler(io.Discard, nil)), EventConfig{})
			r := httptest.NewRequest("POST", "/orders", strings.NewReader(`{"sku":"shirt","quantity":2}`))
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Authorization", "Bearer "+strings.Repeat("a", 43))
			w := httptest.NewRecorder()
			api.ServeHTTP(w, r)
			if w.Code != tc.status || inventory.held != tc.held || orders.called != tc.created {
				t.Fatalf("status=%d held=%v persisted=%v body=%s", w.Code, inventory.held, orders.called, w.Body.String())
			}
			if tc.status == 201 {
				var result orderResponse
				if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
					t.Fatal(err)
				}
				if result.ID != inventory.id || result.Status != "pending" {
					t.Fatal("Response does not identify the reserved order")
				}
			}
			if inventory.held && w.Header().Get("Location") != "/orders/"+inventory.id {
				t.Fatal("Saved or uncertain creation must identify its order")
			}
		})
	}
}
