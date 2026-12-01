# FridgeFit evaluation

Run 2026-11-30 04:29 UTC with `claude-opus-5-5`, effort `low`, 1 run per case. Ground truth: `docs/eval/cases.json`. Re-run with `node --env-file=.env scripts/eval.js`.

| Measure | Result | Target (Assignment #3) | |
|---|---|---|---|
| Receipt lines read (57 of 57) | 100% | 95% | met |
| Sorted right (perishable / pantry / not food) | 100% | 90% | met |
| Fridge photo: key items found | 71% | 80% | missed |
| Seconds per scan (average / slowest) | 10.3 s / 12.2 s | under 10 s | missed |
| Cost per scan (average) | $0.038 | under $0.05 | met |
| Failed calls | 0 of 6 | 0 | met |

## Each case

| Case | Lines read | Sorted right | Extras | Store / date | Time | Cost |
|---|---|---|---|---|---|---|
| jewel-osco | 100% | 100% | 0 | yes / yes | 11.0 s | $0.040 |
| walmart | 100% | 100% | 0 | yes / yes | 11.7 s | $0.041 |
| produce-market | 100% | 100% | 0 | n/a / no | 11.8 s | $0.040 |
| maple-lane | 100% | 100% | 0 | yes / yes | 12.2 s | $0.047 |
| pasted-order-email | 100% | 100% | 0 | n/a / no | 7.1 s | $0.028 |
| demo-fridge (photo) | 71% of key items | | 1 wrong | | 8.2 s | $0.033 |

## What went wrong

- demo-fridge: missed Almond milk
- demo-fridge: missed Kimchi
- demo-fridge: listed Strawberries (they're raspberries)

Cost uses list prices per million tokens (claude-opus-5-5 $4 in / $20 out; claude-sonnet-5-5 $2 in / $10 out; claude-haiku-5-5 $0.1 in / $0.5 out), thinking counted as output. Time is the whole AI call from this laptop, not including the upload from a phone.
