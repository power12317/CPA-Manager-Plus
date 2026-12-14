package cluster

import (
	"context"
	"errors"
	"fmt"
	"sync"
)

func (s *Service) monitoringEntries() ([]entry, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.loadErr != nil {
		return nil, errors.New("instance registry could not be loaded")
	}
	entries := make([]entry, 0, len(s.entries))
	for _, e := range s.entries {
		if e.ID != DefaultID && e.runtime != nil && e.err == nil {
			entries = append(entries, *e)
		}
	}
	return entries, nil
}

// Validate only changes to the global interval. Never hold registry locks over
// network requests, and skip disabled instances. A later start checks again.
func (s *Service) ValidateMonitoringInterval(ctx context.Context, intervalMS int) error {
	select {
	case <-s.ready:
	case <-ctx.Done():
		return ctx.Err()
	}
	entries, err := s.monitoringEntries()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var wg sync.WaitGroup
	var first sync.Once
	sem := make(chan struct{}, onlineProbeConcurrency)
	for _, e := range entries {
		if !e.Enabled {
			continue
		}
		wg.Go(func() {
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			if checkErr := e.runtime.ValidateMonitoringInterval(ctx, intervalMS); checkErr != nil {
				first.Do(func() {
					err = fmt.Errorf("CPA %s: %w", e.Name, checkErr)
					cancel()
				})
			}
		})
	}
	wg.Wait()
	if err != nil {
		return err
	}
	return ctx.Err()
}

func (s *Service) HasMonitoringConnection(ctx context.Context) (bool, error) {
	entries, err := s.monitoringEntries()
	if err != nil {
		return false, err
	}
	for _, e := range entries {
		connection, err := e.runtime.Connection(ctx)
		if err != nil {
			return false, err
		}
		if connection.CPABaseURL != "" && connection.ManagementKey != "" {
			return true, nil
		}
	}
	return false, nil
}
