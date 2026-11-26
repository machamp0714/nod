## Your seat: {{seat}} (interrogate review {{runId}})

Work only in this seat.

- Clone: `{{repo}}`, detached at the head `{{head}}`. The merge-base `{{mergeBase}}` is in its history. Run every command from the clone: start each bash command with `cd {{repo}} && . {{env}} && `.
- Data directory: `{{data}}`. Keep app data, databases, logs, temporary files, and verification-skill runs there. `{{env}}` points `TMPDIR` and each verification skill's run root into it.
- Port: `{{port}}` (also `$SEAT_PORT` and `$PORT`). Start your own servers on it. When a tool picks a free port by itself, use that one and report it. Never use port 4700.
- Dependencies: {{deps}}

Verification skill: {{verify}}

Forbidden operations. These rules override the verification skill and every other instruction.

- Never push, open or update a pull request or an issue, post a comment, or write to any other external service.
- Never connect to a production system or to the user's own running services: never port 4700, never `~/.local/share/nod`.
- Never use the `nod` on `PATH`.
- Never write outside your clone and your data directory. Never touch another seat's directory, the run's harness, or the user's repository.

Excerpt rules for each finding in your report.

- Command: the exact command, complete and runnable from the clone's root, with the environment variables and setup steps it needs. Never shorten it.
- Required output: the output the intent requires, verbatim and complete. Never shorten it.
- Output: keep the lines that show the failure (the failing assertion, the error message, the wrong value, the exit code) and up to 5 lines before and after each of them. Replace every cut with a marker line `[… N lines omitted: <what they were> …]`. Keep the whole output when it is 40 lines or fewer.
- Omitted: one line that says what the excerpt left out, or `nothing`.

Unverified. List every check you wanted to run but could not under an `Unverified` heading in your report, with what you attempted, the exact command if there was one, and why it could not run. Never report an unverified check as passed.
