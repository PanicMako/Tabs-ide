# Solo for Tabs

25 November 2026 · Flagship feature proposal

**Three agents finish. Their changes all work alone. Your app breaks when you put them together. Tabs can show you the exact combination that broke it.**

**Solo** treats each finished agent task like a track in Ableton. Open it beside your app preview. Turn complete changes on and off, try any mix, and keep working in your original checkout. When a mix fails, choose **Find failing mix**. Tabs runs the same check across combinations and shows the smallest failing combination it can prove. You might see **Gift cards + Shipping promo** together, with both marked as passing on their own.

This would give people a new way to use agents. When two developers or agents work in parallel, their branches can change an assumption each makes about the other. Both branches can pass their own checks and merge without a Git conflict. The defect exists in the combination. Git can identify overlapping edits and CI can reject a broken merge. Solo makes the interaction something you can see and manipulate before you integrate it. A developer recently documented a small experiment in which clean worktree merges failed their tests. Another asked how to identify which parallel worktree broke the combined result. Both illustrate the workflow without establishing its frequency. [Clean merge failure experiment](https://www.reddit.com/r/AI_Agents/comments/1wntjk6/a_clean_git_merge_of_my_two_agents_worktrees_that/) · [Parallel wave discussion](https://www.reddit.com/r/ClaudeCode/comments/1xxt4ud/do_you_test_each_parallel_agents_task_on_its_own/)

## The fifteen second demo

1. **Play everything.** Checkout shows an error. The three finished tasks beside it are Digital gift cards, Shipping promo, and Compact summary.
2. **Solo either suspect.** Gift cards alone work. The promo alone works. Turn both on and checkout breaks again.
3. **Find failing mix.** Tabs temporarily removes the summary change and still reproduces the error. It shows the two changes that fail together and the exact check that caught it. The person recording the demo clicks between the broken and working mix while the main editor stays on its original branch.

Make the result directly useful after the clip. It should link to the two task threads, their commits, and a command or browser assertion that reproduces the failure. The developer can paste that into a task or rerun it after a fix. A saved mix should pin its input revisions, so a teammate can open the specific combination that failed.

The demo is stronger if the two changes edit **different files**. It shows the kind of defect an ordinary merge conflict indicator cannot detect.

## Where the idea overlaps existing tools

| Prior art | What it already does | Where Solo would add something |
| --- | --- | --- |
| **Ableton Live and Photoshop** | Solo or hide a track or layer, inspect its contribution, then bring the full composition back. [Ableton mixer](https://www.ableton.com/en/manual/mixing/) · [Photoshop layer visibility](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/create-layer-compositions/show-and-hide-layers-and-groups.html) | Apply that interaction to actual running code, with a complete agent task as the unit you can turn on or off. |
| **GitButler** | The closest product. You can apply and unapply parallel branches in one worktree and use parallel agents with shared runtime state. [Parallel branches](https://docs.gitbutler.com/parallel-branches) · [Parallel agents](https://docs.gitbutler.com/ai-agents/parallel-agents) | Build around a disposable running preview and an observed check that identifies a failing combination. The branch toggles alone would largely replicate GitButler’s affordance. |
| **Cursor and Vercel** | Cursor can bring an isolated agent branch into the local foreground. Vercel can preview changes from a Git branch. [Cursor worktrees](https://cursor.com/changelog/04-24-26) · [Vercel Git previews](https://vercel.com/docs/git) | Let people compose several unmerged changes in one preview and inspect the behavior of their combination. |
| **GitHub merge queue** | Tests a temporary state that includes the base and earlier entries in the queue. [Managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) | Give developers an interactive way to test alternate subsets before pushing them into a queue, including one that merely removes an unrelated change. |
| **Crystal and merge-conflict research** | Crystal detects conflicts in the background by speculatively integrating changes and checking the outcome. Later research describes build and test failures that occur only after combining branches. [Crystal research](https://homes.cs.washington.edu/~mernst/pubs/vc-conflicts-tse2013-abstract.html) · [Higher-order merge conflicts](https://conf.researchr.org/details/icst-2020/icst-2020-Industry/8/Detecting-Higher-Order-Merge-Conflicts-in-Large-Software-Projects) | Make a reproduced failure directly explorable in the running app. The output is a particular mix you can reopen and share with the relevant task owners. |
| **Git bisect and delta debugging** | Git bisect searches commit history between a good and bad revision. Delta debugging reduces failure-inducing inputs by running experiments. A Claude Code community workflow already proposes merging parallel branches and bisecting that integration history. [Git bisect](https://git-scm.com/docs/git-bisect) · [Zeller and Hildebrandt](https://www.st.cs.uni-saarland.de/papers/tse2002/) · [Community workflow](https://www.reddit.com/r/ClaudeWorkflows/comments/1xy1sr0/workflow_test_parallel_agent_waves_and_bisect/) | Apply known techniques to local agent changes, preserve the tested app state, and show users which changes fail together. An ordered history can tell you where a check started failing without revealing that two independent changes are required to reproduce it. |

The distinctive product claim is narrow. Flip real agent changes in a running preview and isolate a failing combination from the same surface. The public tools above establish prior art for the parts. They do not establish whether any private or newly shipped product offers the same workflow.

## What the first version would do

**Select up to three completed tasks from one repository.** Start with committed changes from independent worktrees with a shared base. Record their exact commit IDs and apply them in a stable order in a new detached, disposable worktree. Keep the source worktrees and original checkout available. Dependency stacks need an explicit parent relationship before they can be eligible. Start with one trusted run preset and a clean fixture, so switching changes cannot edit a real database or accidentally reuse a running server from another branch.

**Preview the selected combination.** Show a small list of task switches next to Browser or Dock, with **Solo** actions and one direct **Find failing mix** action. Identify the combination and current state while a build reloads. A slow mix should show **Building**, and a failed startup should show **Couldn’t start**. Reuse cached results only when the base, patches, check, app configuration and fixture match. An updated agent commit gets its own result. Preserve the user’s original terminal and preview while experiments run in separate processes using separately assigned ports. Reuse Tabs’ existing worktree lifecycle and browser comparison surfaces as foundations. [Tabs worktree setup](../tabs-app/apps/server/src/project/WorktreeSetupTracker.ts) · [Preview manager](../tabs-app/apps/server/src/preview/Manager.ts) · [Browser comparison](../tabs-app/apps/web/src/components/browser/BrowserComparisonView.tsx)

**Prove an interaction with actual outcomes.** With three independent tasks, testing the base, the three single changes, the three pairs and the full mix takes eight checks. First establish that the base passes and the selected mix reliably fails. Compare the same expected behavior under the same fixture and use the same failure signature. Affected combinations can be checked on demand with a budget and cancellation. Show **Smallest failing mix** only when testing supports that claim. If a candidate cannot build or resolve, report **Smallest reproduced mix** and list the unresolved trials. A textual conflict is **Can’t combine**. Test timeouts, dependency gaps, and flaky results each need their own status. Larger sessions can reduce candidates with delta debugging and report what they actually tested. Avoid guaranteeing a globally smallest result from a partial search. [Failure-inducing input research](https://www.st.cs.uni-saarland.de/papers/tse2002/)

### What the experiment proved

I created a throwaway Git repository with a small localhost checkout app, three feature branches from the same base, and an additional branch with a deliberately overlapping edit. For each of the eight selections, I used a fresh detached worktree, applied the selected commits and ran the same HTTP request. Tests used the same order, route, and fixture.

| Change combination | Observed result |
| --- | --- |
| Base and each single change | All returned HTTP 200 |
| Gift cards + Shipping promo | HTTP 500, shipping promo expected a shipment |
| Gift cards + Compact summary | HTTP 200 |
| Shipping promo + Compact summary | HTTP 200 |
| All three | Same HTTP 500 |
| Gift cards + overlapping edit | Git reported a textual conflict before the server ran |

The gift card change returns no shipment for a digital order. The promotion change assumes a shipment exists. Each touched a separate file. The source checkout and all source branches remained clean at their original commits. The interactive example displays the recorded fixture results. Real Tabs integration, hot reload speed, and resource cost on larger repositories remain unverified.

## The decision to make after a prototype

Test the interaction on two real projects where developers already run multiple agents. Bring a regression that preserves tests and merges cleanly at the Git level. Compare finding the combination with existing worktrees or scripts. Watch whether the person can predict which changes are active, swap a combination without disrupting their editor, and explain why neither single branch reproduces the issue.

Keep the bet if the prototype gives a normal local app a responsive preview and saves enough manual switching or merging that users reach for it on later tasks. A convincing demo puts real code behind the toggles, reproduces a pair-only failure, and preserves the original checkout. This is worth proving before investing in automatic analysis, large mixes, or general-purpose workflow configuration.
