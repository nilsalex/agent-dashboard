import { Injectable, Inject, OnApplicationBootstrap, OnApplicationShutdown } from "@nestjs/common";
import type { Redis } from "ioredis";
import { OrchestratorWidgetStore } from "../store/widget-store";
import { JobDispatcher } from "../jobs/job-dispatcher";
import { JobWatcher } from "../jobs/job-watcher";

@Injectable()
export class QueueConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private running = false;
  private loopPromise: Promise<void> | undefined;

  constructor(
    @Inject("REDIS") private readonly redis: Redis,
    private readonly store: OrchestratorWidgetStore,
    private readonly dispatcher: JobDispatcher,
    private readonly watcher: JobWatcher,
  ) {}

  onApplicationBootstrap() {
    this.running = true;
    this.loopPromise = Promise.all([
      this.dispatchLoop().catch((err) => {
        console.error("Queue consumer fatal error:", err);
        process.exit(1);
      }),
      this.deletionLoop().catch((err) => {
        console.error("Deletion consumer fatal error:", err);
        process.exit(1);
      }),
    ]).then(() => undefined);
  }

  async onApplicationShutdown() {
    this.running = false;
    await this.loopPromise;
  }

  private async dispatchLoop(): Promise<void> {
    console.log("Queue consumer started, waiting for jobs...");
    while (this.running) {
      try {
        // BLPOP with 5s timeout — returns null on timeout, [key, value] on item
        const result = await this.redis.blpop("widget:queue", 5);
        if (!result) continue;

        const [, widgetId] = result;
        await this.processWidget(widgetId);
      } catch (err) {
        console.error("Queue consumer error:", err);
        await new Promise((r) => setTimeout(r, 1000)); // back off on error
      }
    }
  }

  private async deletionLoop(): Promise<void> {
    console.log("Deletion consumer started, waiting for deletions...");
    while (this.running) {
      try {
        const result = await this.redis.blpop("widget:deletions", 5);
        if (!result) continue;

        const [, widgetId] = result;
        console.log(`Terminating workflow for deleted widget ${widgetId}`);
        await this.watcher.terminateWorkflow(widgetId).catch((err) => {
          console.warn(`Failed to terminate workflow for ${widgetId}:`, err);
        });
      } catch (err) {
        console.error("Deletion consumer error:", err);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  private async processWidget(widgetId: string): Promise<void> {
    const record = await this.store.get(widgetId);
    if (!record) {
      console.warn(`Widget ${widgetId} not found in store, skipping`);
      return;
    }

    console.log(`Processing widget ${widgetId}: "${record.prompt}"`);

    await this.store.setStatus(widgetId, "running");

    const workflowName = `widget-${widgetId}`;
    try {
      await this.dispatcher.dispatch(
        widgetId,
        record.prompt,
        record.maxAttempts ?? 3,
      );
      await this.watcher.watchJob(widgetId, workflowName);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Widget ${widgetId} dispatch/watch error: ${message}`);
      await this.store.setStatus(widgetId, "failed", { error: message });
    }
  }
}
