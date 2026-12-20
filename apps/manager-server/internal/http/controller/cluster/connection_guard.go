package cluster

import (
	"context"
	"errors"
	"net/http"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/response"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/model"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/cpa"
)

type connectionGuardKey struct{}
type connectionLoader func(context.Context) (model.ManagerCPAConnectionConfig, error)

// WithConnectionGuard marks an instance-scoped write. The Manager handler
// authenticates and decodes the bounded request once before checking the binding.
func WithConnectionGuard(r *http.Request, load connectionLoader) *http.Request {
	if r.URL.Path != "/usage-service/config" || r.Method != http.MethodPut {
		return r
	}
	return r.WithContext(context.WithValue(r.Context(), connectionGuardKey{}, load))
}

func GuardConnectionUpdate(w http.ResponseWriter, r *http.Request, submitted model.ManagerConfig) bool {
	load, ok := r.Context().Value(connectionGuardKey{}).(connectionLoader)
	if !ok {
		return true
	}
	current, err := load(r.Context())
	if err != nil {
		response.Error(w, 500, err)
		return false
	}
	if (submitted.CPAConnection.CPABaseURL != "" && cpa.NormalizeBaseURL(submitted.CPAConnection.CPABaseURL) != current.CPABaseURL) || (submitted.CPAConnection.ManagementKey != "" && submitted.CPAConnection.ManagementKey != current.ManagementKey) {
		response.Error(w, 409, errors.New("change CPA connection in the instance registry"))
		return false
	}
	return true
}
