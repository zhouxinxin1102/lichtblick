# Private deployment branding

Edit root `branding.json` to configure the public name, logo, wordmark and favicon for both Web and Desktop. The default configuration preserves Lichtblick. Put public images in `branding-assets/`; builds copy these to `brand/` next to the renderer entry point. For example:

```json
{
  "name": "My Suite",
  "logoUrl": "brand/logo.svg",
  "wordmarkUrl": "brand/wordmark.svg",
  "faviconUrl": "brand/favicon.png",
  "desktopIconDirectory": "branding-assets/native"
}
```

A logo should be square. A wordmark should be approximately 4.5:1. Without a custom wordmark, a custom name is displayed as text. Failed logo loads fall back to the built-in symbol; failed wordmarks fall back to the configured name. Empty logo/wordmark URLs select the default; an empty favicon URL reuses the configured logo, or the default favicon when no logo is configured. Image URLs can be relative, HTTP(S), or image data URLs. For offline Desktop installations use bundled relative files or image data URLs. CSP and cross-origin isolation rules still apply to remote images.

## Use one local SVG for the favicon and AppBar logo

1. Copy your SVG to `branding-assets/logo.svg`. Give it a `viewBox`; a square image fits the AppBar and browser tab best.
2. In root `branding.json`, set `"logoUrl": "brand/logo.svg"`. Leave `faviconUrl` empty to reuse that SVG as the favicon. Set `faviconUrl` only when you want a different browser tab icon.
3. Restart the dev server or rebuild the Web/Desktop app. The AppBar's top-left menu logo reads `logoUrl`; the SVG is copied into both renderer builds automatically.

For an existing Web deployment, place the SVG at `brand/logo.svg` in the served build directory and set `window.LICHTBLICK_BRANDING = { logoUrl: "brand/logo.svg" };` in `branding.js`. No rebuild is needed. If a separate favicon is already configured at build time, also set `faviconUrl: ""` in the runtime override to select the logo instead.

SVG favicons use `image/svg+xml` and `sizes="any"`. The app removes the original PNG favicon candidates after the custom SVG decodes successfully, so the browser does not keep choosing a default PNG. If the custom file fails to load, the original favicon stays available. Native Desktop application/installer icons still use the platform-specific PNG/ICO/ICNS files described below.

## Build configuration

`BRAND_NAME`, `BRAND_LOGO_URL`, `BRAND_WORDMARK_URL`, `BRAND_FAVICON_URL` and `BRAND_DESKTOP_ICON_DIRECTORY` in the environment (or root `.env`) override the corresponding JSON values. Restart development builds after configuration changes. Production builds must be rebuilt. The native icon directory must contain `icon.icns` (macOS), `icon.ico` (Windows) and `icon.png` (Linux) for the platforms being packaged. Native icons and installer display names require rebuilding and repackaging the Desktop application with the same configuration. Build-only environment variables do not change an already-built application.

## Existing Web builds

To brand an existing Web image without rebuilding, replace `branding.js` in the served build directory with:

```js
window.LICHTBLICK_BRANDING = {
  name: "My Suite",
  logoUrl: "brand/logo.svg",
  wordmarkUrl: "brand/wordmark.svg",
  faviconUrl: "brand/favicon.png",
};
```

Serve your images at the configured paths. This script loads before the application bundle. Precedence is runtime fields > build environment > `branding.json`. Invalid runtime fields are ignored. Reload the page after changing the file. Serve `branding.js` with `Cache-Control: no-cache` to avoid stale branding. Relative URLs work with a Web application hosted under a path prefix. Desktop does not load this external script and uses build settings.

Names and image URLs are public configuration, never secrets. Brand names are rendered as text and passed into translated strings as `brandName`. Copyright notices, extension identities, protocol schemes, application IDs and signing/publisher identities are preserved; changing those requires a separate distribution/migration decision. The optional AppX target retains its existing signing identity. No promise of changing these identities is implied by visual branding.

## Verification

- Default build: welcome dialog, app bar, About, layout browser and document/window titles retain their default appearance.
- Custom build: check these same surfaces in Web and Desktop, plus launch screens and updater messages.
- Existing Web build: override only `branding.js`, reload, and confirm the name, logo, wordmark and favicon. Check a path-prefixed deployment.
- Break both image paths: verify the default symbol and configured name remain visible.
- Package each supported Desktop platform: inspect installer display name and native application icon. Changing a brand can also change the Electron product-name-derived settings directory; plan settings migration before distributing a renamed application.
- Switch interface language: configured names must not revert to a hardcoded product name.


### Workbench console and packaged clients

The console and Viewer AppBar use the same build branding. If only a logo is supplied, the console displays that logo next to the configured brand name instead of the default wordmark.

A Web server's runtime `branding.js` override is not downloaded by an installed Desktop client. To distribute a privately branded client, set the root branding configuration (or `BRAND_*` environment values), copy the public renderer assets into `branding-assets/`, and build/package Desktop in that same environment. For Explorer, Dock, taskbar and installer icons, supply the platform-specific native icon files using `BRAND_DESKTOP_ICON_DIRECTORY`. The online Web logo alone does not replace these native resources.
