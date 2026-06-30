import { Module } from "@nestjs/common";
import { StoreModule } from "./store/store.module";
import { JobsModule } from "./jobs/jobs.module";

@Module({
  imports: [StoreModule, JobsModule],
})
export class AppModule {}
