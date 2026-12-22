package com.morthemerrier.koalas

import android.content.Context
import android.os.BatteryManager
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** When to listen, and a short diary that helps to find out why something didn't work. */
object Settings {
    const val OFF = "off"
    const val ALWAYS = "always"
    const val CHARGING = "charging"
    private const val DIARY_LINES = 40

    private fun prefs(c: Context) = c.getSharedPreferences("listening", Context.MODE_PRIVATE)

    fun mode(c: Context): String = prefs(c).getString("mode", OFF) ?: OFF
    fun setMode(c: Context, mode: String) = prefs(c).edit().putString("mode", mode).apply()

    @Synchronized
    fun note(c: Context, text: String) {
        val time = SimpleDateFormat("dd/MM HH:mm:ss", Locale.US).format(Date())
        val lines = diary(c).lines().filter { it.isNotBlank() }
        prefs(c).edit().putString("diary", (listOf("$time  $text") + lines).take(DIARY_LINES).joinToString("\n")).apply()
    }

    fun diary(c: Context): String = prefs(c).getString("diary", "").orEmpty()

    private fun percent(c: Context) =
        c.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)

    /** Starts a new battery measurement: on every change between listening, not listening and charging. */
    fun batteryMark(c: Context) =
        prefs(c).edit().putInt("percent", percent(c)).putLong("since", System.currentTimeMillis()).apply()

    fun batteryUsed(c: Context): JSONObject {
        val p = prefs(c)
        return JSONObject()
            .put("percent", p.getInt("percent", percent(c)) - percent(c))
            .put("minutes", (System.currentTimeMillis() - p.getLong("since", System.currentTimeMillis())) / 60000)
    }
}
