import { Module } from "@nestjs/common";
import { JobDispatcher } from "./job-dispatcher";
import { JobWatcher } from "./job-watcher";
import { PodLogWatcher } from "./pod-log-watcher";

@Module({
  providers: [JobDispatcher, JobWatcher, PodLogWatcher],
  exports: [JobDispatcher, JobWatcher, PodLogWatcher],
})
export class JobsModule {}
