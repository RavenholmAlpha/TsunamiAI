---
name: interactive-testing
description: Test and debug tsunami's interactive mode in a controlled tmux terminal. Use for TUI behavior checks and interactive release smoke tests.
---

# Testing tsunami Interactive Mode with tmux

Run the TUI in a controlled terminal (from the repo root, two directories above this skill):

```bash
tmux new-session -d -s tsunami-test -x 80 -y 24
tmux send-keys -t tsunami-test "./tsunami-test.sh" Enter
sleep 3 && tmux capture-pane -t tsunami-test -p     # capture after startup
tmux send-keys -t tsunami-test "your prompt here" Enter
tmux send-keys -t tsunami-test Escape               # special keys (also C-o for ctrl+o, etc.)
tmux kill-session -t tsunami-test
```

For release smoke tests, start the tmux session with `-c /tmp` and replace `./tsunami-test.sh` with the absolute path to the release binary. Test both Node and Bun binaries separately, submit a prompt, and wait for the model reply; startup alone is not a passing smoke test.
