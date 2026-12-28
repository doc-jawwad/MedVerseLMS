# OSPE workbook and ZIP release, 2026-12-28

Deployed 6ce7dd33c32bdaa9990c4bbc796d7d7246b0088f over 2155321. Live directory /opt/medverse/releases/20261228-6ce7dd3-ospe, build sj7J3UUKdvrgT6CjDkU_l. No schema migration. The 56 OSPE tests, production build and candidate health, worker and login checks passed.

The production admin preview matched 25 Excel rows against a reverse-ordered ZIP with nested folders and mixed-case extensions. All 25 previews, titles and answers matched. Cleared without saving. In a rolled-back production transaction the synthetic student saw 25 ordered stations and 25 matching reveals, with direct answer reads denied. Zero fixture records remained.

The same built app ran privately over loopback on the production host with a schema-only database, isolated PostgREST, test accounts and private object storage. The browser test routed REST to loopback with browser CSP disabled only in the private test context. The admin saved and published 25 drafts. The student checked every title, image width, initially hidden answer, reveal and next transition through the last station. The browser closed before receiving the last progress response. A database query confirmed 25 distinct stations marked done.

All 25 object keys had zero production references and matched the generated image checksums before deletion. All returned 404 afterward. The isolated services, database, tunnel and fixture files were removed. Production retained its original one active station and zero QA stations.

## Availability

The old Next process hit its 30-second stop timeout at 12:50:47 PKT. Caddy recorded 28 app GET requests returning 502 during the switch. The replacement was ready at 12:50:48. No failed POST appeared in this Caddy error check. PostgREST remained active. Public health and login recovered, and the public admin preview passed. Use a ready second instance before draining the old process on future releases.
