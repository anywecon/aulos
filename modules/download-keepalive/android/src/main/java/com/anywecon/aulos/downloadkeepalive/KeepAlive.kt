package com.anywecon.aulos.downloadkeepalive

import android.Manifest
import android.app.Notification
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

private const val TAG = "AulosDownloadKeepAlive"

/** What the download notification shows; every string comes from the app's translations. */
internal data class NotificationContent(
  val channelName: String,
  val title: String,
  val text: String,
  /** 0-100, or null for an indeterminate bar. */
  val progress: Int?,
  val cancelLabel: String,
)

/**
 * Keeps the app process alive while the JavaScript download manager transfers files, and shows
 * the progress notification with Cancel. It never transfers data itself.
 *
 * Android 14+ (API 34): a user-initiated data transfer job ([DownloadJobService]).
 * Android 7-13: a dataSync foreground service ([DownloadForegroundService]).
 *
 * State changes go to JavaScript through [listener]: "running" when the keep-alive is active,
 * "stopped" with a reason when it ends ("app": JavaScript stopped it; "system": the system stopped
 * it; "timeout": the dataSync time limit; "refused": startForeground was refused), and
 * "cancel" when the notification's Cancel was tapped: JavaScript then cancels the downloads and
 * stops the keep-alive, which holds the process until then.
 */
internal object KeepAlive {
  const val NOTIFICATION_ID = 7301
  const val JOB_ID = 7301
  const val CHANNEL_ID = "downloads"
  const val ACTION_CANCEL = "com.anywecon.aulos.downloadkeepalive.CANCEL"

  /** Called with (state, reason, rescheduled); set while the JavaScript runtime is alive. */
  @Volatile
  private var listener: ((String, String?, Boolean) -> Unit)? = null

  private var content = NotificationContent("Downloads", "", "", null, "Cancel")
  private var job: Pair<JobService, JobParameters>? = null
  private var service: DownloadForegroundService? = null
  /** startForegroundService was called and onStartCommand has not run yet. */
  private var serviceRequested = false
  /** JavaScript stopped the service before it reached startForeground: stop it right after. */
  private var stopPending = false
  private var wifiOnly = true
  private var appContext: Context? = null
  /** Created once and reused by every notification update, so a tap is never sent to an intent
   * that an update just replaced. */
  private var cancelIntent: PendingIntent? = null
  private var openIntent: PendingIntent? = null

  @Synchronized
  fun attach(context: Context, onState: (String, String?, Boolean) -> Unit) {
    appContext = context.applicationContext
    listener = onState
  }

  /** The JavaScript runtime is going away: nothing can finish the downloads, so stop. */
  fun detach(onState: (String, String?, Boolean) -> Unit) {
    val context = synchronized(this) {
      if (listener !== onState) return
      listener = null
      appContext
    } ?: return
    stop(context)
  }

  private fun emit(state: String, reason: String? = null, rescheduled: Boolean = false) {
    listener?.invoke(state, reason, rescheduled)
  }

  /**
   * Starts the keep-alive; call it only while the app is visible. Returns "job" or "service" when
   * it was scheduled or started (or already is), "refused" when Android refused.
   */
  @Synchronized
  fun start(context: Context, wifiOnly: Boolean, estimatedBytes: Long?, content: NotificationContent): String {
    this.content = content
    ensureChannel(context)
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      scheduleJob(context, wifiOnly, estimatedBytes)
    } else {
      startService(context)
    }
  }

  @Synchronized
  fun update(context: Context, content: NotificationContent) {
    this.content = content
    val running = job
    if (running != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      postJobNotification(running.first, running.second)
      return
    }
    if (service != null && canNotify(context)) {
      try {
        NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, buildNotification(context))
      } catch (error: SecurityException) {
        Log.w(TAG, "Notification update refused", error)
      }
    }
  }

  /** Ends the keep-alive at JavaScript's request: the job is cancelled, the service stopped. */
  @Synchronized
  fun stop(context: Context) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      context.getSystemService(JobScheduler::class.java)?.cancel(JOB_ID)
    }
    if (serviceRequested && service == null) {
      // Stopping a service that still owes startForeground crashes the app (Android 8+):
      // onStartCommand calls startForeground first and then stops it.
      stopPending = true
    } else {
      context.stopService(Intent(context, DownloadForegroundService::class.java))
    }
    if (job == null && service == null) return
    job = null
    service = null
    emit("stopped", "app")
  }

  /**
   * Cancel in the notification. JavaScript cancels the downloads and then stops the keep-alive,
   * which keeps the process running until it has; without JavaScript it stops at once.
   */
  fun cancelFromNotification(context: Context) {
    if (listener == null) {
      stop(context)
      return
    }
    emit("cancel")
  }

  @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private fun scheduleJob(context: Context, wifiOnly: Boolean, estimatedBytes: Long?): String {
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return "refused"
    if (scheduler.getPendingJob(JOB_ID) != null && this.wifiOnly == wifiOnly) {
      job?.let { postJobNotification(it.first, it.second) }
      return "job"
    }
    this.wifiOnly = wifiOnly
    val networkType = if (wifiOnly) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY
    val builder = JobInfo.Builder(JOB_ID, ComponentName(context, DownloadJobService::class.java))
      .setUserInitiated(true)
      .setRequiredNetworkType(networkType)
    if (estimatedBytes != null && estimatedBytes > 0) builder.setEstimatedNetworkBytes(estimatedBytes, 0)
    return try {
      if (scheduler.schedule(builder.build()) == JobScheduler.RESULT_SUCCESS) "job" else "refused"
    } catch (error: RuntimeException) {
      // SecurityException without RUN_USER_INITIATED_JOBS, IllegalArgumentException when the app
      // is not in a state that may schedule user-initiated jobs.
      Log.w(TAG, "Download job refused", error)
      "refused"
    }
  }

  private fun startService(context: Context): String {
    if (service != null || serviceRequested) {
      stopPending = false
      update(context, content)
      return "service"
    }
    return try {
      ContextCompat.startForegroundService(context, Intent(context, DownloadForegroundService::class.java))
      serviceRequested = true
      stopPending = false
      "service"
    } catch (error: RuntimeException) {
      // ForegroundServiceStartNotAllowedException (Android 12+) or IllegalStateException
      // (Android 8-11) when the app is in the background.
      Log.w(TAG, "Download service refused", error)
      "refused"
    }
  }

  @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  fun jobStarted(jobService: JobService, params: JobParameters): Boolean {
    postJobNotification(jobService, params)
    synchronized(this) {
      if (listener == null) return false
      job = jobService to params
    }
    emit("running")
    return true
  }

  /** The system stopped the job; true when it should be rescheduled. */
  fun jobStopped(params: JobParameters): Boolean {
    val byApp = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
      params.stopReason == JobParameters.STOP_REASON_CANCELLED_BY_APP
    synchronized(this) {
      if (job?.second?.jobId != params.jobId) return !byApp
      job = null
    }
    if (!byApp) emit("stopped", "system", rescheduled = true)
    return !byApp
  }

  /** onStartCommand after startForeground: false when JavaScript already stopped it. */
  fun serviceStarted(started: DownloadForegroundService): Boolean {
    synchronized(this) {
      serviceRequested = false
      if (stopPending) {
        stopPending = false
        return false
      }
      service = started
    }
    emit("running")
    return true
  }

  /** startForeground was refused after the service was started. */
  fun serviceRefused() {
    synchronized(this) {
      serviceRequested = false
      stopPending = false
    }
    emit("stopped", "refused")
  }

  fun serviceEnded(ended: DownloadForegroundService, reason: String) {
    synchronized(this) {
      if (service !== ended) return
      service = null
    }
    emit("stopped", reason)
  }

  @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private fun postJobNotification(jobService: JobService, params: JobParameters) {
    try {
      jobService.setNotification(
        params,
        NOTIFICATION_ID,
        buildNotification(jobService),
        JobService.JOB_END_NOTIFICATION_POLICY_REMOVE,
      )
    } catch (error: RuntimeException) {
      // The job ended between the check and the call.
      Log.w(TAG, "Job notification refused", error)
    }
  }

  @Synchronized
  fun buildNotification(context: Context): Notification {
    ensureChannel(context)
    val app = context.applicationContext
    val cancel = cancelIntent ?: PendingIntent.getBroadcast(
      app,
      0,
      Intent(app, CancelReceiver::class.java).setAction(ACTION_CANCEL),
      PendingIntent.FLAG_IMMUTABLE,
    ).also { cancelIntent = it }
    val open = openIntent ?: app.packageManager.getLaunchIntentForPackage(app.packageName)?.let {
      PendingIntent.getActivity(app, 1, it, PendingIntent.FLAG_IMMUTABLE)
    }?.also { openIntent = it }
    val progress = content.progress
    return NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.aulos_download_notification)
      .setContentTitle(content.title)
      .setContentText(content.text)
      .setProgress(100, progress ?: 0, progress == null)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .setContentIntent(open)
      .addAction(0, content.cancelLabel, cancel)
      .build()
  }

  private fun ensureChannel(context: Context) {
    val channel = NotificationChannelCompat.Builder(CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_LOW)
      .setName(content.channelName)
      .setShowBadge(false)
      .build()
    NotificationManagerCompat.from(context).createNotificationChannel(channel)
  }

  private fun canNotify(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
      PackageManager.PERMISSION_GRANTED
}
