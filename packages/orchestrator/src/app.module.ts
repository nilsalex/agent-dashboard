import { Module } from "@nestjs/common";
import { StoreModule } from "./store/store.module";
import { JobsModule } from "./jobs/jobs.module";
import { QueueModule } from "./queue/queue.module";

@Module({
  imports: [StoreModule, JobsModule, QueueModule],
})
export class AppModule {}
