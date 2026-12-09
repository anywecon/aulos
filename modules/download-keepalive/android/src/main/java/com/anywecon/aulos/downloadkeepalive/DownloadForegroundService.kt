package com.anywecon.aulos.downloadkeepalive

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.ServiceCompat

/**
 * Android 7-13: a dataSync foreground service that keeps the process alive while the JavaScript
 * download manager runs. Started only while the app is visible; not restarted after the process
 * dies (the next app open resumes the downloads).
 */
class DownloadForegroundService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
    } else {
      0
    }
    try {
      ServiceCompat.startForeground(this, KeepAlive.NOTIFICATION_ID, KeepAlive.buildNotification(this), type)
    } catch (error: RuntimeException) {
      Log.w("AulosDownloadKeepAlive", "startForeground refused", error)
      KeepAlive.serviceRefused()
      stopSelf()
      return START_NOT_STICKY
    }
    if (!KeepAlive.serviceStarted(this)) {
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
      stopSelf()
    }
    return START_NOT_STICKY
  }

  /** Android 15+ dataSync limit (6 h in 24 h); this service only runs below Android 14. */
  override fun onTimeout(startId: Int, fgsType: Int) {
    KeepAlive.serviceEnded(this, "timeout")
    stopSelf()
  }

  override fun onDestroy() {
    KeepAlive.serviceEnded(this, "system")
    super.onDestroy()
  }
}
