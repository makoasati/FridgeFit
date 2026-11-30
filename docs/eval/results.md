# FridgeFit evaluation

Run 2026-11-30 04:27 UTC with `claude-opus-5-5`, effort `medium`, 1 run per case. Ground truth: `docs/eval/cases.json`. Re-run with `node --env-file=.env scripts/eval.js`.

| Measure | Result | Target (Assignment #3) | |
|---|---|---|---|
| Receipt lines read (57 of 57) | 100% | 95% | met |
| Sorted right (perishable / pantry / not food) | 100% | 90% | met |
| Fridge photo: key items found | 71% | 80% | missed |
| Seconds per scan (average / slowest) | 14.9 s / 17.4 s | under 10 s | missed |
| Cost per scan (average) | $0.048 | under $0.05 | met |
| Failed calls | 0 of 6 | 0 | met |

## Each case

| Case | Lines read | Sorted right | Extras | Store / date | Time | Cost |
|---|---|---|---|---|---|---|
| jewel-osco | 100% | 100% | 0 | yes / yes | 17.4 s | $0.055 |
| walmart | 100% | 100% | 0 | yes / yes | 16.5 s | $0.050 |
| produce-market | 100% | 100% | 0 | n/a / no | 17.2 s | $0.053 |
| maple-lane | 100% | 100% | 0 | yes / yes | 15.7 s | $0.054 |
| pasted-order-email | 100% | 100% | 0 | n/a / no | 7.8 s | $0.028 |
| demo-fridge (photo) | 71% of key items | | 0 wrong | | 14.7 s | $0.046 |

## What went wrong

- demo-fridge: missed Almond milk
- demo-fridge: missed Kimchi

Cost uses list prices per million tokens (claude-opus-5-5 $4 in / $20 out; claude-sonnet-5-5 $2 in / $10 out; claude-haiku-5-5 $0.1 in / $0.5 out), thinking counted as output. Time is the whole AI call from this laptop, not including the upload from a phone.
