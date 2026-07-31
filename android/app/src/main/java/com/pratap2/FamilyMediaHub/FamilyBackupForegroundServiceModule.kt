package com.pratap2.FamilyMediaHub

import android.os.Build
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class FamilyBackupForegroundServiceModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "FamilyBackupForegroundService"

  @ReactMethod
  fun start(title: String, body: String, progress: Int, total: Int, startWorker: Boolean, promise: Promise) {
    try {
      startService(
        FamilyBackupForegroundService.ACTION_START,
        title,
        body,
        progress,
        total,
        false,
        startWorker
      )
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("backup_foreground_start_failed", error)
    }
  }

  @ReactMethod
  fun update(title: String, body: String, progress: Int, total: Int, final: Boolean, promise: Promise) {
    try {
      startService(
        FamilyBackupForegroundService.ACTION_UPDATE,
        title,
        body,
        progress,
        total,
        final,
        false
      )
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("backup_foreground_update_failed", error)
    }
  }

  @ReactMethod
  fun stop(title: String, body: String, promise: Promise) {
    try {
      startService(
        FamilyBackupForegroundService.ACTION_STOP,
        title,
        body,
        0,
        0,
        true,
        false
      )
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("backup_foreground_stop_failed", error)
    }
  }

  @ReactMethod
  fun isSupported(promise: Promise) {
    promise.resolve(true)
  }

  private fun startService(
    action: String,
    title: String,
    body: String,
    progress: Int,
    total: Int,
    final: Boolean,
    startWorker: Boolean
  ) {
    val intent = FamilyBackupForegroundService.intent(reactContext, action).apply {
      putExtra(FamilyBackupForegroundService.EXTRA_TITLE, title)
      putExtra(FamilyBackupForegroundService.EXTRA_BODY, body)
      putExtra(FamilyBackupForegroundService.EXTRA_PROGRESS, progress)
      putExtra(FamilyBackupForegroundService.EXTRA_TOTAL, total)
      putExtra(FamilyBackupForegroundService.EXTRA_FINAL, final)
      putExtra(FamilyBackupForegroundService.EXTRA_START_WORKER, startWorker)
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      reactContext.startForegroundService(intent)
    } else {
      reactContext.startService(intent)
    }
  }
}
