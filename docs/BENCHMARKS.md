# Benchmarks

Do these mechanisms beat plain independent sampling when both get the same budget? Sometimes. This
page has the full results, including the losses. Reproduce them with `npm run bench`, in a few
minutes. Raw numbers are in `bench/results/`.

**What this is not.** No language model was involved. The first two benchmarks run real functions, but how
often attempts are right is an input we vary. The third uses made-up progress curves. They show when
a mechanism can help and when it cannot. They do not show how much it helps with a given model. That
experiment is first on the [roadmap](../ROADMAP.md).

## Does the search help a person choose?

`bench/questions.js` is the test of the main idea. It has seven small programming problems, each with one
correct solution and four plausible wrong ones. Every case draws six attempts, and each writes only a few
tests that expect whatever *it* believes. The search that ships in the app then invents up to 600 inputs
and turns the differences into questions. A simulated person answers one or three of them, always correctly.

How often the chosen solution is right, 1,000 cases per column, seed 2026:

| | 1 test each, independent mistakes | 1 test each, popular misreading | 4 tests each, independent mistakes | 4 tests each, popular misreading |
| --- | --- | --- | --- | --- |
| Six attempts, random pick | 42.1% | 27.0% | 39.2% | 23.4% |
| Majority vote on the tests | 54.2% | 14.3% | 58.3% | 12.5% |
| Majority vote on the search | 58.0% | 13.0% | 59.2% | 11.6% |
| Tests only, 1 answer | 68.6% | 56.4% | 75.8% | 67.4% |
| Tests and search, 1 answer | 78.9% | 78.7% | 84.2% | 77.3% |
| Tests only, 3 answers | 73.9% | 60.2% | 85.7% | 72.6% |
| Tests and search, 3 answers | 92.8% | 83.1% | 93.8% | 81.5% |
| Any attempt was right | 94.8% | 84.3% | 94.7% | 81.8% |
| Real differences between solutions that the tests show | 89.8% | 88.0% | 95.8% | 93.5% |
| The same, with the search | 99.8% | 99.4% | 99.7% | 99.9% |

Gain from adding the search, in points, with the 95% interval:

- With one answer: +10.3 (+7.6 to +13.0), +22.3 (+19.5 to +25.1), +8.4 (+6.4 to +10.4), +9.9 (+7.8 to +12.0).
- With three answers: +18.9 (+16.4 to +21.4), +22.9 (+20.3 to +25.5), +8.1 (+6.4 to +9.8), +8.9 (+7.1 to +10.7).

What to take from it:

- **The search helps most when tests are few or share a mistake.** With four tests each the gain is
  smaller, because the tests already show most differences.
- **Three answers come close to the ceiling**, which is how often any of the six attempts was right.
- **Voting on more inputs does not fix a popular mistake.** "Majority vote on the search" sees all the same
  inputs and still loses to a random pick when a misreading is popular. The gain comes from the answer.
- **The person here never errs.** Someone unsure will do worse. We have not measured real people.
- The functions are small and their inputs are lists, numbers and text. Large programs with side effects
  will gain less.

This benchmark also found a flaw in the product. In its first run, answers combined with the search made
choices *worse* than answers alone, because agreement between solutions could outweigh what the person had
said. A solution that breaks an answer can no longer make up for it with votes.

## Does it find anything in real libraries?

`npm run bench:real` compares packages that are already on this computer. Nothing is downloaded. Each group gets
three to five ordinary example inputs, up to 3,000 invented ones, and no other hint. It took one second.

| Job | Compared | Smallest difference found |
| --- | --- | --- |
| Match a path to a pattern | minimatch 10.2.2, picomatch 4.0.3, Node 25.8.1 `path.matchesGlob` | Path `mdmd`, pattern `!`: true, true, false. With both empty, picomatch throws and the others say true. |
| Read a query string | qs 6.14.1, Node `querystring` | `=` gives `{}` in one and `{"": ""}` in the other. |
| Remove terminal colors | strip-ansi 7.1.2, Node `stripVTControlCharacters` | Escape followed by `2:m` gives nothing in one and `:m` in the other. |
| Compare two values | fast-deep-equal 3.1.3, Node `isDeepStrictEqual` | None in 3,012 inputs. |

We repeated the reported differences by hand. **They are differences, not bugs**: these libraries never promised to
agree. They show that the search works on code nobody wrote for this project. The versions on your
computer may differ, so your results may too.

## Choosing with tests alone

`bench/selection.js` uses the same problems without the search. Each attempt writes four tests. All
attempts pass the visible checks, so those cannot tell them apart. 3,000 cases per column:

| | Mistakes are independent | Mostly wrong, independent | Most wrong attempts share one mistake | A popular misreading outnumbers the right answer |
| --- | --- | --- | --- | --- |
| One attempt | 39.8% | 19.2% | 40.5% | 26.1% |
| Six attempts, random pick | 41.6% | 20.2% | 38.6% | 24.1% |
| Six attempts, majority vote | 57.8% | 20.3% | 38.7% | 12.9% |
| Cross-examination | 66.1% | 32.9% | 45.4% | 16.5% |
| Cross-examination, 1 answer | 77.0% | 42.4% | 83.0% | 68.3% |
| Cross-examination, 3 answers | 84.8% | 56.3% | 87.7% | 73.2% |
| Any attempt was right | 95.5% | 73.9% | 95.2% | 81.7% |

- **It beats a majority vote in every setting.** All four differences are clear of zero at 95% confidence.
- **It loses to a random pick when most attempts share the same misreading**, by 7.6 points.
  Agreement is evidence only when mistakes are independent, and models trained alike may not make
  independent mistakes. This is why PARALLEL asks you.
- **One answer changes the picture.** Again, the person always answers correctly, so read those rows as an
  upper limit.

Tests cost something too. Cross-examination also runs up to 144 tests, which uses the processor but no
model tokens.

## Spending turns

`bench/allocation.js` gives eight universes a fixed number of turns, at most six each, and counts how
often at least one succeeds. The last two worlds were written after the scheduler was tuned, and it
was not changed afterwards. 4,000 cases per row:

| World                                         | Turns | One at a time, each to the end | All at once, evenly | Successive halving | Adaptive, ignoring the budget | PARALLEL | PARALLEL with auto stop |
| --------------------------------------------- | ----- | ------------------------------ | ------------------- | ------------------ | ----------------------------- | -------- | ----------------------- |
| Early progress predicts success               | 12    | 70.3%                          | 0.1%                | 0.1%               | 39.9%                         | 81.6%    | 81.6%                   |
| Early progress predicts success               | 24    | 90.2%                          | 72.3%               | 99.0%              | 98.0%                         | 98.4%    | 98.5%                   |
| Slow starters win                             | 12    | 43.1%                          | 0.0%                | 0.0%               | 0.0%                          | 9.9%     | 7.0%                    |
| Slow starters win                             | 24    | 67.7%                          | 0.1%                | 0.3%               | 1.3%                          | 2.0%     | 0.9%                    |
| Success is luck, scores mean nothing          | 12    | 59.6%                          | 58.8%               | 58.8%              | 58.9%                         | 59.2%    | 58.3%                   |
| Success is luck, scores mean nothing          | 24    | 82.5%                          | 83.3%               | 80.4%              | 84.0%                         | 83.6%    | 83.7%                   |
| Most attempts succeed anyway                  | 12    | 100.0%                         | 94.9%               | 99.7%              | 99.4%                         | 100.0%   | 100.0%                  |
| Most attempts succeed anyway                  | 24    | 100.0%                         | 100.0%              | 100.0%             | 100.0%                        | 100.0%   | 100.0%                  |
| Held out: progress stalls, some break through | 12    | 59.4%                          | 25.5%               | 25.8%              | 26.1%                         | 53.7%    | 53.5%                   |
| Held out: progress stalls, some break through | 24    | 83.0%                          | 70.0%               | 71.2%              | 72.2%                         | 76.9%    | 77.0%                   |
| Held out: half steady, half pure luck         | 12    | 65.1%                          | 29.1%               | 34.9%              | 34.4%                         | 68.3%    | 68.3%                   |
| Held out: half steady, half pure luck         | 24    | 86.9%                          | 56.0%               | 79.4%              | 87.3%                         | 92.4%    | 92.3%                   |

- **It beats an even split, or ties, everywhere.** With a small budget the difference is large,
  because an even split finishes nothing.
- **It is far worse than one at a time when slow starters win** (2.0% against 67.7%). It keeps
  dropping the ones that would have succeeded. If early results say little about your problem, choose
  "One by one".
- **It is also worse when progress stalls and then jumps** (76.9% against 83.0%).
- **When scores mean nothing, nothing helps**, as it should be.
- **Automatic early stopping shows no measurable gain.** It is therefore off by default. The app
  suggests stopping and leaves the choice to you.

This benchmark changed the product. The first version ignored how much budget was left and lost to
one at a time in small budgets (the "ignoring the budget" column). The scheduler now starts only as
many universes as the budget can roughly carry.

The number of attempts is only one cost. One at a time also takes longest, since nothing runs in
parallel.

## Overhead

What PARALLEL adds: Apple M5, 10 cores, Node v25.8.1. 4 turns per universe, worker does nothing.

| Files in project | Universes | Until first turn | Whole mission | Per turn | Disk per universe |
| ---------------- | --------- | ---------------- | ------------- | -------- | ----------------- |
| 50               | 1         | 165 ms           | 641 ms        | 146 ms   | 0.2 MB            |
| 50               | 4         | 154 ms           | 1071 ms       | 224 ms   | 0.2 MB            |
| 50               | 8         | 181 ms           | 3354 ms       | 578 ms   | 0.2 MB            |
| 2000             | 1         | 616 ms           | 1464 ms       | 349 ms   | 7.8 MB            |
| 2000             | 4         | 656 ms           | 2862 ms       | 571 ms   | 7.8 MB            |
| 2000             | 8         | 563 ms           | 7032 ms       | 1145 ms  | 7.8 MB            |

An agent's turn usually takes minutes, so this is small. Disk use is the size of a checkout, because
universes share Git history.
