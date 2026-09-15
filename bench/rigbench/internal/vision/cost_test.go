package vision

import (
	"errors"
	"testing"
)

func TestBudgetUnlimited(t *testing.T) {
	b := NewBudget(0)
	if err := b.Add(1_000_000); err != nil {
		t.Fatalf("unlimited budget must never error: %v", err)
	}
	if b.Used() != 1_000_000 {
		t.Errorf("Used = %d, want 1000000", b.Used())
	}
}

func TestBudgetWithinCap(t *testing.T) {
	b := NewBudget(5000)
	if err := b.Add(1800); err != nil {
		t.Fatalf("within cap must not error: %v", err)
	}
	if err := b.Add(1800); err != nil {
		t.Fatalf("still within cap: %v", err)
	}
	if b.Used() != 3600 {
		t.Errorf("Used = %d, want 3600", b.Used())
	}
}

func TestBudgetExceededRecordsAndErrors(t *testing.T) {
	b := NewBudget(5000)
	_ = b.Add(4000)
	err := b.Add(2000) // would total 6000 > 5000
	if !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("want ErrBudgetExceeded, got %v", err)
	}
	if b.Used() != 6000 {
		t.Errorf("Used = %d, want 6000 (spend recorded even on exceed)", b.Used())
	}
}
