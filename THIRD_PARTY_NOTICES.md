# Third-Party Notices & Architectural Acknowledgments

Kinbrain is original TypeScript software built for Cloudflare Workers, Hono, and SQLite Durable Objects.

## Architectural Inspiration

Several v3 concepts — including DM pairing handshakes, living household/member profile files, procedural playbooks ("skills"), prompt-injection scanning on persistent memory, per-household BYOK provider configuration, and Telegram HTML formatting/chunking/typing ergonomics — were inspired by the open-source **Hermes Agent** project:

- **Project:** [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)
- **License:** MIT License (Copyright © Nous Research)
- **Note:** No source code was copied verbatim from `hermes-agent`; all Kinbrain code is original TypeScript tailored to Cloudflare Workers and Durable Objects. The MIT license notice is preserved here out of courtesy and respect for upstream open-source work:

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Calendar Dependencies & Conceptual Acknowledgments

- **[ical-generator](https://github.com/sebbo2002/ical-generator)** — MIT License (Copyright © Sebastian Pekarek). Used to generate RFC 5545 `.ics` subscription feeds compatible with Apple Calendar and Google Calendar.
- **[ts-ics](https://github.com/Neuvernetzung/ts-ics)** — MIT License (Copyright © Neuvernetzung). Used to parse incoming RFC 5545 `.ics` calendar invitations (`VEVENT`, `TZID`, `RRULE`, `EXDATE`).
- **[postal-mime](https://github.com/postalsys/postal-mime)** — MIT License (Copyright © Postal Systems OÜ). Used in the Cloudflare Email Routing `email()` handler to parse raw RFC 5322 MIME emails and extract attachments cleanly on Workers.
- **RFC 5545 / `rrule` conceptual acknowledgment:** Kinbrain's lightweight `Intl.DateTimeFormat`-backed recurrence expander (`src/calendar/recurrence.ts`) is original TypeScript inspired by RFC 5545 recurrence semantics (`RRULE`, `EXDATE`, single-instance overrides) popularized by libraries such as `jkbrzt/rrule` (BSD-3-Clause), without bundling unmaintained legacy packages.


## Design Inspiration (no code copied)

- **Graphiti** ([getzep/graphiti](https://github.com/getzep/graphiti), Apache-2.0): the idea of ending facts with `valid_until` instead of overwriting them (`src/graph/temporal.ts`).
- **Neo4j agent-memory** ([neo4j-labs](https://neo4j.com/labs/agent-memory/)): the merge / ask / create-new thresholds for entity resolution (`src/ai/nodeReuse.ts`).

## Bundled Libraries

### chrono-node

- **Project:** [wanasit/chrono](https://github.com/wanasit/chrono) (npm `chrono-node`)
- **License:** MIT License (Copyright (c) 2014, Wanasit Tanakitrungruang)
- **Use:** parses dates in the user's own words to check calendar/TODO dates (`src/ai/dateGuard.ts`). Bundled unmodified; full licence text below.

```text
The MIT License

Copyright (c) 2014, Wanasit Tanakitrungruang

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

```
