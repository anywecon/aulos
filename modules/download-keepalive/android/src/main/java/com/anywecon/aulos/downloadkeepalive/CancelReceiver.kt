package com.anywecon.aulos.downloadkeepalive

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Cancel in the download notification. */
class CancelReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != KeepAlive.ACTION_CANCEL) return
    KeepAlive.cancelFromNotification(context.applicationContext)
  }
}
