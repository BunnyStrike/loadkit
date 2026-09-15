# Reader eval fixtures

Drop a settings-screen screenshot and its ground truth here to grow the eval:

- `<case>.png` — a settings screenshot from a known game (e.g. spider-man, starfield).
- `<case>.expected.json` — `[{"name":"Frame Generation","value":"On"}, ...]` read by hand.

Run the live eval (spends neurons, needs Cloudflare creds):

    RIGBENCH_VISION_EVAL=1 CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... \
      go test ./internal/vision/ -run TestReaderEvalLive -v

Normal CI skips it. Aim: name accuracy ≥ 0.95, value accuracy ≥ 0.90 on the critical settings before trusting the reader on new games.
