package com.anywecon.aulos.downloadkeepalive

import android.app.job.JobParameters
import android.app.job.JobService
import android.os.Build
import androidx.annotation.RequiresApi

/**
 * Android 14+: the user-initiated data transfer job that keeps the process alive while the
 * JavaScript download manager runs. It holds no work of its own: it posts the notification,
 * reports "running" and stays until JavaScript stops it or the system does.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class DownloadJobService : JobService() {
  /** False when the JavaScript runtime is gone (the process restarted): the next app open resumes. */
  override fun onStartJob(params: JobParameters): Boolean = KeepAlive.jobStarted(this, params)

  /** A stop by the system (e.g. its network constraint no longer holds) is rescheduled. */
  override fun onStopJob(params: JobParameters): Boolean = KeepAlive.jobStopped(params)
}
