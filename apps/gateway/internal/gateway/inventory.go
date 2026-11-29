package gateway

import (
	"context"
	"net/http"
	"time"

	inventoryv1 "github.com/Rahmannugar/incident-system/packages/contracts/gen/go/incident/inventory/v1"
	orderv1 "github.com/Rahmannugar/incident-system/packages/contracts/gen/go/incident/order/v1"
	"google.golang.org/grpc/metadata"
)

type reservationResponse struct {
	OrderID   string    `json:"order_id"`
	SKU       string    `json:"sku"`
	Quantity  int32     `json:"quantity"`
	State     string    `json:"state"`
	ExpiresAt time.Time `json:"expires_at"`
}

func (a *API) getReservation(w http.ResponseWriter, r *http.Request) {
	if !bearerAuthorization(w, r) {
		return
	}
	ctx, cancel := a.callContext(r)
	defer cancel()
	orderContext := metadata.AppendToOutgoingContext(ctx, "authorization", r.Header.Get("Authorization"))
	// Retrieve the owned order first; clients cannot substitute another SKU, quantity or owner.
	owned, err := a.orders.GetOrder(orderContext, &orderv1.GetOrderRequest{Id: r.PathValue("id")})
	if err != nil {
		a.rpcFailure(w, r, "order.reservation", err)
		return
	}
	order := owned.GetOrder()
	if order == nil {
		reject(w, 502, "invalid_upstream_response", "Order returned an invalid response")
		return
	}
	result, err := a.inventory.GetReservation(a.inventoryContext(ctx), &inventoryv1.GetReservationRequest{OrderId: order.Id, Sku: order.Sku})
	reservation := result.GetReservation()
	if err != nil {
		a.rpcFailure(w, r, "inventory.reservation", err)
		return
	}
	if reservation == nil || reservation.OrderId != order.Id || reservation.Sku != order.Sku || reservation.Quantity != order.Quantity || reservation.ExpiresAtUnixMs <= 0 {
		reject(w, 502, "invalid_upstream_response", "Inventory returned an invalid reservation")
		return
	}
	write(w, 200, reservationResponse{OrderID: reservation.OrderId, SKU: reservation.Sku, Quantity: reservation.Quantity, State: reservation.State, ExpiresAt: time.UnixMilli(reservation.ExpiresAtUnixMs).UTC()})
}

func (a *API) inventoryContext(ctx context.Context) context.Context {
	md, _ := metadata.FromOutgoingContext(ctx)
	// Inventory accepts only the service credential, never the customer bearer.
	outgoing := metadata.NewOutgoingContext(ctx, metadata.Pairs("x-service-token", a.inventoryToken))
	if ids := md.Get("x-request-id"); len(ids) == 1 {
		outgoing = metadata.AppendToOutgoingContext(outgoing, "x-request-id", ids[0])
	}
	return outgoing
}
