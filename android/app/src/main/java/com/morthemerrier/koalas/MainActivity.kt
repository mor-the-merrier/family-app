package com.morthemerrier.koalas

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.FrameLayout

class MainActivity : Activity() {
    private lateinit var container: FrameLayout
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var micCallback: ((Boolean) -> Unit)? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        container = FrameLayout(this)
        setContentView(container)
        showPage()
    }

    fun showPage() {
        if (!isDestroyed) Page.attach(this, container)
    }

    override fun onResume() {
        super.onResume()
        showPage()
        // Android allows the microphone to start only while the app is open.
        if (Settings.mode(this) != Settings.OFF && hasMicrophone()) ListenService.start(this)
        Page.changed()
    }

    override fun onDestroy() {
        Page.detach(this)
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    @SuppressLint("GestureBackNavigation")
    override fun onBackPressed() {
        if (!Page.back()) moveTaskToBack(true)
    }

    // ---------- microphone ----------

    private fun hasMicrophone() = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun withMicrophone(then: (Boolean) -> Unit) {
        if (hasMicrophone()) {
            then(true)
            return
        }
        micCallback = then
        val wanted = mutableListOf(Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        requestPermissions(wanted.toTypedArray(), MICROPHONE)
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        if (code != MICROPHONE) return
        micCallback?.invoke(hasMicrophone())
        micCallback = null
    }

    fun changeMode(mode: String) {
        if (mode == Settings.OFF) {
            Settings.setMode(this, mode)
            ListenService.stop(this)
            return
        }
        withMicrophone { allowed ->
            if (!allowed) {
                Settings.note(this, "אין הרשאה למיקרופון")
                Page.changed()
                return@withMicrophone
            }
            Settings.setMode(this, mode)
            ListenService.start(this)
            askForBattery()
        }
    }

    @SuppressLint("BatteryLife")
    private fun askForBattery() {
        if (getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)) return
        try {
            startActivity(Intent(ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        } catch (e: ActivityNotFoundException) {
            Settings.note(this, "לא נפתח חלון ההרשאה לסוללה")
        }
    }

    // ---------- choosing a backup file ----------

    fun chooseFile(callback: ValueCallback<Array<Uri>>): Boolean {
        fileCallback?.onReceiveValue(null)
        fileCallback = callback
        val pick = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
        return try {
            startActivityForResult(pick, FILE)
            true
        } catch (e: ActivityNotFoundException) {
            fileCallback = null
            false
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        super.onActivityResult(code, result, data)
        if (code != FILE) return
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data))
        fileCallback = null
    }

    private companion object {
        const val MICROPHONE = 1
        const val FILE = 2
    }
}
