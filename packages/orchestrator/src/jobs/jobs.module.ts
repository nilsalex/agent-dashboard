import { Module } from "@nestjs/common";
import { JobDispatcher } from "./job-dispatcher";
import { JobWatcher } from "./job-watcher";

@Module({
  providers: [JobDispatcher, JobWatcher],
  exports: [JobDispatcher, JobWatcher],
})
export class JobsModule {}
