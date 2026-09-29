---
name: verification-discipline
description: How to verify a change before reporting it, and how to phrase what was and was not proven. Load before reporting any build, test, or fix as complete.
---

# Verification discipline

## Verify before you report

- Run the project's own build or test command. Do not infer success from the fact that an edit applied.
- Read back what you wrote when the change matters (`read_file`), rather than trusting the write succeeded.
- Use `git_status` and `git_diff` to confirm a change actually landed in the working tree.

## Distinguish verified from unverified

State what you checked and the command that proves it. Then state plainly what you could not check.

Good: "Typecheck passes (`npx tsc --noEmit`, exit 0). I did not launch the app, so the UI behaviour is unverified."

Bad: "Fixed and working."

## When a check fails

- Report the failure and whether it is caused by your change. Reproduce it once in isolation before concluding it is unrelated.
- A test that fails only under parallel load, or only on a second run, is evidence about the test - say which you observed.
- Do not weaken or delete a failing assertion to make a suite green. If the assertion encodes the intended contract, fix the code instead.
