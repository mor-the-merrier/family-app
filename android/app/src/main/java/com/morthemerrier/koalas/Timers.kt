package com.morthemerrier.koalas

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import org.json.JSONArray
import org.json.JSONObject

/** A running clock on the lock screen for every nursing or sleep that is being timed. */
object Timers {
    private const val CHANNEL = "timers"
    private const val TAG = "timer:"

    /** The page sends the whole list on every change: [{ id, name, what, start, canSwitch }]. */
    fun show(c: Context, list: String) {
        val timers = runCatching { JSONArray(list) }.getOrNull() ?: return
        val manager = c.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            // Default importance, without sound: silent channels may be hidden from the lock screen.
            NotificationChannel(CHANNEL, "טיימר פעיל", NotificationManager.IMPORTANCE_DEFAULT).apply {
                setSound(null, null)
                enableVibration(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
        )
        val now = (0 until timers.length()).map { timers.getJSONObject(it) }
        val wanted = now.map { TAG + it.getString("id") }
        for (old in manager.activeNotifications) {
            if (old.tag?.startsWith(TAG) == true && old.tag !in wanted) manager.cancel(old.tag, old.id)
        }
        for (t in now) manager.notify(TAG + t.getString("id"), 10, build(c, t))
    }

    private fun build(c: Context, t: JSONObject): Notification {
        val id = t.getString("id")
        fun action(name: String, title: String): Notification.Action {
            val intent = Intent(c, TimerReceiver::class.java).setAction(name).putExtra("member", id)
            val pending = PendingIntent.getBroadcast(c, id.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            return Notification.Action.Builder(null, title, pending).build()
        }
        val open = PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val b = Notification.Builder(c, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_menu_recent_history)
            .setContentTitle("${t.getString("name")}: ${t.getString("what")}")
            .setWhen(t.getLong("start"))
            .setShowWhen(true)
            .setUsesChronometer(true) // the system counts, so nothing has to run
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_STOPWATCH)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(action("stop", "סיום"))
            // Asks newer Android versions to show it as a live chip as well; others ignore it.
            .addExtras(Bundle().apply { putBoolean("android.requestPromotedOngoing", true) })
        if (t.optBoolean("canSwitch")) b.addAction(action("switch", "החלפת צד"))
        return b.build()
    }
}

/** The buttons on the notification. The change itself is made in the page, like everything else. */
class TimerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val member = intent.getStringExtra("member") ?: return
        val pending = goAsync()
        Page.call(context, "timer", intent.action ?: "stop", member, tries = 24) {
            Page.main.postDelayed({ pending.finish() }, 2_000) // time to send it to the other phones
        }
    }
}
