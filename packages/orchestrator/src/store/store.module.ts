import { Module, Global } from "@nestjs/common";
import Redis from "ioredis";
import { OrchestratorWidgetStore } from "./widget-store";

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
  ],
  exports: ["REDIS", OrchestratorWidgetStore],
})
export class StoreModule {}
