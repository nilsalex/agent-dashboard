import { defineAiWidget } from "@agent-dashboard/runtime";
import type { HostSDK } from "@agent-dashboard/runtime";
import widgetCss from "./globals.css?inline";
import Widget from "./Widget";

export function register(host: HostSDK): void {
  defineAiWidget({ Widget, css: widgetCss, host });
}
