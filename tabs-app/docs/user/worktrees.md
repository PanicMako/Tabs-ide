# Branches and worktrees

In a new thread, choose **This checkout** to use the files already open in the
project. To work independently, choose **New worktree** and check the branch
shown after **From**. Select it to search for another starting branch.

## Choosing a base

If a branch and a tag share a name, selecting the branch starts your worktree
at the branch tip. Each repository in a task folder resolves its own base.
When you open an existing worktree, it stays attached to its own branch.

## Switching branches

Select the branch below the composer to find a local or remote branch.
Tabs reuses an existing local branch that tracks the selected remote. The
branch name stays the same when Git refreshes, even beside a matching tag.

If a branch disappears while the picker is open, refresh the list and select
another branch. A file with the old branch name keeps its staged and unsaved
changes. When one local branch tracks another, Tabs can compare them without
contacting a remote.

If another thread is working in the same checkout, Tabs tells you which
thread needs to finish. This includes a thread waiting for approval, even
when it opened the project through a subfolder or a symlink. Finish that
turn or start in a separate worktree. A blocked switch leaves your current
branch in place and creates no new branch.

When this thread is working, wait for the reply or choose **Stop** before
selecting another branch or worktree. The picker leaves the turn running.
If you create a branch in **Git → Branches** and the switch is blocked,
the name stays in the form so you can retry.

## Returning to a removed worktree

Send a new message in the original thread to recreate a missing managed
worktree. Tabs uses the saved local branch or a matching remote-tracking
branch already available on this machine. If several remotes match without
a clear upstream, restore the intended local branch before retrying. Only
committed work can be recovered this way.

Move any remaining files somewhere safe before retrying. Tabs keeps
nonempty folders intact. A manual `/compact` waits until you restore the
worktree. If setup is allowed for the turn, Tabs runs it for a rebuilt
project and retries interrupted setup on the next message. Check the
setup terminal if a script fails.

## Reviewing a change

When Tabs fetches a review branch, it uses the revision fetched from the
remote. A local branch or tag named `origin/topic` can coexist with the
remote branch `topic` without replacing the fetched revision.
