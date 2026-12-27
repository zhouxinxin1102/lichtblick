// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

/** Install a decoded brand image as the sole favicon, preserving defaults on failure. */
export default function applyFavicon(url: string): () => void {
  if (!url) {
    return () => {};
  }
  const link = document.createElement("link");
  link.rel = "icon";
  link.href = url;
  if (/\.svg(?:$|[?#])/i.test(url) || /^data:image\/svg\+xml[;,]/i.test(url)) {
    link.type = "image/svg+xml";
    link.setAttribute("sizes", "any");
  }

  const image = new Image();
  let active = true;
  let originalIcons: HTMLLinkElement[] = [];
  let installed = false;
  const restore = () => {
    link.remove();
    if (installed) {
      document.head.append(...originalIcons);
      installed = false;
    }
  };
  image.onload = () => {
    if (!active) {
      return;
    }
    originalIcons = Array.from(
      document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'),
    );
    originalIcons.forEach((icon) => {
      icon.remove();
    });
    document.head.appendChild(link);
    installed = true;
  };
  // Decode before replacing the defaults: a missing or invalid SVG keeps the existing favicon.
  image.onerror = restore;
  link.onerror = restore;
  image.src = url;

  return () => {
    active = false;
    image.onload = null;
    image.onerror = null;
    link.onerror = null;
    restore();
  };
}
