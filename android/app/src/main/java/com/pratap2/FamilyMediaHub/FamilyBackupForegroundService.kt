package com.pratap2.FamilyMediaHub

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.PowerManager
import android.util.Log
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

class FamilyBackupForegroundService : HeadlessJsTaskService() {
  companion object {
    const val ACTION_START = "com.pratap2.FamilyMediaHub.backup.START"
    const val ACTION_UPDATE = "com.pratap2.FamilyMediaHub.backup.UPDATE"
    const val ACTION_STOP = "com.pratap2.FamilyMediaHub.backup.STOP"
    const val EXTRA_TITLE = "title"
    const val EXTRA_BODY = "body"
    const val EXTRA_PROGRESS = "progress"
    const val EXTRA_TOTAL = "total"
    const val EXTRA_FINAL = "final"
    const val EXTRA_START_WORKER = "startWorker"
    const val CHANNEL_ID = "family-media-hub-backup"
    const val NOTIFICATION_ID = 47018
    const val TASK_NAME = "FamilyBackupForegroundTask"
    const val TAG = "FamilyBackupService"
    @Volatile private var shouldRestartWorker = false

    fun intent(context: Context, action: String): Intent =
      Intent(context, FamilyBackupForegroundService::class.java).setAction(action)
  }

  private var wakeLock: PowerManager.WakeLock? = null

  override fun onCreate() {
    super.onCreate()
    ensureNotificationChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        shouldRestartWorker = false
        releaseWakeLock()
        val notification = buildNotification(
          intent.getStringExtra(EXTRA_TITLE) ?: getString(R.string.backup_notification_title),
          intent.getStringExtra(EXTRA_BODY) ?: getString(R.string.backup_notification_paused),
          0,
          0,
          true
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
          startForeground(NOTIFICATION_ID, notification)
        }
        getNotificationManager().notify(NOTIFICATION_ID, notification)
        stopForegroundCompat()
        stopSelf()
        return START_NOT_STICKY
      }
      ACTION_UPDATE, ACTION_START, null -> {
        val title = intent?.getStringExtra(EXTRA_TITLE) ?: getString(R.string.backup_notification_title)
        val body = intent?.getStringExtra(EXTRA_BODY) ?: getString(R.string.backup_notification_running)
        val progress = intent?.getIntExtra(EXTRA_PROGRESS, 0) ?: 0
        val total = intent?.getIntExtra(EXTRA_TOTAL, 0) ?: 0
        val final = intent?.getBooleanExtra(EXTRA_FINAL, false) ?: false
        val startWorker = intent?.getBooleanExtra(EXTRA_START_WORKER, false) ?: false
        shouldRestartWorker = startWorker || (shouldRestartWorker && !final)
        val notification = buildNotification(title, body, progress, total, final)

        if (!final) {
          acquireWakeLock()
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
          startForeground(NOTIFICATION_ID, notification)
        }

        if (final) {
          shouldRestartWorker = false
          releaseWakeLock()
          stopForegroundCompat()
          stopSelf()
          return START_NOT_STICKY
        }

        if (startWorker) {
          return super.onStartCommand(intent, flags, startId)
        }
      }
    }

    return START_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    if (shouldRestartWorker) {
      Log.d(TAG, "Task removed while backup is active; restarting foreground backup worker.")
      val restartIntent = intent(this, ACTION_START).apply {
        putExtra(EXTRA_TITLE, getString(R.string.backup_notification_title))
        putExtra(EXTRA_BODY, getString(R.string.backup_notification_running))
        putExtra(EXTRA_PROGRESS, 0)
        putExtra(EXTRA_TOTAL, 0)
        putExtra(EXTRA_FINAL, false)
        putExtra(EXTRA_START_WORKER, true)
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        startForegroundService(restartIntent)
      } else {
        startService(restartIntent)
      }
    }

    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    releaseWakeLock()
    super.onDestroy()
  }

  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    if (intent?.getBooleanExtra(EXTRA_START_WORKER, false) != true) {
      return null
    }

    return HeadlessJsTaskConfig(
      TASK_NAME,
      Arguments.createMap(),
      0,
      true
    )
  }

  private fun buildNotification(
    title: String,
    body: String,
    progress: Int,
    total: Int,
    final: Boolean
  ): Notification {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
      ?: Intent(this, MainActivity::class.java)
    val pendingIntent = PendingIntent.getActivity(
      this,
      0,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or immutableFlag()
    )

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      Notification.Builder(this)
    }

    builder
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(title)
      .setContentText(body)
      .setContentIntent(pendingIntent)
      .setOngoing(!final)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
      builder.setCategory(Notification.CATEGORY_PROGRESS)
    }

    if (total > 0) {
      builder.setProgress(total, progress.coerceIn(0, total), false)
    } else if (!final) {
      builder.setProgress(0, 0, true)
    }

    return builder.build()
  }

  private fun ensureNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return
    }

    val channel = NotificationChannel(
      CHANNEL_ID,
      getString(R.string.backup_notification_channel_name),
      NotificationManager.IMPORTANCE_LOW
    ).apply {
      description = getString(R.string.backup_notification_channel_description)
      setSound(null, null)
      enableVibration(false)
    }

    getNotificationManager().createNotificationChannel(channel)
  }

  private fun getNotificationManager(): NotificationManager =
    getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun immutableFlag(): Int =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0

  private fun acquireWakeLock() {
    val current = wakeLock
    if (current?.isHeld == true) {
      return
    }

    val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
    wakeLock = powerManager.newWakeLock(
      PowerManager.PARTIAL_WAKE_LOCK,
      "$packageName:FamilyBackupWakeLock"
    ).apply {
      setReferenceCounted(false)
      acquire()
    }
  }

  private fun releaseWakeLock() {
    wakeLock?.let {
      if (it.isHeld) {
        it.release()
      }
    }
    wakeLock = null
  }

  private fun stopForegroundCompat() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_DETACH)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(false)
    }
  }
}
