import tseslint from "typescript-eslint";

export default tseslint.config({
  files: ["**/Widget.tsx"],
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
  rules: {
    "no-restricted-globals": [
      "error",
      "window",
      "document",
      "globalThis",
      "self",
      "top",
      "parent",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "fetch",
      "XMLHttpRequest",
      "WebSocket",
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
    ],
    "no-eval": [
      "error",
      {
        allowIndirect: false,
        message:
          "eval is forbidden — it bypasses static QC and breaks the sandbox.",
      },
    ],
    "no-new-func": [
      "error",
      {
        message:
          "new Function is forbidden — it bypasses static QC and breaks the sandbox.",
      },
    ],
  },
});
