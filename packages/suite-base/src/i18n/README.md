# Interface languages

The interface supports English (`en`) and Simplified Chinese (`zh-CN`). Choose **Settings → General → Language** to switch. Language changes update labels without replacing the workspace, playback source, or camera. Reloading/restarting restores the saved selection.

Preference priority is saved application settings, then the i18next localStorage cache, then browser/system language, with English as fallback. The Electron main process uses the same saved setting and refreshes menus on changes. Chinese locale variants (including `zh`, `zh-Hans` and `zh-CN`) select Simplified Chinese; unsupported locales select English. `document.documentElement.lang` follows the active language. Native dialogs and OS-provided content can also depend on the operating system locale.

## Adding or changing interface strings

1. Add a key to the appropriate namespace in `en/`, and add the same key to `zh-CN/`. Export new namespaces in both `index.ts` files.
2. Use `useTranslation(namespace)` in React components so changes update immediately. Add `t` to dependency lists of memoized translated values. Use the shared i18next instance for non-React code; rebuild cached settings trees or menus on language changes.
3. Keep interpolation variables and rich-text tags identical in both languages. Use `Trans` for translated sentences containing links; do not concatenate sentence fragments. Use `_one`/`_other` keys for English plurals and pass `count`.
4. Brand references use `{{brandName}}`, supplied from the global branding configuration. Avoid hardcoded product names in new translations.
5. Keep Topic/Schema names, frame IDs, message field names, user-authored labels, and diagnostic payloads unchanged. Third-party extensions own their display strings. Numeric data timestamps retain the selected timestamp format and precision; use locale-aware Intl formatters for human-readable presentation, such as lists of supported extensions.
6. Run `./ci/yarn-cloud.sh jest --config packages/suite-base/jest.config.json --runInBand --runTestsByPath packages/suite-base/src/i18n/index.test.ts packages/suite-base/src/i18n/resources.test.ts packages/suite-base/src/components/LanguageAdapter.test.tsx`.

`resources.test.ts` checks namespace/key parity, non-empty translations, interpolation placeholders and rich-text tags. The Chinese resource structure is also checked against English by TypeScript. Missing Chinese translations fall back to English.

When verifying a change, test both languages, preference persistence, custom branding, long labels, and existing layout/data state. Check Web and Desktop when platform-specific code changes. Some legacy panel and diagnostic strings remain outside the resource catalog; migrate them into the same namespaces as those features are updated.

See also [the localization contribution guide](../../../../CONTRIBUTING.md#localization).
