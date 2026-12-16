# Bloknote AT Protocol Lexicons

This directory defines the AT Protocol Lexicon schemas used by Bloknote under `org.bloknote.*`.

The OSM-specific schemas (`org.bloknote.osm.defs#elementRef`, `org.bloknote.osm.comment`, `org.bloknote.osm.rating`, `org.bloknote.osm.bookmark`, `org.bloknote.osm.list`, `org.bloknote.osm.opinion`) are not specific to Bloknote: any application can use them to attach comments, ratings, bookmarks, lists and field opinions to OSM elements. They live under `org.bloknote.*` because a Lexicon namespace is tied to the DNS domain that publishes it, so `org.openstreetmap.*` schemas could only be published by the OpenStreetMap Foundation.

External schemas needed by the app are vendored here and generated together with the `org.bloknote.*` ones:

- `com.atproto.repo.strongRef` — referenced by `org.bloknote.osm.list`.
- `community.lexicon.rss.subscription` — the shared feed subscription record published with [FeatherReader](https://github.com/justin-stanley/feather-reader), used for RSS feed subscriptions (issues #380, #593).
- `site.standard.graph.subscription` — [standard.site](https://standard.site) publication subscriptions, detected and cleaned up beside the community ones (issue #593).

`org.bloknote.private.logbook` is a **space type declaration** (`"type": "space"`, issue #313), not a record schema: it declares the private space that holds the ticks and ratings of accounts that opted out of public logging. Resolving it requires the `org.bloknote` lexicon authority to be published (like the other `org.bloknote.*` schemas).

