package com.anywecon.aulos.downloadkeepalive

import android.content.Context
import android.util.Log
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

private const val STATE_EVENT = "onKeepAliveState"

class NotificationContentRecord : Record {
  @Field val channelName: String = ""
  @Field val title: String = ""
  @Field val text: String = ""
  @Field val progress: Int? = null
  @Field val cancelLabel: String = ""

  internal fun toContent() = NotificationContent(channelName, title, text, progress?.coerceIn(0, 100), cancelLabel)
}

class StartOptions : Record {
  @Field val wifiOnly: Boolean = true
  @Field val estimatedBytes: Double? = null
  @Field val content: NotificationContentRecord = NotificationContentRecord()
}

class DownloadKeepAliveModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  private val onState: (String, String?, Boolean) -> Unit = { state, reason, rescheduled ->
    sendEvent(STATE_EVENT, mapOf("state" to state, "reason" to reason, "rescheduled" to rescheduled))
  }

  override fun definition() = ModuleDefinition {
    Name("DownloadKeepAlive")

    Events(STATE_EVENT)

    OnCreate {
      val reactContext = appContext.reactContext
      if (reactContext == null) {
        Log.w("AulosDownloadKeepAlive", "No React context: downloads keep running only in the foreground")
      } else {
        KeepAlive.attach(reactContext, onState)
      }
    }

    OnDestroy {
      KeepAlive.detach(onState)
    }

    Function("start") { options: StartOptions ->
      KeepAlive.start(context, options.wifiOnly, options.estimatedBytes?.toLong(), options.content.toContent())
    }

    Function("update") { content: NotificationContentRecord ->
      KeepAlive.update(context, content.toContent())
    }

    Function("stop") {
      KeepAlive.stop(context)
    }
  }
}
