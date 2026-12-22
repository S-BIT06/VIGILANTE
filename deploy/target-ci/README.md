# CI for the target fork

SHARIK-LAYLA pushes each fix to a branch named `fix/task-<id>-t<ticket>` on a **fork** of the
target project (for example a fork of `caolan/async`). The Verifier then waits for SonarQube Cloud
to analyse exactly the pushed commit. This folder holds the workflow that produces that analysis.

## One-time setup in the fork

1. **Copy the workflow.** Copy `sonar.yml` to `.github/workflows/sonar.yml` in the fork and
   commit it to `main`.
2. **Add the token.** In the fork: Settings → Secrets and variables → Actions → New repository
   secret, named `SONAR_TOKEN`. Use a SonarQube Cloud token that may run analyses for the
   fork's project.
3. **Import the project.** In SonarQube Cloud, import the fork into your organization. Note its
   project key and organization key.
4. **Turn OFF Automatic Analysis.** In SonarQube Cloud open the fork's project, then
   Administration → Analysis Method, and switch **Automatic Analysis off**. CI-based analysis and
   automatic analysis cannot both run for one project, and the scan in this workflow is rejected
   while Automatic Analysis is on.
5. **Set main as the reference for new code.** Administration → New Code → *Reference branch* →
   `main`. The quality gate then judges a fix branch by what it changes compared with `main`.
6. **Add `sonar-project.properties`** to the root of the fork (commit it to `main`):

   ```properties
   sonar.organization=<your SonarQube Cloud organization key>
   sonar.projectKey=<the fork's project key>
   sonar.sources=lib
   sonar.tests=test
   sonar.sourceEncoding=UTF-8
   ```

7. **Match the worker settings.** On the workers, `SONAR_ORGANIZATION` and `SONAR_PROJECT_KEY`
   must be the values from step 6, and `GITHUB_REPO` must be the fork (`<our account>/async`).

## What the workflow does

- On a push to `fix/**`: install with `npm ci`, run `npx mocha`, then scan with
  `sonar.branch.name` set to the branch and `sonar.scm.revision` set to the pushed commit.
- On a pull request: the same, scanned as a pull request.
- The scan runs even when a test fails, so the Verifier never waits for an analysis that cannot
  come. The Verifier runs the tests itself as well.

## Do not run `npm test`

In `caolan/async` the `test` script runs `eslint --fix`, which edits files. The workflow, and the
Verifier, run `npx mocha` instead. Keep it that way if you change the workflow.
