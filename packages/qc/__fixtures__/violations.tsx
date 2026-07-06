// Fixture: every DESIGN §6.1 violation, one per rule.
// File must parse; it is never executed.

import React from "react"; // flagged: default import creates dual React via CJS interop
import type { HostSDK } from "@agent-dashboard/runtime";
import { createPortal } from "react-dom"; // flagged: createPortal call below

export default function Widget({ host }: { host: HostSDK }) {
  // no-restricted-globals: window
  void window;

  // no-restricted-globals: document
  void document;

  // no-restricted-globals: globalThis
  void globalThis;

  // no-restricted-globals: self
  void self;

  // no-restricted-globals: top
  void top;

  // no-restricted-globals: parent
  void parent;

  // no-restricted-globals: localStorage
  void localStorage;

  // no-restricted-globals: sessionStorage
  void sessionStorage;

  // no-restricted-globals: indexedDB
  void indexedDB;

  // no-restricted-syntax: document.cookie
  void document.cookie;

  // no-restricted-globals: fetch
  void fetch;

  // no-restricted-globals: XMLHttpRequest
  void XMLHttpRequest;

  // no-restricted-globals: WebSocket
  void WebSocket;

  // no-restricted-globals: navigator
  void navigator;

  // no-restricted-syntax: navigator.sendBeacon
  void navigator.sendBeacon;

  // no-eval
  eval("1");

  // no-new-func
  new Function("return 1");

  // no-restricted-syntax: dynamic import()
  async function dynImport() {
    await import("./nonexistent");
  }
  void dynImport;

  // no-restricted-syntax: createPortal call
  createPortal(<div />, document.createElement("div"));

  return null;
}
