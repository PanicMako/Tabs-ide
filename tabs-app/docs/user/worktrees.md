# Branches and worktrees

In a new thread, choose **This checkout** to use the files already open in the
project. To work independently, choose **New worktree** and check the branch
shown after **From**. Select it to search for another starting branch.

## Choosing a base

If a branch and a tag share a name, selecting the branch starts your worktree
at the branch tip. Each repository in a task folder resolves its own base.
When you open an existing worktree, it stays attached to its own branch.

## Reviewing a change

When Tabs fetches a review branch, it uses the revision fetched from the
remote. A local branch or tag named `origin/topic` can coexist with the
remote branch `topic` without replacing the fetched revision.
