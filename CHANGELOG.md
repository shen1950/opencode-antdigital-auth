# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), the versioning
[SemVer](https://semver.org/).

## [0.2.0] - 2026-12-20

### Added

- A second sign-in, "Token Plan for Agent: the console's sign-in": the
  console's `authorization` cookie, with which the plugin takes the account's
  plan key (`BY_CREDIT`) and keeps the cookie to read the plan.
- `auth.usage`: each of the plan's credit packs as a usage window (the share
  used, in credits, and when the rest runs out). An account signed in with a
  plain key answers `notRead`; a cookie the console refuses is reported as an
  expired sign-in.

### Notes

- The signed-in console reads follow the console's own front-end code. They
  are tested against mocks, and against the live console only on the refusal
  path (an unknown cookie is HTTP 403); not yet with a real account.

[0.2.0]: https://github.com/shen1950/opencode-antdigital-auth/releases/tag/v0.2.0

## [0.1.0] - 2026-12-20

### Added

- Provider `antdigital` for Ant Group Digital Tech MaaS (`maas-api.antdigital.com`),
  signed in with the platform's `sk-` API key, on `@ai-sdk/openai-compatible`.
- A model list read a page at a time (`limit=100`, cursor `after_id`), the only
  way the platform's `/v1/models` answers.
- Only the models a probe found to answer `/chat/completions` are listed: 43 of
  the platform's 80, 25 of which read images and 42 of which made a tool call.
- A built-in table the list falls back to, telling Magpie why; a key the
  platform refuses is reported as an expired sign-in.
- The OpenCode 2.x face (`opencode2.mjs`), as the magpie-community packages carry it.
- The provider icon: the favicon of `antdigital.com`.

[0.1.0]: https://github.com/shen1950/opencode-antdigital-auth/releases/tag/v0.1.0
