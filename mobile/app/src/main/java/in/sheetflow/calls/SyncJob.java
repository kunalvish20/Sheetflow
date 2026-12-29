package in.sheetflow.calls;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import java.io.IOException;

/** Runs the sync after each call, and every 15 minutes as a safety net. */
public class SyncJob extends JobService {
    private static final int REGULAR = 1, SOON = 2;

    static void regular(Context c) {
        JobScheduler j = c.getSystemService(JobScheduler.class);
        if (j.getPendingJob(REGULAR) == null) j.schedule(new JobInfo.Builder(REGULAR, new ComponentName(c, SyncJob.class)).setPeriodic(15 * 60_000L).setPersisted(true).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build());
    }
    static void soon(Context c) { c.getSystemService(JobScheduler.class).schedule(new JobInfo.Builder(SOON, new ComponentName(c, SyncJob.class)).setMinimumLatency(8_000).setOverrideDeadline(60_000).setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build()); }
    static void stop(Context c) { c.getSystemService(JobScheduler.class).cancelAll(); }

    @Override public boolean onStartJob(JobParameters p) {
        new Thread(() -> { boolean again = false; try { Sync.run(this); } catch (IOException | RuntimeException e) { again = new Store(this).paired(); } jobFinished(p, again); }).start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters p) { return true; }
}
