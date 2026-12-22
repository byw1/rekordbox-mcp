# Quick replies for maintainers

Starting points for common issues. Save the ones you use as [GitHub saved replies](https://github.com/settings/replies), then edit them each time: name the person's actual problem, and delete what doesn't apply.

Three habits matter more than the wording:

- Answer within a couple of days, even if it's only "I've seen this, I'll look on Sunday".
- Say thank you once, for something specific.
- When you close an issue, say why and what would reopen it.

## Bug: need more information

> Thanks for reporting this. To find the cause I need one more thing: ask Claude to "create a diagnostics report" and drag the file in here. It has versions and recent errors in it, and no track, playlist or file names.
>
> If Claude can't do that, tell me your Rekordbox version, Mac or Windows, and the exact message you see.

## Bug: confirmed

> I can reproduce this. It happens when [cause]. Until it's fixed, [workaround]. I'll post here when there's a fix to try.

## Bug: fixed

> Fixed in [PR]. It will be in the next release. If it still happens after you update, comment here and I'll reopen this.
>
> Would you like to be listed in [CONTRIBUTORS.md](https://github.com/byw1/rekordbox-mcp/blob/main/CONTRIBUTORS.md) for finding it? If so, which name should I use?

## Something went wrong with a library change

Answer these first, before anything else in the queue.

> Your library was backed up before the change. Please don't make more changes in Rekordbox yet. Close Rekordbox, then tell Claude "show my changes" and roll back to before it happened.
>
> Tell me if that worked. If it didn't, ask Claude to "check my library files" and paste what it says.

## Feature idea: yes

> I like this, and it fits. The place to start is [file]. Would you like to try building it? You don't need Rekordbox: `npm run sample-library` makes a test library. If not, I'll leave this open for someone else.

## Feature idea: better as a plugin

> This would work well as a [plugin](https://github.com/byw1/rekordbox-mcp/blob/main/docs/guide/plugins.md): you can build it without waiting for me. `npm run plugin -- new my-plugin` gets you started, and I'm happy to help here if you get stuck.

## Feature idea: no

> Thanks for writing this up. I'm going to leave it out, because [reason]. [What they can do today instead.] If I've misread what you need, tell me about the last gig where you wanted this.

## New Rekordbox version

> Thanks for the early warning. Please don't use library changes on this version until I've checked it; reading is safe. If you're up for it, [this check](https://github.com/byw1/rekordbox-mcp/blob/main/docs/compatibility.md) runs on a copy of your library and writes a report with no track names in it.

## First pull request

> Thanks for this! I'll review it by [day]. If a check fails and it isn't clear why, ask here and I'll help. Please add yourself to CONTRIBUTORS.md in this pull request if you'd like to be listed.

## No reply for two weeks

> I'm closing this because I can't get further without [what's missing]. If it's still happening, comment with that and I'll reopen it.
