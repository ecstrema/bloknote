# Atmosphere (also called AT Protocol, or atproto) lexicons

Bloknote defines open Atmosphere lexicon schemas under `org.bloknote.*` so personal climbing logs and
comments are portable across apps.

## Core schemas

- `org.bloknote.osm.defs#elementRef` — Canonical reference to an OSM element (`type`
  + numeric `id`), resilient to OSM name/slug changes.
- `org.bloknote.logbook.tick` — Personal ascent or attempt record (send: `onsight`,
  `flash`, `redpoint`, `pinkpoint`; attempt: `hangdog` with hang
  count or `bailed`; optional qualifiers, timestamp, and notes).
- `org.bloknote.osm.comment` — Standalone comment text on an OSM element, independent of ratings so each
  can be created and deleted separately.
- `org.bloknote.osm.rating` — Standalone integer rating (`0–120`) for an OSM element.
- `org.bloknote.osm.bookmark` — Bookmarked OSM elements.
- `org.bloknote.osm.list` — A named, user-curated list of OSM elements (e.g. "Summer vacation 2027").
  The list embeds its items (`org.bloknote.osm.defs#elementRef`), so it is self-contained: a single
  fetch shows the whole list.
- `org.bloknote.osm.opinion` — An opinion about the value of a specific OSM tag on an element (e.g.
  a grade opinion for `climbing:grade:french`), usable for any field.
- `org.bloknote.actor.settings` — User preferences such as preferred route and boulder grading scales,
  theme and language.
