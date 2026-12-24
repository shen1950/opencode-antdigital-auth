# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), the versioning
[SemVer](https://semver.org/).

## [0.2.8] - 2026-12-24

### Fixed

- **The browser version gate no longer bricks window sign-in on Chrome auto-update.**
  It pinned exact equality with `159.0.8154.113`; it now accepts that verified build
  and anything newer (comparing numeric version parts), while still refusing older
  builds such as `159.0.4402.72` on Windows.
- **A cookie-only (`planOnly`) account no longer advertises 43 chat models with no
  key to call them.** The `models` hook returns `{}` for a signed-in account whose
  key is empty; the anonymous catalog listing (`auth` undefined) still gets the
  static table.
- **Stale "仅额度（未找到 Token 套餐 Key）" labels self-heal without re-login.**
  When an old `planOnly` account refreshes its usage, the plugin checks the real
  `data.items` key list once and drops the stale label if a Token Plan key is there.
  Re-login is no longer required for accounts affected by 0.2.3–0.2.6.

## [0.2.7] - 2026-12-24

### Fixed

- **A real account with two Token Plan keys was read as having none.** The console
  returns the key list under `data.items` (`{items, total}`), as its own key page
  reads it; the plugin read only `data.list`, saw an empty list, and signed the
  account in as "only额度" with no key. It reads `items` now (`list` still works),
  and the smoke test pins both shapes.
- An account already signed in that way needs one more sign-in with the Token Plan
  method; it then carries the key, and can chat as well as show the plan.

## [0.2.6] - 2026-12-24

### Fixed

- The version gate is a Windows question: the empty-password check it guards
  exists only in Chromium's Windows password manager. On Linux the gate refused
  every sign-in because a version cannot be read there; CI failed on all three
  Node versions for exactly that. `checkBrowserVersion` answers "fine" off
  Windows now, and the tests are written per platform.

## [0.2.5] - 2026-12-23

### Fixed

- **The answer written ahead of the browser was not being read.** The empty-password
  check reads `password_manager.os_password_last_changed` from the profile's
  `Local State`; this computer's Chrome 159 keeps that value as a **string**
  (`'13437934140181703'`, seen in its own profile), while 0.2.0 wrote a number
  after the Chromium 153 source (`GetInt64`). A number is not read as a time,
  so the browser asked the question anyway — which is what the account-lockout
  rule is about. The value is written as a string now, and the check asserts
  the type.
- The window runs on **Google Chrome** first, not Edge: Chrome is the build
  whose behaviour has been verified on this computer (159.0.8154.113), and it
  is where those preferences are kept. Edge is the fallback.
- A **version gate**: the package starts a browser only when its version is the
  verified one, and says so instead of starting another build (the guard's
  rule: another version has to be verified first). A browser named outright
  with `ANTDIGITAL_BROWSER` is the user's own choice and is left to them.

[0.2.5]: https://github.com/shen1950/opencode-antdigital-auth/releases/tag/v0.2.5

## [0.2.4] - 2026-12-23

### Changed

- The package now carries a Magpie display name and a bilingual summary:
  `magpie.name` ("蚂蚁数科 MaaS") and `magpie.summary` (zh / en), and the npm
  `description` says "蚂蚁数科 MaaS" too. Magpie's catalog shows a plugin under
  its `magpie.name`, and its search matches that name and the description —
  without them the plugin was listed as `github:shen1950/opencode-antdigital-auth`
  and a search for 蚂蚁 did not find it.

[0.2.4]: https://github.com/shen1950/opencode-antdigital-auth/releases/tag/v0.2.4

## [0.2.3] - 2026-12-21

### Fixed

- A Token Plan sign-in no longer fails when the account has no `BY_CREDIT` key.
  The console's packages and the plan key are two separate things: an account
  can hold several credit packs and only pay-as-you-go (`BY_AMOUNT`) keys, and
  the sign-in used to stop at "没有可用的 Token 套餐 Key" — hiding the packs.
  It now signs in, reads the packs, and marks the account plan-only
  ("仅额度") — it chats nothing, and says so.
- The plan key lookup asks the console the way its own pages do: under the
  user id **and** under the tenant id (the console uses both), and it takes
  the console's variants of "switched on" (`status: "1"`, `ENABLE`) rather
  than only `1` / `ENABLED`. A list that names key types is filtered to
  `BY_CREDIT`; the pay-as-you-go default is no longer mistaken for a plan key.

### Notes

- To chat on plan credits the account needs a key of type "Token Plan for
  Agent": console → API Key → 创建 API Key → 类型选「Token Plan for Agent」.
  Until then the plan account shows the packs only, and chat goes through an
  API key account as before.

[0.2.3]: https://github.com/shen1950/opencode-antdigital-auth/releases/tag/v0.2.3

## [0.2.2] - 2026-12-21

### Added

- The plugin follows a session cookie the console replaces in a response, and
  keeps the newest one per account in `console-sessions.json` in its own folder
  (written for this user only where the system takes that). A console that
  hands out a new cookie on a request would otherwise leave the next one
  holding a cookie it has just retired.
- The browser sign-in records when the console's session cookie runs out
  (`authUntil` in the account's metadata, from the cookie's own expiry), and
  the expired sign-in message says it.
- `scripts/probe-usage-api.mjs`: asks the platform which endpoints answer an
  `sk-` key alone (no console cookie). Run it with `KEY=sk-…`; it prints status
  codes and answers, never the key.

### Notes

- The console has no refresh token and no "remember me": its front-end bundle
  (`umi.*.js`) holds no such call. Its session ends when the platform says so;
  the plugin cannot extend that, only keep and use whatever the console hands
  out. The cookie the browser window writes is the console's own, so a window
  whose profile still holds a session signs in again without typing.

[0.2.2]: https://github.com/shen1950/opencode-antdigital-auth/releases/tag/v0.2.2

## [0.2.1] - 2026-12-21

### Added

- A third sign-in, "Token Plan for Agent: sign in within a browser window". A
  window of the plugin's own opens on the console: sign in there, and the
  plugin reads the console's cookies off it, takes the plan key, and shuts the
  window. No password is read or kept (`browser-login.mjs`).
- The pay-as-you-go balance, when the account has one, on the usage card.
- A sign-in state the console refuses inside an HTTP 200 envelope
  (`errorCode` 10002, `Forbidden`) is reported as an expired sign-in, as
  HTTP 403 is.
- `scripts/security-log.ps1`: what the Windows Security log says of failed
  sign-ins and lockouts, for the minutes around a first start of the window.

### Fixed

- The Token Plan sign-in kept its state where Magpie keeps nothing. Magpie
  keeps only the `key` and the `metadata` of a sign-in result, so the cookie
  given at the top level in 0.2.0 was dropped, and the plan could not be read
  back. It is kept in `metadata` now; **sign in again with the Token Plan
  method** to see the plan on the usage card.
- The whole `Cookie` header goes to the console, not the `authorization` pair
  alone. What is pasted may be the value, the `authorization=<value>` pair, or
  the whole header.

### Notes

- The window runs on one browser profile of the plugin's own, one window at a
  time, and every start is written to `browser-launches.jsonl`. That is for
  Windows, where a browser started on a profile it has never started on makes
  one try at signing in to the computer with an empty password, which counts
  as a failed sign-in there: see the README, "The sign-in window on Windows".
- The window has been tested against a stand-in for the browser
  (`scripts/fake-browser.mjs`), under Node and under Magpie's Bun. It has not
  yet been tried against a real browser on a real account.

[0.2.1]: https://github.com/shen1950/opencode-antdigital-auth/releases/tag/v0.2.1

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
