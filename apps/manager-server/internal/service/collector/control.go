package collector

import (
	"context"
	"errors"
	"sync"
	"time"

	collectorpkg "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/collector"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/model"
)

type pendingRuntime struct {
	ctx context.Context
	cfg collectorpkg.RuntimeConfig
}

// Control holds the root policy and the eligible instances' own runtime settings.
// Stopping an instance removes it from pending even during a global pause.
type Control struct {
	mu       sync.RWMutex
	enabled  bool
	settings model.ManagerCollectorConfig
	pending  map[*Service]pendingRuntime
}

func NewControl(enabled bool) *Control {
	return &Control{enabled: enabled, pending: make(map[*Service]pendingRuntime)}
}

func (c *Control) SetEnabled(ctx context.Context, enabled bool) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.apply(ctx, enabled, c.settings)
}

// Configure applies the root binding and the policy in one transition. On
// startup the worker registers the binding separately, after the listener starts.
func (c *Control) Configure(ctx context.Context, root *Service, cfg model.ManagerConfig) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if root != nil {
		if cfg.CPAConnection.CPABaseURL != "" && cfg.CPAConnection.ManagementKey != "" {
			c.pending[root] = pendingRuntime{ctx: context.Background(), cfg: RuntimeConfigFromManagerConfig(cfg)}
		} else {
			delete(c.pending, root)
			root.running = nil
			if err := root.stopAndWait(ctx); err != nil {
				return err
			}
		}
	}
	return c.apply(ctx, ManagerCollectorEnabled(cfg), cfg.Collector)
}

func (c *Control) apply(ctx context.Context, enabled bool, settings model.ManagerCollectorConfig) error {
	c.enabled = enabled
	c.settings = settings
	if enabled {
		for service, runtime := range c.pending {
			if runtime.ctx.Err() == nil {
				c.start(service, runtime)
			}
		}
		return nil
	}
	// Cancel all consumers before waiting for any one transport to finish.
	for service := range c.pending {
		service.manager.Stop()
		service.running = nil
	}
	var result error
	for service := range c.pending {
		result = errors.Join(result, service.stopAndWait(ctx))
	}
	return result
}

// start runs under mu. Manager.Start waits for the previous destructive queue
// consumer to exit. A query-only edit must leave an in-flight pop untouched.
func (c *Control) start(s *Service, runtime pendingRuntime) {
	if s.registryDisabled {
		return
	}
	cfg := runtime.cfg
	if c.settings.CollectorMode != "" {
		cfg.CollectorMode = c.settings.CollectorMode
		cfg.PollInterval = time.Duration(c.settings.PollIntervalMS) * time.Millisecond
		cfg.BatchSize = c.settings.BatchSize
	}
	if s.running != nil && s.running.cfg == cfg && s.running.ctx.Err() == nil {
		return
	}
	s.running = &pendingRuntime{ctx: runtime.ctx, cfg: cfg}
	if s.instance {
		s.manager.StartWithCheck(runtime.ctx, cfg, s.checkRetention)
	} else {
		s.manager.Start(runtime.ctx, cfg)
	}
}

// The default instance shares its server with the control plane. Pausing its
// registry entry must only stop that consumer, never the global policy.
func (s *Service) SetRegistryEnabled(ctx context.Context, enabled bool) error {
	c := s.control
	c.mu.Lock()
	defer c.mu.Unlock()
	s.registryDisabled = !enabled
	if !enabled {
		s.running = nil
		return s.stopAndWait(ctx)
	}
	if runtime, ok := c.pending[s]; ok && c.enabled && runtime.ctx.Err() == nil {
		c.start(s, runtime)
	}
	return nil
}

// EffectiveCollector leaves local enabled, queue, pop side and TLS settings intact.
func (s *Service) EffectiveCollector(local model.ManagerCollectorConfig) model.ManagerCollectorConfig {
	if s == nil || s.control == nil {
		return local
	}
	s.control.mu.RLock()
	global := s.control.settings
	s.control.mu.RUnlock()
	if global.CollectorMode != "" {
		local.CollectorMode = global.CollectorMode
		local.PollIntervalMS = global.PollIntervalMS
		local.BatchSize = global.BatchSize
		local.QueryLimit = global.QueryLimit
	}
	return local
}

func (s *Service) UseInstanceControl(control *Control) {
	s.control, s.instance = control, true
}

// Recreating a paused instance replaces its workers, not its validated binding.
// checkRetention still requires an exact URL, key and interval match.
func (s *Service) ResumeInstanceControl(previous *Service) {
	s.UseInstanceControl(previous.control)
	s.validated.Store(previous.validated.Load())
}

// UseControl attaches the root collector before startup.
func (s *Service) UseControl(control *Control) { s.control = control }
