# Build log — Tirion sessions

- P1 foundation — sessions: sess_82ac0a289d1a877f — rounds: 5 — result: pass
- P2 task list — sessions: sess_ce26b763c06c8c04 — model: claude-sonnet-5-5 via Tirion — rounds: 1 — result: pass
- P3 planner — sessions: sess_74f9713bec618eee — model: claude-sonnet-5-5 via Tirion — rounds: 0 — result: pass
- P4 executor — sessions: sess_ef39bf4a761e9853 (interrupted once, resumed) — model: claude-sonnet-5-5 via Tirion — rounds: 1 (permission rules not loaded without workspace trust; npm test not denied; bare Edit(**) allow; no node_modules in worktrees) — result: pass
- P5 verifier — sessions: sess_d9230c6d42a0dd54 — model: claude-sonnet-5-5 via Tirion — rounds: 1 (test runner also ran fixture helpers, 1 false failure; Tirion had reported all passing) — result: pass
- P6 worker loop — sessions: sess_d36a3c13a5b5170b (provider stream dropped once, resumed) — model: claude-sonnet-5-5 via Tirion — rounds: 0 — result: pass (402/402 tests; pull-the-plug --fake: real kill -9 of the worker process group, resumed from pushed, 1 Tirion run, 1 PR)
- P6b Omega workflow — sessions: sess_4e5f2766ff07ddea, sess_e940d82d8bb228c2, sess_8dfb6437d74b7549 (provider allowance ran out once; the claude_code connection then dropped each time a shell call yielded to the background, so fresh sessions continued from the files on disk) — model: claude-sonnet-5-5 via Tirion — result: pass (411/411; pull-the-plug --fake passes; checkpoints in PostgresWorkflowRunStore)
- P7a control — sessions: sess_ec207b20ff841b6c — model: claude-sonnet-5-5 via Tirion — rounds: 1 (flaky race test not awaited; guessed SonarQube endpoint api/autoscan/activation_status does not exist, checked against the real API) — result: pass (475/475, 4 consecutive full runs)
- P7b operations — sessions: sess_223197734af355da — model: claude-sonnet-5-5 via Tirion — rounds: 1 (flaky fixed-sleep checkpoint test; doctor treated .env.example placeholders as set) — result: pass (553/553, 5 consecutive full runs; pull-the-plug --fake passes)
