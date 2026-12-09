# Kickoff prompt

Open a new Claude Code session in this folder and paste the following:

---

Build HIGHSC0RE, following `CLAUDE.md`.

Step 1: use the **planner** subagent to write `PLAN.md`: decisions, the Worker API contract,
milestones with acceptance criteria, seed data, open questions with recommendations, and the
manual setup steps for me. Then **stop** and show me the open questions and the milestone
list. Don't build anything yet.

After I approve, for each milestone in order:
1. The **builder** subagent builds that milestone only.
2. The **tester** subagent tests it (Playwright, phone viewport, network mocked).
   If it fails, send the report back to the builder, at most 2 rounds.
3. The **reviewer** subagent reviews the diff. If it says CHANGES NEEDED, send the findings
   back to the builder and re-test.
4. Summarise for me what was built, the test results and the review verdict, and wait for my
   go-ahead before committing and starting the next milestone.

Never push to GitHub and never touch secrets. Give me the manual steps (repo, token,
Cloudflare, Pages) when they are due.

---

## Before the first push (manual, done by the owner)

1. Create an empty public repo `wonderdk/highsc0re` on github.com, without a README.
2. `git remote add origin https://github.com/wonderdk/highsc0re.git`
3. The Worker and Pages setup steps will be in `PLAN.md`.
