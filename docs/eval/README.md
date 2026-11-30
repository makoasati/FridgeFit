# Evaluation

`npm run eval` (or `node --env-file=.env scripts/eval.js`) reads the 4 test receipts, 1 pasted order email and the demo fridge photo with the real AI, then scores them against `cases.json`. Each run makes 6 AI calls and costs about $0.30.

## Results, Nov 29 2026 (claude-opus-5-5)

| Measure | Target (A3) | Effort medium | Effort low |
|---|---|---|---|
| Receipt lines read | 95% | 100% (57 of 57) | 100% (57 of 57) |
| Sorted right (perishable / pantry / not food) | 90% | 100% | 100% |
| Fridge photo: key items found | 80% | 71% (5 of 7) | 71%, and called raspberries strawberries |
| Seconds per receipt photo | under 10 s | 16 to 18 s | 11 to 12 s |
| Seconds per pasted email | under 10 s | 7.8 s | 7.1 s |
| Cost per scan | under $0.05 | $0.048 | $0.038 |

**Decision:** receipts now use effort low (`receiptEffort` in config.json): same accuracy, about 30% faster and 20% cheaper. Fridge photos stay at medium (`photoEffort`), because low brought back the look-alike mistake PR #15 fixed.

**Still short of target:** receipt photos take 11 to 12 seconds (target 10), and the fridge photo misses almond milk and kimchi (the prompt skips drinks and long-keeping jars on purpose; whether they should count is a product call). Next things to try: a smaller image before upload, and comparing `claude-sonnet-5-5` with `--model`.

Full reports: [results.md](results.md) (medium) and [results-low-effort.md](results-low-effort.md).
