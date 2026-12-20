package collector

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestStopWaitsForQueueConsumerBeforeDatabaseCanClose(t *testing.T) {
	runCtx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	m := &Manager{cancel: cancel, done: done}
	waitCtx, stop := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer stop()
	if err := m.StopAndWait(waitCtx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("returned before consumer completed: %v", err)
	}
	if runCtx.Err() == nil {
		t.Fatal("consumer was not cancelled")
	}
	close(done)
	if err := m.StopAndWait(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestPauseRetainsReceivedBatchUntilFinalShutdown(t *testing.T) {
	db := newTestStore(t)
	manager := NewManager(testConfig(t, "http"), db)
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	items := []string{`{"timestamp":"2026-05-06T00:00:00Z","model":"before-pause","input_tokens":10}`, "not-json"}
	if err := manager.processItems(cancelled, RuntimeConfig{}, items); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected a cancelled write, got %v", err)
	}
	ctx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	if err := manager.PauseAndWait(ctx); err != nil || manager.Status().PendingItems != 2 {
		t.Fatalf("pause dropped or retried the batch: %+v, %v", manager.Status(), err)
	}
	for range 2 {
		if err := manager.StopAndWait(ctx); err != nil {
			t.Fatal(err)
		}
	}
	events, deadLetters, err := db.Counts(ctx)
	if err != nil || events != 1 || deadLetters != 1 || manager.Status().PendingItems != 0 {
		t.Fatalf("shutdown did not flush exactly once: events=%d deadLetters=%d status=%+v err=%v", events, deadLetters, manager.Status(), err)
	}
}
