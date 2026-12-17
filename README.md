# browser-cli-for-agents: open-source browser automation CLI for AI coding agents

```
npx browser-cli-for-agents --session t1 open https://example.com/login      # bin: bca
bca --session t1 state          # g3 https://example.com/login "Sign in"
                                # [1] textbox "Email"   [2] textbox "Password" (password)   [3] button "Sign in"
bca --session t1 input 1 "me@example.com"
bca --session t1 handoff "Type your password and press Sign in"      # blocks until the human is done
bca --session t1 click 3 && bca --session t1 state
bca skill                       # prints SKILL.md for your agent
```

- **All open source, zero dependencies.** TypeScript on Node 22+: the global `WebSocket` and `fetch` speak the Chrome DevTools Protocol directly. Works on Intel and Apple Silicon Macs, Linux and Windows; no Python pin, no binary wheels.
- **Secrets never reach argv.** The CLI talks to a per-session daemon over a unix socket (named pipe on Windows) guarded by a `0600` token file; launch settings travel in the request body, the daemon is started with only its session name, and `input N --stdin` keeps typed secrets off the command line. A world-readable token file is refused.
- **No zombie browsers.** The daemon owns the browser PID and its private profile, writes a heartbeat, and closes everything after an idle timeout (default 15 min) or when the browser exits; `bca sessions gc` kills orphaned browsers and clears dead sessions.
- **Stale indices are refused.** Numbers are bound to the `state` generation; any navigation or newer state invalidates them.
- **Uploads for dynamic pickers.** Real `<input type=file>` gets `DOM.setFileInputFiles`; other buttons use `Page.setInterceptFileChooserDialog` and `Page.fileChooserOpened`.
- **Honest automation.** No stealth fingerprints, proxy rotation or CAPTCHA solving. `handoff` pauses for the human; `--allow-domains` limits document navigation.
- Attaching to your own running browser (`--cdp-url`) and `sessions close --all` ask for confirmation (`--yes` without a terminal).

Exit codes: 0 ok, 1 command failed, 2 usage, 3 no such session.

## Limits

- Not run against a real Chrome in this build environment yet; the CDP calls follow the protocol documentation and are untested end to end.
- Chromium only (Chrome, Edge, Chromium); no Firefox or WebKit, no MCP server, no video.
- Clicks are real mouse events at the element centre; elements inside cross-origin iframes are not reachable.

MIT licensed.
