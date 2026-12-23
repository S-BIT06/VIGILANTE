# Pull-the-plug test, Dec 23, 2026

We force-stopped worker-a's server on AWS while it was checking a fix, then started it again.

- **Video:** [pull-the-plug-2026-12-23.mp4](pull-the-plug-2026-12-23.mp4) (1 min 34 s)
- **Event log:** [pull-the-plug-2026-12-23.jsonl](pull-the-plug-2026-12-23.jsonl): every event of job 2 from 21:30 to 21:37:30 IST, exported from PostgreSQL. Times in it are UTC; heartbeats are left out

| Time (IST) | What happened |
|---|---|
| 21:30:13 | The hourly plan creates 4 tasks |
| 21:30:25 | worker-a claims task 34, `lib/doWhilst.js` |
| 21:30:54 | Tirion finishes the fix |
| 21:30:57 | worker-a pushes commit `d598984` and starts checking it |
| **21:31:36** | **The server is force-stopped** through the EC2 API |
| **21:32:43** | **worker-b takes over** after 67 s of silence, at the saved step `verifying` |
| 21:34:33 | The tests, the SonarQube analysis and the quality gate pass, on the same commit `d598984` |
| 21:34:41 | worker-b opens [pull request 34](https://github.com/karthikm-ux/async/pull/34) |
| 21:34:53 | The server is started again |
| 21:35:11 | worker-a is back by itself and claims task 36 |
| 21:37:08 | worker-b finishes task 35 and returns to standby |

**Result:** task 34 had one Tirion run and one pull request. The finished fix was not made again. The
tests were started again, because they were interrupted halfway.

## How the video was made

- It shows the real Workflow page of the running system. The black bar with the clock and captions was
  added by the recorder; the captions were written during the test.
- It is cut from two recordings. The first runs from 21:31:00 to 21:33:06: 14 seconds before the plug is
  pulled (21:31:12 to 21:31:26) are cut, and the wait from 21:31:56 to 21:32:36 plays at four times the
  speed. The second shows the recovered state at 21:39.
- The part from 21:33:59 to 21:37 is missing. The page lost its connection for a moment and did not
  reload by itself. The night was not affected. The page now keeps its content and tries again.
- The line under "How tonight flows" stays at 4:57 PM in the video. The page showed the oldest event
  instead of the newest; this is fixed too.
