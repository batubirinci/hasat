import { Cron } from "croner";
import type { Recipe } from "@scraper61/shared";

/** One croner job per recipe with an enabled schedule. protect: a fire while the previous run is still going is skipped. */
export function createScheduler(fire: (id: string) => Promise<void>) {
  const jobs = new Map<string, Cron>();
  return {
    /** (Re)schedules r, or unschedules id when r is missing or its schedule is off. */
    sync(id: string, r?: Recipe) {
      jobs.get(id)?.stop();
      jobs.delete(id);
      if (r?.schedule?.enabled)
        jobs.set(id, new Cron(r.schedule.cron, { protect: true, catch: (e) => console.error(`scraper61: schedule ${id}: ${e instanceof Error ? e.message : String(e)}`) }, () => fire(id)));
    },
    scheduled: () => [...jobs.keys()],
    stop() {
      for (const j of jobs.values()) j.stop();
      jobs.clear();
    },
  };
}
