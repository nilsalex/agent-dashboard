import tseslint from "typescript-eslint";

export default tseslint.config({
  files: ["**/Widget.tsx", "**/__fixtures__/*.tsx"],
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
  rules: {
    "no-restricted-globals": [
      "error",
      {
        name: "window",
        message:
          "window is forbidden — use host (host.weather, host.persistence, host.navigate, host.theme).",
      },
      {
        name: "document",
        message:
          "document is forbidden — use host (host.weather, host.persistence, host.navigate, host.theme).",
      },
      {
        name: "globalThis",
        message:
          "globalThis is forbidden — use host (host.weather, host.persistence, host.navigate, host.theme).",
      },
      {
        name: "self",
        message:
          "self is forbidden — use host (host.weather, host.persistence, host.navigate, host.theme).",
      },
      {
        name: "top",
        message:
          "top is forbidden — use host (host.weather, host.persistence, host.navigate, host.theme).",
      },
      {
        name: "parent",
        message:
          "parent is forbidden — use host (host.weather, host.persistence, host.navigate, host.theme).",
      },
      {
        name: "localStorage",
        message:
          "localStorage is forbidden — use host.persistence for storage.",
      },
      {
        name: "sessionStorage",
        message:
          "sessionStorage is forbidden — use host.persistence for storage.",
      },
      {
        name: "indexedDB",
        message:
          "indexedDB is forbidden — use host.persistence for storage.",
      },
      {
        name: "fetch",
        message:
          "fetch is forbidden — use host for any network access (host.weather, etc.).",
      },
      {
        name: "XMLHttpRequest",
        message:
          "XMLHttpRequest is forbidden — use host for any network access (host.weather, etc.).",
      },
      {
        name: "WebSocket",
        message:
          "WebSocket is forbidden — use host for any network access (host.weather, etc.).",
      },
      {
        name: "navigator",
        message:
          "navigator is forbidden — use host (host.weather, host.persistence, host.navigate, host.theme).",
      },
    ],
    "no-restricted-syntax": [
      "error",
      {
        // document.cookie — navigator is already a restricted global,
        // so only the document.cookie property access needs a syntax rule.
        selector: "MemberExpression[object.name='document'][property.name='cookie']",
        message:
          "document.cookie is forbidden — use host.persistence for storage.",
      },
      {
        // navigator.sendBeacon — covers navigator.* network beacon.
        selector:
          "MemberExpression[object.name='navigator'][property.name='sendBeacon']",
        message:
          "navigator.sendBeacon is forbidden — use host for any network access.",
      },
      {
        // Dynamic import() — statically undecidable module loading.
        selector: "ImportExpression",
        message:
          "Dynamic import() is forbidden — bundle all deps via the widget skeleton.",
      },
      {
        // Any direct createPortal() call in Widget.tsx — overlays must go
        // through host-owned patched shadcn components (DialogPortal etc.).
        selector: "CallExpression[callee.name='createPortal']",
        message:
          "createPortal is forbidden in Widget.tsx — use the patched shadcn overlays (Dialog, Popover, etc.) which route portals through the shadow root.",
      },
      {
        // import React from "react" — default import triggers a CJS interop
        // wrapper that creates a second React instance, breaking hooks.
        selector: "ImportDeclaration[source.value='react'] > ImportDefaultSpecifier",
        message:
          'Do not use `import React from "react"`. Use named imports instead (e.g. `import { useState } from "react"`). The JSX transform is automatic.',
      },
      {
        // import * as React from "react" — namespace import also creates a
        // separate React instance via CJS interop.
        selector:
          "ImportDeclaration[source.value='react'] > ImportNamespaceSpecifier",
        message:
          'Do not use `import * as React from "react"`. Use named imports instead (e.g. `import { useState } from "react"`). The JSX transform is automatic.',
      },
    ],
    "no-eval": [
      "error",
      {
        allowIndirect: false,
      },
    ],
    "no-new-func": "error",
  },
});
