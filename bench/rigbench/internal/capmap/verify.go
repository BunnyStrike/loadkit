package capmap

import (
	"strings"

	"github.com/bunnystrike/rigbench/internal/vision"
)

// Verify cross-checks each screen read against the game's config, producing
// Settings with a verification_status. fieldMap maps a display name to a
// config key (per-game, optional); absent a mapping the read's own name is
// tried as the key. This is the direct guard against the frame-gen/upscaler
// incident: a critical value the config contradicts becomes `conflict`, one
// the config can't confirm becomes `unverified` — neither is silently trusted.
func Verify(reads []vision.SettingRead, config, fieldMap map[string]string) []Setting {
	out := make([]Setting, 0, len(reads))
	for _, r := range reads {
		s := Setting{
			Name:       r.Name,
			MenuPath:   r.MenuPath,
			Current:    r.Value,
			Critical:   IsCritical(r.Name),
			Confidence: r.Confidence,
		}
		switch {
		case strings.TrimSpace(r.Value) == "":
			s.Status = StatusUnread
		default:
			key := r.Name
			if fieldMap != nil {
				if k, ok := fieldMap[r.Name]; ok {
					key = k
				}
			}
			if cv, ok := config[key]; ok {
				s.ConfigValue = cv
				if norm(cv) == norm(r.Value) {
					s.Status = StatusConfirmed
				} else {
					s.Status = StatusConflict
				}
			} else {
				s.Status = StatusUnverified
			}
		}
		out = append(out, s)
	}
	return out
}

func norm(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
