# Recipe gallery

Prompts that DJs use, ready to copy. Change the parts in *italics* to fit your music. For a tour of everything Claude can do, see [recipes](recipes.md).

**Got one that works for you?** [Share it with this form](https://github.com/byw1/rekordbox-mcp/issues/new?template=recipe.yml). You don't need to know Git, and you'll be credited here and in [CONTRIBUTORS.md](../../CONTRIBUTORS.md).

## Before the gig

### The last-minute slot

> I'm on in two hours: a *60-minute* *warm-up* slot, and the headliner plays *techno*. Build a set from tracks I've played out before, end below *124 BPM*, and check that every file is there and analysed.

You get an energy curve, a running order and a list of anything to fix before you leave. *Uses `build_set` and `gig_prep`. From the maintainers.*

### Same room, different set

> Look at what I played at my last gig. Build me a set with the same shape for *Saturday*, with none of the same tracks.

For residents who play the same floor every week. *Uses `gig_insights` and `build_set`. From the maintainers.*

### The bridge

> I want to get from *Bicep – Glue* to *CeCe Peniston – Finally* in 3 tracks. Show me two routes and tell me which mix is the riskiest.

*Uses `suggest_next_tracks`. From the maintainers.*

## Digging

### Money already spent

> Which tracks did I buy this year and never play out? Group them by where they'd fit in a night, and pick the 10 I should try first.

*Uses `find_tracks` and `smart_crates`. From the maintainers.*

### More like this one

> Find tracks in my library that sound like *Overmono – So U Kno*, but that I haven't played in 6 months.

This compares Rekordbox's own waveform analysis, so it can find matches your genre tags miss. *Uses `similar_tracks`. From the maintainers.*

## Tidying

### Ten-minute clean-up

> Check my library's health. Show me the three fixes that would help most, and do them one at a time so I can say yes or no.

Every fix is previewed, backed up and undoable. *Uses `library_health` and `edit_library`. From the maintainers.*

### One name per genre

> Find genres I've spelled in different ways and suggest one name for each.

*Uses `retag_tracks`. From the maintainers.*

## After the gig

### Honest review

> Review my last gig. Where did the energy dip, which mix was the roughest, and what could I have played there instead?

*Uses `gig_insights` and `suggest_next_tracks`. From the maintainers.*
