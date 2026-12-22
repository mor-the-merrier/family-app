package com.morthemerrier.koalas

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Android doesn't let the microphone start by itself after a restart, so this asks to open the app. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (Settings.mode(context) == Settings.OFF) return
        Settings.note(context, "ההקשבה נעצרה אחרי הפעלה מחדש או עדכון")
        context.getSystemService(NotificationManager::class.java)
            .notify(2, ListenService.notification(context, "ההקשבה כבויה", "לחיצה כאן מפעילה אותה מחדש").setAutoCancel(true).build())
    }
}
