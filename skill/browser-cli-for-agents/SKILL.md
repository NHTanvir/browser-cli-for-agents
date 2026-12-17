---
name: browser-cli-for-agents
description: "Drive a real Chrome, Edge or Chromium browser from the terminal with numbered elements: open a page, read its state, click, type, upload files and hand a login back to the user. Use when a task needs a browser."
---

# bca: browser automation for agents

Every command takes `--session NAME` (default `default`). Run commands one at a time and read the output.

```
bca --session t1 open https://example.com/login        # starts a visible browser (add --headless for none)
bca --session t1 state                                  # g3 URL "Title", then [1] textbox "Email" ... and the page text
bca --session t1 input 1 "me@example.com"
bca --session t1 click 3
bca --session t1 handoff "Type your password and press Sign in"   # blocks until the user is done
bca --session t1 state                                  # a new generation: use its numbers
bca --session t1 close
```

## Rules

- Numbers belong to one `state` output (its `gN`). After any navigation or a new `state`, old numbers are refused with `stale index`: run `state` again.
- Passwords, payment details and one-time codes are for the user. Use `handoff "what to do"`; never type them yourself. If you must pass a secret, use `input N --stdin` so it stays out of the process list.
- `--allow-domains a.com,b.com` on `open` limits navigation. Respect site terms: this tool does no stealth, proxy rotation or CAPTCHA solving. If a CAPTCHA appears, hand off.
- `upload N file...` works on real file inputs and on buttons that open a file picker.
- `extract [N] [--table]` reads text; `screenshot --out file.png` saves an image; `tabs`, `wait --text "Done"`, `key Enter`, `scroll down` do what they say.
- Close sessions when you finish (`close`). `bca sessions gc` removes leftovers.
