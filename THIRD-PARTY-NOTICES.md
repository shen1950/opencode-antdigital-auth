# Third-party notices

## opencode2.mjs

Copied unchanged from [magpie-community/plugins](https://github.com/magpie-community/plugins),
the OpenCode 2.x face every package there carries.

MIT License, Copyright (c) 2026 xiaozhou26.

## browser-login.mjs

The approach — a window driven over the DevTools protocol, its cookies read
with `Storage.getCookies`, started on the same browser flags — follows the
`browser-login` module of
[maas-antdigital](https://www.npmjs.com/package/maas-antdigital). The code
here is its own: that module starts a throw-away profile each time, this one
keeps one profile and starts it one at a time.

MIT License, Copyright (c) 2026 SnarkyGhost.

## Chromium

Two preference names, and the condition of the check they belong to, are taken
from Chromium's `chrome/browser/password_manager/password_manager_util_win.cc`
(`CheckBlankPasswordWithPrefs`), so that the check can be written down for the
browser before it starts; and the two feature names in `--disable-features`
from the report of that check, [microsoft/playwright#43036](https://github.com/microsoft/playwright/issues/43036).
Chromium is BSD-licensed. No code is copied.

## Provider icon

`magpie.icon` in `package.json` is the favicon of <https://antdigital.com/>,
converted from ICO to PNG. It identifies the provider; the mark belongs to
Ant Group. See `research/icon/SOURCES.md`.
