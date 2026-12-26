# Changelog

## 0.2.0

- **Automatic search for disagreements.** Invents inputs, runs every solution on them, shrinks each
  difference and asks you about it. Works without a language model.
- Answers are saved as tests in the result, and the result is checked against the inputs everyone agreed on.
- A person's answer now outranks every vote. Before, agreement between solutions could outweigh it.
- New interface, built around one line that is black where solutions agree.
- New benchmarks: `bench/questions.js` and `bench/real.js`.

## 0.1.0

First version: isolated universes, checkpoints and recovery, live previews, cross-examination,
user rulings, grafting, verified fusion, approval by branch, replay, and a free simulated demo.
