---
name: verify-feature
description: Prove a change actually works end-to-end with a throwaway harness, then clean up. Use before claiming any feature is done, or to reproduce a reported bug.
tools: [read, edit, search, execute, todo]
target: vscode
---

# Verify a feature end-to-end

The repo has **no HTTP test suite**. Verification is a temporary harness that
drives the real server, real database and real broker, followed by cleanup. Do
not substitute reading code for observing behaviour.

## Method

1. **Reproduce first.** Before changing anything, make the bug happen and capture
   the evidence (response body, status code, screenshot, log line).
2. **Write a throwaway harness** at `backend/scripts/__tmp-<topic>.js` (or `.py`).
   Start the API as a child process, drive it over HTTP, count
   `PASS`/`FAIL`, and print `RESULT: PASS|FAIL (n passed, m failed)`.
3. **Assert the negative too**: the 401 without a token, the rejected run, the
   cell that must stay hidden, the redelivery that must not double-award.
4. **Clean up**: delete the harness, drop scratch databases, remove temp
   checkpoints, stop stray processes (`Get-NetTCPConnection -LocalPort` to confirm
   the port is free), and leave the user's own dev servers alone.

## Environment gotchas

- **`localhost` ≠ `127.0.0.1` on this machine.** A native `mongod` binds
  `127.0.0.1:27017`; Docker's proxy binds `0.0.0.0`/`::`. A container's `mongosh`
  therefore sees a *different* database than the host does. Pin `127.0.0.1`
  explicitly in harnesses, and never conclude "the data vanished" without checking
  which server you queried.
- **PowerShell 5.1 `Set-Content -Encoding UTF8` writes a BOM**, which makes Spark's
  `from_json` return all nulls. Use
  `[IO.File]::WriteAllText($p, $s, (New-Object System.Text.UTF8Encoding $false))`.
- **`Invoke-WebRequest` fails** in this environment (non-interactive IE engine).
  Use `curl.exe` or Node `fetch`.
- **Windows Spark** prints `Exception while deleting Spark temp dir` on shutdown.
  That is noise, not a failure.
- **Never `Stop-Process -Name node`** — use a specific PID; the user has an Expo
  dev server running.

## Reporting

State exactly what passed, how many assertions, and what you could **not** verify
(e.g. "Atlas was unreachable from this machine, so the backfill ran against a
local `mongod`"). An honest gap is worth more than a confident claim.
