package gateway

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"time"

	identityv1 "github.com/Rahmannugar/incident-system/packages/contracts/gen/go/incident/identity/v1"
	inventoryv1 "github.com/Rahmannugar/incident-system/packages/contracts/gen/go/incident/inventory/v1"
	orderv1 "github.com/Rahmannugar/incident-system/packages/contracts/gen/go/incident/order/v1"
	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

var orderSKU = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

type orderInput struct {
	SKU      string `json:"sku"`
	Quantity int32  `json:"quantity"`
}

type orderResponse struct {
	ID        string    `json:"id"`
	SKU       string    `json:"sku"`
	Quantity  int32     `json:"quantity"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"created_at"`
}

func (a *API) createOrder(w http.ResponseWriter, r *http.Request) {
	if !bearerAuthorization(w, r) {
		return
	}
	var input orderInput
	if !decodeJSON(w, r, &input, "Expected a SKU and integer quantity JSON object") {
		return
	}
	ctx, cancel := a.callContext(r)
	defer cancel()
	auth, err := a.client.GetSession(ctx, &identityv1.GetSessionRequest{Token: strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")})
	if err != nil {
		a.rpcFailure(w, r, "auth.session", err)
		return
	}
	if _, ok := asUser(auth.GetUser()); !ok {
		reject(w, 502, "invalid_upstream_response", "Identity returned an invalid response")
		return
	}
	if !orderSKU.MatchString(input.SKU) || input.Quantity < 1 || input.Quantity > 1000 {
		reject(w, 400, "invalid_request", "Expected a valid SKU and quantity between 1 and 1000")
		return
	}
	id := uuid.NewString()
	// Reserve before persistence so rejected stock never creates an unusable order.
	reserved, err := a.inventory.Reserve(a.inventoryContext(ctx), &inventoryv1.ReserveRequest{OrderId: id, Sku: input.SKU, Quantity: input.Quantity})
	if err != nil {
		a.rpcFailure(w, r, "inventory.reserve", err)
		return
	}
	hold := reserved.GetReservation()
	if hold == nil || hold.OrderId != id || hold.Sku != input.SKU || hold.Quantity != input.Quantity || hold.State != "held" || hold.ExpiresAtUnixMs <= time.Now().UnixMilli() {
		a.releaseCreationHold(ctx, id, input.SKU)
		reject(w, 502, "invalid_upstream_response", "Inventory returned an invalid reservation")
		return
	}
	w.Header().Set("Location", "/orders/"+id)
	// Only the bearer credential crosses the boundary; Order derives ownership through Identity.
	ctx = metadata.AppendToOutgoingContext(ctx, "authorization", r.Header.Get("Authorization"))
	result, err := a.orders.CreateOrder(ctx, &orderv1.CreateOrderRequest{Id: id, Sku: input.SKU, Quantity: input.Quantity})
	if err != nil {
		switch status.Code(err) {
		case codes.InvalidArgument, codes.Unauthenticated, codes.PermissionDenied, codes.FailedPrecondition:
			a.releaseCreationHold(ctx, id, input.SKU)
		default:
			// A lost commit response must not release stock belonging to a saved order.
			read, stop := context.WithTimeout(context.WithoutCancel(ctx), a.timeout)
			owned, readErr := a.orders.GetOrder(read, &orderv1.GetOrderRequest{Id: id})
			stop()
			if readErr == nil && matchesCreatedOrder(owned.GetOrder(), id, input) {
				writeOrder(w, owned.Order, http.StatusCreated)
				return
			}
			// Unconfirmed holds expire through Inventory TTL; do not guess whether commit occurred.
		}
		a.rpcFailure(w, r, "order.create", err)
		return
	}
	if !matchesCreatedOrder(result.GetOrder(), id, input) {
		reject(w, 502, "invalid_upstream_response", "Order returned an invalid response")
		return
	}
	writeOrder(w, result.GetOrder(), http.StatusCreated)
}

func matchesCreatedOrder(order *orderv1.Order, id string, input orderInput) bool {
	return order != nil && order.Id == id && order.Sku == input.SKU && order.Quantity == input.Quantity && order.Status == "pending" && order.CreatedAtUnix > 0
}

func (a *API) releaseCreationHold(ctx context.Context, id, sku string) {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), a.timeout)
	defer cancel()
	if _, err := a.inventory.Release(a.inventoryContext(cleanup), &inventoryv1.ReleaseRequest{OrderId: id, Sku: sku}); err != nil {
		a.logger.WarnContext(cleanup, "order.reservation_cleanup_pending", "message", "Order creation hold could not be released; Inventory TTL bounds its lifetime", "service", "gateway", "order_id", id, "sku", sku, "error_type", "upstream", "code", status.Code(err).String())
	}
}

func (a *API) getOrder(w http.ResponseWriter, r *http.Request) {
	if !bearerAuthorization(w, r) {
		return
	}
	ctx, cancel := a.callContext(r)
	defer cancel()
	ctx = metadata.AppendToOutgoingContext(ctx, "authorization", r.Header.Get("Authorization"))
	result, err := a.orders.GetOrder(ctx, &orderv1.GetOrderRequest{Id: r.PathValue("id")})
	if err != nil {
		a.rpcFailure(w, r, "order.get", err)
		return
	}
	writeOrder(w, result.GetOrder(), http.StatusOK)
}

func writeOrder(w http.ResponseWriter, input *orderv1.Order, code int) {
	if input == nil || input.Id == "" || input.Sku == "" || input.Quantity < 1 || (input.Status != "pending" && input.Status != "confirmed" && input.Status != "failed" && input.Status != "refunded") || input.CreatedAtUnix <= 0 {
		reject(w, 502, "invalid_upstream_response", "Order returned an invalid response")
		return
	}
	write(w, code, orderResponse{ID: input.Id, SKU: input.Sku, Quantity: input.Quantity, Status: input.Status, CreatedAt: time.Unix(input.CreatedAtUnix, 0).UTC()})
}
