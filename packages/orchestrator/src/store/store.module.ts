import { Module, Global } from "@nestjs/common";
import Redis from "ioredis";
import { OrchestratorWidgetStore } from "./widget-store";
import { ProgressWriter } from "./progress-writer";

@Global()
@Module({
  providers: [
    {
      provide: "REDIS",
      useFactory: () => new Redis(process.env.VALKEY_URL ?? "redis://localhost:6379"),
    },
    {
      provide: OrchestratorWidgetStore,
      useFactory: (redis: Redis) => new OrchestratorWidgetStore(redis),
      inject: ["REDIS"],
    },
    {
      provide: ProgressWriter,
      useFactory: (redis: Redis) => new ProgressWriter(redis),
      inject: ["REDIS"],
    },
  ],
  exports: ["REDIS", OrchestratorWidgetStore, ProgressWriter],
})
export class StoreModule {}
